ALTER TABLE activations ADD COLUMN last_release INTEGER;

CREATE TABLE orders (
  provider TEXT NOT NULL,
  order_id TEXT NOT NULL,
  key_id TEXT UNIQUE,
  purchase TEXT UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('paid', 'refunded')),
  created INTEGER NOT NULL,
  refunded INTEGER,
  PRIMARY KEY (provider, order_id)
);

-- A refund arriving first leaves a tombstone. Otherwise the revocation and
-- the order change commit together, even if a claim is already in flight.
CREATE TRIGGER refund_licence AFTER UPDATE OF refunded ON orders
WHEN OLD.refunded IS NULL AND NEW.refunded IS NOT NULL AND NEW.key_id IS NOT NULL
BEGIN
  INSERT INTO activations (key_id, created, revoked) VALUES (NEW.key_id, NEW.refunded, 1)
  ON CONFLICT(key_id) DO UPDATE SET revoked = 1;
END;

CREATE TABLE licence_audit (
  action TEXT NOT NULL,
  key_id TEXT NOT NULL,
  created INTEGER NOT NULL
);
