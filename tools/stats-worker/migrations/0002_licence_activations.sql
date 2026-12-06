CREATE TABLE activations (
  key_id TEXT PRIMARY KEY NOT NULL,
  key_hash TEXT,
  account TEXT,
  device TEXT,
  created INTEGER NOT NULL,
  last_transfer INTEGER,
  revoked INTEGER NOT NULL DEFAULT 0,
  gen INTEGER NOT NULL DEFAULT 0,
  expires TEXT
);

CREATE INDEX activations_account ON activations (account, revoked, created) WHERE account IS NOT NULL;
