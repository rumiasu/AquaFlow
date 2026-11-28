-- Password accounts created through the invite-only trial registration endpoint.
CREATE TABLE IF NOT EXISTS trial_registered_account (
  account VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  password_hash VARCHAR(60) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_type VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id BIGINT NOT NULL,
  station_id BIGINT DEFAULT NULL,
  invite_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (account),
  UNIQUE KEY uk_trial_registered_identity (user_type, user_id),
  UNIQUE KEY uk_trial_registered_invite (invite_hash),
  CONSTRAINT chk_trial_registered_role CHECK (
    (user_type = 'customer' AND station_id IS NULL)
    OR (user_type = 'staff' AND station_id IS NOT NULL AND station_id > 0)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
