const { getClient } = require('./db');
const { hasPermission } = require('../middleware/checkPermission');
const { isMember } = require('./greywire');

/**
 * Who may read and post in a chat room, and who may create one.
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

/**
 * Whether a user may create chat rooms on a site. Anyone with the
 * create_room permission may, on either site. On Greywire, members (a claimed
 * pedal or an admin's grant) may too, as an incentive to own a pedal
 * (decided 2026-12-16). Guests are never members.
 */
async function canCreateRoom(client, userId, site) {
  if (await hasPermission(client, 'create_room', userId)) return true;
  return site === 'greywire' && (await isMember(client, userId));
}

/** Middleware for POST /rooms: 403 unless canCreateRoom. */
async function requireCanCreateRoom(req, res, next) {
  const client = await getClient();
  try {
    if (!(await canCreateRoom(client, req.user.id, req.site))) {
      return res.status(403).json({
        message: req.site === 'greywire'
          ? 'Creating rooms is for Greywire members. Claim a pedal to become one.'
          : 'Permission denied'
      });
    }
    next();
  } catch (err) {
    console.error('Room creation check error:', err);
    res.status(500).json({ message: 'Permission check failed' });
  } finally {
    client.release();
  }
}

module.exports = { checkRoomAccess, requireRoomAccess, canCreateRoom, requireCanCreateRoom };
