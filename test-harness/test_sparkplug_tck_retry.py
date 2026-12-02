# suite:
#   lanes: unit
#   why: The Sparkplug TCK driver starts a test once more only when it asked nothing. A test whose
#     first prompt never comes is ended, started again from NEW_TEST and judged by that second start.
#     A second stall fails the run, a test that answered a prompt and then stalled is never started
#     again, and none starts again once the run's budget is spent. The transcript CI keeps names both
#     starts. Runs without a broker, on test_sparkplug_tck.py's fakes.

"""
sparkplug_tck.py starts a test that asked nothing once more, and only that test.

    python test-harness/test_sparkplug_tck_retry.py
"""
import contextlib
import io
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sparkplug_tck as tck  # noqa: E402  -- after sys.path, by necessity
from test_sparkplug_tck import PROMPT, FakeBroker, FakeIngestion, FakeStack, iso  # noqa: E402

IDS = {"group": "G", "edge": "E", "device": "D"}
NEW_TEST = (tck.TEST_CONTROL, "NEW_TEST")
END_TEST = (tck.TEST_CONTROL, "END_TEST")
REPLY = (tck.CONSOLE_REPLY, "PASS")

# EdgeSessionTerminationTest's six prompts in the TCK's order, and the assertions they carry.
PROMPTS = [f"Immediately after receiving an {death.split()[-1]} ... {words} ...".encode()
           for death, words, _ in tck.EDGE_SESSION_PROMPTS]
HOST_ACTIONS = [f"operational-behavior-edge-node-termination-host-action-{name}" for name in (
    "ddeath-devices-offline", "ddeath-devices-tags-stale", "ndeath-node-offline", "ndeath-node-tags-stale",
    "ndeath-devices-offline", "ndeath-devices-tags-stale")]


def summary(answered):
    """EdgeSessionTerminationTest's summary once the first `answered` prompts were answered PASS."""
    lines = ["Summary Test Results for Sparkplug Host Edge Node Session Termination Test",
             "Monitor:case-sensitivity-sparkplug-ids: PASS;"]
    lines += [f"{name}: {tck.PASS if at < answered else tck.NOT_EXECUTED};" for at, name in enumerate(HOST_ACTIONS)]
    lines.append(f"OVERALL: PASS{'' if answered == len(HOST_ACTIONS) else ' but INCOMPLETE'};")
    return "\n".join(lines).encode()


class SequencedBroker(FakeBroker):
    """FakeBroker whose script holds, for each (topic, first word), one answer per publish, in order."""

    def publish(self, topic, text):
        self.sent.append((topic, text))
        answers = self.script.get((topic, text.split(" ")[0]), [])
        for topic_out, payload in (answers.pop(0) if answers else []):
            self.inbox.add(topic_out, payload)

    def starts(self):
        return [text for topic, text in self.sent if topic == tck.TEST_CONTROL and text.startswith("NEW_TEST")]


class DyingIngestion(FakeIngestion):
    """An instance whose stop publishes its offline STATE, as the broker publishes its will."""

    def stop(self):
        if self.process is not None:
            self.broker.inbox.add(self.broker.state_topic, b'{"online":false,"timestamp":1}')
        super().stop()


def a_full_start():
    """What a start that asks all six brings: the first prompt, each later one on the reply before it."""
    return [(PROMPT, PROMPTS[0])], [[(PROMPT, text)] for text in PROMPTS[1:]] + [[(tck.RESULT, summary(6))]]


