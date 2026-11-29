# suite:
#   lanes: db
#   why: 0347's views of the three lists the dashboard reads a page at a time (Backups, and the
#     Capture page's Captures and Playbacks): each sort key holds what its cell shows, NULL where the
#     cell is a dash; the order the dashboard asks for puts empty cells last both ways, keeps equal
#     rows newest first, and is total, so a longer read from the top repeats and skips nothing. Text
#     sorts in natural order, a status by severity, Off site by the current destination. Each view
#     runs as its reader: Backups for an Administrator only, the Capture lists for the roles their
#     tables admit, nothing for anon, and no role writes them. A replay keeps them.

"""
A paged table sorts on the server (0347).

    python supabase/migrations/test_a_paged_table_sorts_on_the_server.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here. backup_run_list is backup_jobs with each run's backup as one object, and
capture_job_list and playback_job_list are capture_jobs and playback_jobs with the gateway, device
and capture each names. Each carries a sort key for the columns the tables sort by. The dashboard
orders by the chosen key with its empty cells last, then by the list's own order, newest first,
then by id (api.js, pagedOrder()); ORDER below is that order. The rows read are this file's own,
picked out by id, so rows already in the database change nothing: the order is total, and any rows
between two of these keep them in the same order.

The fixtures are written as the tables' owner, and the views are read as PostgREST reads them for
a signed-in person. EVERY TEST ROLLS BACK.
"""
import json
import os
import unittest
import uuid

import psycopg2
import psycopg2.errors

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

MIGRATION = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                         "0347_a_paged_table_sorts_on_the_server.sql")

ADMIN_ID = "a0d17070-0000-4000-8000-0000000347a1"
MANAGER_ID = "a0d17070-0000-4000-8000-0000000347a2"
OPERATOR_ID = "a0d17070-0000-4000-8000-0000000347a3"

PLAYBACK_GATEWAY = "16000000-0000-4000-8000-000000000001"

BACKUP_KEYS = ("sort_when", "sort_status", "origin", "sort_note", "sort_size", "sort_offsite")
JOB_KEYS = ("created_at", "sort_subject", "sort_status", "elapsed_seconds")

DESTINATION = {
    "backup_offsite.endpoint": "https://s3.sort-order.test/",
    "backup_offsite.region": "eu-west-2",
    "backup_offsite.bucket": "aber",
    "backup_offsite.prefix": "site",
    "backup_offsite.access_key_id": "not-a-real-id",
    "backup_offsite.recipient": "age1" + "q" * 58,
}
BASE = "https://s3.sort-order.test/aber/site/"


def order(key, descending, newest):
    """The order the dashboard asks for: the key, empty last, then the list's own, newest first."""
    lead = f"{key} {'DESC' if descending else 'ASC'} NULLS LAST, " if key else ""
    return f"{lead}{newest} DESC, id DESC"


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = psycopg2.connect(
            host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
        self.conn.autocommit = False
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regclass('public.backup_run_list') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0347 is not applied to this database")
        self.person(ADMIN_ID, "Administrator")
        self.person(MANAGER_ID, "Shopfloor_Manager")
        self.person(OPERATOR_ID, "Operator")
        self.n = 0

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    # ---- people ------------------------------------------------------------------------------
    def person(self, user_id, role):
        self.cur.execute(
            "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
            " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
            (user_id, f"{user_id}@sort-order.test"))
        self.cur.execute(
            "INSERT INTO public.user_roles (user_id, role_id)"
            " SELECT %s, id FROM public.roles WHERE name = %s ON CONFLICT DO NOTHING;", (user_id, role))

    def as_person(self, user_id, sql, args=(), role="authenticated"):
        """Run `sql` as PostgREST would for a token naming `user_id` (or as anon). A refusal rolls
        back to the savepoint, so the test can go on, and is raised."""
        self.cur.execute("SAVEPOINT sort_order_call;")
        try:
            self.cur.execute("SELECT set_config('role', %s, true);", (role,))
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                             (json.dumps({"sub": user_id, "role": role}),))
            self.cur.execute(sql, args)
            rows = self.cur.fetchall() if self.cur.description else None
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT sort_order_call;")
            raise
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT sort_order_call;")
        return rows

    def listed(self, view, ids, key=None, descending=False, columns="id", user=ADMIN_ID, limit=None):
        """`columns` of the rows of `view` with these ids, in the dashboard's order, as `user` reads them."""
        newest = "finished_at" if view == "backup_run_list" else "created_at"
        tail = f" LIMIT {int(limit)}" if limit is not None else ""
        return self.as_person(
            user, f"SELECT {columns} FROM public.{view} WHERE id = ANY(%s::uuid[])"
                  f" ORDER BY {order(key, descending, newest)}{tail};", (list(ids),))


