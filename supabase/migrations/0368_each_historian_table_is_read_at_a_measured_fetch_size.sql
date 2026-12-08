-- 0368: Each historian table is read at a measured fetch size.
--
-- postgres_fdw brings a foreign table's rows across 100 at a time unless the table says otherwise,
-- one round trip to the historian for each 100. 0001 set the device rollups to 10,000 and 0364 the
-- one-minute rollup. The raw readings, the 5-minute and hourly rollups, the latest values and the
-- state rollups still fetched 100 at a time: an export's 50,000 raw rows took 500 round trips.
--
--   * Each table's common reads were measured at 100, 1,000 and 10,000 rows a fetch, for time and
--     for the platform's memory, and each table is set to the size that won.
--   * The raw readings and the latest values fetch 1,000: their rows carry a reading's text, a fetch
--     holds all its rows on the platform at once, and 10,000 gained them little. The rollups fetch
--     10,000.
--   * Only where the table does not already say so, so a second boot changes nothing.
--
-- Reasoning: supabase/README.md, "Each historian table is read at a measured fetch size (0368)".
-- Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. The fetch sizes
-- -------------------------------------------------------------------------------------------------
-- SET where the table has a size, ADD where it has none: each refuses the other case.
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_foreign_table t
                  WHERE t.ftrelid = 'timescale.telemetry'::regclass AND 'fetch_size=1000' = ANY (t.ftoptions)) THEN
    IF EXISTS (SELECT 1 FROM pg_foreign_table t, unnest(t.ftoptions) o
                WHERE t.ftrelid = 'timescale.telemetry'::regclass AND starts_with(o, 'fetch_size=')) THEN
      ALTER FOREIGN TABLE timescale.telemetry OPTIONS (SET fetch_size '1000');
    ELSE
      ALTER FOREIGN TABLE timescale.telemetry OPTIONS (ADD fetch_size '1000');
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_foreign_table t
                  WHERE t.ftrelid = 'timescale.telemetry_5m'::regclass AND 'fetch_size=10000' = ANY (t.ftoptions)) THEN
    IF EXISTS (SELECT 1 FROM pg_foreign_table t, unnest(t.ftoptions) o
                WHERE t.ftrelid = 'timescale.telemetry_5m'::regclass AND starts_with(o, 'fetch_size=')) THEN
      ALTER FOREIGN TABLE timescale.telemetry_5m OPTIONS (SET fetch_size '10000');
    ELSE
      ALTER FOREIGN TABLE timescale.telemetry_5m OPTIONS (ADD fetch_size '10000');
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_foreign_table t
                  WHERE t.ftrelid = 'timescale.telemetry_1h'::regclass AND 'fetch_size=10000' = ANY (t.ftoptions)) THEN
    IF EXISTS (SELECT 1 FROM pg_foreign_table t, unnest(t.ftoptions) o
                WHERE t.ftrelid = 'timescale.telemetry_1h'::regclass AND starts_with(o, 'fetch_size=')) THEN
      ALTER FOREIGN TABLE timescale.telemetry_1h OPTIONS (SET fetch_size '10000');
    ELSE
      ALTER FOREIGN TABLE timescale.telemetry_1h OPTIONS (ADD fetch_size '10000');
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_foreign_table t
                  WHERE t.ftrelid = 'timescale.telemetry_latest'::regclass AND 'fetch_size=1000' = ANY (t.ftoptions)) THEN
    IF EXISTS (SELECT 1 FROM pg_foreign_table t, unnest(t.ftoptions) o
                WHERE t.ftrelid = 'timescale.telemetry_latest'::regclass AND starts_with(o, 'fetch_size=')) THEN
      ALTER FOREIGN TABLE timescale.telemetry_latest OPTIONS (SET fetch_size '1000');
    ELSE
      ALTER FOREIGN TABLE timescale.telemetry_latest OPTIONS (ADD fetch_size '1000');
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_foreign_table t
                  WHERE t.ftrelid = 'timescale.telemetry_state_1m'::regclass AND 'fetch_size=10000' = ANY (t.ftoptions)) THEN
    IF EXISTS (SELECT 1 FROM pg_foreign_table t, unnest(t.ftoptions) o
                WHERE t.ftrelid = 'timescale.telemetry_state_1m'::regclass AND starts_with(o, 'fetch_size=')) THEN
      ALTER FOREIGN TABLE timescale.telemetry_state_1m OPTIONS (SET fetch_size '10000');
    ELSE
      ALTER FOREIGN TABLE timescale.telemetry_state_1m OPTIONS (ADD fetch_size '10000');
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_foreign_table t
                  WHERE t.ftrelid = 'timescale.telemetry_state_5m'::regclass AND 'fetch_size=10000' = ANY (t.ftoptions)) THEN
    IF EXISTS (SELECT 1 FROM pg_foreign_table t, unnest(t.ftoptions) o
                WHERE t.ftrelid = 'timescale.telemetry_state_5m'::regclass AND starts_with(o, 'fetch_size=')) THEN
      ALTER FOREIGN TABLE timescale.telemetry_state_5m OPTIONS (SET fetch_size '10000');
    ELSE
      ALTER FOREIGN TABLE timescale.telemetry_state_5m OPTIONS (ADD fetch_size '10000');
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_foreign_table t
                  WHERE t.ftrelid = 'timescale.telemetry_state_1h'::regclass AND 'fetch_size=10000' = ANY (t.ftoptions)) THEN
    IF EXISTS (SELECT 1 FROM pg_foreign_table t, unnest(t.ftoptions) o
                WHERE t.ftrelid = 'timescale.telemetry_state_1h'::regclass AND starts_with(o, 'fetch_size=')) THEN
      ALTER FOREIGN TABLE timescale.telemetry_state_1h OPTIONS (SET fetch_size '10000');
    ELSE
      ALTER FOREIGN TABLE timescale.telemetry_state_1h OPTIONS (ADD fetch_size '10000');
    END IF;
  END IF;
END
$guard$;

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v record;
BEGIN
  FOR v IN SELECT t.name, t.size
             FROM (VALUES ('timescale.telemetry', '1000'),
                          ('timescale.telemetry_5m', '10000'),
                          ('timescale.telemetry_1h', '10000'),
                          ('timescale.telemetry_latest', '1000'),
                          ('timescale.telemetry_state_1m', '10000'),
                          ('timescale.telemetry_state_5m', '10000'),
                          ('timescale.telemetry_state_1h', '10000')) AS t(name, size) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_foreign_table f
                    WHERE f.ftrelid = v.name::regclass AND ('fetch_size=' || v.size) = ANY (f.ftoptions)) THEN
      RAISE EXCEPTION '0368: % does not fetch % rows at a time', v.name, v.size;
    END IF;
  END LOOP;
END
$check$;
