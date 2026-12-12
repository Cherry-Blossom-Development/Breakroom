-- Migration 098: Greywire pedal transfers
-- Moving a sold or gifted pedal to its new owner, without asking support.
-- Either side can start one (backend/utilities/pedalTransfers.js):
--   owner     - the owner offers the pedal to a username; the recipient accepts
--   recipient - someone with the serial asks for a claimed pedal; the owner approves
-- When the other side agrees, the pedal moves straight away (a 'transferred'
-- event in greywire_pedal_events) and any other open transfer for it is
-- cancelled. A recipient's request with no answer after 14 days shows on the
-- Greywire admin page, where an admin completes or declines it.

CREATE TABLE greywire_pedal_transfers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  pedal_id INT NOT NULL,
  from_user_id INT NULL,            -- the owner when the transfer started
  to_user_id INT NULL,              -- who gets the pedal
  started_by ENUM('owner', 'recipient') NOT NULL,
  status ENUM('pending', 'completed', 'declined', 'cancelled') NOT NULL DEFAULT 'pending',
  resolved_by INT NULL,             -- who accepted, declined or cancelled (an admin, too)
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at DATETIME NULL,
  INDEX idx_gpt_pedal_status (pedal_id, status),
  INDEX idx_gpt_from_status (from_user_id, status),
  INDEX idx_gpt_to_status (to_user_id, status),
  FOREIGN KEY (pedal_id) REFERENCES greywire_pedals(id) ON DELETE CASCADE,
  FOREIGN KEY (from_user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (to_user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