class Backups(Base):
    """backup_run_list: a run, its backup, and what each column shows."""

    def backup_run(self, status="COMPLETED", note=None, origin="scheduled", hours=1, size=None,
            offsite="PENDING", location=None, pruned=False, at=None):
        """A finished run `hours` ago; a completed one has a backup of `size` unless it is pruned."""
        self.n += 1
        run_id = str(uuid.uuid4())
        finished = at or f"{hours} hours"
        self.cur.execute(
            "INSERT INTO public.backup_jobs (id, origin, status, note, created_at, started_at, finished_at, error)"
            " VALUES (%s, %s, %s, %s, now() - %s::interval - interval '10 minutes',"
            "         now() - %s::interval - interval '5 minutes', now() - %s::interval,"
            "         CASE WHEN %s = 'FAILED' THEN 'the dump was refused' END);",
            (run_id, origin, status, note, finished, finished, finished, status))
        if status == "COMPLETED":
            backup_id = str(uuid.uuid4())
            if not pruned:
                self.cur.execute(
                    "INSERT INTO public.backups (id, stamp, origin, note, job_id, location, size_bytes, taken_at,"
                    "                            offsite_state, offsite_location)"
                    " VALUES (%s, %s, %s, %s, %s, %s, %s, now() - %s::interval - interval '4 minutes', %s, %s);",
                    (backup_id, f"20010101T{self.n:06d}Z", origin, note, run_id, f"/backups/sort-order-{self.n}",
                     size or 0, finished, offsite, location))
            self.cur.execute("UPDATE public.backup_jobs SET backup_id = %s WHERE id = %s;", (backup_id, run_id))
        return run_id

    def key(self, run_id, column):
        return self.listed("backup_run_list", [run_id], columns=column)[0][0]

    def destination(self):
        for key, value in DESTINATION.items():
            self.cur.execute("UPDATE public.system_settings SET value = to_jsonb(%s::text) WHERE key = %s;", (value, key))
            self.assertEqual(self.cur.rowcount, 1, f"system_settings has no {key}")
        self.cur.execute("SELECT 1 FROM vault.secrets WHERE name = 'backup_offsite_secret_access_key';")
        if not self.cur.fetchone():
            self.cur.execute("SELECT vault.create_secret('not-a-real-key', 'backup_offsite_secret_access_key');")

    def no_destination(self):
        self.cur.execute("UPDATE public.system_settings SET value = to_jsonb(''::text) WHERE key = 'backup_offsite.endpoint';")

    # ---- the row ------------------------------------------------------------------------------
    def test_a_run_carries_the_backup_it_took_as_one_object_with_every_column_of_backups(self):
        taken = self.backup_run(size=2048, note="before the upgrade")
        failed = self.backup_run(status="FAILED")
        pruned = self.backup_run(pruned=True)
        self.cur.execute("SELECT column_name FROM information_schema.columns"
                         " WHERE table_schema = 'public' AND table_name = 'backups';")
        columns = {name for (name,) in self.cur.fetchall()}
        rows = {r[0]: r[1] for r in self.listed("backup_run_list", [taken, failed, pruned], columns="id::text, backup")}
        self.assertEqual(set(rows[taken]), columns)
        self.assertEqual((rows[taken]["job_id"], rows[taken]["size_bytes"], rows[taken]["note"]),
                         (taken, 2048, "before the upgrade"))
        self.assertIsNone(rows[failed], "a failed run took no backup")
        self.assertIsNone(rows[pruned], "a pruned backup is gone; its run stays")

    def test_each_run_is_listed_once(self):
        ids = [self.backup_run(size=n) for n in range(1, 6)]
        self.assertEqual(len(self.listed("backup_run_list", ids)), 5)

    def test_the_run_s_own_columns_follow_the_keys(self):
        """The table's columns come last, so a column added to backup_jobs joins the view at its end."""
        self.cur.execute("SELECT attname FROM pg_attribute WHERE attrelid = 'public.backup_run_list'::regclass"
                         " AND attnum > 0 AND NOT attisdropped ORDER BY attnum;")
        names = [name for (name,) in self.cur.fetchall()]
        self.cur.execute("SELECT attname FROM pg_attribute WHERE attrelid = 'public.backup_jobs'::regclass"
                         " AND attnum > 0 AND NOT attisdropped ORDER BY attnum;")
        table = [name for (name,) in self.cur.fetchall()]
        self.assertEqual(names[-len(table):], table)
        self.assertEqual(names[:-len(table)],
                         ["sort_when", "sort_status", "sort_note", "sort_size", "sort_offsite", "backup"])

    # ---- each key -----------------------------------------------------------------------------
    def test_when_is_the_backup_s_time_or_once_pruned_the_start_and_for_any_other_run_its_end(self):
        taken, pruned, failed = self.backup_run(hours=2), self.backup_run(hours=3, pruned=True), self.backup_run(status="FAILED", hours=4)
        self.cur.execute(
            "SELECT j.id::text, coalesce(b.taken_at, CASE WHEN j.status = 'COMPLETED' THEN j.started_at"
            "       ELSE j.finished_at END)"
            "  FROM public.backup_jobs j LEFT JOIN public.backups b ON b.job_id = j.id WHERE j.id = ANY(%s::uuid[]);",
            ([taken, pruned, failed],))
        expected = dict(self.cur.fetchall())
        self.cur.execute("SELECT started_at FROM public.backup_jobs WHERE id = %s;", (pruned,))
        self.assertEqual(expected[pruned], self.cur.fetchone()[0])
        for run_id in (taken, pruned, failed):
            self.assertEqual(self.key(run_id, "sort_when"), expected[run_id])

    def test_status_ranks_as_the_badge_failed_then_cancelled_then_completed(self):
        ids = {status: self.backup_run(status=status) for status in ("COMPLETED", "CANCELLED", "FAILED")}
        self.assertEqual({s: self.key(i, "sort_status") for s, i in ids.items()},
                         {"FAILED": 0, "CANCELLED": 1, "COMPLETED": 2})

    def test_a_blank_note_is_an_empty_cell(self):
        for note in (None, "", "   "):
            with self.subTest(note=note):
                self.assertIsNone(self.key(self.backup_run(note=note), "sort_note"))

    def test_text_sorts_in_natural_order_blind_to_case_and_accents(self):
        notes = ["Line 10", "line 9", "Line 2", "Éclair", "alpha", "Zed"]
        ids = {self.backup_run(note=note, hours=i + 1): note for i, note in enumerate(notes)}
        self.assertEqual([ids[r] for (r,) in self.listed("backup_run_list", ids, "sort_note", columns="id::text")],
                         ["alpha", "Éclair", "Line 2", "line 9", "Line 10", "Zed"])

    def test_size_is_the_backup_s_and_a_run_without_one_is_empty(self):
        self.assertEqual(self.key(self.backup_run(size=5 * 1024 ** 3), "sort_size"), 5 * 1024 ** 3)
        self.assertIsNone(self.key(self.backup_run(status="FAILED"), "sort_size"))
        self.assertIsNone(self.key(self.backup_run(pruned=True), "sort_size"))

    def test_off_site_without_a_destination_is_copied_or_a_dash(self):
        self.no_destination()
        copied = self.backup_run(offsite="COPIED", location="https://s3.old.test/aber/site/x/")
        waiting, failing, none = self.backup_run(offsite="PENDING"), self.backup_run(offsite="FAILED"), self.backup_run(status="FAILED")
        self.assertEqual([self.key(r, "sort_offsite") for r in (copied, waiting, failing, none)], [2, None, None, None])

    def test_off_site_with_a_destination_counts_only_a_copy_there(self):
        self.destination()
        here = self.backup_run(offsite="COPIED", location=BASE + "20261129T100000Z/")
        elsewhere = self.backup_run(offsite="COPIED", location="https://s3.old.test/aber/site/x/")
        waiting, failing, none = self.backup_run(offsite="PENDING"), self.backup_run(offsite="FAILED"), self.backup_run(status="FAILED")
        self.assertEqual([self.key(r, "sort_offsite") for r in (here, elsewhere, waiting, failing, none)],
                         [2, 1, 1, 0, None])

    # ---- the order ----------------------------------------------------------------------------
    def fixtures(self):
        """Runs across every key, with ties and empty cells in each: newest first, one an hour."""
        specs = [
            dict(status="COMPLETED", note="Line 10", size=300, offsite="COPIED", location=BASE + "a/"),
            dict(status="FAILED", note=None),
            dict(status="COMPLETED", note="line 9", size=300, offsite="FAILED", origin="requested"),
            dict(status="CANCELLED", note="Line 10"),
            dict(status="COMPLETED", note=None, size=100, offsite="PENDING"),
            dict(status="COMPLETED", note="alpha", size=300, offsite="COPIED", location=BASE + "b/", origin="requested"),
            dict(status="COMPLETED", pruned=True, note="pruned"),
            dict(status="FAILED", note="alpha"),
        ]
        return [self.backup_run(hours=i + 1, **spec) for i, spec in enumerate(specs)]

    def test_with_no_sort_the_list_is_newest_first(self):
        ids = self.fixtures()
        self.assertEqual([r for (r,) in self.listed("backup_run_list", ids, columns="id::text")], ids)

    def test_every_key_puts_empty_cells_last_in_both_directions(self):
        self.destination()
        ids = self.fixtures()
        for key in BACKUP_KEYS:
            for descending in (False, True):
                with self.subTest(key=key, descending=descending):
                    values = [v for (v,) in self.listed("backup_run_list", ids, key, descending, columns=key)]
                    present = [v for v in values if v is not None]
                    self.assertEqual(values, present + [None] * (len(values) - len(present)))
                    self.assertEqual(present, sorted(present, reverse=descending) if key != "sort_note" else present)

    def test_equal_rows_keep_the_newest_first_in_both_directions(self):
        ids = self.fixtures()
        size_300 = [ids[0], ids[2], ids[5]]
        for descending in (False, True):
            with self.subTest(descending=descending):
                listed = [r for (r,) in self.listed("backup_run_list", ids, "sort_size", descending, columns="id::text")]
                self.assertEqual([r for r in listed if r in size_300], size_300)

    def test_runs_that_ended_together_are_ordered_by_id(self):
        same = [self.backup_run(status="FAILED", at="7 hours") for _ in range(4)]
        self.cur.execute("UPDATE public.backup_jobs SET finished_at = (SELECT finished_at FROM public.backup_jobs"
                         " WHERE id = %s) WHERE id = ANY(%s::uuid[]);", (same[0], same))
        listed = [r for (r,) in self.listed("backup_run_list", same, "sort_status", columns="id::text")]
        self.assertEqual(listed, sorted(same, reverse=True))

    def test_a_longer_read_from_the_top_repeats_and_skips_nothing(self):
        self.destination()
        ids = self.fixtures()
        for key in (None,) + BACKUP_KEYS:
            for descending in (False, True):
                whole = [r for (r,) in self.listed("backup_run_list", ids, key, descending, columns="id::text")]
                self.assertEqual(sorted(whole), sorted(ids))
                for limit in range(1, len(ids) + 1):
                    with self.subTest(key=key, descending=descending, limit=limit):
                        page = self.listed("backup_run_list", ids, key, descending, columns="id::text", limit=limit)
                        self.assertEqual([r for (r,) in page], whole[:limit])

    # ---- who reads it -------------------------------------------------------------------------
    def test_only_an_administrator_reads_a_run(self):
        run_id = self.backup_run(size=10)
        self.assertEqual(len(self.listed("backup_run_list", [run_id])), 1)
        for user in (MANAGER_ID, OPERATOR_ID):
            with self.subTest(user=user):
                self.assertEqual(self.listed("backup_run_list", [run_id], user=user), [])
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
            self.as_person(ADMIN_ID, "SELECT * FROM public.backup_run_list;", role="anon")


