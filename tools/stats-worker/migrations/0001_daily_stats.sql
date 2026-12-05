CREATE TABLE daily_dedup (
  day TEXT NOT NULL,
  digest TEXT NOT NULL,
  PRIMARY KEY (day, digest)
) WITHOUT ROWID;

CREATE TABLE daily_counts (
  day TEXT NOT NULL,
  dimension TEXT NOT NULL,
  bucket TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, dimension, bucket)
) WITHOUT ROWID;

-- A single write counts a digest once, even when requests arrive concurrently.
-- The view lets the trigger read the dimensions without storing them alongside the digest.
CREATE VIEW daily_visit AS
  SELECT '' AS day, '' AS digest, '' AS version, '' AS channel, '' AS country WHERE 0;

CREATE TRIGGER count_daily_visit INSTEAD OF INSERT ON daily_visit
BEGIN
  INSERT OR IGNORE INTO daily_dedup (day, digest) VALUES (NEW.day, NEW.digest);

  INSERT INTO daily_counts (day, dimension, bucket, count)
  SELECT NEW.day, dimension, bucket, 1
  FROM (
    SELECT 'total' AS dimension, '' AS bucket
    UNION ALL SELECT 'byVersion', NEW.version
    UNION ALL SELECT 'byChannel', NEW.channel
    UNION ALL SELECT 'byCountry', NEW.country
  )
  WHERE changes() = 1
  ON CONFLICT (day, dimension, bucket) DO UPDATE SET count = count + 1;
END;
