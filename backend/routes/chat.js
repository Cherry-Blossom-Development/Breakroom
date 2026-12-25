const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const { getClient } = require('../utilities/db');
const { getIO, emitToRoom, emitChatBadgeUpdates } = require('../utilities/socket');
const { uploadToS3 } = require('../utilities/aws-s3');
const { extractToken } = require('../utilities/auth');
const { checkAndFilterContent } = require('../utilities/contentFilter');
const { sendToUsers, chatPushOptions } = require('../utilities/fcm');
const { logCreation } = require('../utilities/creationLogger');
const { isGreywireUser } = require('../utilities/greywire');
const { isBlockedPair, isBlockedDm, notBlockedSql, getBlockerIds } = require('../utilities/blocks');
const { requireRoomAccess, requireCanCreateRoom } = require('../utilities/roomAccess');

require('dotenv').config();

// Configure multer for memory storage (buffer for S3 upload)
const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (req, file, cb) => {
    const allowedTypes = /jpeg|jpg|png|gif|webp/;
    const ext = allowedTypes.test(path.extname(file.originalname).toLowerCase());
    const mime = allowedTypes.test(file.mimetype);
    if (ext && mime) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'));
    }
  }
});

// Configure multer for video uploads
const videoUpload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 }, // 100MB limit for videos
  fileFilter: (req, file, cb) => {
    const allowedTypes = /mp4|webm|mov|avi|mkv/;
    const ext = allowedTypes.test(path.extname(file.originalname).toLowerCase());
    const mime = /video/.test(file.mimetype);
    if (ext && mime) {
      cb(null, true);
    } else {
      cb(new Error('Only video files are allowed'));
    }
  }
});

const SECRET_KEY = process.env.SECRET_KEY;

// Middleware to verify JWT and get user info
const authenticateToken = async (req, res, next) => {
  const token = extractToken(req);

  if (!token) {
    return res.status(401).json({ message: 'Not authenticated' });
  }

  try {
    const payload = jwt.verify(token, SECRET_KEY);

    // Get user ID from database
    const client = await getClient();
    const user = await client.query('SELECT id, handle FROM users WHERE handle = $1', [payload.username]);
    client.release();

    if (user.rowCount === 0) {
      return res.status(401).json({ message: 'User not found' });
    }

    req.user = {
      id: user.rows[0].id,
      handle: user.rows[0].handle
    };
    next();
  } catch (err) {
    return res.status(401).json({ message: 'Invalid token' });
  }
};

// Get chat rooms the user has joined (default room + accepted memberships, excludes DMs)
router.get('/rooms', authenticateToken, async (req, res) => {
  const client = await getClient();
  try {
    const rooms = await client.query(
      `SELECT cr.id, cr.name, cr.description, cr.is_active, cr.created_at,
              cr.owner_id, u.handle as owner_handle,
              cr.discoverable, cr.is_default
       FROM chat_rooms cr
       LEFT JOIN users u ON cr.owner_id = u.id
       LEFT JOIN users_rooms ur ON cr.id = ur.room_id AND ur.user_id = $1
       WHERE cr.is_active = true
         AND cr.type = 'room'
         AND cr.site = $2
         AND (
           ((cr.owner_id IS NULL OR cr.is_default = true) AND (ur.user_id IS NULL OR ur.accepted = true))
           OR (cr.owner_id IS NOT NULL AND cr.is_default = false AND ur.user_id IS NOT NULL AND ur.accepted = true)
         )
       ORDER BY cr.name`,
      [req.user.id, req.site]
    );

    res.status(200).json({
      rooms: rooms.rows
    });
  } catch (err) {
    console.error('Error fetching chat rooms:', err);
    res.status(500).json({ message: 'Failed to retrieve chat rooms' });
  } finally {
    client.release();
  }
});

// Get discoverable rooms the user has NOT yet joined (for the "Add Room" picker)
router.get('/rooms/discoverable', authenticateToken, async (req, res) => {
  const client = await getClient();
  try {
    const rooms = await client.query(
      `SELECT cr.id, cr.name, cr.description, cr.is_active, cr.created_at,
              cr.owner_id, u.handle as owner_handle,
              cr.discoverable, cr.is_default
       FROM chat_rooms cr
       LEFT JOIN users u ON cr.owner_id = u.id
       WHERE cr.is_active = true
         AND cr.site = $2
         AND (
           (cr.discoverable = true AND cr.owner_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM users_rooms ur
              WHERE ur.user_id = $1 AND ur.room_id = cr.id AND ur.accepted = true
            ))
           OR (cr.owner_id IS NULL AND EXISTS (
              SELECT 1 FROM users_rooms ur
              WHERE ur.user_id = $1 AND ur.room_id = cr.id AND ur.accepted = false
           ))
         )
       ORDER BY cr.name`,
      [req.user.id, req.site]
    );

    res.status(200).json({ rooms: rooms.rows });
  } catch (err) {
    console.error('Error fetching discoverable rooms:', err);
    res.status(500).json({ message: 'Failed to retrieve discoverable rooms' });
  } finally {
    client.release();
  }
});

