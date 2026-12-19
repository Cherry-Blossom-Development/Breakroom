const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const { getClient } = require('../utilities/db');
const { extractToken } = require('../utilities/auth');
const { getMembership, joinDefaultRooms, normalizeSerial } = require('../utilities/greywire');
const {
  MAX_OPEN_REQUESTS, answererId, starterId,
  resolveTransfer, listTransfers, countWaiting, emailAnswerer,
} = require('../utilities/pedalTransfers');

require('dotenv').config();
const SECRET_KEY = process.env.SECRET_KEY;

// Membership itself is checked by middleware/greywireAccess.js; these routes
// are how a signed-in user sees their status and claims a pedal to get in.
// They work from either site, so a Prosaurus user can claim too.

const authenticate = async (req, res, next) => {
  const token = extractToken(req);
  if (!token) return res.status(401).json({ message: 'Not authenticated' });
  try {
    const payload = jwt.verify(token, SECRET_KEY);
    const client = await getClient();
    const result = await client.query('SELECT id, handle, is_guest FROM users WHERE handle = $1', [payload.username]);
    client.release();
    if (result.rowCount === 0) return res.status(401).json({ message: 'User not found' });
    req.user = result.rows[0];
    next();
  } catch {
    return res.status(401).json({ message: 'Invalid token' });
  }
};

// Coarse in-memory guard against guessing serials: at most
// CLAIM_MAX_FAILURES failed claims per user per CLAIM_WINDOW_MS. Flash chip IDs
// can be partly predictable (lot and wafer numbers), so don't allow free tries.
const CLAIM_WINDOW_MS = 60 * 60 * 1000;
const CLAIM_MAX_FAILURES = 10;
const claimFailures = new Map(); // userId -> number[] (timestamps)

function recentFailures(userId) {
  const now = Date.now();
  const hits = (claimFailures.get(userId) || []).filter(t => now - t < CLAIM_WINDOW_MS);
  claimFailures.set(userId, hits);
  return hits;
}

/**
 * GET /api/greywire/catalog
 * The Linework pedals for the apps' Home (migration 101), in order, hidden
 * ones left out: { pedals: [{ id, slug, name, type, blurb, status, tier }] },
 * tier being 'main' or 'upcoming'. Public, no sign-in needed.
 */
router.get('/catalog', async (req, res) => {
  const client = await getClient();
  try {
    const result = await client.query(
      `SELECT id, slug, name, type, blurb, status, tier
       FROM greywire_catalog WHERE visible = TRUE
       ORDER BY sort_order, id`
    );
    res.json({ pedals: result.rows });
  } catch (err) {
    console.error('Error loading Greywire catalog:', err);
    res.status(500).json({ message: 'Failed to load the pedal catalog' });
  } finally {
    client.release();
  }
});

/**
 * GET /api/greywire/membership
 * The current user's membership: { member, grantedAt, pedals: [...] }.
 */
