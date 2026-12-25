const jwt = require('jsonwebtoken');
const { getClient } = require('./db');
const { checkAndFilterContent, getActiveKeywords, matchesKeyword } = require('./contentFilter');
const { sendToUsers, chatPushOptions } = require('./fcm');
const { logCreation } = require('./creationLogger');
const { getSite } = require('./site');
const { ensureGreywireUser } = require('./greywire');
const { isBlockedDm, getBlockerIds } = require('./blocks');
const { checkRoomAccess } = require('./roomAccess');

require('dotenv').config();

const SECRET_KEY = process.env.SECRET_KEY;

// Store socket connections by user ID
const userSockets = new Map();

// Presence tracking: userId -> Set of connected socket ids. Tracks every
// concurrent connection (multiple tabs/devices) per user so that closing one
// tab doesn't report the user offline while another tab is still connected --
// unlike userSockets above, which only ever remembers the single most recent
// socket.
const onlineSocketsByUser = new Map();

const isOnline = (userId) => onlineSocketsByUser.has(userId);

// Returns true only on the online transition (0 -> 1 connections).
const markOnline = (userId, socketId) => {
  let sockets = onlineSocketsByUser.get(userId);
  if (!sockets) {
    sockets = new Set();
    onlineSocketsByUser.set(userId, sockets);
  }
  const wasOnline = sockets.size > 0;
  sockets.add(socketId);
  return !wasOnline;
};

// Returns true only on the offline transition (last connection closed).
const markOffline = (userId, socketId) => {
  const sockets = onlineSocketsByUser.get(userId);
  if (!sockets) return false;
  sockets.delete(socketId);
  if (sockets.size === 0) {
    onlineSocketsByUser.delete(userId);
    return true;
  }
  return false;
};

const getOnlineUserIds = () => Array.from(onlineSocketsByUser.keys());

// Presence is shown wherever a handle appears (friends list, chat rooms, the
// chat carousel), not just to friends, so status changes broadcast to every
// connected user rather than being scoped to a relationship.
const broadcastPresenceChange = (io, userId, online) => {
  io.emit('presence_update', { userId, isOnline: online });
};

// Store io instance for use in other modules
let ioInstance = null;

const getIO = () => ioInstance;

/**
 * Emits a chat event caused by one person (a message, an edit, typing) to
 * everyone in the room except those who have blocked them. blockerIds comes
 * from getBlockerIds.
 */
function emitToRoom(roomId, blockerIds, event, data) {
  if (!ioInstance) return;
  ioInstance
    .to(`room_${roomId}`)
    .except(blockerIds.map(id => `user_${id}`))
    .emit(event, data);
}

/**
 * Emits chat_badge_update to each member of a room except the sender, so
 * their unread counts update: members who accepted, haven't muted the room,
 * haven't blocked the sender, and have chat notifications on. Fire-and-forget, so a failure never blocks
 * the message. Called for every new message, whether it came over the socket
 * or through the REST routes (the mobile apps send over REST).
 */
function emitChatBadgeUpdates(roomId, senderId) {
  if (!ioInstance) return;
  const io = ioInstance;
  ;(async () => {
    try {
      const badgeClient = await getClient();
      try {
        const membersResult = await badgeClient.query(
          `SELECT ur.user_id
           FROM users_rooms ur
           WHERE ur.room_id = $1
             AND ur.accepted = TRUE
             AND ur.user_id != $2
             AND ur.notifications_muted = FALSE`,
          [roomId, senderId]
        );
        const blockerIds = await getBlockerIds(badgeClient, roomId, senderId);
        for (const member of membersResult.rows) {
          if (blockerIds.includes(member.user_id)) continue;
          const settingResult = await badgeClient.query(
            `SELECT notifications_enabled, notify_chat_messages
             FROM user_settings WHERE user_id = $1`,
            [member.user_id]
          );
          const s = settingResult.rows[0];
          const enabled = !s || (s.notifications_enabled && s.notify_chat_messages);
          if (enabled) {
            io.to(`user_${member.user_id}`).emit('chat_badge_update', { roomId: Number(roomId) });
          }
        }
      } finally {
        badgeClient.release();
      }
    } catch (badgeErr) {
      console.error('Badge update failed (non-fatal):', badgeErr.message);
    }
  })();
}