class Jobs(Base):
    """capture_job_list and playback_job_list: a job, what it names, and what each column shows."""

    def gateway(self, name, archived=False):
        gid = str(uuid.uuid4())
        self.cur.execute(
            "INSERT INTO public.gateways (id, name, location_scope, deployment, is_simulated, is_shadow, is_archived)"
            " VALUES (%s, %s, 'cell', 'remote', false, false, %s) RETURNING sparkplug_id;", (gid, name, archived))
        return gid, self.cur.fetchone()[0]

    def device(self, name, gateway_id, archived=False):
        did = str(uuid.uuid4())
        self.cur.execute("INSERT INTO public.devices (id, name, gateway_id) VALUES (%s, %s, %s) RETURNING sparkplug_id;",
                         (did, name, gateway_id))
        wire = self.cur.fetchone()[0]
        if archived:
            self.cur.execute("UPDATE public.devices SET is_archived = true WHERE id = %s;", (did,))
        return did, wire

    def capture_job(self, gateway, device=None, status="COMPLETED", minutes=1, elapsed=60):
        self.n += 1
        jid = str(uuid.uuid4())
        (gid, gwire), (did, dwire) = gateway, device or (None, None)
        subject = dwire or gwire
        self.cur.execute(
            "INSERT INTO public.capture_jobs (id, subject_kind, gateway_id, device_id, sparkplug_group, edge_node_id,"
            " device_sparkplug_id, subject_sparkplug_id, storage_path, status, elapsed_seconds, created_at, finished_at)"
            " VALUES (%s, %s, %s, %s, 'Aber', %s, %s, %s, %s, %s, %s, now() - %s * interval '1 minute',"
            "         now() - %s * interval '1 minute' + interval '30 seconds');",
            (jid, "device" if did else "gateway", gid, did, gwire, dwire, subject, f"{subject}/capture.json",
             status, elapsed, minutes, minutes))
        return jid

    def capture(self, gateway, device=None):
        (gid, gwire), (did, dwire) = gateway, device or (None, None)
        self.cur.execute(
            "INSERT INTO public.captures (subject_kind, gateway_id, device_id, subject_sparkplug_id, storage_path,"
            " size_bytes, message_count) VALUES (%s, %s, %s, %s, %s, 1, 1) RETURNING id;",
            ("device" if did else "gateway", None if did else gid, did, dwire or gwire, f"{dwire or gwire}/capture.json"))
        return self.cur.fetchone()[0]

    def playback_job(self, capture_id=None, path="dev000000000000400080000/capture.json", status="COMPLETED", minutes=1):
        jid = str(uuid.uuid4())
        self.cur.execute(
            "INSERT INTO public.playback_jobs (id, capture_id, capture_storage_path, target_gateway_id,"
            " target_edge_node_id, sparkplug_group, status, elapsed_seconds, created_at, finished_at)"
            " SELECT %s, %s, %s, id, sparkplug_id, 'Aber', %s, 40, now() - %s * interval '1 minute',"
            "        now() - %s * interval '1 minute' + interval '30 seconds'"
            "   FROM public.gateways WHERE id = %s;",
            (jid, capture_id, path, status, minutes, minutes, PLAYBACK_GATEWAY))
        self.assertEqual(self.cur.rowcount, 1, "the Playback gateway is missing")
        return jid

    def test_a_recording_names_its_gateway_and_device_as_the_embed_did(self):
        line = self.gateway("Line 1 Gateway")
        spindle = self.device("CNC Spindle", line[0])
        of_gateway, of_device = self.capture_job(line), self.capture_job(line, spindle)
        rows = {r[0]: r[1:] for r in self.listed("capture_job_list", [of_gateway, of_device],
                                                  columns="id::text, sort_subject, gateways, devices")}
        self.assertEqual(rows[of_gateway], ("Line 1 Gateway", {"name": "Line 1 Gateway", "sparkplug_id": line[1]}, None))
        self.assertEqual(rows[of_device], ("CNC Spindle", {"name": "Line 1 Gateway", "sparkplug_id": line[1]},
                                           {"name": "CNC Spindle", "sparkplug_id": spindle[1]}))

    def test_a_playback_names_its_target_and_its_capture_as_the_embed_did(self):
        line = self.gateway("Line 1 Gateway")
        capture_id = self.capture(line)
        job = self.playback_job(capture_id, path=f"{line[1]}/capture.json")
        self.cur.execute("SELECT name, sparkplug_id FROM public.gateways WHERE id = %s;", (PLAYBACK_GATEWAY,))
        name, wire = self.cur.fetchone()
        self.assertEqual(self.listed("playback_job_list", [job], columns="gateways, captures")[0],
                         ({"name": name, "sparkplug_id": wire}, {"note": None, "subject_sparkplug_id": line[1]}))

    def test_a_played_back_subject_is_named_as_the_capture_page_names_it(self):
        line = self.gateway("Line 1 Gateway")
        spindle = self.device("CNC Spindle", line[0])
        gone = self.device("Old Press", line[0], archived=True)
        retired = self.gateway("Retired Gateway", archived=True)
        named = {
            self.playback_job(self.capture(line, spindle), path=f"{spindle[1]}/capture.json"): "CNC Spindle",
            # A deleted capture leaves its path, whose first segment is the subject.
            self.playback_job(None, path=f"{line[1]}/capture.json"): "Line 1 Gateway",
            # The page lists no archived subject, so the cell shows the id, and so does the key.
            self.playback_job(None, path=f"{gone[1]}/capture.json"): gone[1],
            self.playback_job(None, path=f"{retired[1]}/capture.json"): retired[1],
            self.playback_job(None, path="dev999999999999400080000/capture.json"): "dev999999999999400080000",
        }
        rows = dict(self.listed("playback_job_list", named, columns="id::text, sort_subject"))
        self.assertEqual(rows, named)

    def test_status_ranks_failed_then_cancelled_or_stopped_then_completed(self):
        line = self.gateway("Line 1 Gateway")
        for view, make in (("capture_job_list", lambda s: self.capture_job(line, status=s)),
                           ("playback_job_list", lambda s: self.playback_job(status=s))):
            ids = {status: make(status) for status in ("COMPLETED", "CANCELLED", "FAILED")}
            with self.subTest(view=view):
                ranks = {s: self.listed(view, [i], columns="sort_status")[0][0] for s, i in ids.items()}
                self.assertEqual(ranks, {"FAILED": 0, "CANCELLED": 1, "COMPLETED": 2})

    def test_subjects_sort_in_natural_order_and_equal_ones_newest_first(self):
        names = ["Press 10", "press 9", "Press 2", "Annealer"]
        gateways = [self.gateway(name) for name in names]
        jobs = {self.capture_job(g, minutes=i + 1): name for i, (g, name) in enumerate(zip(gateways, names))}
        twin = self.capture_job(gateways[2], minutes=9)
        listed = [r for (r,) in self.listed("capture_job_list", list(jobs) + [twin], "sort_subject", columns="id::text")]
        self.assertEqual([jobs.get(r, "twin") for r in listed], ["Annealer", "Press 2", "twin", "press 9", "Press 10"])
        listed = [r for (r,) in self.listed("capture_job_list", list(jobs) + [twin], "sort_subject", True, columns="id::text")]
        self.assertEqual([jobs.get(r, "twin") for r in listed], ["Press 10", "press 9", "Press 2", "twin", "Annealer"])

    def test_a_longer_read_from_the_top_repeats_and_skips_nothing(self):
        line, other = self.gateway("Line 1 Gateway"), self.gateway("Annealer")
        ids = [self.capture_job(g, status=s, minutes=m, elapsed=e) for g, s, m, e in (
            (line, "COMPLETED", 1, 60), (other, "FAILED", 2, 5), (line, "CANCELLED", 3, 60),
            (other, "COMPLETED", 4, 600), (line, "FAILED", 5, 5), (other, "COMPLETED", 6, 60))]
        for key in (None,) + JOB_KEYS:
            for descending in (False, True):
                whole = [r for (r,) in self.listed("capture_job_list", ids, key, descending, columns="id::text")]
                self.assertEqual(sorted(whole), sorted(ids))
                for limit in range(1, len(ids) + 1):
                    with self.subTest(key=key, descending=descending, limit=limit):
                        page = self.listed("capture_job_list", ids, key, descending, columns="id::text", limit=limit)
                        self.assertEqual([r for (r,) in page], whole[:limit])

    def test_the_capture_lists_are_read_by_the_roles_their_tables_admit(self):
        line = self.gateway("Line 1 Gateway")
        capture_job, playback_job = self.capture_job(line), self.playback_job()
        for view, job in (("capture_job_list", capture_job), ("playback_job_list", playback_job)):
            with self.subTest(view=view):
                self.assertEqual(len(self.listed(view, [job], user=ADMIN_ID)), 1)
                self.assertEqual(len(self.listed(view, [job], user=MANAGER_ID)), 1)
                self.assertEqual(self.listed(view, [job], user=OPERATOR_ID), [])
                with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
                    self.as_person(ADMIN_ID, f"SELECT * FROM public.{view};", role="anon")