router.get('/membership', authenticate, async (req, res) => {
  const client = await getClient();
  try {
    const membership = await getMembership(client, req.user.id);
    // Pedal transfers waiting for this user's answer (offers to them, requests for their pedals)
    membership.transfersWaiting = await countWaiting(client, req.user.id);
    res.json(membership);
  } catch (err) {
    console.error('Error loading Greywire membership:', err);
    res.status(500).json({ message: 'Failed to load membership' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/greywire/claim  { serial }
 * Claims a registered pedal for the current user, which makes them a member.
 * Each serial can be claimed once; a second-hand pedal is moved by an admin.
 */
router.post('/claim', authenticate, async (req, res) => {
  if (req.user.is_guest) {
    return res.status(403).json({ message: 'Guest accounts cannot claim pedals. Sign up first.' });
  }
  if (recentFailures(req.user.id).length >= CLAIM_MAX_FAILURES) {
    return res.status(429).json({ message: 'Too many attempts. Try again in an hour.' });
  }

  const serial = normalizeSerial(req.body?.serial);
  if (!serial) {
    return res.status(400).json({ message: 'A serial is 16 characters, 0-9 and A-F' });
  }

  const client = await getClient();
  try {
    await client.beginTransaction();
    const pedal = await client.query(
      'SELECT id, claimed_by FROM greywire_pedals WHERE serial = $1 FOR UPDATE',
      [serial]
    );

    if (pedal.rowCount === 0) {
      await client.rollback();
      claimFailures.get(req.user.id).push(Date.now());
      return res.status(404).json({ message: "We don't have a pedal with that serial on record" });
    }

    const { id, claimed_by } = pedal.rows[0];
    if (claimed_by === req.user.id) {
      await client.rollback();
      return res.json({ message: 'This pedal is already yours', membership: await getMembership(client, req.user.id) });
    }
    if (claimed_by !== null) {
      await client.rollback();
      claimFailures.get(req.user.id).push(Date.now());
      // ALREADY_CLAIMED: the apps offer to request a transfer (POST /transfers/request)
      return res.status(409).json({
        code: 'ALREADY_CLAIMED',
        message: 'This pedal has already been claimed. If you bought it second-hand, you can ask the owner to transfer it to you.',
      });
    }

    await client.query(
      'UPDATE greywire_pedals SET claimed_by = $1, claimed_at = NOW() WHERE id = $2',
      [req.user.id, id]
    );
    await client.query(
      `INSERT INTO greywire_pedal_events (pedal_id, event, to_user_id, by_user_id)
       VALUES ($1, 'claimed', $2, $2)`,
      [id, req.user.id]
    );
    await client.commit();
    await joinDefaultRooms(client, req.user.id);

    res.status(201).json({ message: 'Pedal claimed', membership: await getMembership(client, req.user.id) });
  } catch (err) {
    await client.rollback().catch(() => {});
    console.error('Error claiming Greywire pedal:', err);
    res.status(500).json({ message: 'Failed to claim pedal' });
  } finally {
    client.release();
  }
});

// --- Pedal transfers (utilities/pedalTransfers.js) ---

/**
 * GET /api/greywire/transfers
 * The user's pending transfers: { waitingForYou, waitingForOthers }.
 */
router.get('/transfers', authenticate, async (req, res) => {
  const client = await getClient();
  try {
    res.json(await listTransfers(client, req.user.id));
  } catch (err) {
    console.error('Error loading pedal transfers:', err);
    res.status(500).json({ message: 'Failed to load transfers' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/greywire/pedals/:id/transfer  { handle }
 * The owner offers one of their pedals to another user, who accepts or declines.
 */
router.post('/pedals/:id/transfer', authenticate, async (req, res) => {
  const handle = (req.body?.handle || '').trim().replace(/^@/, '');
  if (!handle) return res.status(400).json({ message: 'Enter the username of the new owner' });

  const client = await getClient();
  try {
    const pedal = await client.query('SELECT id FROM greywire_pedals WHERE id = $1 AND claimed_by = $2', [req.params.id, req.user.id]);
    if (pedal.rowCount === 0) return res.status(404).json({ message: "You don't have that pedal" });

    const target = await client.query('SELECT id, handle, is_guest FROM users WHERE handle = $1', [handle]);
    if (target.rowCount === 0) return res.status(404).json({ message: `No one has the username "${handle}"` });
    const to = target.rows[0];
    if (to.id === req.user.id) return res.status(400).json({ message: 'This pedal is already yours' });
    if (to.is_guest) return res.status(400).json({ message: "Guest accounts can't hold pedals" });

    await client.beginTransaction();
    await client.query('SELECT id FROM greywire_pedals WHERE id = $1 FOR UPDATE', [req.params.id]);
    const open = await client.query(
      `SELECT started_by FROM greywire_pedal_transfers WHERE pedal_id = $1 AND status = 'pending'`,
      [req.params.id]
    );
    if (open.rowCount > 0) {
      await client.rollback();
      return res.status(409).json({
        message: open.rows[0].started_by === 'recipient'
          ? 'Someone has asked for this pedal. Approve or decline their request first.'
          : 'This pedal already has a transfer waiting. Cancel it first.',
      });
    }
    const result = await client.query(
      `INSERT INTO greywire_pedal_transfers (pedal_id, from_user_id, to_user_id, started_by)
       VALUES ($1, $2, $3, 'owner')`,
      [req.params.id, req.user.id, to.id]
    );
    await client.commit();
    emailAnswerer(client, result.insertId);
    res.status(201).json({ message: `Transfer offered to @${to.handle}`, transfers: await listTransfers(client, req.user.id) });
  } catch (err) {
    await client.rollback().catch(() => {});
    console.error('Error offering a pedal transfer:', err);
    res.status(500).json({ message: 'Failed to start the transfer' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/greywire/transfers/request  { serial }
 * Asks for a pedal someone else has claimed (a second-hand pedal). The owner
 * approves or declines; unanswered, it goes to an admin after 14 days.
 * The answer never says who the owner is.
 */
router.post('/transfers/request', authenticate, async (req, res) => {
  if (req.user.is_guest) {
    return res.status(403).json({ message: 'Guest accounts cannot claim pedals. Sign up first.' });
  }
  if (recentFailures(req.user.id).length >= CLAIM_MAX_FAILURES) {
    return res.status(429).json({ message: 'Too many attempts. Try again in an hour.' });
  }
  const serial = normalizeSerial(req.body?.serial);
  if (!serial) return res.status(400).json({ message: 'A serial is 16 characters, 0-9 and A-F' });

  const client = await getClient();
  try {
    await client.beginTransaction();
    const pedal = await client.query('SELECT id, claimed_by FROM greywire_pedals WHERE serial = $1 FOR UPDATE', [serial]);
    if (pedal.rowCount === 0) {
      await client.rollback();
      claimFailures.get(req.user.id).push(Date.now());
      return res.status(404).json({ message: "We don't have a pedal with that serial on record" });
    }
    const { id, claimed_by } = pedal.rows[0];
    if (claimed_by === req.user.id) {
      await client.rollback();
      return res.status(400).json({ message: 'This pedal is already yours' });
    }
    if (claimed_by === null) {
      await client.rollback();
      return res.status(409).json({ code: 'NOT_CLAIMED', message: "No one has claimed this pedal yet, so you can claim it yourself" });
    }

    const open = await client.query(
      `SELECT started_by, to_user_id FROM greywire_pedal_transfers WHERE pedal_id = $1 AND status = 'pending'`,
      [id]
    );
    if (open.rowCount > 0) {
      await client.rollback();
      const t = open.rows[0];
      const message = t.to_user_id !== req.user.id
        ? 'This pedal already has a transfer waiting'
        : t.started_by === 'owner'
          ? 'The owner has already offered you this pedal. Accept it under Transfers.'
          : "You've already asked for this pedal";
      return res.status(409).json({ message });
    }
    const mine = await client.query(
      `SELECT COUNT(*) AS n FROM greywire_pedal_transfers
       WHERE to_user_id = $1 AND started_by = 'recipient' AND status = 'pending'`,
      [req.user.id]
    );
    if (Number(mine.rows[0].n) >= MAX_OPEN_REQUESTS) {
      await client.rollback();
      return res.status(429).json({ message: `You can have ${MAX_OPEN_REQUESTS} requests open at a time` });
    }

    const result = await client.query(
      `INSERT INTO greywire_pedal_transfers (pedal_id, from_user_id, to_user_id, started_by)
       VALUES ($1, $2, $3, 'recipient')`,
      [id, claimed_by, req.user.id]
    );
    await client.commit();
    emailAnswerer(client, result.insertId);
    res.status(201).json({
      message: "Request sent. We've asked the owner to approve it.",
      transfers: await listTransfers(client, req.user.id),
    });
  } catch (err) {
    await client.rollback().catch(() => {});
    console.error('Error requesting a pedal transfer:', err);
    res.status(500).json({ message: 'Failed to send the request' });
  } finally {
    client.release();
  }
});

// accept: the one who has to answer agrees (the pedal moves); decline: they
// refuse; cancel: the one who started it takes it back.
const TRANSFER_ACTIONS = {
  accept: { outcome: 'completed', who: answererId, done: 'Transfer complete' },
  decline: { outcome: 'declined', who: answererId, done: 'Transfer declined' },
  cancel: { outcome: 'cancelled', who: starterId, done: 'Transfer cancelled' },
};

/**
 * POST /api/greywire/transfers/:id/accept | decline | cancel
 * Answers with the user's membership and transfers after the change.
 */
router.post('/transfers/:id/:action', authenticate, async (req, res) => {
  const action = TRANSFER_ACTIONS[req.params.action];
  if (!action) return res.status(404).json({ message: 'Not found' });

  const client = await getClient();
  try {
    const result = await resolveTransfer(client, req.params.id, action.outcome, req.user.id,
      t => (action.who(t) === req.user.id ? null : 'Transfer not found'));
    if (!result.ok) return res.status(result.status).json({ message: result.message });
    const membership = await getMembership(client, req.user.id);
    membership.transfersWaiting = await countWaiting(client, req.user.id);
    res.json({ message: action.done, membership, transfers: await listTransfers(client, req.user.id) });
  } catch (err) {
    console.error('Error answering a pedal transfer:', err);
    res.status(500).json({ message: 'Failed to update the transfer' });
  } finally {
    client.release();
  }
});

module.exports = router;
