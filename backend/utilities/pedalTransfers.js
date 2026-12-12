/**
 * Greywire pedal transfers (data/migrations/098-greywire-pedal-transfers.sql).
 *
 * A transfer moves a claimed pedal from its owner (from_user_id) to someone
 * else (to_user_id). started_by says who asked, and so who has to answer:
 *   'owner'     - the owner offered it; the recipient accepts or declines
 *   'recipient' - the recipient asked for it by serial; the owner approves or declines
 * The one who started it can cancel it. Once the other side agrees, the pedal
 * moves at once. A recipient's request the owner hasn't answered after
 * ADMIN_AFTER_DAYS days goes to the admin queue (routes/admin-greywire.js).
 *
 * The requester of a 'recipient' transfer never learns who owns the pedal:
 * a serial shouldn't reveal its owner.
 */

const fs = require('fs');
const path = require('path');
const { sendMailToUser } = require('./aws-ses-email');
const { SITES } = require('./site');
const { joinDefaultRooms } = require('./greywire');

const ADMIN_AFTER_DAYS = 14;
// A user can have at most this many open requests for other people's pedals
const MAX_OPEN_REQUESTS = 5;

/** The user who has to answer a pending transfer. */
function answererId(t) {
  return t.started_by === 'owner' ? t.to_user_id : t.from_user_id;
}

/** The user who started a transfer (and may cancel it). */
function starterId(t) {
  return t.started_by === 'owner' ? t.from_user_id : t.to_user_id;
}

