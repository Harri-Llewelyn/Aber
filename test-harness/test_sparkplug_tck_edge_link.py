# suite:
#   lanes: unit
#   why: The TCK's alias statements are judged only when the flows send aliases, which the template
#     leaves off. The driver renders the flows with store and forward's link settings set, reads them
#     back from the editor it drives, and holds a run with aliases on to the alias statements passing.
#     Runs without a broker or Node-RED.

"""
sparkplug_tck_edge.py's link settings: `render --aliases --batch-s S` sets store and forward's
METRIC_ALIASES and BATCH_S, and `run` judges the alias statements by what the editor holds.

    python test-harness/test_sparkplug_tck_edge_link.py
"""
import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sparkplug_tck as tck  # noqa: E402  -- after sys.path, by necessity
import sparkplug_tck_edge as edge  # noqa: E402

IDS = dict(edge.DEFAULT_IDS, device="press-01")
UNIQUENESS = "payloads-alias-uniqueness"


def rendered(settings=None):
    return json.loads(edge.render_flows(edge.TEMPLATE.read_text(encoding="utf-8"),
                                        edge.BOOTSTRAP.read_text(encoding="utf-8"), "tck-broker", "1883", IDS,
                                        settings))


class TestTheLinkSettings(unittest.TestCase):

    def test_the_template_sends_names_and_each_reading_as_it_comes(self):
        self.assertEqual(edge.link_settings(rendered()), {"METRIC_ALIASES": "false", "BATCH_S": "0"})

    def test_render_sets_them_in_store_and_forward_and_nowhere_else(self):
        plain, aliased = rendered(), rendered({"METRIC_ALIASES": "true", "BATCH_S": "1"})
        self.assertEqual(edge.link_settings(aliased), {"METRIC_ALIASES": "true", "BATCH_S": "1"})
        changed = [a["id"] for a, b in zip(aliased, plain) if a != b]
        self.assertEqual(changed, [edge.STORE_AND_FORWARD])

    def test_a_setting_store_and_forward_does_not_have_stops_render(self):
        with self.assertRaisesRegex(ValueError, "METRIC_NAMES"):
            rendered({"METRIC_NAMES": "true"})

    def test_the_command_line_renders_them(self):
        with tempfile.TemporaryDirectory() as into, contextlib.redirect_stdout(io.StringIO()):
            code = edge.main(["render", into, "--broker", "tck-broker:1883", "--host-id", "AberTCK",
                              "--aliases", "--batch-s", "5"])
            flows = json.loads((Path(into) / "flows.json").read_text(encoding="utf-8"))
        self.assertEqual(code, 0)
        self.assertEqual(edge.link_settings(flows), {"METRIC_ALIASES": "true", "BATCH_S": "5"})


class TestWhatARunExpects(unittest.TestCase):

    def test_with_aliases_off_the_uniqueness_statement_is_recorded_as_not_run(self):
        self.assertIs(edge.expected_for(False), edge.EXPECTED)
        self.assertEqual(edge.expected_for(False)["SessionEstablishmentTest"][UNIQUENESS][0], tck.NOT_EXECUTED)

    def test_with_aliases_on_it_must_pass_and_nothing_else_moves(self):
        on = edge.expected_for(True)
        self.assertNotIn(UNIQUENESS, on["SessionEstablishmentTest"])
        for test, found in edge.EXPECTED.items():
            self.assertEqual({a: r for a, r in found.items() if a not in edge.ALIASED.get(test, ())}, on[test], test)

    def test_every_statement_aliases_move_is_one_expected_records(self):
        for test, assertions in edge.ALIASED.items():
            for assertion in assertions:
                self.assertIn(assertion, edge.EXPECTED[test], f"{test}: {assertion}")

    def test_the_editor_gives_its_flows_in_either_shape(self):
        flows = rendered({"METRIC_ALIASES": "true"})
        for answer in (flows, {"rev": "1", "flows": flows}):
            editor = edge.Editor("http://editor", request=lambda _m, _p, _b=None, a=answer: a)
            self.assertEqual(edge.link_settings(editor.flows())["METRIC_ALIASES"], "true")


if __name__ == "__main__":
    unittest.main()