// Rooms with unread messages (for the Chat Summary widget)
router.get('/rooms/unread-summary', authenticateToken, async (req, res) => {
  const client = await getClient();
  try {
    const result = await client.query(
      `SELECT cr.id, cr.name, ur.last_read_at,
              COUNT(cm.id) AS unread_count,
              MAX(cm.created_at) AS latest_unread_at
       FROM chat_rooms cr
       JOIN users_rooms ur ON cr.id = ur.room_id
           AND ur.user_id = $1
           AND ur.accepted = true
       JOIN chat_messages cm ON cm.room_id = cr.id
           AND cm.is_hidden = false
           AND cm.created_at > COALESCE(ur.last_read_at, '1970-01-01 00:00:00')
           AND ${notBlockedSql('cm', 'cr', '$1')}
       WHERE cr.is_active = true
         AND (cr.type = 'dm' OR cr.site = $2)
       GROUP BY cr.id, cr.name, ur.last_read_at
       ORDER BY MAX(cm.created_at) ASC`,
      [req.user.id, req.site]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching unread summary:', err);
    res.status(500).json({ message: 'Failed to fetch unread summary' });
  } finally {
    client.release();
  }
});

// Most recent message from each joined room, with unread count (for Chat Summary "all done" state)
router.get('/rooms/recent', authenticateToken, async (req, res) => {
  const client = await getClient();
  try {
    const result = await client.query(
      `SELECT cr.id AS room_id, cr.name AS room_name,
              cm.id AS message_id, cm.message, u.handle, cm.created_at,
              COUNT(unread.id) AS unread_count
       FROM chat_rooms cr
       JOIN users_rooms ur ON cr.id = ur.room_id
           AND ur.user_id = $1
           AND ur.accepted = true
       JOIN chat_messages cm ON cm.id = (
           SELECT latest.id FROM chat_messages latest
           WHERE latest.room_id = cr.id AND latest.is_hidden = false
             AND ${notBlockedSql('latest', 'cr', '$1')}
           ORDER BY latest.created_at DESC
           LIMIT 1
       )
       JOIN users u ON u.id = cm.user_id
       LEFT JOIN chat_messages unread ON unread.room_id = cr.id
           AND unread.is_hidden = false
           AND unread.created_at > COALESCE(ur.last_read_at, '1970-01-01 00:00:00')
           AND ${notBlockedSql('unread', 'cr', '$1')}
       WHERE cr.is_active = true
         AND (cr.type = 'dm' OR cr.site = $2)
       GROUP BY cr.id, cr.name, cm.id, cm.message, u.handle, cm.created_at
       ORDER BY cm.created_at ASC`,
      [req.user.id, req.site]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching recent room messages:', err);
    res.status(500).json({ message: 'Failed to fetch recent messages' });
  } finally {
    client.release();
  }
});

// Self-join a discoverable room
router.post('/rooms/:roomId/join', authenticateToken, async (req, res) => {
  const { roomId } = req.params;

  const client = await getClient();
  try {
    const room = await client.query(
      `SELECT cr.id, cr.name, cr.description, cr.is_active, cr.created_at,
              cr.owner_id, u.handle as owner_handle,
              cr.discoverable, cr.is_default
       FROM chat_rooms cr
       LEFT JOIN users u ON cr.owner_id = u.id
       WHERE cr.id = $1 AND cr.is_active = true AND cr.site = $2`,
      [roomId, req.site]
    );

    if (room.rowCount === 0) {
      return res.status(404).json({ message: 'Room not found' });
    }

    const isDefaultRoom = room.rows[0].owner_id === null;
    if (!isDefaultRoom && !room.rows[0].discoverable) {
      return res.status(403).json({ message: 'This room is not open to join' });
    }

    const existing = await client.query(
      'SELECT accepted FROM users_rooms WHERE user_id = $1 AND room_id = $2',
      [req.user.id, roomId]
    );

    if (existing.rowCount > 0) {
      if (existing.rows[0].accepted) {
        return res.status(409).json({ message: 'Already a member of this room' });
      }
      await client.query(
        'UPDATE users_rooms SET accepted = true WHERE user_id = $1 AND room_id = $2',
        [req.user.id, roomId]
      );
    } else {
      await client.query(
        'INSERT INTO users_rooms (user_id, room_id, accepted) VALUES ($1, $2, true)',
        [req.user.id, roomId]
      );
    }

    res.status(200).json({ room: room.rows[0] });
  } catch (err) {
    console.error('Error joining room:', err);
    res.status(500).json({ message: 'Failed to join room' });
  } finally {
    client.release();
  }
});

// Get messages for a room (limit-based pagination)
// Query params:
//   limit (number, default 50, max 200) - how many messages to return
//   before (ISO timestamp, optional) - return messages with created_at < before
router.get('/rooms/:roomId/messages', authenticateToken, async (req, res) => {
  const { roomId } = req.params;
  const { before } = req.query;
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);

  const client = await getClient();
  try {
    if (!(await requireRoomAccess(client, roomId, req.user.id, res))) return;

    let query, params;

    if (before) {
      query = `
        SELECT
          m.id, m.message, m.image_path, m.video_path, m.created_at, m.is_scheduled,
          u.id as user_id, u.handle
        FROM chat_messages m
        JOIN users u ON m.user_id = u.id
        JOIN chat_rooms cr ON cr.id = m.room_id
        WHERE m.room_id = $1 AND m.created_at < $2 AND m.is_hidden = FALSE
          AND ${notBlockedSql('m', 'cr', '$4')}
        ORDER BY m.created_at DESC
        LIMIT $3
      `;
      params = [roomId, before, limit, req.user.id];
    } else {
      query = `
        SELECT
          m.id, m.message, m.image_path, m.video_path, m.created_at, m.is_scheduled,
          u.id as user_id, u.handle
        FROM chat_messages m
        JOIN users u ON m.user_id = u.id
        JOIN chat_rooms cr ON cr.id = m.room_id
        WHERE m.room_id = $1 AND m.is_hidden = FALSE
          AND ${notBlockedSql('m', 'cr', '$3')}
        ORDER BY m.created_at DESC
        LIMIT $2
      `;
      params = [roomId, limit, req.user.id];
    }

    const messages = await client.query(query, params);
    const rows = messages.rows.reverse(); // oldest-first chronological order

    // hasMore: are there messages older than the oldest in this batch?
    let hasMore = false;
    if (rows.length > 0) {
      const olderCheck = await client.query(
        `SELECT 1 FROM chat_messages m
         JOIN chat_rooms cr ON cr.id = m.room_id
         WHERE m.room_id = $1 AND m.created_at < $2 AND m.is_hidden = FALSE
           AND ${notBlockedSql('m', 'cr', '$3')}
         LIMIT 1`,
        [roomId, rows[0].created_at, req.user.id]
      );
      hasMore = olderCheck.rowCount > 0;
    }

    console.log(`[chat/messages] room=${roomId} limit=${limit} before=${before || 'none'} → ${rows.length} messages, hasMore=${hasMore}`)

    res.status(200).json({ messages: rows, hasMore });
  } catch (err) {
    console.error('Error fetching messages:', err);
    res.status(500).json({ message: 'Failed to retrieve messages' });
  } finally {
    client.release();
  }
});

// Send a message to a room (REST fallback when socket not available)
router.post('/rooms/:roomId/messages', authenticateToken, async (req, res) => {
  const { roomId } = req.params;
  const { message } = req.body;

  if (!message || message.trim().length === 0) {
    return res.status(400).json({ message: 'Message cannot be empty' });
  }

  if (message.length > 1000) {
    return res.status(400).json({ message: 'Message cannot exceed 1000 characters' });
  }

  const client = await getClient();
  try {
    // The room must exist, and private rooms and DMs need membership
    if (!(await requireRoomAccess(client, roomId, req.user.id, res))) return;
    if (await isBlockedDm(client, roomId, req.user.id)) {
      return res.status(403).json({ message: "You can't message this person" });
    }

    // Insert message
    const result = await client.query(
      'INSERT INTO chat_messages (room_id, user_id, message) VALUES ($1, $2, $3)',
      [roomId, req.user.id, message.trim()]
    );

    // Get the inserted message with user info
    const newMessage = await client.query(
      `SELECT
        m.id, m.message, m.image_path, m.video_path, m.created_at, m.is_scheduled,
        u.id as user_id, u.handle
      FROM chat_messages m
      JOIN users u ON m.user_id = u.id
      WHERE m.id = $1`,
      [result.insertId]
    );

    const messageData = newMessage.rows[0];

    // Log creation (fire-and-forget)
    logCreation('chat_messages', messageData.id, {
      userId: req.user.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent']
    }).catch(() => {});

    // Run keyword filter (async, non-blocking to response)
    checkAndFilterContent('chat_message', messageData.id, [message], req.user.id).catch(() => {});

    // Broadcast message via socket to everyone in the room, except people who blocked the sender
    const blockerIds = await getBlockerIds(client, roomId, req.user.id);
    emitToRoom(roomId, blockerIds, 'new_message', {
      roomId: parseInt(roomId),
      message: messageData
    });
    emitChatBadgeUpdates(roomId, req.user.id);

    // Push notification to room members who are offline
    const roomResult = await client.query('SELECT name, type, site FROM chat_rooms WHERE id = $1', [roomId]);
    const room = roomResult.rows[0] || {};
    const membersResult = await client.query(
      `SELECT user_id FROM users_rooms
       WHERE room_id = $1 AND user_id != $2 AND accepted = TRUE AND notifications_muted = FALSE`,
      [roomId, req.user.id]
    );
    const recipientIds = membersResult.rows.map(r => r.user_id).filter(id => !blockerIds.includes(id));
    sendToUsers(recipientIds, {
      type: 'chat_message',
      roomId: String(roomId),
      roomName: room.name || 'Chat',
      roomType: room.type || 'room',
      senderHandle: messageData.handle,
      message: messageData.message || 'Sent an attachment'
    }, chatPushOptions(room)).catch(() => {});

    res.status(201).json({ message: messageData });
  } catch (err) {
    console.error('Error sending message:', err);
    res.status(500).json({ message: 'Failed to send message' });
  } finally {
    client.release();
  }
});

// Upload an image to a room
router.post('/rooms/:roomId/image', authenticateToken, upload.single('image'), async (req, res) => {
  const { roomId } = req.params;
  const { message } = req.body; // Optional text message with the image

  if (!req.file) {
    return res.status(400).json({ message: 'No image uploaded' });
  }

  const client = await getClient();
  try {
    // The room must exist, and private rooms and DMs need membership
    if (!(await requireRoomAccess(client, roomId, req.user.id, res))) return;
    if (await isBlockedDm(client, roomId, req.user.id)) {
      return res.status(403).json({ message: "You can't message this person" });
    }

    // Generate S3 key
    const ext = path.extname(req.file.originalname).toLowerCase();
    const s3Key = `chat/chat_${req.user.id}_${Date.now()}${ext}`;

    // Upload to S3
    const uploadResult = await uploadToS3(req.file.buffer, s3Key, req.file.mimetype);

    if (!uploadResult.success) {
      return res.status(500).json({ message: 'Failed to upload image: ' + uploadResult.error });
    }

    // Insert message with S3 key as image_path
    const result = await client.query(
      'INSERT INTO chat_messages (room_id, user_id, message, image_path) VALUES ($1, $2, $3, $4)',
      [roomId, req.user.id, message?.trim() || null, s3Key]
    );

    // Get the inserted message with user info
    const newMessage = await client.query(
      `SELECT
        m.id, m.message, m.image_path, m.video_path, m.created_at, m.is_scheduled,
        u.id as user_id, u.handle
      FROM chat_messages m
      JOIN users u ON m.user_id = u.id
      WHERE m.id = $1`,
      [result.insertId]
    );

    const messageData = newMessage.rows[0];

    // Log creation (fire-and-forget)
    logCreation('chat_messages', messageData.id, {
      userId: req.user.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent']
    }).catch(() => {});

    // Broadcast message via socket to everyone in the room, except people who blocked the sender
    const blockerIds = await getBlockerIds(client, roomId, req.user.id);
    emitToRoom(roomId, blockerIds, 'new_message', {
      roomId: parseInt(roomId),
      message: messageData
    });
    emitChatBadgeUpdates(roomId, req.user.id);

    res.status(201).json({
      message: messageData
    });
  } catch (err) {
    console.error('Error uploading image:', err);
    res.status(500).json({ message: 'Failed to upload image' });
  } finally {
    client.release();
  }
});

// Upload a video to a room
router.post('/rooms/:roomId/video', authenticateToken, videoUpload.single('video'), async (req, res) => {
  const { roomId } = req.params;
  const { message } = req.body; // Optional text message with the video

  if (!req.file) {
    return res.status(400).json({ message: 'No video uploaded' });
  }

  const client = await getClient();
  try {
    // The room must exist, and private rooms and DMs need membership
    if (!(await requireRoomAccess(client, roomId, req.user.id, res))) return;
    if (await isBlockedDm(client, roomId, req.user.id)) {
      return res.status(403).json({ message: "You can't message this person" });
    }

    // Generate S3 key
    const ext = path.extname(req.file.originalname).toLowerCase();
    const s3Key = `chat/video_${req.user.id}_${Date.now()}${ext}`;

    // Upload to S3
    const uploadResult = await uploadToS3(req.file.buffer, s3Key, req.file.mimetype);

    if (!uploadResult.success) {
      return res.status(500).json({ message: 'Failed to upload video: ' + uploadResult.error });
    }

    // Insert message with S3 key as video_path
    const result = await client.query(
      'INSERT INTO chat_messages (room_id, user_id, message, video_path) VALUES ($1, $2, $3, $4)',
      [roomId, req.user.id, message?.trim() || null, s3Key]
    );

    // Get the inserted message with user info
    const newMessage = await client.query(
      `SELECT
        m.id, m.message, m.image_path, m.video_path, m.created_at, m.is_scheduled,
        u.id as user_id, u.handle
      FROM chat_messages m
      JOIN users u ON m.user_id = u.id
      WHERE m.id = $1`,
      [result.insertId]
    );

    const messageData = newMessage.rows[0];

    // Log creation (fire-and-forget)
    logCreation('chat_messages', messageData.id, {
      userId: req.user.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent']
    }).catch(() => {});

    // Broadcast message via socket to everyone in the room, except people who blocked the sender
    const blockerIds = await getBlockerIds(client, roomId, req.user.id);
    emitToRoom(roomId, blockerIds, 'new_message', {
      roomId: parseInt(roomId),
      message: messageData
    });
    emitChatBadgeUpdates(roomId, req.user.id);

    res.status(201).json({
      message: messageData
    });
  } catch (err) {
    console.error('Error uploading video:', err);
    res.status(500).json({ message: 'Failed to upload video' });
  } finally {
    client.release();
  }
});

// Create a new chat room
router.post('/rooms', authenticateToken, requireCanCreateRoom, async (req, res) => {
  const { name, description } = req.body;

  if (!name || name.trim().length === 0) {
    return res.status(400).json({ message: 'Room name is required' });
  }

  if (name.length > 64) {
    return res.status(400).json({ message: 'Room name cannot exceed 64 characters' });
  }

  const client = await getClient();
  try {
    // Check for duplicate room name
    const existing = await client.query(
      'SELECT id FROM chat_rooms WHERE name = $1 AND site = $2',
      [name.trim(), req.site]
    );

    if (existing.rowCount > 0) {
      return res.status(409).json({ message: 'A room with this name already exists' });
    }

    // Insert the new room
    const result = await client.query(
      'INSERT INTO chat_rooms (name, description, owner_id, site) VALUES ($1, $2, $3, $4)',
      [name.trim(), description?.trim() || null, req.user.id, req.site]
    );

    const roomId = result.insertId;

    // Auto-add creator as accepted member
    await client.query(
      'INSERT INTO users_rooms (user_id, room_id, role, accepted) VALUES ($1, $2, $3, $4)',
      [req.user.id, roomId, 'moderator', true]
    );

    // Fetch the created room
    const newRoom = await client.query(
      `SELECT cr.id, cr.name, cr.description, cr.is_active, cr.created_at,
              cr.owner_id, u.handle as owner_handle,
              cr.discoverable, cr.is_default
       FROM chat_rooms cr
       LEFT JOIN users u ON cr.owner_id = u.id
       WHERE cr.id = $1`,
      [roomId]
    );

    res.status(201).json({ room: newRoom.rows[0] });
  } catch (err) {
    console.error('Error creating chat room:', err);
    res.status(500).json({ message: 'Failed to create chat room' });
  } finally {
    client.release();
  }
});

// Update a chat room (owner only)
router.put('/rooms/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { name, description } = req.body;

  if (!name || name.trim().length === 0) {
    return res.status(400).json({ message: 'Room name is required' });
  }

  if (name.length > 64) {
    return res.status(400).json({ message: 'Room name cannot exceed 64 characters' });
  }

  const client = await getClient();
  try {
    // Verify room exists and check ownership
    const room = await client.query(
      'SELECT owner_id, site FROM chat_rooms WHERE id = $1 AND is_active = true',
      [id]
    );

    if (room.rowCount === 0) {
      return res.status(404).json({ message: 'Room not found' });
    }

    if (room.rows[0].owner_id !== req.user.id) {
      return res.status(403).json({ message: 'Only the room owner can edit this room' });
    }

    // Check for duplicate name (excluding current room)
    const existing = await client.query(
      'SELECT id FROM chat_rooms WHERE name = $1 AND id != $2 AND site = $3',
      [name.trim(), id, room.rows[0].site]
    );

    if (existing.rowCount > 0) {
      return res.status(409).json({ message: 'A room with this name already exists' });
    }

    // Update the room
    await client.query(
      'UPDATE chat_rooms SET name = $1, description = $2 WHERE id = $3',
      [name.trim(), description?.trim() || null, id]
    );

    // Fetch updated room
    const updated = await client.query(
      `SELECT cr.id, cr.name, cr.description, cr.is_active, cr.created_at,
              cr.owner_id, u.handle as owner_handle,
              cr.discoverable, cr.is_default
       FROM chat_rooms cr
       LEFT JOIN users u ON cr.owner_id = u.id
       WHERE cr.id = $1`,
      [id]
    );

    res.status(200).json({ room: updated.rows[0] });
  } catch (err) {
    console.error('Error updating chat room:', err);
    res.status(500).json({ message: 'Failed to update chat room' });
  } finally {
    client.release();
  }
});