class TestATestThatAskedNothing(unittest.TestCase):

    def drive(self, broker, tests, transcript=None, spent=None):
        """(problems, what was printed, the run) for `tests`, every wait cut to what has arrived."""
        run = tck.Run(broker, DyingIngestion(broker), FakeStack(heartbeat=iso(time.time())), IDS)
        run.END_WAIT_S = run.RETRY_PAUSE_S = 0
        prompt, result = tck.Run.prompt, tck.Run.result
        out = io.StringIO()
        with mock.patch.object(tck.Run, "prompt", lambda self, timeout: prompt(self, 0)), \
                mock.patch.object(tck.Run, "result", lambda self, timeout: result(self, 0)), \
                mock.patch.object(tck, "wait_until", lambda check, timeout, step=0.5: check()), \
                contextlib.redirect_stdout(out):
            if spent is None:
                problems = tck.run_tests(run, tests, transcript=transcript)[0]
            else:
                tck.run_test(run, tests[0], spent, transcript)
                problems = None
        return problems, out.getvalue(), run

    def test_it_is_ended_started_once_more_and_judged_by_the_second_start(self):
        first, replies = a_full_start()
        broker = SequencedBroker({NEW_TEST: [[], first], END_TEST: [[(tck.RESULT, summary(0))]], REPLY: replies})
        problems, out, _ = self.drive(broker, ["EdgeSessionTerminationTest"])
        self.assertEqual(problems, [])
        self.assertEqual(broker.starts(), ["NEW_TEST host EdgeSessionTerminationTest AberTCK G E D"] * 2)
        self.assertEqual(broker.sent[1], END_TEST)
        self.assertEqual([text for topic, text in broker.sent if topic == tck.CONSOLE_REPLY], ["PASS"] * 6)
        self.assertIn("  asked nothing within 30 s; END_TEST sent\n", out)
        self.assertIn("  started once more: a test that asked nothing has tested nothing\n", out)
        self.assertIn("--- EdgeSessionTerminationTest, once more\n", out)
        self.assertIn("EdgeSessionTerminationTest: 7 of 7 assertions pass\n", out)

    def test_a_second_stall_fails_the_run_as_the_first_would_have(self):
        broker = SequencedBroker({NEW_TEST: [[], []],
                                  END_TEST: [[(tck.RESULT, summary(0))], [(tck.RESULT, summary(0))]]})
        problems, out, _ = self.drive(broker, ["EdgeSessionTerminationTest"])
        self.assertEqual(len(broker.starts()), 2)
        self.assertEqual(problems, sorted(f"EdgeSessionTerminationTest: {name}: NOT EXECUTED" for name in HOST_ACTIONS))
        self.assertEqual(out.count("asked nothing within 30 s; END_TEST sent"), 2)

    def test_a_test_that_answered_a_prompt_and_then_stalled_is_not_started_again(self):
        broker = SequencedBroker({NEW_TEST: [[(PROMPT, PROMPTS[0])]], REPLY: [[]],
                                  END_TEST: [[(tck.RESULT, summary(1))]]})
        problems, out, _ = self.drive(broker, ["EdgeSessionTerminationTest"])
        self.assertEqual(len(broker.starts()), 1)
        self.assertEqual(problems, sorted(f"EdgeSessionTerminationTest: {name}: NOT EXECUTED" for name in HOST_ACTIONS[1:]))
        self.assertIn("  no further prompt arrived\n", out)
        self.assertNotIn("started once more", out)

    def test_a_test_the_tck_ended_before_asking_is_not_started_again(self):
        broker = SequencedBroker({NEW_TEST: [[(tck.RESULT, b"OVERALL: NOT EXECUTED;")]]})
        problems, out, _ = self.drive(broker, ["EdgeSessionTerminationTest"])
        self.assertEqual(len(broker.starts()), 1)
        self.assertEqual(problems, ["EdgeSessionTerminationTest: the TCK reported no assertion"])
        self.assertNotIn(END_TEST, broker.sent)

    def test_send_command_that_asked_nothing_is_started_once_more_too(self):
        rebirth = [(PROMPT, b"Send an edge rebirth to edge node E")]
        broker = SequencedBroker({NEW_TEST: [[], rebirth],
                                  END_TEST: [[(tck.RESULT, b"OVERALL: NOT EXECUTED;")]] * 2})
        _, out, run = self.drive(broker, ["SendCommandTest"])
        self.assertEqual(len(broker.starts()), 2)
        self.assertEqual(run.stack.rebirths, 1)
        self.assertIn("--- SendCommandTest, once more\n", out)

    def test_none_is_started_again_once_the_budget_is_spent(self):
        broker = SequencedBroker({NEW_TEST: [[]], END_TEST: [[(tck.RESULT, summary(0))]]})
        _, out, _ = self.drive(broker, ["EdgeSessionTerminationTest"], spent=lambda: True)
        self.assertEqual(len(broker.starts()), 1)
        self.assertIn("  not started again: the run's budget is spent\n", out)

    def test_the_transcript_holds_both_starts_and_what_passed_in_each(self):
        first, replies = a_full_start()
        broker = SequencedBroker({NEW_TEST: [[], first], END_TEST: [[(tck.RESULT, summary(0))]], REPLY: replies})
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "transcript.log"
            self.drive(broker, ["EdgeSessionTerminationTest"], tck.Transcript(path))
            lines = path.read_text(encoding="utf-8").splitlines()
        self.assertEqual([line for line in lines if line.startswith("===")],
                         ["=== EdgeSessionTerminationTest", "=== EdgeSessionTerminationTest, once more"])
        second = lines.index("=== EdgeSessionTerminationTest, once more")
        stalled, again = lines[:second], lines[second:]
        self.assertTrue(any(line.endswith(" -> SPARKPLUG_TCK/TEST_CONTROL: NEW_TEST host EdgeSessionTerminationTest "
                                          "AberTCK G E D") for line in stalled))
        self.assertIn("  note: asked nothing within 30 s; END_TEST sent", stalled)
        self.assertIn("    OVERALL: PASS but INCOMPLETE;", stalled)
        self.assertEqual(sum(" <- SPARKPLUG_TCK/CONSOLE_PROMPT: " in line for line in again), 6)
        self.assertEqual(sum(" -> SPARKPLUG_TCK/CONSOLE_REPLY: PASS" in line for line in again), 6)
        self.assertIn("    OVERALL: PASS;", again)


if __name__ == "__main__":
    unittest.main()