const initializeSocket = (io) => {
  ioInstance = io;

  // Middleware to authenticate socket connections
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth.token || socket.handshake.headers.cookie?.split('jwtToken=')[1]?.split(';')[0];

      if (!token) {
        return next(new Error('Authentication required'));
      }

      const payload = jwt.verify(token, SECRET_KEY);

      // Get user from database
      const client = await getClient();
      const user = await client.query('SELECT id, handle FROM users WHERE handle = $1', [payload.username]);
      client.release();

      if (user.rowCount === 0) {
        return next(new Error('User not found'));
      }

      socket.user = {
        id: user.rows[0].id,
        handle: user.rows[0].handle
      };

      // Same rule as middleware/greywireAccess.js: any full account (not a
      // guest) connects from the Greywire site, and is recorded as a Greywire user.
      const site = getSite({
        headers: socket.handshake.headers,
        hostname: (socket.handshake.headers.host || '').split(':')[0],
      });
      if (site === 'greywire') {
        const memberClient = await getClient();
        try {
          if (!(await ensureGreywireUser(memberClient, socket.user.id))) {
            return next(new Error('Greywire needs a full account'));
          }
        } finally {
          memberClient.release();
        }
      }

      next();
    } catch (err) {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    console.log(`User connected: ${socket.user.handle} (socket: ${socket.id})`);

    // Join user-specific room for notifications (works with multiple tabs and Redis adapter)
    socket.join(`user_${socket.user.id}`);

    // Store socket reference (kept for chat functionality)
    userSockets.set(socket.user.id, socket);

    // Presence: broadcast the moment this is the user's first active
    // connection (a second tab/device connecting is not a new transition).
    if (markOnline(socket.user.id, socket.id)) {
      broadcastPresenceChange(io, socket.user.id, true);
    }

    // Join a chat room
    socket.on('join_room', async (roomId) => {
      const client = await getClient();
      try {
        // Verify room exists
        const room = await client.query('SELECT id, name, owner_id, is_default FROM chat_rooms WHERE id = $1 AND is_active = true', [roomId]);
        if (room.rowCount === 0) {
          socket.emit('error', { message: 'Chat room not found' });
          return;
        }

        // Check membership (public rooms: owner_id IS NULL or is_default = true)
        if (room.rows[0].owner_id !== null && !room.rows[0].is_default) {
          const membership = await client.query(
            'SELECT 1 FROM users_rooms WHERE user_id = $1 AND room_id = $2 AND accepted = true',
            [socket.user.id, roomId]
          );
          if (membership.rowCount === 0) {
            socket.emit('error', { message: 'You are not a member of this room' });
            return;
          }
        }

        socket.join(`room_${roomId}`);
        console.log(`${socket.user.handle} joined room ${room.rows[0].name}`);

        // Notify room that user joined
        socket.to(`room_${roomId}`).emit('user_joined', {
          user: socket.user.handle,
          roomId: roomId
        });
      } catch (err) {
        console.error('Error joining room:', err);
        socket.emit('error', { message: 'Failed to join room' });
      } finally {
        client.release();
      }
    });

    // Leave a chat room
    socket.on('leave_room', (roomId) => {
      socket.leave(`room_${roomId}`);
      console.log(`${socket.user.handle} left room ${roomId}`);

      // Notify room that user left
      socket.to(`room_${roomId}`).emit('user_left', {
        user: socket.user.handle,
        roomId: roomId
      });
    });

    // Send a message
    socket.on('send_message', async (data) => {
      console.log('Received send_message from', socket.user.handle, ':', data);
      const { roomId, message } = data;

      if (!message || message.trim().length === 0) {
        socket.emit('error', { message: 'Message cannot be empty' });
        return;
      }

      if (message.length > 1000) {
        socket.emit('error', { message: 'Message cannot exceed 1000 characters' });
        return;
      }

      const client = await getClient();
      try {
        // The room must exist, and private rooms and DMs need membership
        const access = await checkRoomAccess(client, roomId, socket.user.id);
        if (access === 'not_found') {
          socket.emit('error', { message: 'Chat room not found' });
          return;
        }
        if (access === 'forbidden') {
          socket.emit('error', { message: 'You are not a member of this room' });
          return;
        }

        if (await isBlockedDm(client, roomId, socket.user.id)) {
          socket.emit('error', { message: "You can't message this person" });
          return;
        }

        // Insert message
        const result = await client.query(
          'INSERT INTO chat_messages (room_id, user_id, message) VALUES ($1, $2, $3)',
          [roomId, socket.user.id, message.trim()]
        );

        // Get the inserted message
        const newMessage = await client.query(
          `SELECT
            m.id, m.message, m.image_path, m.created_at, m.is_scheduled,
            u.id as user_id, u.handle
          FROM chat_messages m
          JOIN users u ON m.user_id = u.id
          WHERE m.id = $1`,
          [result.insertId]
        );

        const messageData = newMessage.rows[0];

        // Log creation (fire-and-forget)
        logCreation('chat_messages', messageData.id, {
          userId: socket.user.id,
          ipAddress: socket.handshake.address,
          userAgent: socket.handshake.headers['user-agent']
        }).catch(() => {});

        // Run keyword filter (async, fire-and-forget)
        checkAndFilterContent('chat_message', messageData.id, [message], socket.user.id).catch(() => {});

        // Broadcast message to everyone in the room (including sender), except people who blocked them
        const blockerIds = await getBlockerIds(client, roomId, socket.user.id);
        emitToRoom(roomId, blockerIds, 'new_message', {
          roomId: roomId,
          message: messageData
        });

        // Parse @mentions and notify mentioned users (fire-and-forget)
        ;(async () => {
          try {
            const handles = [...new Set([...message.matchAll(/@(\w+)/g)].map(m => m[1]))]
            if (handles.length === 0) return;

            const mentionClient = await getClient();
            try {
              const roomResult = await mentionClient.query('SELECT name, type, site FROM chat_rooms WHERE id = $1', [roomId]);
              const room = roomResult.rows[0] || {};
              const roomName = room.name || 'Chat';

              const placeholders = handles.map((_, i) => `$${i + 1}`).join(',');
              const mentioned = await mentionClient.query(
                `SELECT id FROM users WHERE handle IN (${placeholders}) AND id != $${handles.length + 1}`,
                [...handles, socket.user.id]
              );
              const mentionedIds = mentioned.rows.map(r => r.id).filter(id => !blockerIds.includes(id));
              if (mentionedIds.length === 0) return;

              const excerpt = message.length > 100 ? message.substring(0, 100) + '…' : message;

              // Real-time: emit to online users
              for (const userId of mentionedIds) {
                io.to(`user_${userId}`).emit('chat_mention', {
                  fromHandle: socket.user.handle,
                  roomId,
                  roomName,
                  excerpt
                });
              }

              // Push: notify offline users
              sendToUsers(mentionedIds, {
                type: 'chat_mention',
                roomId: String(roomId),
                roomName,
                senderHandle: socket.user.handle,
                message: excerpt
              }, chatPushOptions(room)).catch(() => {});
            } finally {
              mentionClient.release();
            }
          } catch (err) {
            console.error('Mention notification failed (non-fatal):', err.message);
          }
        })();

        // Send push notifications to offline room members (fire-and-forget)
        ;(async () => {
          try {
            const pushClient = await getClient();
            try {
              const roomResult = await pushClient.query('SELECT name, type, site FROM chat_rooms WHERE id = $1', [roomId]);
              const room = roomResult.rows[0] || {};
              const membersResult = await pushClient.query(
                `SELECT user_id FROM users_rooms
                 WHERE room_id = $1 AND user_id != $2 AND accepted = TRUE AND notifications_muted = FALSE`,
                [roomId, socket.user.id]
              );
              const recipientIds = membersResult.rows.map(r => r.user_id).filter(id => !blockerIds.includes(id));
              if (recipientIds.length > 0) {
                sendToUsers(recipientIds, {
                  type: 'chat_message',
                  roomId: String(roomId),
                  roomName: room.name || 'Chat',
                  roomType: room.type || 'room',
                  senderHandle: messageData.handle,
                  message: messageData.message || 'Sent an attachment'
                }, chatPushOptions(room)).catch(err => console.error('FCM send failed:', err.message));
              }
            } finally {
              pushClient.release();
            }
          } catch (pushErr) {
            console.error('Push notification failed (non-fatal):', pushErr.message);
          }
        })();

        // Tell the other members' unread badges (see emitChatBadgeUpdates)
        emitChatBadgeUpdates(roomId, socket.user.id);
      } catch (err) {
        console.error('Error sending message:', err);
        socket.emit('error', { message: 'Failed to send message' });
      } finally {
        client.release();
      }
    });

    // Typing indicator, only for a room this socket has joined (join_room checks access)
    const inRoom = (roomId) => socket.rooms.has(`room_${roomId}`);

    // Leaves out people who blocked the typist
    const emitTyping = async (roomId, event) => {
      if (!inRoom(roomId)) return;
      try {
        const client = await getClient();
        let blockerIds;
        try {
          blockerIds = await getBlockerIds(client, roomId, socket.user.id);
        } finally {
          client.release();
        }
        socket
          .to(`room_${roomId}`)
          .except(blockerIds.map(id => `user_${id}`))
          .emit(event, { user: socket.user.handle, roomId: roomId });
      } catch (err) {
        console.error('Typing event failed (non-fatal):', err.message);
      }
    };

    socket.on('typing_start', (roomId) => emitTyping(roomId, 'user_typing'));
    socket.on('typing_stop', (roomId) => emitTyping(roomId, 'user_stopped_typing'));

    // Join a blog post room for real-time comments
    socket.on('join_post', (postId) => {
      socket.join(`post_${postId}`);
      console.log(`${socket.user.handle} joined post ${postId} comments`);
    });

    // Leave a blog post room
    socket.on('leave_post', (postId) => {
      socket.leave(`post_${postId}`);
      console.log(`${socket.user.handle} left post ${postId} comments`);
    });

    // Haulonaut: sector presence + live chat between characters sharing a
    // sector. Not persisted anywhere -- a sector's "comms channel" only
    // exists for whoever is in it right now, same as the existing
    // playersHere sector scan (see routes/games.js). A socket can only ever
    // be in one sector room at a time (haulonautSectorRoom tracks it), so
    // joining a new sector implicitly leaves the old one; joining/sending
    // both re-verify the character's actual current_sector_id server-side
    // rather than trusting whatever the client last told us, since a warp
    // can happen without this socket knowing about it yet.
    socket.on('haulonaut_join_sector', async ({ characterId }) => {
      const client = await getClient();
      try {
        const charResult = await client.query(
          `SELECT hp.current_sector_id
           FROM game_users gu
           JOIN haulonaut_pilots hp ON hp.game_user_id = gu.id
           WHERE gu.id = $1 AND gu.user_id = $2 AND gu.status = 'active'`,
          [characterId, socket.user.id]
        );
        if (charResult.rowCount === 0) return;

        if (socket.haulonautSectorRoom) socket.leave(socket.haulonautSectorRoom);
        const room = `haulonaut_sector_${charResult.rows[0].current_sector_id}`;
        socket.join(room);
        socket.haulonautSectorRoom = room;
        socket.haulonautCharacterId = characterId;
      } catch (err) {
        console.error('Error joining Haulonaut sector:', err);
      } finally {
        client.release();
      }
    });

    // Broadcast a short message to every other socket currently in the same
    // sector room. Sender doesn't get their own message echoed back --
    // the client already shows its own line optimistically when it sends.
    socket.on('haulonaut_sector_message', async ({ characterId, message }) => {
      const text = (message || '').toString().trim().slice(0, 280);
      if (!text || !socket.haulonautSectorRoom || socket.haulonautCharacterId !== characterId) return;

      const client = await getClient();
      try {
        const charResult = await client.query(
          `SELECT gu.display_name, hp.current_sector_id
           FROM game_users gu
           JOIN haulonaut_pilots hp ON hp.game_user_id = gu.id
           WHERE gu.id = $1 AND gu.user_id = $2 AND gu.status = 'active'`,
          [characterId, socket.user.id]
        );
        if (charResult.rowCount === 0) return;
        const { display_name, current_sector_id } = charResult.rows[0];
        const room = `haulonaut_sector_${current_sector_id}`;
        // Stale room membership -- the character warped since this socket
        // last joined a sector, and hasn't re-joined yet. Drop rather than
        // broadcast into a sector the character isn't actually in.
        if (room !== socket.haulonautSectorRoom) return;

        const keywords = await getActiveKeywords();
        if (matchesKeyword(text, keywords)) {
          socket.emit('error', { message: 'Message blocked by content filter' });
          return;
        }

        socket.to(room).emit('haulonaut_sector_message', {
          sectorId: current_sector_id,
          characterId,
          displayName: display_name,
          message: text,
          sentAt: new Date().toISOString()
        });
      } catch (err) {
        console.error('Error sending Haulonaut sector message:', err);
      } finally {
        client.release();
      }
    });

    // Handle disconnect
    socket.on('disconnect', () => {
      console.log(`User disconnected: ${socket.user.handle}`);
      userSockets.delete(socket.user.id);

      // Presence: only broadcast once the user's last connection closes.
      if (markOffline(socket.user.id, socket.id)) {
        broadcastPresenceChange(io, socket.user.id, false);
      }
    });
  });
};

