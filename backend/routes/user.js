const express = require('express');
const router = express.Router();

const { v4: uuidv4 } = require('uuid');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const { sendMail } = require('../utilities/sendgrid-email');
const { sendMail: sendMailSES } = require('../utilities/aws-ses-email');

const { getClient } = require('../utilities/db');
const { extractToken } = require('../utilities/auth');
const { checkPermission, hasPermission } = require('../middleware/checkPermission');
const { findIdentifierCollision } = require('../utilities/userIdentifiers');
const { getOnlineUserIds } = require('../utilities/socket');
const { notBlockedSql } = require('../utilities/blocks');
const { getSystemEmail } = require('../utilities/systemEmail');

require('dotenv').config();
const SECRET_KEY = process.env.SECRET_KEY;

const authenticate = async (req, res, next) => {
  const token = extractToken(req);
  if (!token) return res.status(401).json({ message: 'Not authenticated' });
  try {
    const payload = jwt.verify(token, SECRET_KEY);
    const client = await getClient();
    const result = await client.query('SELECT id, handle FROM users WHERE handle = $1', [payload.username]);
    client.release();
    if (result.rowCount === 0) return res.status(401).json({ message: 'User not found' });
    req.user = result.rows[0];
    next();
  } catch {
    return res.status(401).json({ message: 'Invalid token' });
  }
};

/**
 * GET /api/user/online-ids
 * Full snapshot of who's currently online, for seeding the frontend's
 * presence store on load. Live changes after that arrive over the
 * 'presence_update' socket event (see utilities/socket.js).
 */
router.get('/online-ids', authenticate, (req, res) => {
  res.json({ onlineUserIds: getOnlineUserIds() });
});

// Every account. Needs a signed-in user. Admins (admin_access) get the full
// rows for the admin pages; everyone else gets only the public fields that
// the pickers use (invites, DM search, band invites, the mobile apps), never
// emails or subscriptions.
router.get('/all', authenticate, async (req, res) => {
  const client = await getClient();
  try {
    if (!(await hasPermission(client, 'admin_access', req.user.id))) {
      const users = await client.query(
        `SELECT u.id, u.handle, u.first_name, u.last_name, u.photo_path, u.is_guest
         FROM users u
         ORDER BY u.id`
      );
      return res.status(200).json({ message: 'Users retrieved', users: users.rows });
    }

    const users = await client.query(
      `SELECT
         u.id, u.handle, u.first_name, u.last_name, u.email, u.is_internal, u.is_guest,
         u.alternate_email, u.alternate_email_verified, u.send_notices_to_alternate_email,
         us.platform  AS sub_platform,
         us.status    AS sub_status,
         us.expires_at AS sub_expires_at
       FROM users u
       LEFT JOIN user_subscriptions us ON us.user_id = u.id
       ORDER BY u.id`
    );
    res.status(200).json({ message: 'Users retrieved', users: users.rows });
  } catch (err) {
    console.error('Error fetching users:', err);
    res.status(500).json({ message: 'Failed to retrieve users' });
  } finally {
    client.release();
  }
});


// ── Alternate email ──────────────────────────────────────────────────────────
// A second address a user (or an admin, on their behalf -- see PUT /:id) can add so
// eligible notices also get delivered there. Self-service entry requires the address
// to be confirmed via emailed link before it's used; see data/migrations/048-alternate-email.sql.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * GET /api/user/alternate-email
 * Returns the current user's alternate email state.
 */
