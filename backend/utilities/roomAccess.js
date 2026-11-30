/**
 * Who may read and post in a chat room.
 *
 * Public rooms (no owner, or a site's default rooms) are open to everyone
 * signed in. Every other room, DMs included, needs an accepted membership
 * (users_rooms.accepted = true). This is the same rule the socket's join_room
 * and GET /rooms/:id/members use.
 */

/**
 * Returns 'ok', 'not_found' (no such active room) or 'forbidden' (a private
 * room or DM the user isn't an accepted member of).
 */
async function checkRoomAccess(client, roomId, userId) {
  const room = await client.query(
    'SELECT owner_id, is_default FROM chat_rooms WHERE id = $1 AND is_active = true',
    [roomId]
  );
  if (room.rowCount === 0) return 'not_found';

  const { owner_id: ownerId, is_default: isDefault } = room.rows[0];
  if (ownerId === null || isDefault) return 'ok';

  const membership = await client.query(
    'SELECT 1 FROM users_rooms WHERE user_id = $1 AND room_id = $2 AND accepted = true',
    [userId, roomId]
  );
  return membership.rowCount > 0 ? 'ok' : 'forbidden';
}

/**
 * Checks access for a REST route and sends the 404 or 403 itself.
 * Returns true when the route may carry on.
 */
async function requireRoomAccess(client, roomId, userId, res) {
  const access = await checkRoomAccess(client, roomId, userId);
  if (access === 'not_found') {
    res.status(404).json({ message: 'Chat room not found' });
    return false;
  }
  if (access === 'forbidden') {
    res.status(403).json({ message: 'You are not a member of this room' });
    return false;
  }
  return true;
}

module.exports = { checkRoomAccess, requireRoomAccess };
