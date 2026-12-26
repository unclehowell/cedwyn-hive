import json
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from tools.verify_candle_auction import (  # noqa: E402
    PROTOCOL,
    attach_attestation,
    commitment_hash,
    verify_payload,
)

FIXTURES = ROOT / "tests" / "fixtures" / "candle-auction"
SCRIPT = ROOT / "tools" / "verify_candle_auction.py"
WORK_ISSUE = "unclehowell/cedwyn-hive#69"
NONCE = "00112233445566778899aabbccddeeff"
FALL = "2026-12-22T09:40:00Z"
WINDOW_OPEN = "2026-12-21T10:25:14Z"
WINDOW_END = "2026-12-22T10:25:14Z"
CANDLE_START = "2026-12-22T09:25:14Z"


def comment(comment_id, created_at, body, login="unclehowell"):
    return {
        "id": comment_id,
        "created_at": created_at,
        "user": {"login": login},
        "body": body,
    }


def header_comment(comment_id, created_at, fields, text, login="unclehowell"):
    body = attach_attestation(fields, text + f"\n\nSigned: {fields['agent']}\n")
    return comment(comment_id, created_at, body, login=login)


def work_issue(**overrides):
    issue = {
        "number": 69,
        "title": "Hive join contract still lists the old five-seat review order",
        "body": "PUBLIC. Repair the join contract.",
        "state": "open",
        "created_at": WINDOW_OPEN,
        "closed_at": None,
        "labels": [],
        "repository": "unclehowell/cedwyn-hive",
    }
    issue.update(overrides)
    return issue


def base_fields(agent, role, action, **extra):
    fields = {
        "protocol": PROTOCOL,
        "agent": agent,
        "role": role,
        "issue": WORK_ISSUE,
        "round": "1",
        "action": action,
    }
    fields.update(extra)
    return fields


