CREATE TABLE activations (
  key_id TEXT PRIMARY KEY NOT NULL,
  key_hash TEXT,
  signed_key TEXT,
  account TEXT,
  device TEXT,
  created INTEGER NOT NULL,
  last_transfer INTEGER,
  revoked INTEGER NOT NULL DEFAULT 0,
  gen INTEGER NOT NULL DEFAULT 0,
  expires TEXT
);

CREATE INDEX activations_account ON activations (account, revoked, created) WHERE account IS NOT NULL;

CREATE TABLE licence_snapshot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL
);
INSERT INTO licence_snapshot (id, version) VALUES (1, 0);

CREATE TRIGGER licence_revoked_insert AFTER INSERT ON activations
WHEN NEW.revoked != 0
BEGIN
  UPDATE licence_snapshot SET version = version + 1 WHERE id = 1;
END;

CREATE TRIGGER licence_revoked_update AFTER UPDATE OF revoked ON activations
BEGIN
  UPDATE licence_snapshot SET version = version + 1 WHERE id = 1;
END;

CREATE TRIGGER licence_generation_update AFTER UPDATE OF gen ON activations
WHEN NEW.gen != OLD.gen
BEGIN
  UPDATE licence_snapshot SET version = version + 1 WHERE id = 1;
END;
