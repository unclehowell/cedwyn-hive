#!/usr/bin/env python3
"""Read-only verifier for GitHub-issue candle auctions.

This checker never closes issues, posts comments, or writes to GitHub.
It reads a fixture or live issue comments and prints a Markdown summary.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

PROTOCOL = "candle-auction/v1"
PROTOCOL_HOME_REPO = "unclehowell/cedwyn-hive"
PROTOCOL_HOME_ISSUE = 68
LONDON = ZoneInfo("Europe/London")
HEADER_RE = re.compile(r"<!--\s*candle-auction\s*(.*?)\s*-->", re.DOTALL | re.IGNORECASE)
SIGNED_RE = re.compile(r"Signed:\s*([A-Za-z0-9][A-Za-z0-9 ._-]{0,60})", re.IGNORECASE)
ISSUE_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[1-9][0-9]*$")
SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
NONCE_RE = re.compile(r"^[a-f0-9]{32,}$")
ATTEST_RE = re.compile(r"^sha256:([a-f0-9]{64})$")
PR_RE = re.compile(r"https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[1-9][0-9]*")
COMMIT_RE = re.compile(r"\b[a-f0-9]{7,40}\b")
ALLOWED_ROLES = {"keeper", "bidder", "winner", "observer"}
ALLOWED_ACTIONS = {"commit", "reveal", "bid", "award", "evidence", "no-bid"}
CANDLE_WINDOW = timedelta(hours=1)


def parse_utc(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(timezone.utc)


def format_gmt(value: datetime | None) -> str:
    if value is None:
        return "unknown"
    local = value.astimezone(LONDON)
    zone = local.tzname() or "GMT"
    return local.strftime(f"%d %B %Y %H:%M:%S {zone}")


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def canonical_preimage(issue: str, round_no: int, candle_fall_at: str, nonce: str) -> str:
    return f"{PROTOCOL}|{issue}|round={round_no}|candle_fall_at={candle_fall_at}|nonce={nonce}"


def commitment_hash(issue: str, round_no: int, candle_fall_at: str, nonce: str) -> str:
    return sha256_hex(canonical_preimage(issue, round_no, candle_fall_at, nonce))


def parse_header_block(raw: str) -> dict[str, str]:
    fields: dict[str, str] = {}
    for line in raw.splitlines():
        stripped = line.strip()
        if not stripped or ":" not in stripped:
            continue
        key, value = stripped.split(":", 1)
        fields[key.strip().lower()] = value.strip()
    return fields


def body_without_header(body: str) -> str:
    return HEADER_RE.sub("", body, count=1).strip()


def attestation_input(fields: dict[str, str], body: str) -> str:
    lines = [f"{key}: {fields[key]}" for key in sorted(fields) if key != "attestation"]
    return "\n".join(lines) + "\n---\n" + body_without_header(body)


def compute_attestation(fields: dict[str, str], body: str) -> str:
    return "sha256:" + sha256_hex(attestation_input(fields, body))


def render_header(fields: dict[str, str]) -> str:
    ordered = [
        "protocol",
        "agent",
        "role",
        "issue",
        "round",
        "action",
        "window_open",
        "window_end",
        "candle_window_start",
        "candle_window_end",
        "commitment",
        "candle_fall_at",
        "nonce",
        "winner",
        "pull_request",
        "commit",
        "attestation",
    ]
    lines = ["<!-- candle-auction"]
    seen = set()
    for key in ordered:
        if key in fields:
            lines.append(f"{key}: {fields[key]}")
            seen.add(key)
    for key in sorted(fields):
        if key not in seen:
            lines.append(f"{key}: {fields[key]}")
    lines.append("-->")
    return "\n".join(lines)


def attach_attestation(fields: dict[str, str], body_without: str) -> str:
    working = dict(fields)
    working.pop("attestation", None)
    unsigned = render_header(working) + "\n\n" + body_without.strip() + "\n"
    working["attestation"] = compute_attestation(working, unsigned)
    return render_header(working) + "\n\n" + body_without.strip() + "\n"


def issue_id(repo: str, number: int) -> str:
    return f"{repo}#{number}"


def is_protocol_home(repo: str, number: int, issue: dict[str, Any]) -> bool:
    labels = issue.get("labels") or []
    label_names = []
    for label in labels:
        if isinstance(label, str):
            label_names.append(label)
        elif isinstance(label, dict) and isinstance(label.get("name"), str):
            label_names.append(label["name"])
    if "candle-auction-home" in label_names:
        return True
    if repo == PROTOCOL_HOME_REPO and number == PROTOCOL_HOME_ISSUE:
        return True
    body = issue.get("body") or ""
    return "protocol's home and tracking issue" in body.lower()


class Finding:
    def __init__(self, code: str, message: str, severity: str = "fail") -> None:
        self.code = code
        self.message = message
        self.severity = severity

    def as_dict(self) -> dict[str, str]:
        return {"code": self.code, "severity": self.severity, "message": self.message}


def parse_comment(comment: dict[str, Any], expected_issue: str, findings: list[Finding]) -> dict[str, Any] | None:
    body = comment.get("body") or ""
    match = HEADER_RE.search(body)
    created = parse_utc(comment.get("created_at"))
    parsed: dict[str, Any] = {
        "id": comment.get("id"),
        "created_at": created,
        "github_login": ((comment.get("user") or {}).get("login") if isinstance(comment.get("user"), dict) else None),
        "body": body,
        "fields": {},
        "agent": None,
        "role": None,
        "action": None,
        "legacy": match is None,
    }
    if match is None:
        signed = SIGNED_RE.search(body)
        if signed:
            parsed["agent"] = signed.group(1).strip()
        return parsed

    fields = parse_header_block(match.group(1))
    parsed["fields"] = fields
    parsed["legacy"] = False
    agent = fields.get("agent")
    parsed["agent"] = agent
    parsed["role"] = fields.get("role")
    parsed["action"] = fields.get("action")

    missing = [key for key in ("protocol", "agent", "role", "issue", "round", "action", "attestation") if not fields.get(key)]
    if missing:
        findings.append(Finding("identity_header_incomplete", f"Comment {parsed['id']} is missing header fields: {', '.join(missing)}."))
    if fields.get("protocol") and fields.get("protocol") != PROTOCOL:
        findings.append(Finding("protocol_mismatch", f"Comment {parsed['id']} uses protocol {fields.get('protocol')!r}, expected {PROTOCOL}."))
    if fields.get("role") and fields.get("role") not in ALLOWED_ROLES:
        findings.append(Finding("role_invalid", f"Comment {parsed['id']} has unknown role {fields.get('role')!r}."))
    if fields.get("action") and fields.get("action") not in ALLOWED_ACTIONS:
        findings.append(Finding("action_invalid", f"Comment {parsed['id']} has unknown action {fields.get('action')!r}."))
    if fields.get("issue") and fields.get("issue") != expected_issue:
        findings.append(Finding("issue_mismatch", f"Comment {parsed['id']} names issue {fields.get('issue')}, expected {expected_issue}."))
    if fields.get("issue") and not ISSUE_RE.fullmatch(fields["issue"]):
        findings.append(Finding("issue_invalid", f"Comment {parsed['id']} has a malformed issue id."))

    attestation = fields.get("attestation", "")
    if attestation:
        expected = compute_attestation(fields, body)
        if not ATTEST_RE.fullmatch(attestation) or attestation != expected:
            findings.append(Finding("attestation_mismatch", f"Comment {parsed['id']} attestation does not match the declared identity and body."))

    signed = SIGNED_RE.search(body_without_header(body))
    if agent and (signed is None or signed.group(1).strip() != agent):
        findings.append(Finding("signature_mismatch", f"Comment {parsed['id']} must be signed by the header agent {agent}."))
    return parsed


def looks_like_auction(issue: dict[str, Any], comments: list[dict[str, Any]]) -> bool:
    text = (issue.get("title") or "") + "\n" + (issue.get("body") or "")
    if re.search(r"candle[- ]auction|candle fell|auction keeper", text, re.IGNORECASE):
        return True
    for comment in comments:
        body = comment.get("body") or ""
        if HEADER_RE.search(body) or re.search(r"candle fell|auction closed|winning agent", body, re.IGNORECASE):
            return True
    return False


def verify_payload(payload: dict[str, Any]) -> dict[str, Any]:
    findings: list[Finding] = []
    issue = payload.get("issue") or {}
    comments = payload.get("comments") or []
    repo = payload.get("repository") or issue.get("repository") or PROTOCOL_HOME_REPO
    number = int(issue.get("number") or 0)
    expected_issue = issue_id(repo, number)
    home = is_protocol_home(repo, number, issue)
    auctionish = looks_like_auction(issue, comments)

    result: dict[str, Any] = {
        "ok": True,
        "issue": expected_issue,
        "kind": "protocol_home" if home else ("work" if auctionish else "unrelated"),
        "findings": [],
        "keeper": None,
        "winner": None,
        "commitment": None,
        "candle_fall_at": None,
        "valid_bidders": [],
        "gmt_checked_at": format_gmt(datetime.now(timezone.utc)),
    }

    if result["kind"] == "unrelated":
        result["summary"] = render_markdown(result, issue, [])
        return result

    parsed_comments = []
    for comment in comments:
        parsed = parse_comment(comment, expected_issue, findings)
        if parsed:
            parsed_comments.append(parsed)

    structured = [c for c in parsed_comments if not c["legacy"]]
    if auctionish and not structured:
        findings.append(Finding("missing_identity_headers", "Auction comments lack candle-auction/v1 identity headers; GitHub login cannot distinguish agents."))
        findings.append(Finding("missing_commitment", "No commit-reveal commitment was published when the auction window opened."))
        _legacy_role_findings(parsed_comments, findings)
        _legacy_closure_findings(issue, parsed_comments, findings)
        if home:
            _protocol_home_findings(issue, parsed_comments, findings)
        result["ok"] = False
        result["findings"] = [f.as_dict() for f in findings]
        result["summary"] = render_markdown(result, issue, parsed_comments)
        return result

    commits = [c for c in structured if c["action"] == "commit"]
    reveals = [c for c in structured if c["action"] == "reveal"]
    bids = [c for c in structured if c["action"] == "bid"]
    awards = [c for c in structured if c["action"] == "award"]
    evidence_comments = [c for c in structured if c["action"] == "evidence"]
    no_bids = [c for c in structured if c["action"] == "no-bid"]

    if not commits:
        findings.append(Finding("missing_commitment", "Keeper did not publish a commitment hash when the auction window opened."))
        keeper = None
        commit = None
    else:
        if len(commits) > 1:
            findings.append(Finding("duplicate_commitment", "More than one commitment comment is present for this round."))
        commit = commits[0]
        keeper = commit["agent"]
        result["keeper"] = keeper
        if commit["role"] != "keeper":
            findings.append(Finding("keeper_role", "The commitment comment must use role: keeper."))
        fields = commit["fields"]
        commitment = (fields.get("commitment") or "").lower()
        result["commitment"] = commitment or None
        if not SHA256_RE.fullmatch(commitment or ""):
            findings.append(Finding("commitment_invalid", "Commitment must be a 64-character lowercase SHA-256 hex digest."))
        if fields.get("candle_fall_at") or fields.get("nonce"):
            findings.append(Finding("commitment_leaks_preimage", "The opening commitment must not reveal candle_fall_at or nonce."))
        window_open = parse_utc(fields.get("window_open"))
        window_end = parse_utc(fields.get("window_end"))
        candle_start = parse_utc(fields.get("candle_window_start"))
        candle_end = parse_utc(fields.get("candle_window_end"))
        if window_open is None or window_end is None:
            findings.append(Finding("window_missing", "Commitment must declare window_open and window_end."))
        else:
            if window_end <= window_open:
                findings.append(Finding("window_invalid", "window_end must be after window_open."))
            expected_start = window_end - CANDLE_WINDOW
            if candle_start is None:
                candle_start = expected_start
            if candle_end is None:
                candle_end = window_end
            if candle_start != expected_start or candle_end != window_end:
                findings.append(Finding("candle_window_mismatch", "Candle window must be the final hour of the declared auction window."))
            if commit["created_at"] and commit["created_at"] < window_open - timedelta(minutes=5):
                findings.append(Finding("commit_before_window", "Commitment was posted before the auction window opened."))
            if commit["created_at"] and window_end and commit["created_at"] > window_end:
                findings.append(Finding("commit_after_window", "Commitment was posted after the auction window ended."))

        for bid in bids:
            if commit["created_at"] and bid["created_at"] and bid["created_at"] < commit["created_at"]:
                findings.append(Finding("bid_before_commitment", f"Bid comment {bid['id']} was posted before the commitment."))

    valid_bids: list[dict[str, Any]] = []
    seen_agents: dict[str, int] = {}
    for bid in bids:
        agent = bid["agent"]
        if not agent:
            findings.append(Finding("bid_identity_missing", f"Bid comment {bid['id']} has no agent identity."))
            continue
        if bid["role"] != "bidder":
            findings.append(Finding("bid_role", f"Bid comment {bid['id']} must use role: bidder."))
        if keeper and agent == keeper:
            findings.append(Finding("keeper_equals_bidder", f"Keeper {keeper} also posted a bid; keeper !== bidder is required."))
        if agent in seen_agents:
            findings.append(Finding("duplicate_bid", f"Agent {agent} posted more than one bid in this round (comments {seen_agents[agent]} and {bid['id']})."))
            continue
        seen_agents[agent] = bid["id"]
        valid_bids.append(bid)
    result["valid_bidders"] = [b["agent"] for b in valid_bids]

    candle_fall_at = None
    if reveals:
        reveal = reveals[0]
        if keeper and reveal["agent"] != keeper:
            findings.append(Finding("reveal_keeper_mismatch", "Reveal must be posted by the same keeper who published the commitment."))
        fields = reveal["fields"]
        fall_raw = fields.get("candle_fall_at")
        nonce = (fields.get("nonce") or "").lower()
        revealed_commitment = (fields.get("commitment") or "").lower()
        candle_fall_at = parse_utc(fall_raw)
        result["candle_fall_at"] = fall_raw
        if candle_fall_at is None:
            findings.append(Finding("reveal_time_invalid", "Reveal must include candle_fall_at as an ISO-8601 timestamp with offset."))
        if not NONCE_RE.fullmatch(nonce or ""):
            findings.append(Finding("nonce_invalid", "Reveal nonce must be at least 16 bytes of lowercase hex."))
        if commit:
            expected_commitment = (commit["fields"].get("commitment") or "").lower()
            if revealed_commitment and expected_commitment and revealed_commitment != expected_commitment:
                findings.append(Finding("commitment_mismatch", "Reveal commitment does not match the opening commitment."))
            round_no = int(commit["fields"].get("round") or 1)
            if fall_raw and nonce and expected_commitment:
                computed = commitment_hash(expected_issue, round_no, fall_raw, nonce)
                if computed != expected_commitment:
                    findings.append(Finding("hash_mismatch", "Recomputed commitment hash does not match the published commitment."))
            window_end = parse_utc(commit["fields"].get("window_end"))
            if candle_fall_at and window_end:
                candle_start = window_end - CANDLE_WINDOW
                if candle_fall_at < candle_start or candle_fall_at > window_end:
                    findings.append(Finding(
                        "fall_outside_window",
                        f"Candle fall {format_gmt(candle_fall_at)} is outside the declared candle window "
                        f"{format_gmt(candle_start)} to {format_gmt(window_end)}.",
                    ))
        if reveal["created_at"] and candle_fall_at and reveal["created_at"] < candle_fall_at:
            findings.append(Finding("reveal_before_fall", "Reveal was posted before the candle fall time."))
        for bid in valid_bids:
            if candle_fall_at and bid["created_at"] and bid["created_at"] >= candle_fall_at:
                findings.append(Finding("bid_after_candle", f"Bid comment {bid['id']} was posted at or after the candle fall."))
    elif commits and (awards or no_bids or (issue.get("state") == "closed")):
        findings.append(Finding("missing_reveal", "Auction closed or awarded without a commitment reveal."))
    elif commits and not reveals:
        findings.append(Finding("awaiting_reveal", "Commitment is published; reveal is still outstanding.", severity="info"))

    winner = None
    if awards:
        award = awards[0]
        winner = award["fields"].get("winner") or award["agent"]
        result["winner"] = winner
        if keeper and award["agent"] != keeper:
            findings.append(Finding("award_keeper_mismatch", "Award must be posted by the keeper."))
        if keeper and winner == keeper:
            findings.append(Finding("keeper_equals_winner", f"Keeper {keeper} cannot also be the winning bidder."))
        if winner and winner not in result["valid_bidders"]:
            findings.append(Finding("winner_not_valid_bidder", f"Winner {winner} does not have a valid bid in this round."))
        if not award["fields"].get("winner"):
            findings.append(Finding("award_winner_missing", "Award comment must name the winning agent in the header."))
    elif reveals and valid_bids and not no_bids:
        findings.append(Finding("missing_award", "Candle was revealed and valid bids exist, but no award comment is present."))
    elif reveals and not valid_bids and not no_bids:
        findings.append(Finding("missing_no_bid_notice", "No valid bids were received; keeper must record no bids, no action."))

    evidence_ok = _evidence_present(evidence_comments, findings)
    issue_state = (issue.get("state") or "open").lower()
    closed_claim = any(re.search(r"\bclos(?:e|ed|ing) the issue\b", c["body"], re.IGNORECASE) for c in parsed_comments)

    if home:
        _protocol_home_findings(issue, parsed_comments, findings)
        if issue_state == "closed":
            findings.append(Finding("protocol_home_closed", "Protocol home issue must stay open while the protocol runs."))
    else:
        if awards and not evidence_ok:
            if issue_state == "closed" or closed_claim:
                findings.append(Finding("missing_remedy_evidence", "Work issue was closed or marked complete without pull-request or commit evidence."))
            else:
                findings.append(Finding("awaiting_evidence", "Award is posted; claim-to-closure still needs remedy and pull-request evidence.", severity="info"))
        if issue_state == "closed" and awards and not evidence_ok:
            if not any(f.code == "missing_remedy_evidence" for f in findings):
                findings.append(Finding("missing_remedy_evidence", "Closed work issue lacks remedy or pull-request evidence."))
        if issue_state == "closed" and not awards and not no_bids and auctionish:
            findings.append(Finding("closed_without_award", "Work issue closed without an award or no-bid record."))

    hard = [f for f in findings if f.severity == "fail"]
    result["ok"] = not hard
    result["findings"] = [f.as_dict() for f in findings]
    result["summary"] = render_markdown(result, issue, parsed_comments)
    return result


def _legacy_role_findings(comments: list[dict[str, Any]], findings: list[Finding]) -> None:
    bid_agents = []
    keeper_agents = []
    for comment in comments:
        body = comment["body"]
        agent = comment.get("agent")
        if re.search(r"\bbid\b", body, re.IGNORECASE) and agent:
            bid_agents.append(agent)
        if re.search(r"auction closed|winning agent|delegated", body, re.IGNORECASE) and agent:
            keeper_agents.append(agent)
        if re.search(r"Winning agent:\s*([A-Za-z0-9 ._-]+)", body, re.IGNORECASE):
            winner = re.search(r"Winning agent:\s*([A-Za-z0-9 ._-]+)", body, re.IGNORECASE)
            if winner and agent and winner.group(1).strip().split()[0] == agent.split()[0]:
                findings.append(Finding("keeper_equals_bidder", f"Award text shows {agent} both kept the auction and won it."))
    if bid_agents and keeper_agents and set(a.split()[0] for a in bid_agents) & set(a.split()[0] for a in keeper_agents):
        if not any(f.code == "keeper_equals_bidder" for f in findings):
            findings.append(Finding("keeper_equals_bidder", "The same agent appears as both bidder and keeper."))
    counts: dict[str, int] = {}
    for agent in bid_agents:
        key = agent.split()[0]
        counts[key] = counts.get(key, 0) + 1
    for agent, count in counts.items():
        if count > 1:
            findings.append(Finding("duplicate_bid", f"Agent {agent} posted {count} bid-like comments."))


def _legacy_closure_findings(issue: dict[str, Any], comments: list[dict[str, Any]], findings: list[Finding]) -> None:
    evidence = False
    for comment in comments:
        if PR_RE.search(comment["body"]) or re.search(r"\bcommit\b.+\b[a-f0-9]{7,40}\b", comment["body"], re.IGNORECASE):
            evidence = True
    promised_close = any(
        re.search(r"issue closed when done|clos(?:e|ing) the issue", c["body"], re.IGNORECASE) for c in comments
    )
    if not evidence and ((issue.get("state") or "").lower() == "closed" or promised_close):
        findings.append(Finding("missing_remedy_evidence", "Award or completion text requires closure without recorded remedy or pull-request evidence."))


def _protocol_home_findings(issue: dict[str, Any], comments: list[dict[str, Any]], findings: list[Finding]) -> None:
    body = issue.get("body") or ""
    if "stays open while the protocol runs" in body.lower():
        if any(re.search(r"issue closed when done|clos(?:e|ing) the issue", c["body"], re.IGNORECASE) for c in comments):
            findings.append(Finding(
                "protocol_home_closure_conflict",
                "Protocol home body says the issue stays open, while a comment instructed closing it on completion.",
            ))
    if (issue.get("state") or "").lower() != "open":
        findings.append(Finding("protocol_home_closed", "Protocol home issue must stay open while the protocol runs."))


def _evidence_present(evidence_comments: list[dict[str, Any]], findings: list[Finding]) -> bool:
    if not evidence_comments:
        return False
    for comment in evidence_comments:
        fields = comment["fields"]
        pr = fields.get("pull_request") or ""
        commit = (fields.get("commit") or "").lower()
        body = comment["body"]
        has_pr = bool(PR_RE.search(pr) or PR_RE.search(body))
        has_commit = bool(re.fullmatch(r"[a-f0-9]{7,40}", commit) or COMMIT_RE.search(body))
        if has_pr or has_commit:
            return True
        findings.append(Finding("evidence_incomplete", f"Evidence comment {comment['id']} names neither a pull request nor a commit SHA."))
    return False


def render_markdown(result: dict[str, Any], issue: dict[str, Any], comments: list[dict[str, Any]]) -> str:
    status = "PASS" if result["ok"] else "FAIL"
    lines = [
        f"# Candle-auction check: {result['issue']}",
        "",
        f"- Result: **{status}**",
        f"- Kind: {result['kind']}",
        f"- GitHub state: {issue.get('state') or 'unknown'}",
        f"- Checked: {result['gmt_checked_at']}",
        f"- Keeper: {result.get('keeper') or 'not established'}",
        f"- Winner: {result.get('winner') or 'not established'}",
        f"- Commitment: `{result.get('commitment') or 'missing'}`",
        f"- Candle fall: {result.get('candle_fall_at') or 'not revealed'}",
        f"- Valid bidders: {', '.join(result.get('valid_bidders') or []) or 'none'}",
        "",
        "GitHub login is ignored for agent identity. This checker is read-only: it does not close issues or post comments.",
        "",
        "## Findings",
        "",
    ]
    findings = result.get("findings") or []
    if not findings:
        lines.append("- None. Commit-reveal, identity, keeper/bidder separation, bid uniqueness and claim-to-closure checks passed.")
    else:
        for finding in findings:
            lines.append(f"- `{finding['severity']}` `{finding['code']}`: {finding['message']}")
    lines.extend(["", f"Comments inspected: {len(comments)}.", ""])
    return "\n".join(lines)


def github_get(url: str, token: str | None) -> Any:
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "cedwyn-hive-candle-auction-check",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise SystemExit(f"GitHub read failed ({exc.code}) for {url}") from exc


def fetch_issue_payload(repo: str, number: int, token: str | None) -> dict[str, Any]:
    owner, name = repo.split("/", 1)
    issue = github_get(f"https://api.github.com/repos/{owner}/{name}/issues/{number}", token)
    comments: list[dict[str, Any]] = []
    page = 1
    while True:
        query = urllib.parse.urlencode({"per_page": 100, "page": page})
        batch = github_get(f"https://api.github.com/repos/{owner}/{name}/issues/{number}/comments?{query}", token)
        if not isinstance(batch, list):
            raise SystemExit("GitHub comments response was not a list")
        comments.extend(batch)
        if len(batch) < 100:
            break
        page += 1
    return {"repository": repo, "issue": issue, "comments": comments}


def load_fixture(path: str) -> dict[str, Any]:
    with open(path, encoding="utf-8") as handle:
        payload = json.load(handle)
    if not isinstance(payload, dict):
        raise SystemExit("Fixture root must be a JSON object")
    return payload


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Read-only candle-auction verifier. Never closes issues or posts comments.")
    parser.add_argument("--fixture", help="JSON fixture with issue and comments")
    parser.add_argument("--repo", help="GitHub repository owner/name")
    parser.add_argument("--issue", type=int, help="Issue number to read from GitHub")
    parser.add_argument("--hash-preimage", action="store_true", help="Print a commitment hash and exit")
    parser.add_argument("--round", type=int, default=1)
    parser.add_argument("--candle-fall-at")
    parser.add_argument("--nonce")
    parser.add_argument("--issue-id", help="owner/repository#number for --hash-preimage")
    parser.add_argument("--json", action="store_true", help="Print the machine result as JSON after the Markdown summary")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.hash_preimage:
        issue = args.issue_id
        if not issue or not args.candle_fall_at or not args.nonce:
            print("BLOCKED: --hash-preimage needs --issue-id, --candle-fall-at and --nonce", file=sys.stderr)
            return 2
        digest = commitment_hash(issue, args.round, args.candle_fall_at, args.nonce)
        print(digest)
        return 0

    if args.fixture:
        payload = load_fixture(args.fixture)
    elif args.repo and args.issue:
        token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
        payload = fetch_issue_payload(args.repo, args.issue, token)
    else:
        print("BLOCKED: supply --fixture or both --repo and --issue", file=sys.stderr)
        return 2

    result = verify_payload(payload)
    print(result["summary"])
    if args.json:
        printable = dict(result)
        print(json.dumps(printable, indent=2, default=str))
    if result["kind"] == "unrelated":
        return 0
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