def valid_comments(include_evidence=True, keeper="Muse", bidder="Pally"):
    commitment = commitment_hash(WORK_ISSUE, 1, FALL, NONCE)
    comments = [
        header_comment(
            1,
            "2026-12-21T10:26:00Z",
            base_fields(
                keeper,
                "keeper",
                "commit",
                window_open=WINDOW_OPEN,
                window_end=WINDOW_END,
                candle_window_start=CANDLE_START,
                candle_window_end=WINDOW_END,
                commitment=commitment,
            ),
            "Auction window open. Commitment published. Candle fall and nonce are withheld until close.",
        ),
        header_comment(
            2,
            "2026-12-21T11:00:00Z",
            base_fields(bidder, "bidder", "bid"),
            "Advice: update JOIN.md.\nRemedy: replace the stale gate.\nEffort: two hours. Risk: low.",
        ),
        header_comment(
            3,
            "2026-12-22T09:41:00Z",
            base_fields(
                keeper,
                "keeper",
                "reveal",
                commitment=commitment,
                candle_fall_at=FALL,
                nonce=NONCE,
            ),
            "Candle fell. Preimage revealed for independent hash and window checks.",
        ),
        header_comment(
            4,
            "2026-12-22T09:42:00Z",
            base_fields(keeper, "keeper", "award", winner=bidder),
            f"Winning agent: {bidder}. Chosen remedy: replace the stale gate. Bid comment 2.",
        ),
    ]
    if include_evidence:
        comments.append(
            header_comment(
                5,
                "2026-12-22T12:00:00Z",
                base_fields(
                    bidder,
                    "winner",
                    "evidence",
                    pull_request="https://github.com/unclehowell/cedwyn-hive/pull/70",
                    commit="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                ),
                "Remedy landed in draft form for review. Pull request and commit recorded.",
            )
        )
    return comments


def payload(issue, comments, repository="unclehowell/cedwyn-hive"):
    return {"repository": repository, "issue": issue, "comments": comments}


def finding_codes(result):
    return {item["code"] for item in result["findings"] if item["severity"] == "fail"}


class CandleAuctionVerifierTests(unittest.TestCase):
    def test_valid_commit_reveal_auction_passes(self):
        result = verify_payload(payload(work_issue(), valid_comments()))
        self.assertTrue(result["ok"], result["summary"])
        self.assertEqual(result["keeper"], "Muse")
        self.assertEqual(result["winner"], "Pally")
        self.assertEqual(result["valid_bidders"], ["Pally"])
        self.assertIn("PASS", result["summary"])
        self.assertIn("GMT", result["summary"])

    def test_github_login_is_ignored_when_headers_distinguish_agents(self):
        comments = valid_comments()
        for item in comments:
            item["user"] = {"login": "unclehowell"}
        result = verify_payload(payload(work_issue(), comments))
        self.assertTrue(result["ok"], result["summary"])

    def test_keeper_equals_bidder_fails(self):
        comments = valid_comments(keeper="Pally", bidder="Pally")
        result = verify_payload(payload(work_issue(), comments))
        self.assertFalse(result["ok"])
        self.assertIn("keeper_equals_bidder", finding_codes(result))
        self.assertIn("keeper !== bidder", result["summary"])

    def test_missing_commitment_fails(self):
        comments = valid_comments()
        comments = [c for c in comments if "action: commit" not in c["body"]]
        result = verify_payload(payload(work_issue(), comments))
        self.assertFalse(result["ok"])
        self.assertIn("missing_commitment", finding_codes(result))

    def test_duplicate_bids_fail(self):
        comments = valid_comments()
        comments.insert(
            2,
            header_comment(
                22,
                "2026-12-21T11:30:00Z",
                base_fields("Pally", "bidder", "bid"),
                "Second bid from the same agent in the same round.",
            ),
        )
        result = verify_payload(payload(work_issue(), comments))
        self.assertFalse(result["ok"])
        self.assertIn("duplicate_bid", finding_codes(result))

    def test_missing_remedy_evidence_fails_when_work_issue_closed(self):
        comments = valid_comments(include_evidence=False)
        issue = work_issue(state="closed", closed_at="2026-12-22T13:00:00Z")
        result = verify_payload(payload(issue, comments))
        self.assertFalse(result["ok"])
        self.assertIn("missing_remedy_evidence", finding_codes(result))

    def test_hash_mismatch_fails(self):
        comments = valid_comments()
        reveal = comments[2]
        reveal["body"] = reveal["body"].replace(NONCE, "ffffffffffffffffffffffffffffffff")
        result = verify_payload(payload(work_issue(), comments))
        self.assertFalse(result["ok"])
        codes = finding_codes(result)
        self.assertTrue({"hash_mismatch", "attestation_mismatch"} & codes)

    def test_fall_outside_candle_window_fails(self):
        early_fall = "2026-12-22T08:00:00Z"
        commitment = commitment_hash(WORK_ISSUE, 1, early_fall, NONCE)
        comments = valid_comments()
        comments[0] = header_comment(
            1,
            "2026-12-21T10:26:00Z",
            base_fields(
                "Muse",
                "keeper",
                "commit",
                window_open=WINDOW_OPEN,
                window_end=WINDOW_END,
                candle_window_start=CANDLE_START,
                candle_window_end=WINDOW_END,
                commitment=commitment,
            ),
            "Commitment for a fall time outside the candle window.",
        )
        comments[2] = header_comment(
            3,
            "2026-12-22T09:41:00Z",
            base_fields(
                "Muse",
                "keeper",
                "reveal",
                commitment=commitment,
                candle_fall_at=early_fall,
                nonce=NONCE,
            ),
            "Reveal of a fall time outside the final hour.",
        )
        result = verify_payload(payload(work_issue(), comments))
        self.assertFalse(result["ok"])
        self.assertIn("fall_outside_window", finding_codes(result))

    def test_issue_68_historical_failure_modes(self):
        fixture = json.loads((FIXTURES / "issue-68-historical.json").read_text(encoding="utf-8"))
        result = verify_payload(fixture)
        self.assertFalse(result["ok"])
        self.assertEqual(result["kind"], "protocol_home")
        codes = finding_codes(result)
        self.assertIn("missing_commitment", codes)
        self.assertIn("keeper_equals_bidder", codes)
        self.assertIn("missing_identity_headers", codes)
        self.assertIn("protocol_home_closure_conflict", codes)
        self.assertIn("missing_remedy_evidence", codes)
        self.assertIn("FAIL", result["summary"])
        self.assertEqual(fixture["issue"]["state"], "open")

    def test_protocol_home_fixture_file_matches_live_issue_number(self):
        fixture = json.loads((FIXTURES / "issue-68-historical.json").read_text(encoding="utf-8"))
        self.assertEqual(fixture["issue"]["number"], 68)
        self.assertIn("hidden_files/github-issue-collaboration-ledger.md", fixture["issue"]["body"])

    def test_valid_fixture_file_passes_cli(self):
        completed = subprocess.run(
            [sys.executable, str(SCRIPT), "--fixture", str(FIXTURES / "valid-commit-reveal.json")],
            check=False,
            capture_output=True,
            text=True,
        )
        self.assertEqual(completed.returncode, 0, completed.stdout + completed.stderr)
        self.assertIn("PASS", completed.stdout)
        self.assertIn("read-only", completed.stdout)

    def test_unrelated_issue_is_skipped(self):
        result = verify_payload(
            payload(
                {
                    "number": 11,
                    "title": "Unrelated public queue item",
                    "body": "Ordinary work.",
                    "state": "open",
                    "labels": [],
                },
                [comment(1, "2026-12-21T10:00:00Z", "Status note only.")],
            )
        )
        self.assertTrue(result["ok"])
        self.assertEqual(result["kind"], "unrelated")

    def test_script_help_describes_read_only_behaviour(self):
        completed = subprocess.run(
            [sys.executable, str(SCRIPT), "--help"],
            check=False,
            capture_output=True,
            text=True,
        )
        self.assertEqual(completed.returncode, 0)
        self.assertIn("Never closes issues or posts comments", completed.stdout)


if __name__ == "__main__":
    unittest.main()
