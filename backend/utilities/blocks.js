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

module.exports = { isBlockedPair, isBlockedDm };