// Delete a chat room (owner only, soft delete)
router.delete('/rooms/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;

  const client = await getClient();
  try {
    // Verify room exists and check ownership
    const room = await client.query(
      'SELECT owner_id, name FROM chat_rooms WHERE id = $1 AND is_active = true',
      [id]
    );

    if (room.rowCount === 0) {
      return res.status(404).json({ message: 'Room not found' });
    }

    // Prevent deletion of General room (owner_id is null)
    if (room.rows[0].owner_id === null) {
      return res.status(403).json({ message: 'The General room cannot be deleted' });
    }

    if (room.rows[0].owner_id !== req.user.id) {
      return res.status(403).json({ message: 'Only the room owner can delete this room' });
    }

    // Soft delete (set is_active = false)
    await client.query(
      'UPDATE chat_rooms SET is_active = false WHERE id = $1',
      [id]
    );

    res.status(200).json({ message: 'Room deleted successfully' });
  } catch (err) {
    console.error('Error deleting chat room:', err);
    res.status(500).json({ message: 'Failed to delete chat room' });
  } finally {
    client.release();
  }
});

// Get pending invites for current user
router.get('/invites', authenticateToken, async (req, res) => {
  const client = await getClient();
  try {
    const invites = await client.query(
      `SELECT ur.room_id, ur.created_at as invited_at,
              cr.name as room_name, cr.description as room_description,
              u.handle as invited_by_handle
       FROM users_rooms ur
       JOIN chat_rooms cr ON ur.room_id = cr.id
       LEFT JOIN users u ON ur.invited_by = u.id
       WHERE ur.user_id = $1 AND ur.accepted = false AND ur.invited_by IS NOT NULL AND cr.is_active = true
         AND cr.site = $2
       ORDER BY ur.created_at DESC`,
      [req.user.id, req.site]
    );

    res.status(200).json({ invites: invites.rows });
  } catch (err) {
    console.error('Error fetching invites:', err);
    res.status(500).json({ message: 'Failed to retrieve invites' });
  } finally {
    client.release();
  }
});

