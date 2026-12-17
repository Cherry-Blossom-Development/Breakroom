-- Migration 099: Which app each push token belongs to
-- The Prosaurus and Greywire Studio apps share accounts, so one user can have
-- both installed. Each token now records its app (the X-Site the app sends
-- when it registers the token), and the backend sends a site's notifications
-- only to that site's app: a Greywire room message doesn't ping the Prosaurus
-- app. DMs and friend requests, which both sites share, still go to both.
-- Every token registered so far came from the Prosaurus apps.

ALTER TABLE user_fcm_tokens
  ADD COLUMN app ENUM('prosaurus', 'greywire') NOT NULL DEFAULT 'prosaurus' AFTER fcm_token,
  ADD INDEX idx_user_fcm_tokens_user_app (user_id, app);
