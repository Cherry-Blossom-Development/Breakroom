-- Migration 101: Greywire pedal catalog
-- The Linework pedals as the apps show them on Home: the main pedals with a
-- card each, and the ones still to come in a smaller "Next in the series" row.
-- Read by GET /api/greywire/catalog (public) and edited on the web's Greywire
-- admin page (/api/admin/greywire/catalog). The apps bundle each pedal's
-- illustration and pick it by slug, showing a placeholder for a slug they
-- don't know yet, so a slug shouldn't change once an app has shipped with it.
-- Not linked to greywire_pedals.model, which is free text from build time.

CREATE TABLE greywire_catalog (
  id INT AUTO_INCREMENT PRIMARY KEY,
  slug VARCHAR(40) NOT NULL,          -- [a-z0-9-], e.g. flashover
  name VARCHAR(50) NOT NULL,
  type VARCHAR(80) NOT NULL,          -- e.g. Analog distortion / overdrive
  blurb VARCHAR(500) NOT NULL DEFAULT '',
  status VARCHAR(30) NOT NULL DEFAULT '', -- e.g. Prototyping, Design, Planned
  tier ENUM('main', 'upcoming') NOT NULL DEFAULT 'upcoming',
  sort_order INT NOT NULL DEFAULT 0,
  visible BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_greywire_catalog_slug (slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Worded as on the website (index.html and ideas.html)
INSERT INTO greywire_catalog (slug, name, type, blurb, status, tier, sort_order) VALUES
  ('flashover', 'Flashover', 'Analog distortion / overdrive',
   'A classic op-amp distortion with a tone control, soft or hard clipping, and knobs Switchyard can set for you.',
   'Prototyping', 'main', 1),
  ('switchyard', 'Switchyard', 'Control pedal',
   'Two footswitches, a song and part readout, and a direct connection to your phone. The brain of the board.',
   'Design', 'main', 2),
  ('tap-changer', 'Tap Changer', 'Clean boost',
   'More volume with no change in tone, for solos or for pushing an amp harder.',
   'Planned', 'upcoming', 3),
  ('three-phase', 'Three Phase', 'Phaser',
   'The classic swirl, from a slow sweep to a fast, watery wobble.',
   'Planned', 'upcoming', 4),
  ('rolling-blackout', 'Rolling Blackout', 'Tremolo',
   'Rhythmic volume pulsing, from a gentle throb to a hard chop, like vintage amps.',
   'Planned', 'upcoming', 5),
  ('double-circuit', 'Double Circuit', 'Chorus',
   'Shimmering chorus and wobbling vibrato that make one guitar sound like two.',
   'Planned', 'upcoming', 6);