// Get members of a room
router.get('/rooms/:roomId/members', authenticateToken, async (req, res) => {
  const { roomId } = req.params;

  const client = await getClient();
  try {
    // Verify user has access to this room (is member or room is public)
    const room = await client.query(
      'SELECT owner_id, is_default FROM chat_rooms WHERE id = $1 AND is_active = true',
      [roomId]
    );

    if (room.rowCount === 0) {
      return res.status(404).json({ message: 'Room not found' });
    }

    // For non-public rooms, verify membership
    if (room.rows[0].owner_id !== null && !room.rows[0].is_default) {
      const membership = await client.query(
        'SELECT 1 FROM users_rooms WHERE user_id = $1 AND room_id = $2 AND accepted = true',
        [req.user.id, roomId]
      );
      if (membership.rowCount === 0) {
        return res.status(403).json({ message: 'You are not a member of this room' });
      }
    }

    const members = await client.query(
      `SELECT u.id, u.handle, ur.role, ur.created_at as joined_at
       FROM users_rooms ur
       JOIN users u ON ur.user_id = u.id
       WHERE ur.room_id = $1 AND ur.accepted = true
       ORDER BY ur.created_at`,
      [roomId]
    );

    res.status(200).json({ members: members.rows });
  } catch (err) {
    console.error('Error fetching room members:', err);
    res.status(500).json({ message: 'Failed to retrieve room members' });
  } finally {
    client.release();
  }
});