router.get('/alternate-email', authenticate, async (req, res) => {
  const client = await getClient();
  try {
    const result = await client.query(
      `SELECT alternate_email, alternate_email_verified, send_notices_to_alternate_email
       FROM users WHERE id = $1`,
      [req.user.id]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error fetching alternate email:', err);
    res.status(500).json({ message: 'Failed to fetch alternate email' });
  } finally {
    client.release();
  }
});

/**
 * PUT /api/user/alternate-email
 * Sets (or clears, if alternate_email is empty) the current user's alternate email.
 * A newly set address always starts unverified and gets a confirmation email --
 * changing an existing one re-verifies from scratch.
 */
router.put('/alternate-email', authenticate, async (req, res) => {
  const alternateEmail = (req.body?.alternate_email || '').trim();
  const client = await getClient();
  try {
    if (!alternateEmail) {
      await client.query(
        `UPDATE users SET alternate_email = NULL, alternate_email_verified = FALSE,
           alternate_email_verification_token = NULL, alternate_email_verification_expires_at = NULL,
           send_notices_to_alternate_email = FALSE
         WHERE id = $1`,
        [req.user.id]
      );
      return res.json({ message: 'Alternate email removed' });
    }

    if (!EMAIL_RE.test(alternateEmail)) {
      return res.status(400).json({ message: 'Invalid email address' });
    }

    const collision = await findIdentifierCollision(client, { alternateEmail }, req.user.id);
    if (collision) {
      return res.status(409).json({ message: 'That email is already associated with another account' });
    }

    const token = uuidv4();
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 1);

    await client.query(
      `UPDATE users SET alternate_email = $1, alternate_email_verified = FALSE,
         alternate_email_verification_token = $2, alternate_email_verification_expires_at = $3,
         send_notices_to_alternate_email = FALSE
       WHERE id = $4`,
      [alternateEmail, token, expiresAt, req.user.id]
    );

    await sendAlternateEmailVerification(client, alternateEmail, token, req.site);

    res.json({ message: 'Verification email sent' });
  } catch (err) {
    console.error('Error setting alternate email:', err);
    res.status(500).json({ message: 'Failed to set alternate email' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/user/alternate-email/resend
 * Regenerates the token/expiry and resends the confirmation email.
 */
router.post('/alternate-email/resend', authenticate, async (req, res) => {
  const client = await getClient();
  try {
    const existing = await client.query(
      'SELECT alternate_email, alternate_email_verified FROM users WHERE id = $1',
      [req.user.id]
    );
    const row = existing.rows[0];
    if (!row || !row.alternate_email) {
      return res.status(400).json({ message: 'No alternate email is set' });
    }
    if (row.alternate_email_verified) {
      return res.status(400).json({ message: 'Alternate email is already verified' });
    }

    const token = uuidv4();
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 1);

    await client.query(
      `UPDATE users SET alternate_email_verification_token = $1, alternate_email_verification_expires_at = $2
       WHERE id = $3`,
      [token, expiresAt, req.user.id]
    );

    await sendAlternateEmailVerification(client, row.alternate_email, token, req.site);

    res.json({ message: 'Verification email resent' });
  } catch (err) {
    console.error('Error resending alternate email verification:', err);
    res.status(500).json({ message: 'Failed to resend verification email' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/user/alternate-email/confirm
 * Not behind `authenticate` -- the token itself is the credential, since the user may
 * click the link on a different device/session than the one that set it (mirrors
 * POST /api/auth/verify for the primary email).
 */
router.post('/alternate-email/confirm', async (req, res) => {
  const client = await getClient();
  try {
    const now = new Date();
    const result = await client.query(
      `SELECT id FROM users
       WHERE alternate_email_verification_token = $1 AND alternate_email_verification_expires_at > $2`,
      [req.body?.token, now]
    );
    if (result.rowCount === 0) {
      return res.status(400).json({ message: 'This confirmation link is invalid or has expired' });
    }

    await client.query('UPDATE users SET alternate_email_verified = TRUE WHERE id = $1', [result.rows[0].id]);
    res.json({ message: 'Alternate email confirmed' });
  } catch (err) {
    console.error('Error confirming alternate email:', err);
    res.status(500).json({ message: 'Failed to confirm alternate email' });
  } finally {
    client.release();
  }
});

/**
 * PUT /api/user/alternate-email/notify
 * Toggles whether eligible notices are also sent to the (already-verified) alternate
 * email. Rejects turning it on before verification -- the toggle is otherwise inert.
 */
router.put('/alternate-email/notify', authenticate, async (req, res) => {
  const enabled = !!req.body?.enabled;
  const client = await getClient();
  try {
    if (enabled) {
      const existing = await client.query(
        'SELECT alternate_email_verified FROM users WHERE id = $1',
        [req.user.id]
      );
      if (!existing.rows[0]?.alternate_email_verified) {
        return res.status(400).json({ message: 'Confirm your alternate email before turning this on' });
      }
    }
    await client.query('UPDATE users SET send_notices_to_alternate_email = $1 WHERE id = $2', [enabled, req.user.id]);
    res.json({ message: 'Saved' });
  } catch (err) {
    console.error('Error saving alternate email notify setting:', err);
    res.status(500).json({ message: 'Failed to save setting' });
  } finally {
    client.release();
  }
});

// Shared by the initial-set and resend routes above. Uses the template for the
// site the request came from.
async function sendAlternateEmailVerification(client, toAddress, token, site) {
  const emailTemplate = await getSystemEmail(client, 'alternate_email_verification', site);
  if (!emailTemplate) return;

  const { from_address, subject, html_content } = emailTemplate;
  const processedContent = html_content.replace(/\{\{alternate_verification_token\}\}/g, token);

  if (process.env.NODE_ENV === 'test') {
    const testEmailDir = path.join(__dirname, '..', 'test-emails');
    if (!fs.existsSync(testEmailDir)) fs.mkdirSync(testEmailDir, { recursive: true });
    fs.writeFileSync(
      path.join(testEmailDir, `${toAddress}.json`),
      JSON.stringify({ to: toAddress, from: from_address, subject, html: processedContent, token, timestamp: new Date().toISOString() }, null, 2)
    );
  } else {
    await sendMailSES(toAddress, from_address, subject, processedContent);
  }
}


router.post('/invite', async (req, res) => {
  console.log('Request');
  //console.log(req);
  
  const { handle, email, first_name, last_name } = req.body;

  if (!handle || !email || !first_name || !last_name) {
    return res.status(400).json({ 
      message: 'Missing required fields.' 
    });
  }
  console.log(`Creating user ${handle} with email ${email}. ${first_name}, ${last_name}`);
  const client = await getClient();

  const existingUser = await client.query(
    'SELECT id FROM "users" WHERE handle = $1 OR email = $2;',
    [handle, email]
  );

  if (existingUser.rowCount > 0) {
    client.release();
    return res.status(409).json({
      message: 'User already exists with the provided handle or email.'
    });
  }

  const randomPassword = crypto.randomBytes(12).toString('base64'); // Temporary random password
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.createHash('sha256').update(randomPassword + salt).digest('hex');

  const verificationToken = uuidv4();
  const expiresAt = new Date();
  expiresAt.setHours(expiresAt.getHours() + 1);

  await client.query(
    `INSERT INTO "users" 
      (handle, first_name, last_name, email, verification_token, verification_expires_at, hash, salt)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
    [handle, first_name, last_name, email, verificationToken, expiresAt, hash, salt]
  );

  // Send invitation email
  await sendMail(
    email,
    'admin@prosaurus.com',
    'You’ve been invited to join prosaurus.com',
    `
    <h3>Welcome to Prosaurus!</h3>
    <p>You’ve been invited to join our platform. To activate your account and choose a password, please click the link below:</p>
    <p><a href="https://prosaurus.com/verify?token=${verificationToken}">Complete Your Registration</a></p>
    <p>This link will expire in 1 hour.</p>
    `
  );

  client.release();

  res.status(201).json({ message: 'Invitation sent to user.' });
});

// The admin routes below take a numeric user id. Routes with fixed paths
// registered after them (PUT /notification-settings, PUT /audio-defaults)
// would otherwise be caught by '/:id' and refused for non-admins, so any
// other value skips to the later routes.
const numericId = (req, res, next) => (/^\d+$/.test(req.params.id) ? next() : next('route'));

router.put('/:id', numericId, authenticate, checkPermission('admin_access'), async (req, res) => {
  const { id } = req.params;
  const { user, permissions, groups } = req.body;

  // make sure the basic fields are available
  if (!user.handle || !user.first_name || !user.last_name || !user.email) {
    return res.status(400).json({ message: 'All fields are required.' });
  }

  const client = await getClient();
  try {
    // Admin-set alternate emails skip the confirmation-link flow self-service entry
    // requires -- an admin setting it is already an informed, trusted action (see
    // data/migrations/048-alternate-email.sql).
    const alternateEmail = (user.alternate_email || '').trim() || null;

    // Check for duplicate handle/email/alternate_email against every OTHER user's
    // handle/email/alternate_email (excluding current user) -- keeps every login
    // identifier unique across accounts now that login matches on alternate_email too.
    const collision = await findIdentifierCollision(
      client, { handle: user.handle, email: user.email, alternateEmail }, id
    );
    if (collision) {
      return res.status(409).json({
        message: 'Another user with this handle or email already exists.',
      });
    }

    // Begin the transactional part of the process
    await client.beginTransaction();

    const searchResult = await client.query(
      `UPDATE users SET
        handle = $1,
        first_name = $2,
        last_name = $3,
        email = $4,
        is_internal = $5,
        real_user_number = CASE WHEN $5 = true THEN NULL ELSE real_user_number END,
        alternate_email = $6,
        alternate_email_verified = $7,
        send_notices_to_alternate_email = $8
      WHERE id = $9`,
      [user.handle, user.first_name, user.last_name, user.email, user.is_internal ?? false,
       alternateEmail, !!alternateEmail, !!alternateEmail && !!user.send_notices_to_alternate_email, id]
    );

    // make sure there is even a user to update
    if (searchResult.rowCount === 0) {
      return res.status(404).json({ message: 'User not found.' });
    }

    // Clear current permissions
    await client.query(
      `DELETE FROM user_permissions WHERE user_id = $1`,
      [id]
    );

    // Insert new ones
    const filteredPermissions = permissions.filter(p => p.has_permission);
    if (filteredPermissions.length > 0) {
      // this is some complicated bullshit to prevent sql injection, trust the robot bro, it works...
      const values = filteredPermissions
        .map((_, i) => `($1, $${i + 2})`)
        .join(',');

      const params = [id, ...filteredPermissions.map(p => p.permission_id)];

      await client.query(
        `INSERT INTO user_permissions (user_id, permission_id) VALUES ${values}`,
        params
      );
    }

    // Clear current groups
    await client.query(
      `DELETE FROM user_groups WHERE user_id = $1`,
      [id]
    );

    // Insert new ones
    const filteredGroups = groups.filter(p => p.has_group);
    if (filteredGroups.length > 0) {
      // more bs, one day you should examine this to actually understand it...
      const values = filteredGroups
        .map((_, i) => `($1, $${i + 2})`)
        .join(',');

      const params = [id, ...filteredGroups.map(p => p.group_id)];

      await client.query(
        `INSERT INTO user_groups (user_id, group_id) VALUES ${values}`,
        params
      );
    }

    await client.commit();

    // Return updated user (optionally with fresh data if needed)
    const result = await client.query('SELECT * FROM users WHERE id = $1', [id]);
    res.status(200).json(result.rows[0]);
  } catch (err) {
    await client.rollback();
    console.error('Error updating user', err);
    res.status(500).json({ message: 'Failed to update user' });
  } finally {
    client.release();
  }
});

router.delete('/:id', numericId, authenticate, checkPermission('admin_access'), async (req, res) => {
  const { id } = req.params;
  const client = await getClient();

  try {
    const result = await client.query(
      'DELETE FROM users WHERE id = ?',
      [id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'User not found.' });
    }

    res.status(200).json({ message: 'User deleted successfully.' });
  } catch (err) {
    console.error('Error deleting user:', err);
    res.status(500).json({ message: 'Failed to delete user.' });
  } finally {
    client.release();
  }
});

router.get('/permissionMatrix/:id', authenticate, checkPermission('admin_access'), async (req, res) => {
  const { id } = req.params;
  const client = await getClient();

  try {
    console.log('Fetching all user related permission data');
    const permissionsResult = await client.query(
      `SELECT 
        p.id, p.name, p.description, p.is_active,
        CASE 
          WHEN up.user_id IS NOT NULL THEN true
          ELSE false 
        END AS has_permission
      FROM permissions p
      LEFT JOIN user_permissions up
        ON p.id = up.permission_id
        AND up.user_id = $1
      WHERE up.user_id = $1
        OR up.user_id IS NULL;`,
      [id]
    );

    console.log('Fetching all group data');
    const groupsResult = await client.query(
      `SELECT 
        g.id, g.name, g.description, g.is_active,
        CASE
          WHEN ug.user_id IS NOT NULL THEN true
          ELSE false
        END AS has_group
      FROM groups g
      LEFT JOIN user_groups ug
        ON g.id = ug.group_id
        AND ug.user_id = $1
      WHERE ug.user_id = $1
        OR ug.user_id IS NULL
      ORDER BY g.id;`,
      [id]
    );

    const groups = groupsResult.rows;

    console.log('Fetching group_permissions for each group');

    for (const group of groups) {
      const groupPermissionsResult = await client.query(
        'SELECT permission_id FROM group_permissions WHERE group_id = $1',
        [group.id]
      );

      group.group_permissions = groupPermissionsResult.rows.map(row => row.permission_id);
    }

    res.status(200).json({
      message: 'Permission matrix retrieved',
      permissions: permissionsResult.rows,
      groups: groups
    });

  } catch (err) {
    console.error('Error fetching permission matrix', err);
    res.status(500).json({ message: 'Failed to retrieve permission matrix' });
  } finally {
    client.release();
  }
});



router.put('/:id/password', numericId, authenticate, checkPermission('admin_access'), async (req, res) => {
  const { id } = req.params;
  const { password } = req.body;

  if (!password || password.length < 8) {
    return res.status(400).json({ message: 'Password must be at least 8 characters.' });
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.createHash('sha256').update(password + salt).digest('hex');

  const client = await getClient();
  try {
    const result = await client.query(
      'UPDATE users SET hash = $1, salt = $2 WHERE id = $3',
      [hash, salt, id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ message: 'User not found.' });
    }

    res.status(200).json({ message: 'Password updated successfully.' });
  } catch (err) {
    console.error('Error updating password:', err);
    res.status(500).json({ message: 'Failed to update password.' });
  } finally {
    client.release();
  }
});

// ── Notification settings ────────────────────────────────────────────────────

/**
 * GET /api/user/notification-settings
 * Returns the current user's notification preferences.
 * Missing row = all defaults ON.
 */
router.get('/notification-settings', authenticate, async (req, res) => {
  const client = await getClient();
  try {
    const result = await client.query(
      `SELECT notifications_enabled, notify_chat_messages,
              notify_friend_requests, notify_blog_comments
       FROM user_settings WHERE user_id = $1`,
      [req.user.id]
    );
    if (result.rowCount === 0) {
      return res.json({
        notifications_enabled: true,
        notify_chat_messages: true,
        notify_friend_requests: true,
        notify_blog_comments: true
      });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error fetching notification settings:', err);
    res.status(500).json({ message: 'Failed to fetch settings' });
  } finally {
    client.release();
  }
});

/**
 * PUT /api/user/notification-settings
 * Upserts the current user's notification preferences.
 */
router.put('/notification-settings', authenticate, async (req, res) => {
  const { notifications_enabled, notify_chat_messages, notify_friend_requests, notify_blog_comments } = req.body;
  const client = await getClient();
  try {
    await client.query(
      `INSERT INTO user_settings
         (user_id, notifications_enabled, notify_chat_messages, notify_friend_requests, notify_blog_comments)
       VALUES ($1, $2, $3, $4, $5)
       ON DUPLICATE KEY UPDATE
         notifications_enabled  = VALUES(notifications_enabled),
         notify_chat_messages   = VALUES(notify_chat_messages),
         notify_friend_requests = VALUES(notify_friend_requests),
         notify_blog_comments   = VALUES(notify_blog_comments)`,
      [req.user.id,
       notifications_enabled ?? true,
       notify_chat_messages ?? true,
       notify_friend_requests ?? true,
       notify_blog_comments ?? true]
    );
    res.json({ message: 'Settings saved' });
  } catch (err) {
    console.error('Error saving notification settings:', err);
    res.status(500).json({ message: 'Failed to save settings' });
  } finally {
    client.release();
  }
});

/**
 * GET /api/user/badge-counts
 * Returns all badge counts for the current user:
 *   chatUnread: { [roomId]: count }  — rooms where unread > 0
 *   friendRequestsUnread: N          — pending requests not yet seen
 *   blogCommentsUnread: N            — author's posts with new comments
 */
router.get('/badge-counts', authenticate, async (req, res) => {
  const client = await getClient();
  try {
    // Respect master toggle and per-type setting (absence of row = defaults ON)
    const settingsResult = await client.query(
      `SELECT notifications_enabled, notify_chat_messages,
              notify_friend_requests, notify_blog_comments
       FROM user_settings WHERE user_id = $1`,
      [req.user.id]
    );
    const s = settingsResult.rows[0] || {
      notifications_enabled: true,
      notify_chat_messages: true,
      notify_friend_requests: true,
      notify_blog_comments: true
    };

    const chatUnread = {};
    let friendRequestsUnread = 0;
    let blogCommentsUnread = 0;
    let blogUnreadByPost = {};

    if (s.notifications_enabled) {
      // Chat: unread per room (messages after last_read_at, excluding own messages)
      if (s.notify_chat_messages) {
        const chatResult = await client.query(
          `SELECT ur.room_id,
                  COUNT(m.id) AS unread_count
           FROM users_rooms ur
           JOIN chat_messages m ON m.room_id = ur.room_id
           JOIN chat_rooms cr ON cr.id = ur.room_id
           WHERE ur.user_id = $1
             AND ur.accepted = TRUE
             AND ur.notifications_muted = FALSE
             AND m.user_id != $2
             AND (ur.last_read_at IS NULL OR m.created_at > ur.last_read_at)
             AND ${notBlockedSql('m', 'cr', '$1')}
           GROUP BY ur.room_id`,
          [req.user.id, req.user.id]
        );
        for (const row of chatResult.rows) {
          chatUnread[row.room_id] = parseInt(row.unread_count, 10);
        }
      }

      // Friend requests: pending rows not yet seen by recipient
      if (s.notify_friend_requests) {
        const frResult = await client.query(
          `SELECT COUNT(*) AS cnt FROM friends
           WHERE friend_id = $1 AND status = 'pending' AND seen_by_recipient = FALSE`,
          [req.user.id]
        );
        friendRequestsUnread = parseInt(frResult.rows[0].cnt, 10);
      }

      // Blog: per-post unread comment counts for posts owned by user
      if (s.notify_blog_comments) {
        const blogResult = await client.query(
          `SELECT c.blog_post_id, COUNT(*) AS unread_count
           FROM blog_comments c
           JOIN blog_posts bp ON c.blog_post_id = bp.id
           LEFT JOIN user_post_last_read ulr
             ON ulr.user_id = $1 AND ulr.post_id = c.blog_post_id
           WHERE bp.user_id = $2
             AND c.user_id != $3
             AND c.is_deleted = FALSE
             AND (ulr.last_read_at IS NULL OR c.created_at > ulr.last_read_at)
           GROUP BY c.blog_post_id`,
          [req.user.id, req.user.id, req.user.id]
        );
        for (const row of blogResult.rows) {
          blogUnreadByPost[row.blog_post_id] = parseInt(row.unread_count, 10);
        }
        blogCommentsUnread = blogResult.rows.length;  // distinct post count
      }
    }

    res.json({ chatUnread, friendRequestsUnread, blogCommentsUnread, blogUnreadByPost });
  } catch (err) {
    console.error('Error fetching badge counts:', err);
    res.status(500).json({ message: 'Failed to fetch badge counts' });
  } finally {
    client.release();
  }
});

// ── Audio defaults ───────────────────────────────────────────────────────────

/**
 * GET /api/user/audio-defaults
 * Returns the current user's saved audio defaults.
 * Missing row = all app defaults.
 */
router.get('/audio-defaults', authenticate, async (req, res) => {
  const client = await getClient();
  try {
    const result = await client.query(
      `SELECT echo_cancellation, noise_suppression, auto_gain_control, playback_volume,
              wav_playback_boost, recording_normalization, bitrate,
              mashup_backing_volume, mashup_new_volume, soft_limiter
       FROM audio_defaults WHERE user_id = $1`,
      [req.user.id]
    );
    if (result.rowCount === 0) {
      return res.json({
        echo_cancellation: false,
        noise_suppression: false,
        auto_gain_control: false,
        playback_volume: 0.75,
        wav_playback_boost: 3.33,
        recording_normalization: 0.9,
        bitrate: 256000,
        mashup_backing_volume: 1.0,
        mashup_new_volume: 1.0,
        soft_limiter: false
      });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error fetching audio defaults:', err);
    res.status(500).json({ message: 'Failed to fetch audio defaults' });
  } finally {
    client.release();
  }
});

/**
 * PUT /api/user/audio-defaults
 * Upserts the current user's audio defaults.
 */
router.put('/audio-defaults', authenticate, async (req, res) => {
  const { echo_cancellation, noise_suppression, auto_gain_control, playback_volume,
          wav_playback_boost, recording_normalization, bitrate,
          mashup_backing_volume, mashup_new_volume, soft_limiter } = req.body;
  const client = await getClient();
  try {
    await client.query(
      `INSERT INTO audio_defaults
         (user_id, echo_cancellation, noise_suppression, auto_gain_control, playback_volume,
          wav_playback_boost, recording_normalization, bitrate,
          mashup_backing_volume, mashup_new_volume, soft_limiter)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON DUPLICATE KEY UPDATE
         echo_cancellation      = VALUES(echo_cancellation),
         noise_suppression      = VALUES(noise_suppression),
         auto_gain_control      = VALUES(auto_gain_control),
         playback_volume        = VALUES(playback_volume),
         wav_playback_boost     = VALUES(wav_playback_boost),
         recording_normalization= VALUES(recording_normalization),
         bitrate                = VALUES(bitrate),
         mashup_backing_volume  = VALUES(mashup_backing_volume),
         mashup_new_volume      = VALUES(mashup_new_volume),
         soft_limiter           = VALUES(soft_limiter)`,
      [req.user.id,
       echo_cancellation ?? false,
       noise_suppression ?? false,
       auto_gain_control ?? false,
       playback_volume ?? 0.75,
       wav_playback_boost ?? 3.33,
       recording_normalization ?? 0.9,
       bitrate ?? 256000,
       mashup_backing_volume ?? 1.0,
       mashup_new_volume ?? 1.0,
       soft_limiter ?? false]
    );
    res.json({ message: 'Audio defaults saved' });
  } catch (err) {
    console.error('Error saving audio defaults:', err);
    res.status(500).json({ message: 'Failed to save audio defaults' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/user/devices
 * Registers or refreshes a device for the current user.
 * device_token is generated client-side and stored in localStorage (web) or SharedPreferences (Android).
 * system_name is regenerated from UA/build info on every call — always stays current.
 * Returns the full device record including any existing user_name.
 */
router.post('/devices', authenticate, async (req, res) => {
  const { deviceToken, systemName, platform, isEmulator, deviceInfo } = req.body;
  if (!deviceToken || !systemName) {
    return res.status(400).json({ message: 'deviceToken and systemName are required' });
  }
  const client = await getClient();
  try {
    await client.query(
      `INSERT INTO user_devices (user_id, device_token, system_name, platform, is_emulator, device_info)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON DUPLICATE KEY UPDATE
         system_name  = VALUES(system_name),
         platform     = VALUES(platform),
         is_emulator  = VALUES(is_emulator),
         device_info  = VALUES(device_info),
         last_seen_at = CURRENT_TIMESTAMP`,
      [req.user.id, deviceToken, systemName, platform || 'web',
       isEmulator ? 1 : 0,
       deviceInfo ? JSON.stringify(deviceInfo) : null]
    );
    const result = await client.query(
      `SELECT device_token, system_name, user_name, platform, is_emulator
       FROM user_devices WHERE user_id = $1 AND device_token = $2`,
      [req.user.id, deviceToken]
    );
    res.json({ device: result.rows[0] });
  } catch (err) {
    console.error('Error registering device:', err);
    res.status(500).json({ message: 'Failed to register device' });
  } finally {
    client.release();
  }
});

/**
 * PUT /api/user/devices/:token/name
 * Sets or clears the user-friendly name for a device.
 * Pass userName as empty string or null to revert to system_name display.
 */
router.put('/devices/:token/name', authenticate, async (req, res) => {
  const { token } = req.params;
  const { userName } = req.body;
  const client = await getClient();
  try {
    const result = await client.query(
      `UPDATE user_devices SET user_name = $1 WHERE user_id = $2 AND device_token = $3`,
      [userName || null, req.user.id, token]
    );
    if (result.rowCount === 0) return res.status(404).json({ message: 'Device not found' });
    res.json({ message: 'Device name updated' });
  } catch (err) {
    console.error('Error updating device name:', err);
    res.status(500).json({ message: 'Failed to update device name' });
  } finally {
    client.release();
  }
});

module.exports = router;