// Emit to a specific user by their user ID (uses rooms for multi-tab and Redis support)
const emitToUser = (userId, event, data) => {
  if (ioInstance) {
    ioInstance.to(`user_${userId}`).emit(event, data);
  }
};

// Broadcasts that a character just arrived in a Haulonaut sector, to
// everyone currently sitting in that sector's comms room (see
// haulonaut_join_sector above). Every way a character's current_sector_id
// can change uses this: /navigate and /drift in routes/games.js (human
// movement) and jobs/haulonautNpcScheduler.js's own warp (NPC movement) --
// one shared emit so a client only ever needs one listener
// (haulonaut_sector_arrival) regardless of who moved or why. The arriving
// character's own client also receives this (it's in the same room by the
// time it re-joins) -- it filters its own arrival out client-side rather
// than being special-cased here, the same way haulonaut_combat_event already
// lets the client tell "me" from "someone else" apart.
const emitHaulonautSectorArrival = (sectorId, character) => {
  if (!ioInstance) return;
  ioInstance.to(`haulonaut_sector_${sectorId}`).emit('haulonaut_sector_arrival', {
    sectorId,
    characterId: character.id,
    displayName: character.display_name,
    isNpc: !!character.is_npc
  });
};

module.exports = { initializeSocket, userSockets, isOnline, getOnlineUserIds, getIO, emitToUser, emitToRoom, emitHaulonautSectorArrival, emitChatBadgeUpdates };