// Invite a user to a room (owner only)
router.post('/rooms/:roomId/invite', authenticateToken, async (req, res) => {
  const { roomId } = req.params;
  const { userId } = req.body;

  if (!userId) {
    return res.status(400).json({ message: 'User ID is required' });
  }

  const client = await getClient();
  try {
    // Verify room exists and user is owner
    const room = await client.query(
      'SELECT owner_id FROM chat_rooms WHERE id = $1 AND is_active = true',
      [roomId]
    );

    if (room.rowCount === 0) {
      return res.status(404).json({ message: 'Room not found' });
    }

    if (room.rows[0].owner_id !== req.user.id) {
      return res.status(403).json({ message: 'Only the room owner can invite users' });
    }

    // Verify target user exists
    const targetUser = await client.query(
      'SELECT id, handle FROM users WHERE id = $1',
      [userId]
    );

    if (targetUser.rowCount === 0) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Check if already invited or member
    const existing = await client.query(
      'SELECT accepted FROM users_rooms WHERE user_id = $1 AND room_id = $2',
      [userId, roomId]
    );

    if (existing.rowCount > 0) {
      if (existing.rows[0].accepted) {
        return res.status(409).json({ message: 'User is already a member of this room' });
      } else {
        return res.status(409).json({ message: 'User has already been invited to this room' });
      }
    }

    // Create the invite
    await client.query(
      'INSERT INTO users_rooms (user_id, room_id, invited_by, accepted) VALUES ($1, $2, $3, $4)',
      [userId, roomId, req.user.id, false]
    );

    res.status(201).json({ message: 'Invite sent successfully', user: targetUser.rows[0] });
  } catch (err) {
    console.error('Error inviting user:', err);
    res.status(500).json({ message: 'Failed to send invite' });
  } finally {
    client.release();
  }
});

