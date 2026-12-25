/**
 * Blocks between two people.
 *
 * There are two kinds, and either one counts here:
 * - the friends block (friends.status = 'blocked'), set from the Friends page
 *   and the Greywire apps (routes/friends.js); and
 * - the moderation block (user_blocks), set from the web's profile and chat
 *   menus, which also reports the person to admins (routes/moderation.js).
 */

/** True when either person has blocked the other, by either kind of block. */
async function isBlockedPair(client, userA, userB) {
  const result = await client.query(
    `SELECT 1 FROM friends
     WHERE status = 'blocked'
       AND ((user_id = $1 AND friend_id = $2) OR (user_id = $3 AND friend_id = $4))
     UNION ALL
     SELECT 1 FROM user_blocks
     WHERE (blocker_user_id = $5 AND blocked_user_id = $6) OR (blocker_user_id = $7 AND blocked_user_id = $8)
     LIMIT 1`,
    [userA, userB, userB, userA, userA, userB, userB, userA]
  );
  return result.rowCount > 0;
}

/**
 * True when the room is a DM and the sender and the other person in it have
 * blocked each other (either way). Rooms that aren't DMs are never blocked.
 */
async function isBlockedDm(client, roomId, senderId) {
  const other = await client.query(
    `SELECT ur.user_id
     FROM chat_rooms cr
     JOIN users_rooms ur ON ur.room_id = cr.id AND ur.user_id <> $1
     WHERE cr.id = $2 AND cr.type = 'dm'
     LIMIT 1`,
    [senderId, roomId]
  );
  if (other.rowCount === 0) return false;
  return isBlockedPair(client, senderId, other.rows[0].user_id);
}

/**
 * SQL condition that leaves out chat messages by people the viewer has blocked
 * (by either kind of block). Only in shared rooms: a DM keeps its history, and
 * blocking already stops new messages there. One way: the blocked person still
 * sees the viewer's messages.
 *
 * msg and room are the query's aliases for chat_messages and chat_rooms, and
 * viewer its placeholder for the viewer's id (such as '$1').
 */
function notBlockedSql(msg, room, viewer) {
  return `(${room}.type = 'dm' OR (
    NOT EXISTS (
      SELECT 1 FROM friends fb
      WHERE fb.user_id = ${viewer} AND fb.friend_id = ${msg}.user_id AND fb.status = 'blocked')
    AND NOT EXISTS (
      SELECT 1 FROM user_blocks ub
      WHERE ub.blocker_user_id = ${viewer} AND ub.blocked_user_id = ${msg}.user_id)))`;
}

/**
 * The ids of everyone who has blocked this author, so shouldn't get what they
 * post in this room. Empty for a DM (see notBlockedSql).
 */
async function getBlockerIds(client, roomId, authorId) {
  const result = await client.query(
    `SELECT b.blocker_id
     FROM (
       SELECT user_id AS blocker_id FROM friends WHERE friend_id = $1 AND status = 'blocked'
       UNION
       SELECT blocker_user_id FROM user_blocks WHERE blocked_user_id = $1
     ) b
     WHERE NOT EXISTS (SELECT 1 FROM chat_rooms WHERE id = $2 AND type = 'dm')`,
    [authorId, roomId]
  );
  return result.rows.map(r => r.blocker_id);
}

module.exports = { isBlockedPair, isBlockedDm, notBlockedSql, getBlockerIds };
