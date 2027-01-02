/**
 * Greywire Sounds API
 * User-saved pedal presets (sounds) for the Linework series.
 */
const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const { getClient } = require('../utilities/db');
const { extractToken } = require('../utilities/auth');

require('dotenv').config();
const SECRET_KEY = process.env.SECRET_KEY;

// Authentication middleware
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

/**
 * GET /api/greywire/sounds/pedals
 * List all pedal definitions with their parameters.
 * Public endpoint (no auth required) so the app can show the controls.
 */
router.get('/pedals', async (req, res) => {
  const client = await getClient();
  try {
    const result = await client.query(
      `SELECT id, model, display_name AS displayName, parameters
       FROM greywire_pedal_definitions
       ORDER BY sort_order, id`
    );
    // Parse the JSON parameters
    const pedals = result.rows.map(row => ({
      ...row,
      parameters: typeof row.parameters === 'string' ? JSON.parse(row.parameters) : row.parameters
    }));
    res.json({ pedals });
  } catch (err) {
    console.error('Error loading pedal definitions:', err);
    res.status(500).json({ message: 'Failed to load pedal definitions' });
  } finally {
    client.release();
  }
});

/**
 * GET /api/greywire/sounds
 * List all sounds for the current user.
 */
router.get('/', authenticate, async (req, res) => {
  const client = await getClient();
  try {
    const result = await client.query(
      `SELECT id, name, description, pedal_settings AS pedalSettings, created_at AS createdAt, updated_at AS updatedAt
       FROM greywire_sounds
       WHERE user_id = $1
       ORDER BY updated_at DESC`,
      [req.user.id]
    );
    // Parse JSON settings
    const sounds = result.rows.map(row => ({
      ...row,
      pedalSettings: typeof row.pedalSettings === 'string' ? JSON.parse(row.pedalSettings) : row.pedalSettings
    }));
    res.json({ sounds });
  } catch (err) {
    console.error('Error loading sounds:', err);
    res.status(500).json({ message: 'Failed to load sounds' });
  } finally {
    client.release();
  }
});

/**
 * GET /api/greywire/sounds/:id
 * Get a single sound with full settings.
 */
router.get('/:id', authenticate, async (req, res) => {
  const client = await getClient();
  try {
    const result = await client.query(
      `SELECT id, name, description, pedal_settings AS pedalSettings, created_at AS createdAt, updated_at AS updatedAt
       FROM greywire_sounds
       WHERE id = $1 AND user_id = $2`,
      [req.params.id, req.user.id]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ message: 'Sound not found' });
    }
    const sound = {
      ...result.rows[0],
      pedalSettings: typeof result.rows[0].pedalSettings === 'string'
        ? JSON.parse(result.rows[0].pedalSettings)
        : result.rows[0].pedalSettings
    };
    res.json({ sound });
  } catch (err) {
    console.error('Error loading sound:', err);
    res.status(500).json({ message: 'Failed to load sound' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/greywire/sounds
 * Create a new sound.
 * Body: { name, description?, pedalSettings: [{ pedalModel, enabled, parameters }] }
 */
router.post('/', authenticate, async (req, res) => {
  const { name, description, pedalSettings } = req.body;

  if (!name || typeof name !== 'string' || name.trim().length === 0) {
    return res.status(400).json({ message: 'Name is required' });
  }
  if (!pedalSettings || !Array.isArray(pedalSettings)) {
    return res.status(400).json({ message: 'Pedal settings are required' });
  }

  const client = await getClient();
  try {
    const result = await client.query(
      `INSERT INTO greywire_sounds (user_id, name, description, pedal_settings)
       VALUES ($1, $2, $3, $4)`,
      [req.user.id, name.trim(), description?.trim() || null, JSON.stringify(pedalSettings)]
    );

    // Fetch the created sound
    const created = await client.query(
      `SELECT id, name, description, pedal_settings AS pedalSettings, created_at AS createdAt, updated_at AS updatedAt
       FROM greywire_sounds WHERE id = $1`,
      [result.insertId]
    );

    const sound = {
      ...created.rows[0],
      pedalSettings: typeof created.rows[0].pedalSettings === 'string'
        ? JSON.parse(created.rows[0].pedalSettings)
        : created.rows[0].pedalSettings
    };

    res.status(201).json({ sound });
  } catch (err) {
    console.error('Error creating sound:', err);
    res.status(500).json({ message: 'Failed to create sound' });
  } finally {
    client.release();
  }
});

/**
 * PUT /api/greywire/sounds/:id
 * Update a sound.
 * Body: { name?, description?, pedalSettings? }
 */
router.put('/:id', authenticate, async (req, res) => {
  const { name, description, pedalSettings } = req.body;

  const client = await getClient();
  try {
    // Check ownership
    const existing = await client.query(
      'SELECT id FROM greywire_sounds WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.id]
    );
    if (existing.rowCount === 0) {
      return res.status(404).json({ message: 'Sound not found' });
    }

    // Build update query dynamically
    const updates = [];
    const values = [];
    let paramIndex = 1;

    if (name !== undefined) {
      if (typeof name !== 'string' || name.trim().length === 0) {
        return res.status(400).json({ message: 'Name cannot be empty' });
      }
      updates.push(`name = $${paramIndex++}`);
      values.push(name.trim());
    }
    if (description !== undefined) {
      updates.push(`description = $${paramIndex++}`);
      values.push(description?.trim() || null);
    }
    if (pedalSettings !== undefined) {
      if (!Array.isArray(pedalSettings)) {
        return res.status(400).json({ message: 'Pedal settings must be an array' });
      }
      updates.push(`pedal_settings = $${paramIndex++}`);
      values.push(JSON.stringify(pedalSettings));
    }

    if (updates.length === 0) {
      return res.status(400).json({ message: 'No updates provided' });
    }

    values.push(req.params.id);
    await client.query(
      `UPDATE greywire_sounds SET ${updates.join(', ')} WHERE id = $${paramIndex}`,
      values
    );

    // Fetch updated sound
    const updated = await client.query(
      `SELECT id, name, description, pedal_settings AS pedalSettings, created_at AS createdAt, updated_at AS updatedAt
       FROM greywire_sounds WHERE id = $1`,
      [req.params.id]
    );

    const sound = {
      ...updated.rows[0],
      pedalSettings: typeof updated.rows[0].pedalSettings === 'string'
        ? JSON.parse(updated.rows[0].pedalSettings)
        : updated.rows[0].pedalSettings
    };

    res.json({ sound });
  } catch (err) {
    console.error('Error updating sound:', err);
    res.status(500).json({ message: 'Failed to update sound' });
  } finally {
    client.release();
  }
});

/**
 * DELETE /api/greywire/sounds/:id
 * Delete a sound.
 */
router.delete('/:id', authenticate, async (req, res) => {
  const client = await getClient();
  try {
    const result = await client.query(
      'DELETE FROM greywire_sounds WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Sound not found' });
    }
    res.json({ message: 'Sound deleted' });
  } catch (err) {
    console.error('Error deleting sound:', err);
    res.status(500).json({ message: 'Failed to delete sound' });
  } finally {
    client.release();
  }
});

module.exports = router;