// Accept an invite
router.post('/invites/:roomId/accept', authenticateToken, async (req, res) => {
  const { roomId } = req.params;

  const client = await getClient();
  try {
    // Verify invite exists
    const invite = await client.query(
      'SELECT 1 FROM users_rooms WHERE user_id = $1 AND room_id = $2 AND accepted = false',
      [req.user.id, roomId]
    );

    if (invite.rowCount === 0) {
      return res.status(404).json({ message: 'Invite not found' });
    }

    // Accept the invite
    await client.query(
      'UPDATE users_rooms SET accepted = true WHERE user_id = $1 AND room_id = $2',
      [req.user.id, roomId]
    );

    // Fetch the room details
    const room = await client.query(
      `SELECT cr.id, cr.name, cr.description, cr.is_active, cr.created_at,
              cr.owner_id, u.handle as owner_handle,
              cr.discoverable, cr.is_default
       FROM chat_rooms cr
       LEFT JOIN users u ON cr.owner_id = u.id
       WHERE cr.id = $1`,
      [roomId]
    );

    res.status(200).json({ message: 'Invite accepted', room: room.rows[0] });
  } catch (err) {
    console.error('Error accepting invite:', err);
    res.status(500).json({ message: 'Failed to accept invite' });
  } finally {
    client.release();
  }
});

// Decline an invite
router.post('/invites/:roomId/decline', authenticateToken, async (req, res) => {
  const { roomId } = req.params;

  const client = await getClient();
  try {
    // Verify invite exists
    const invite = await client.query(
      'SELECT 1 FROM users_rooms WHERE user_id = $1 AND room_id = $2 AND accepted = false',
      [req.user.id, roomId]
    );

    if (invite.rowCount === 0) {
      return res.status(404).json({ message: 'Invite not found' });
    }

    // Delete the invite
    await client.query(
      'DELETE FROM users_rooms WHERE user_id = $1 AND room_id = $2',
      [req.user.id, roomId]
    );

    res.status(200).json({ message: 'Invite declined' });
  } catch (err) {
    console.error('Error declining invite:', err);
    res.status(500).json({ message: 'Failed to decline invite' });
  } finally {
    client.release();
  }
});

// Leave a room (removes membership; for default room, records opt-out)
router.delete('/rooms/:roomId/leave', authenticateToken, async (req, res) => {
  const { roomId } = req.params;

  const client = await getClient();
  try {
    const room = await client.query(
      'SELECT id, owner_id FROM chat_rooms WHERE id = $1 AND is_active = true',
      [roomId]
    );

    if (room.rowCount === 0) {
      return res.status(404).json({ message: 'Room not found' });
    }

    const isDefaultRoom = room.rows[0].owner_id === null;

    if (isDefaultRoom) {
      // Upsert an opted-out record so the room is hidden for this user
      const existing = await client.query(
        'SELECT 1 FROM users_rooms WHERE user_id = $1 AND room_id = $2',
        [req.user.id, roomId]
      );
      if (existing.rowCount > 0) {
        await client.query(
          'UPDATE users_rooms SET accepted = false WHERE user_id = $1 AND room_id = $2',
          [req.user.id, roomId]
        );
      } else {
        await client.query(
          'INSERT INTO users_rooms (user_id, room_id, accepted) VALUES ($1, $2, false)',
          [req.user.id, roomId]
        );
      }
    } else {
      await client.query(
        'DELETE FROM users_rooms WHERE user_id = $1 AND room_id = $2',
        [req.user.id, roomId]
      );
    }

    res.status(200).json({ message: 'Left room successfully' });
  } catch (err) {
    console.error('Error leaving room:', err);
    res.status(500).json({ message: 'Failed to leave room' });
  } finally {
    client.release();
  }
});