/** True when a recipient's request has waited long enough for an admin. */
function needsAdmin(t) {
  if (t.status !== 'pending' || t.started_by !== 'recipient') return false;
  return Date.now() - new Date(t.created_at).getTime() >= ADMIN_AFTER_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * Cancels every pending transfer for a pedal except exceptId. Called whenever
 * the pedal changes hands, since the old transfers no longer make sense.
 */
async function cancelOpenTransfers(client, pedalId, byUserId, exceptId = 0) {
  await client.query(
    `UPDATE greywire_pedal_transfers
     SET status = 'cancelled', resolved_by = $1, resolved_at = NOW()
     WHERE pedal_id = $2 AND status = 'pending' AND id <> $3`,
    [byUserId, pedalId, exceptId]
  );
}

/**
 * Finishes a pending transfer: accepts it (moving the pedal) or declines or
 * cancels it. Runs its own transaction. checkActor(transfer) decides whether
 * byUserId may do this; it returns an error message, or null to go ahead.
 * Returns { ok: true, transfer } or { ok: false, status, message }.
 */
async function resolveTransfer(client, transferId, outcome, byUserId, checkActor) {
  await client.beginTransaction();
  try {
    const found = await client.query(
      'SELECT * FROM greywire_pedal_transfers WHERE id = $1 FOR UPDATE',
      [transferId]
    );
    const t = found.rows[0];
    const denied = t ? checkActor(t) : 'Transfer not found';
    if (denied) {
      await client.rollback();
      return { ok: false, status: 404, message: denied };
    }
    if (t.status !== 'pending') {
      await client.rollback();
      return { ok: false, status: 409, message: `This transfer is already ${t.status}` };
    }

    if (outcome === 'completed') {
      const pedal = await client.query(
        'SELECT claimed_by FROM greywire_pedals WHERE id = $1 FOR UPDATE',
        [t.pedal_id]
      );
      const recipient = t.to_user_id
        ? await client.query('SELECT is_guest FROM users WHERE id = $1', [t.to_user_id])
        : { rowCount: 0 };
      const stale = pedal.rowCount === 0 || t.from_user_id === null
        || pedal.rows[0].claimed_by !== t.from_user_id
        || recipient.rowCount === 0 || recipient.rows[0].is_guest;
      if (stale) {
        // The pedal changed hands, or an account is gone: nothing to move
        await client.query(
          `UPDATE greywire_pedal_transfers SET status = 'cancelled', resolved_by = $1, resolved_at = NOW()
           WHERE id = $2`,
          [byUserId, t.id]
        );
        await client.commit();
        return { ok: false, status: 409, message: 'This pedal has changed hands since the transfer started, so it was cancelled' };
      }

      await client.query(
        'UPDATE greywire_pedals SET claimed_by = $1, claimed_at = NOW() WHERE id = $2',
        [t.to_user_id, t.pedal_id]
      );
      await client.query(
        `INSERT INTO greywire_pedal_events (pedal_id, event, from_user_id, to_user_id, by_user_id)
         VALUES ($1, 'transferred', $2, $3, $4)`,
        [t.pedal_id, t.from_user_id, t.to_user_id, byUserId]
      );
      await cancelOpenTransfers(client, t.pedal_id, byUserId, t.id);
    }

    await client.query(
      `UPDATE greywire_pedal_transfers SET status = $1, resolved_by = $2, resolved_at = NOW()
       WHERE id = $3`,
      [outcome, byUserId, t.id]
    );
    await client.commit();
    if (outcome === 'completed') await joinDefaultRooms(client, t.to_user_id);
    return { ok: true, transfer: { ...t, status: outcome } };
  } catch (err) {
    await client.rollback().catch(() => {});
    throw err;
  }
}

/**
 * Pending transfers that involve a user, as the API reports them:
 * { waitingForYou: [...], waitingForOthers: [...] }, oldest first.
 */
async function listTransfers(client, userId) {
  const result = await client.query(
    `SELECT t.id, t.started_by, t.from_user_id, t.to_user_id, t.created_at,
            p.id AS pedal_id, p.model, p.serial,
            fu.handle AS from_handle, tu.handle AS to_handle
     FROM greywire_pedal_transfers t
     JOIN greywire_pedals p ON p.id = t.pedal_id
     LEFT JOIN users fu ON fu.id = t.from_user_id
     LEFT JOIN users tu ON tu.id = t.to_user_id
     WHERE t.status = 'pending' AND (t.from_user_id = $1 OR t.to_user_id = $1)
     ORDER BY t.created_at, t.id`,
    [userId]
  );
  const waitingForYou = [];
  const waitingForOthers = [];
  for (const t of result.rows) {
    const youOwn = t.from_user_id === userId;
    // Hide the owner from someone who asked for their pedal by serial
    const otherHandle = youOwn ? t.to_handle : (t.started_by === 'recipient' ? null : t.from_handle);
    const item = {
      id: t.id,
      // offer: the owner offered it; request: someone asked for it
      kind: t.started_by === 'owner' ? 'offer' : 'request',
      youOwn,
      pedal: { id: t.pedal_id, model: t.model, serial: t.serial },
      otherHandle,
      createdAt: t.created_at,
    };
    (answererId(t) === userId ? waitingForYou : waitingForOthers).push(item);
  }
  return { waitingForYou, waitingForOthers };
}

/** How many pending transfers are waiting for this user's answer. */
async function countWaiting(client, userId) {
  const result = await client.query(
    `SELECT COUNT(*) AS n FROM greywire_pedal_transfers
     WHERE status = 'pending'
       AND ((started_by = 'owner' AND to_user_id = $1) OR (started_by = 'recipient' AND from_user_id = $1))`,
    [userId]
  );
  return Number(result.rows[0].n);
}

const escapeHtml = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// The Greywire email style (as in data/migrations/091-site-emails.sql).
// heading and lines are plain text; lines may use <strong> via strong().
function emailHtml({ heading, lines, url, buttonLabel, footnote }) {
  const paragraphs = lines.map(l =>
    `<p style="color: #33383e; font-size: 16px; line-height: 1.6; margin: 0 0 20px;">${l}</p>`).join('\n              ');
  return `<!DOCTYPE html>
<html>
<body style="margin: 0; padding: 0; background-color: #e8e6e1; font-family: Arial, Helvetica, sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #e8e6e1; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="background-color: #ffffff; border-radius: 8px; overflow: hidden;">
          <tr>
            <td style="background-color: #141619; padding: 32px 40px; border-bottom: 4px solid #d07a3e;">
              <p style="color: #d07a3e; margin: 0; font-size: 13px; letter-spacing: 2px; text-transform: uppercase;">Greywire Studio</p>
              <h1 style="color: #e8e6e1; margin: 8px 0 0; font-size: 26px; font-weight: 600;">${escapeHtml(heading)}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding: 36px 40px;">
              ${paragraphs}
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td align="center" style="padding: 4px 0 28px;">
                    <a href="${url}" style="display: inline-block; background-color: #d07a3e; color: #141619; text-decoration: none; padding: 14px 36px; border-radius: 6px; font-size: 16px; font-weight: 700;">${escapeHtml(buttonLabel)}</a>
                  </td>
                </tr>
              </table>
              <p style="color: #6b7077; font-size: 13px; line-height: 1.5; margin: 0;">
                ${escapeHtml(footnote)}<br>
                Or copy and paste: <a href="${url}" style="color: #b0612a; word-break: break-all;">${url}</a>
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color: #f4f3f0; padding: 20px 40px; text-align: center; border-top: 1px solid #e0ded8;">
              <p style="color: #9ba0a6; font-size: 12px; margin: 0;">Greywire Studio &mdash; <a href="https://greywirestudio.com" style="color: #9ba0a6;">greywirestudio.com</a></p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

const strong = (s) => `<strong>${escapeHtml(s)}</strong>`;

/**
 * Emails whoever has to answer a new transfer. Never throws: a failed email
 * leaves the transfer in place (it also shows in the apps and on the web).
 */
async function emailAnswerer(client, transferId) {
  try {
    const result = await client.query(
      `SELECT t.started_by, p.model, p.serial,
              fu.handle AS from_handle, tu.handle AS to_handle,
              a.email, a.alternate_email, a.alternate_email_verified, a.send_notices_to_alternate_email
       FROM greywire_pedal_transfers t
       JOIN greywire_pedals p ON p.id = t.pedal_id
       LEFT JOIN users fu ON fu.id = t.from_user_id
       LEFT JOIN users tu ON tu.id = t.to_user_id
       JOIN users a ON a.id = IF(t.started_by = 'owner', t.to_user_id, t.from_user_id)
       WHERE t.id = $1`,
      [transferId]
    );
    const t = result.rows[0];
    if (!t || !t.email) return;
    const url = `${SITES.greywire.url}/claim`;
    const pedal = `${t.model} (serial ${t.serial})`;
    let subject, html;
    if (t.started_by === 'owner') {
      subject = `@${t.from_handle} wants to transfer a ${t.model} to you`;
      html = emailHtml({
        heading: 'A pedal for you',
        lines: [
          `@${escapeHtml(t.from_handle)} wants to transfer their ${strong(pedal)} to your Greywire account.`,
          'Accept it to register the pedal to you. It comes with a free Greywire membership.',
        ],
        url, buttonLabel: 'View Transfer',
        footnote: 'Sign in to the Greywire community or the Greywire Studio app to accept or decline.',
      });
    } else {
      subject = `Someone asked for your ${t.model}`;
      html = emailHtml({
        heading: 'A transfer request',
        lines: [
          `@${escapeHtml(t.to_handle)} has asked for your ${strong(pedal)} to be moved to their Greywire account. They entered its serial number, so they may have the pedal.`,
          'If you sold it or gave it away, approve the request. If you still have it, decline.',
          `If you don't answer within ${ADMIN_AFTER_DAYS} days, Greywire Studio will review the request.`,
        ],
        url, buttonLabel: 'View Request',
        footnote: 'Sign in to the Greywire community or the Greywire Studio app to approve or decline.',
      });
    }
    if (process.env.NODE_ENV === 'test') {
      // As the auth emails do in tests: write it out instead of sending
      const dir = path.join(__dirname, '..', 'test-emails');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `pedal-transfer-${transferId}.json`),
        JSON.stringify({ to: t.email, subject, html, timestamp: new Date().toISOString() }, null, 2));
      return;
    }
    await sendMailToUser(t, SITES.greywire.emailFrom, subject, html);
  } catch (err) {
    console.error('Failed to email about a pedal transfer:', err);
  }
}

module.exports = {
  ADMIN_AFTER_DAYS, MAX_OPEN_REQUESTS,
  answererId, starterId, needsAdmin,
  cancelOpenTransfers, resolveTransfer, listTransfers, countWaiting, emailAnswerer,
};
