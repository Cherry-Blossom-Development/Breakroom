const path = require('path');
const { getClient } = require('./db');

let adminApp = null;

function getAdminApp() {
  if (adminApp) return adminApp;

  const admin = require('firebase-admin');

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;

  let credential;
  if (serviceAccountJson) {
    credential = admin.credential.cert(JSON.parse(serviceAccountJson));
  } else if (serviceAccountPath) {
    const resolved = path.resolve(serviceAccountPath);
    credential = admin.credential.cert(require(resolved));
  } else {
    throw new Error('Firebase service account not configured (set FIREBASE_SERVICE_ACCOUNT_JSON or FIREBASE_SERVICE_ACCOUNT_PATH)');
  }

  adminApp = admin.initializeApp({ credential });
  return adminApp;
}

// Settings in user_settings that may gate a push, on top of the master
// notifications_enabled switch. No row means everything is on.
const SETTINGS = ['notify_chat_messages', 'notify_friend_requests', 'notify_blog_comments'];

// Fallback title per app, for payload types without a title of their own.
const APP_TITLES = {
  prosaurus: 'Breakroom',
  greywire: 'Greywire Studio',
};

/**
 * sendToUsers options for a chat message in a room (a chat_rooms row with
 * type and site): a room's messages go to its site's app, a DM's to both, and
 * only to users with chat notifications on.
 */
function chatPushOptions(room) {
  return {
    site: room && room.type !== 'dm' ? room.site : undefined,
    setting: 'notify_chat_messages',
  };
}

/**
 * Send an FCM data message to all registered devices for a single user.
 * @param {number} userId
 * @param {Object} payload  key/value pairs (all values will be coerced to strings)
 * @param {Object} [options]  see sendToUsers
 */
async function sendToUser(userId, payload, options) {
  return sendToUsers([userId], payload, options);
}

/**
 * Send an FCM data message to the registered devices of a list of users.
 * Users who turned notifications off (notifications_enabled) get nothing.
 * @param {number[]} userIds
 * @param {Object} payload
 * @param {Object} [options]
 * @param {string} [options.site]  'prosaurus' or 'greywire': send only to that
 *   app's devices. Leave it out for something both sites share (DMs, friend
 *   requests), which goes to every app the user has.
 * @param {string} [options.setting]  a user_settings column (see SETTINGS)
 *   that must also be on.
 */
async function sendToUsers(userIds, payload, { site, setting } = {}) {
  if (!userIds || userIds.length === 0) return;
  if (setting && !SETTINGS.includes(setting)) {
    throw new Error(`Unknown notification setting: ${setting}`);
  }

  const client = await getClient();
  let rows;
  try {
    const params = [...userIds];
    const placeholders = userIds.map((_, i) => `$${i + 1}`).join(', ');
    let siteClause = '';
    if (site) {
      params.push(site);
      siteClause = `AND t.app = $${params.length}`;
    }
    const settingClause = setting ? `AND COALESCE(s.${setting}, TRUE)` : '';
    const result = await client.query(
      `SELECT t.fcm_token, t.app
       FROM user_fcm_tokens t
       LEFT JOIN user_settings s ON s.user_id = t.user_id
       WHERE t.user_id IN (${placeholders})
         AND COALESCE(s.notifications_enabled, TRUE)
         ${settingClause}
         ${siteClause}`,
      params
    );
    rows = result.rows;
  } finally {
    client.release();
  }

  // One send per app, so each gets its own title
  const byApp = {};
  for (const { fcm_token, app } of rows) {
    (byApp[app] = byApp[app] || []).push(fcm_token);
  }
  for (const [app, tokens] of Object.entries(byApp)) {
    await sendToTokens(tokens, payload, app);
  }
}

/**
 * Send an FCM data message to a list of raw tokens.
 * Stale tokens (registration-token-not-registered) are pruned automatically.
 * @param {string[]} tokens
 * @param {Object} payload
 * @param {string} [app]  the app the tokens belong to, for the fallback title
 */
async function sendToTokens(tokens, payload, app = 'prosaurus') {
  if (!tokens || tokens.length === 0) return;

  try {
    getAdminApp();
  } catch (err) {
    console.error('[FCM] Firebase not configured, skipping notification:', err.message);
    return;
  }

  // FCM data payloads only accept string values
  const data = {};
  for (const [k, v] of Object.entries(payload)) {
    data[k] = String(v);
  }

  try {
    const messaging = require('firebase-admin').messaging();

    // Build notification title and body based on payload type
    let title = APP_TITLES[app] || APP_TITLES.prosaurus;
    let body = 'You have a new notification';

    if (data.type === 'chat_message') {
      // A DM's room name is internal (dm_<id>_<id>), so title it with the sender
      title = data.roomType === 'dm' ? data.senderHandle : (data.roomName || 'Chat');
      body = `${data.senderHandle}: ${data.message}`;
    } else if (data.type === 'friend_request') {
      title = 'Friend Request';
      body = `${data.senderHandle} sent you a friend request`;
    } else if (data.type === 'blog_comment') {
      title = 'New Comment';
      body = `${data.commenterHandle}: ${data.preview}`;
    } else if (data.type === 'chat_mention') {
      title = `Mentioned in ${data.roomName || 'Chat'}`;
      body = `${data.senderHandle}: ${data.message}`;
    } else if (data.type === 'band_invite') {
      title = 'Band Invite';
      body = `${data.inviterName} invited you to join ${data.bandName}`;
    } else if (data.type === 'shortlist_comment') {
      title = 'New Comment';
      body = `${data.commenterHandle}: ${data.preview}`;
    } else if (data.type === 'session_comment') {
      // On your session, or a reply to your comment on any session
      title = data.reply === 'true' ? 'New Reply' : 'New Comment';
      body = `${data.commenterHandle}: ${data.preview}`;
    }

    // Include both notification (for iOS background) and data payload
    const message = {
      tokens,
      data,
      notification: {
        title,
        body
      },
      apns: {
        payload: {
          aps: {
            alert: { title, body },
            sound: 'default',
            badge: 1
          }
        }
      }
    };

    const response = await messaging.sendEachForMulticast(message);

    // Prune stale tokens
    const staleTokens = [];
    response.responses.forEach((resp, idx) => {
      if (!resp.success &&
          resp.error?.code === 'messaging/registration-token-not-registered') {
        staleTokens.push(tokens[idx]);
      }
    });

    if (staleTokens.length > 0) {
      const client = await getClient();
      try {
        const placeholders = staleTokens.map((_, i) => `$${i + 1}`).join(', ');
        await client.query(
          `DELETE FROM user_fcm_tokens WHERE fcm_token IN (${placeholders})`,
          staleTokens
        );
      } finally {
        client.release();
      }
    }
  } catch (err) {
    console.error('[FCM] Error sending notification:', err.message);
  }
}

module.exports = { sendToUser, sendToUsers, chatPushOptions };
