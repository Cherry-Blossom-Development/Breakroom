-- Migration 100: Which site each analytics event came from
-- One backend serves Prosaurus and Greywire Studio, and both have a website
-- and apps, so platform alone (web, android, ios) can't tell them apart. Each
-- visit, login and feature touch now records its site too (req.site: the
-- X-Site header from the apps, the host on the web; see
-- backend/utilities/site.js). Sign-ups already have users.signup_site
-- (migration 089). Earlier rows can't be told apart, so they stay Prosaurus.

ALTER TABLE analytics_visits
  ADD COLUMN site ENUM('prosaurus', 'greywire') NOT NULL DEFAULT 'prosaurus' AFTER platform,
  ADD INDEX idx_visits_site (site);

ALTER TABLE analytics_logins
  ADD COLUMN site ENUM('prosaurus', 'greywire') NOT NULL DEFAULT 'prosaurus' AFTER platform,
  ADD INDEX idx_logins_site (site);

ALTER TABLE analytics_feature_usage
  ADD COLUMN site ENUM('prosaurus', 'greywire') NOT NULL DEFAULT 'prosaurus' AFTER platform,
  ADD INDEX idx_feature_usage_site (site);
