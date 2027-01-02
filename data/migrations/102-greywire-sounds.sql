-- Migration 102: Greywire sounds (user-saved pedal presets)
-- A "sound" is a named configuration of pedal settings. Users save sounds to
-- recall later, share with bandmates, or (eventually) sync to Switchyard.

-- Static pedal parameter definitions. Each pedal has its own set of knobs,
-- toggles, and selectors. The apps use this to render controls in the UI.
CREATE TABLE greywire_pedal_definitions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  model VARCHAR(50) NOT NULL,           -- "flashover", "switchyard", etc.
  display_name VARCHAR(100) NOT NULL,   -- "Flashover", "Switchyard"
  parameters JSON NOT NULL,             -- Array of { key, displayName, type, minValue?, maxValue?, options? }
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pedal_definitions_model (model)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- User's saved sounds
CREATE TABLE greywire_sounds (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  name VARCHAR(100) NOT NULL,
  description TEXT,
  pedal_settings JSON NOT NULL,         -- Array of { pedalModel, enabled, parameters: { key: value } }
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_sounds_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Seed pedal definitions with their parameters
INSERT INTO greywire_pedal_definitions (model, display_name, parameters, sort_order) VALUES
  ('flashover', 'Flashover', JSON_ARRAY(
    JSON_OBJECT('key', 'gain', 'displayName', 'Gain', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'tone', 'displayName', 'Tone', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'level', 'displayName', 'Level', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'mode', 'displayName', 'Mode', 'type', 'selector', 'options', JSON_ARRAY('clean', 'crunch', 'high'))
  ), 1),
  ('switchyard', 'Switchyard', JSON_ARRAY(
    JSON_OBJECT('key', 'master', 'displayName', 'Master', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'scene', 'displayName', 'Scene', 'type', 'selector', 'options', JSON_ARRAY('A', 'B', 'C', 'D'))
  ), 2),
  ('tap-changer', 'Tap Changer', JSON_ARRAY(
    JSON_OBJECT('key', 'time', 'displayName', 'Time', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'feedback', 'displayName', 'Feedback', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'mix', 'displayName', 'Mix', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'tap', 'displayName', 'Tap', 'type', 'toggle'),
    JSON_OBJECT('key', 'subdivision', 'displayName', 'Subdivision', 'type', 'selector', 'options', JSON_ARRAY('quarter', 'eighth', 'dotted', 'triplet'))
  ), 3),
  ('three-phase', 'Three Phase', JSON_ARRAY(
    JSON_OBJECT('key', 'speed', 'displayName', 'Speed', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'depth', 'displayName', 'Depth', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'mix', 'displayName', 'Mix', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'wave', 'displayName', 'Wave', 'type', 'selector', 'options', JSON_ARRAY('sine', 'triangle', 'square'))
  ), 4),
  ('rolling-blackout', 'Rolling Blackout', JSON_ARRAY(
    JSON_OBJECT('key', 'sustain', 'displayName', 'Sustain', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'tone', 'displayName', 'Tone', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'attack', 'displayName', 'Attack', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'level', 'displayName', 'Level', 'type', 'knob', 'minValue', 0, 'maxValue', 10)
  ), 5),
  ('double-circuit', 'Double Circuit', JSON_ARRAY(
    JSON_OBJECT('key', 'gain', 'displayName', 'Gain', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'bass', 'displayName', 'Bass', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'mid', 'displayName', 'Mid', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'treble', 'displayName', 'Treble', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'level', 'displayName', 'Level', 'type', 'knob', 'minValue', 0, 'maxValue', 10),
    JSON_OBJECT('key', 'boost', 'displayName', 'Boost', 'type', 'toggle')
  ), 6);
