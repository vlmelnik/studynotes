CREATE TABLE licence_nonces (
  device TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (device, nonce)
) WITHOUT ROWID;

CREATE INDEX licence_nonces_expires ON licence_nonces (expires_at);

DROP TRIGGER IF EXISTS licence_revoked_update;
CREATE TRIGGER licence_revoked_update AFTER UPDATE OF revoked ON activations
WHEN NEW.revoked != OLD.revoked
BEGIN
  UPDATE licence_snapshot SET version = version + 1 WHERE id = 1;
END;