class TheViews(Base):
    VIEWS = ("backup_run_list", "capture_job_list", "playback_job_list")

    def test_each_runs_as_its_reader(self):
        for view in self.VIEWS:
            with self.subTest(view=view):
                self.cur.execute("SELECT reloptions FROM pg_class WHERE oid = %s::regclass;", (f"public.{view}",))
                self.assertIn("security_invoker=true", self.cur.fetchone()[0])

    def test_no_role_writes_them(self):
        """No role holds a write, and a write is refused: a view over a join is not updatable either."""
        refused = (psycopg2.errors.InsufficientPrivilege, psycopg2.errors.ObjectNotInPrerequisiteState)
        for view in self.VIEWS:
            for role, user_id in (("authenticated", ADMIN_ID), ("service_role", ADMIN_ID), ("anon", OPERATOR_ID)):
                with self.subTest(view=view, role=role):
                    self.cur.execute("SELECT has_table_privilege(%s, %s, 'INSERT, UPDATE, DELETE, TRUNCATE');",
                                     (role, f"public.{view}"))
                    self.assertFalse(self.cur.fetchone()[0])
                for sql in (f"UPDATE public.{view} SET id = id;", f"DELETE FROM public.{view};"):
                    with self.subTest(view=view, role=role, sql=sql):
                        with self.assertRaises(refused):
                            self.as_person(user_id, sql, role=role)

    def test_a_replay_keeps_the_views_their_grants_and_their_order(self):
        with open(MIGRATION, encoding="utf-8") as migration:
            self.cur.execute(migration.read())
        for view in self.VIEWS:
            with self.subTest(view=view):
                self.cur.execute("SELECT has_table_privilege('authenticated', %s, 'SELECT'),"
                                 " has_table_privilege('anon', %s, 'SELECT');", (f"public.{view}",) * 2)
                self.assertEqual(self.cur.fetchone(), (True, False))
        self.cur.execute("SELECT string_agg(x, ' | ' ORDER BY x COLLATE public.natural_sort)"
                         " FROM (VALUES ('Line 10'), ('Line 9')) v(x);")
        self.assertEqual(self.cur.fetchone()[0], "Line 9 | Line 10")


if __name__ == "__main__":
    unittest.main(verbosity=2)
