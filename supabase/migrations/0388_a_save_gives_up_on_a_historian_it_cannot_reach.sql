-- 0388: A save gives up on a historian it cannot reach within seconds.
--
-- Since 0385 a save asks the historian, once, which of its devices have never reported a metric, and
-- goes on without the answer when the historian fails. A historian that cannot be reached did not
-- fail soon: postgres_fdw waited for the connect as long as the operating system does, 21 s for an
-- address that drops packets on a Windows laptop's Docker and about two minutes on Linux's defaults,
-- past the 8 s a signed-in call may take. So the save was cancelled, not saved without the warning.
--
--   * timescaledb_server gains connect_timeout 2 and tcp_user_timeout 2000. postgres_fdw (17)
--     connects without blocking and does not apply connect_timeout itself: measured, a connect to an
--     address that drops packets took 21 s with it set. tcp_user_timeout is how long sent data may
--     wait for an acknowledgement, a connect's SYN included, and the kernel applies it: 2 s. So a
--     reader waits 2 s for a historian it cannot reach. connect_timeout is set for a libpq that applies it.
--   * A name that cannot be resolved is not bounded by either: the lookup is the resolver's. 0385
--     asks a historian that failed once in a transaction no more, so a save waits for it once.
--   * Each option is SET when present and ADDed when not, and only when it differs, since any change
--     resets every session's FDW connection. 0001 states only host, port, dbname, sslmode and
--     sslrootcert on each boot, so it leaves these two alone.
--
-- Reasoning: supabase/README.md, "A save gives up on a historian it cannot reach (0388)". Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. The server's timeouts
-- -------------------------------------------------------------------------------------------------
DO $$
DECLARE
  v_want text[] := ARRAY['connect_timeout=2', 'tcp_user_timeout=2000'];
  v_have text[];
  v_opt  text;
  v_alter text[] := '{}';
BEGIN
  SELECT coalesce(s.srvoptions, '{}') INTO v_have FROM pg_foreign_server s WHERE s.srvname = 'timescaledb_server';
  IF NOT FOUND THEN
    RAISE EXCEPTION '0388: there is no timescaledb_server; 0001 declares it';
  END IF;
  FOREACH v_opt IN ARRAY v_want LOOP
    CONTINUE WHEN v_opt = ANY (v_have);
    v_alter := v_alter || format('%s %I %L',
      CASE WHEN EXISTS (SELECT 1 FROM unnest(v_have) o WHERE split_part(o, '=', 1) = split_part(v_opt, '=', 1))
           THEN 'SET' ELSE 'ADD' END,
      split_part(v_opt, '=', 1), split_part(v_opt, '=', 2));
  END LOOP;
  IF cardinality(v_alter) > 0 THEN
    EXECUTE format('ALTER SERVER timescaledb_server OPTIONS (%s)', array_to_string(v_alter, ', '));
  END IF;
END
$$;

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_foreign_server s
                  WHERE s.srvname = 'timescaledb_server'
                    AND s.srvoptions @> ARRAY['connect_timeout=2', 'tcp_user_timeout=2000']) THEN
    RAISE EXCEPTION '0388: timescaledb_server does not wait 2 s for a connect (connect_timeout 2, tcp_user_timeout 2000)';
  END IF;
END
$check$;