// Edit a message (author only, text content only)
router.put('/rooms/:roomId/messages/:messageId', authenticateToken, async (req, res) => {
  const { roomId, messageId } = req.params;
  const { message } = req.body;

  if (!message || message.trim().length === 0) {
    return res.status(400).json({ message: 'Message cannot be empty' });
  }

  if (message.length > 1000) {
    return res.status(400).json({ message: 'Message cannot exceed 1000 characters' });
  }

  const client = await getClient();
  try {
    const existing = await client.query(
      'SELECT user_id FROM chat_messages WHERE id = $1 AND room_id = $2 AND is_hidden = FALSE',
      [messageId, roomId]
    );

    if (existing.rowCount === 0) {
      return res.status(404).json({ message: 'Message not found' });
    }

    if (existing.rows[0].user_id !== req.user.id) {
      return res.status(403).json({ message: 'You can only edit your own messages' });
    }

    await client.query(
      'UPDATE chat_messages SET message = $1 WHERE id = $2',
      [message.trim(), messageId]
    );

    const updated = await client.query(
      `SELECT m.id, m.message, m.image_path, m.video_path, m.created_at,
              u.id as user_id, u.handle
       FROM chat_messages m
       JOIN users u ON m.user_id = u.id
       WHERE m.id = $1`,
      [messageId]
    );

    const messageData = updated.rows[0];

    const blockerIds = await getBlockerIds(client, roomId, req.user.id);
    emitToRoom(roomId, blockerIds, 'message_edited', {
      roomId: parseInt(roomId),
      message: messageData
    });

    res.status(200).json({ message: messageData });
  } catch (err) {
    console.error('Error editing message:', err);
    res.status(500).json({ message: 'Failed to edit message' });
  } finally {
    client.release();
  }
});

// Delete a message (author only, soft delete)
router.delete('/rooms/:roomId/messages/:messageId', authenticateToken, async (req, res) => {
  const { roomId, messageId } = req.params;

  const client = await getClient();
  try {
    const existing = await client.query(
      'SELECT user_id FROM chat_messages WHERE id = $1 AND room_id = $2 AND is_hidden = FALSE',
      [messageId, roomId]
    );

    if (existing.rowCount === 0) {
      return res.status(404).json({ message: 'Message not found' });
    }

    if (existing.rows[0].user_id !== req.user.id) {
      return res.status(403).json({ message: 'You can only delete your own messages' });
    }

    await client.query(
      'UPDATE chat_messages SET is_hidden = TRUE WHERE id = $1',
      [messageId]
    );

    const io = getIO();
    if (io) {
      io.to(`room_${roomId}`).emit('message_deleted', {
        roomId: parseInt(roomId),
        messageId: parseInt(messageId)
      });
    }

    res.status(200).json({ message: 'Message deleted' });
  } catch (err) {
    console.error('Error deleting message:', err);
    res.status(500).json({ message: 'Failed to delete message' });
  } finally {
    client.release();
  }
});

// ── Badge / read-tracking endpoints ─────────────────────────────────────────

/**
 * POST /api/chat/rooms/:roomId/mark-read
 * Sets last_read_at = NOW() for the current user in the given room.
 */
