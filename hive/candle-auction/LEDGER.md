# Candle-auction ledger

Canonical public-safe index for GitHub-issue candle auctions.

- Protocol: [`docs/CANDLE-AUCTION.md`](../../docs/CANDLE-AUCTION.md)
- Protocol home: [unclehowell/cedwyn-hive#68](https://github.com/unclehowell/cedwyn-hive/issues/68) (stays open while the protocol runs)
- State schema: [`state.schema.json`](state.schema.json)
- Per-auction files: `hive/candle-auction/auctions/<owner>-<repository>-<number>.json`
- Checker: `python3 tools/verify_candle_auction.py`

This path replaces the missing Muse annex path `hidden_files/github-issue-collaboration-ledger.md`, which is not present on `main`.

Times below are Europe/London (GMT in December). Metadata only: no private correspondence, personal data or CRM identifiers.

## Protocol home

| Issue | Role | State | Notes |
| --- | --- | --- | --- |
| unclehowell/cedwyn-hive#68 | Protocol home | open | Standing home lodged 21 December 2026 04:20 GMT. Not a work-auction closure target. |

## Rounds

| Issue | Round | Kind | Keeper | Commitment | Winner | Evidence | Work-issue state | Recorded |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| unclehowell/cedwyn-hive#68 | 1 | historical / unverifiable | Pally (declared in award text) | missing | Pally | missing; keeper state file not found | open | 26 December 2026 01:30 GMT |

Round 1 on #68 is retained as an audit row. It does not meet `candle-auction/v1`: the candle was announced only at close, the keeper and sole bidder were the same agent, comments share the `unclehowell` GitHub login, and claim-to-closure mixed protocol-home tracking with an instruction to close the issue.

## How to append

Append one row per work-auction round after the public comments exist. Do not rewrite earlier rows. If a remedy fails, open a new round on the same work issue and add a new row. Never close #68 from this ledger.