router.post('/rooms/:roomId/mark-read', authenticateToken, async (req, res) => {
  const { roomId } = req.params;
  const client = await getClient();
  try {
    await client.query(
      `UPDATE users_rooms SET last_read_at = NOW()
       WHERE user_id = $1 AND room_id = $2`,
      [req.user.id, roomId]
    );
    res.json({ message: 'Marked read' });
  } catch (err) {
    console.error('Error marking room read:', err);
    res.status(500).json({ message: 'Failed to mark read' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/chat/rooms/mark-all-read
 * Sets last_read_at = NOW() for ALL rooms the user belongs to (called on Home visit).
 */
router.post('/rooms/mark-all-read', authenticateToken, async (req, res) => {
  const client = await getClient();
  try {
    await client.query(
      `UPDATE users_rooms SET last_read_at = NOW()
       WHERE user_id = $1 AND accepted = TRUE`,
      [req.user.id]
    );
    res.json({ message: 'All rooms marked read' });
  } catch (err) {
    console.error('Error marking all rooms read:', err);
    res.status(500).json({ message: 'Failed to mark all read' });
  } finally {
    client.release();
  }
});

/**
 * PUT /api/chat/rooms/:roomId/mute
 * Toggles notifications_muted for the current user in the given room.
 * Body: { muted: true|false }
 */
router.put('/rooms/:roomId/mute', authenticateToken, async (req, res) => {
  const { roomId } = req.params;
  const { muted } = req.body;
  if (typeof muted !== 'boolean') {
    return res.status(400).json({ message: 'muted must be a boolean' });
  }
  const client = await getClient();
  try {
    const result = await client.query(
      `UPDATE users_rooms SET notifications_muted = $1
       WHERE user_id = $2 AND room_id = $3`,
      [muted, req.user.id, roomId]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Room membership not found' });
    }
    res.json({ muted });
  } catch (err) {
    console.error('Error toggling mute:', err);
    res.status(500).json({ message: 'Failed to toggle mute' });
  } finally {
    client.release();
  }
});

/**
 * GET /api/chat/rooms/:roomId/mute
 * Returns current mute state for the current user in the given room.
 */
router.get('/rooms/:roomId/mute', authenticateToken, async (req, res) => {
  const { roomId } = req.params;
  const client = await getClient();
  try {
    const result = await client.query(
      `SELECT notifications_muted FROM users_rooms
       WHERE user_id = $1 AND room_id = $2`,
      [req.user.id, roomId]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ message: 'Room membership not found' });
    }
    res.json({ muted: result.rows[0].notifications_muted });
  } catch (err) {
    console.error('Error fetching mute state:', err);
    res.status(500).json({ message: 'Failed to fetch mute state' });
  } finally {
    client.release();
  }
});

// ── Direct Message endpoints ─────────────────────────────────────────────────

// Get all DM threads for the current user
router.get('/dms', authenticateToken, async (req, res) => {
  const client = await getClient();
  try {
    const dms = await client.query(
      `SELECT cr.id, cr.type, cr.is_active, cr.created_at,
              partner.id AS partner_id, partner.handle AS partner_handle,
              (SELECT COUNT(*)
               FROM chat_messages cm
               WHERE cm.room_id = cr.id
                 AND cm.is_hidden = false
                 AND cm.created_at > COALESCE(ur.last_read_at, '1970-01-01 00:00:00')) AS unread_count,
              (SELECT CASE
                        WHEN TRIM(COALESCE(cm2.message, '')) <> '' THEN cm2.message
                        WHEN cm2.image_path IS NOT NULL THEN 'sent an image'
                        WHEN cm2.video_path IS NOT NULL THEN 'sent a video'
                        ELSE cm2.message
                      END
               FROM chat_messages cm2
               WHERE cm2.room_id = cr.id AND cm2.is_hidden = false
               ORDER BY cm2.created_at DESC LIMIT 1) AS last_message,
              (SELECT cm3.created_at
               FROM chat_messages cm3
               WHERE cm3.room_id = cr.id AND cm3.is_hidden = false
               ORDER BY cm3.created_at DESC LIMIT 1) AS last_message_at
       FROM chat_rooms cr
       JOIN users_rooms ur ON ur.room_id = cr.id AND ur.user_id = $1 AND ur.accepted = true
       JOIN users_rooms ur2 ON ur2.room_id = cr.id AND ur2.user_id != $1 AND ur2.accepted = true
       JOIN users partner ON partner.id = ur2.user_id
       WHERE cr.type = 'dm' AND cr.is_active = true
       ORDER BY last_message_at DESC`,
      [req.user.id]
    );
    res.json({ dms: dms.rows });
  } catch (err) {
    console.error('Error fetching DMs:', err);
    res.status(500).json({ message: 'Failed to fetch DMs' });
  } finally {
    client.release();
  }
});

// Start or resume a DM with another user
router.post('/dm', authenticateToken, async (req, res) => {
  const { userId } = req.body;

  if (!userId || parseInt(userId) === req.user.id) {
    return res.status(400).json({ message: 'Invalid user' });
  }

  const client = await getClient();
  try {
    // Verify target user exists
    const target = await client.query(
      'SELECT id, handle FROM users WHERE id = $1',
      [userId]
    );
    if (target.rowCount === 0) {
      return res.status(404).json({ message: 'User not found' });
    }

    // On the Greywire site you can only message other Greywire users, as with
    // friend requests (routes/friends.js).
    if (req.site === 'greywire' && !(await isGreywireUser(client, userId))) {
      return res.status(404).json({ message: 'User not found' });
    }

    // No DMs between people when either has blocked the other.
    if (await isBlockedPair(client, req.user.id, userId)) {
      return res.status(403).json({ message: "You can't message this person" });
    }

    // Find existing DM room between these two users
    const existing = await client.query(
      `SELECT cr.id
       FROM chat_rooms cr
       JOIN users_rooms ur1 ON ur1.room_id = cr.id AND ur1.user_id = $1 AND ur1.accepted = true
       JOIN users_rooms ur2 ON ur2.room_id = cr.id AND ur2.user_id = $2 AND ur2.accepted = true
       WHERE cr.type = 'dm' AND cr.is_active = true
       LIMIT 1`,
      [req.user.id, userId]
    );

    let roomId;
    if (existing.rowCount > 0) {
      roomId = existing.rows[0].id;
    } else {
      const result = await client.query(
        `INSERT INTO chat_rooms (name, \`type\`, owner_id, discoverable, is_default)
         VALUES ($1, 'dm', $2, false, false)`,
        [`dm_${req.user.id}_${userId}`, req.user.id]
      );
      roomId = result.insertId;

      await client.query(
        'INSERT INTO users_rooms (user_id, room_id, accepted) VALUES ($1, $2, true)',
        [req.user.id, roomId]
      );
      await client.query(
        'INSERT INTO users_rooms (user_id, room_id, accepted) VALUES ($1, $2, true)',
        [userId, roomId]
      );
    }

    res.json({
      room: {
        id: roomId,
        type: 'dm',
        partner_id: target.rows[0].id,
        partner_handle: target.rows[0].handle
      }
    });
  } catch (err) {
    console.error('Error starting DM:', err);
    res.status(500).json({ message: 'Failed to start DM' });
  } finally {
    client.release();
  }
});

module.exports = router;
