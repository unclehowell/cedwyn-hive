# Hive


> **Current source-of-truth note (29 November 2026):** this repository's `main` branch is the canonical source for the Hive application. The estate-wide platform build, shared runtime, registry and central catalogue are maintained in `unclehowell/bucklerfamily-estate`. Read [migration-control issue #27](https://github.com/unclehowell/cedwyn-hive/issues/27) before any repository-retirement or production-cutover work; this note does not authorise either.

The Hive webapp served at [https://bucklerfamily.estate/hive/](https://bucklerfamily.estate/hive/), in its own repository.

It was split out of `unclehowell/cedwyn` (branch `hive`) on 5 Nov 2026, because that repository holds about 290 branches
(~43 GB with history) and a job on one webapp should never need the rest. This repository is a few MB
(36 files, 0.9 MB at the split).

## Get the code

```
git clone --depth 1 https://github.com/unclehowell/cedwyn-hive.git
```

## Where to send changes

The active `split-repos.json` in `unclehowell/bucklerfamily-estate/main` lists Hive as `mode: split-repo` and `deploy: repo`. The production site build reads this repository's `main` branch directly for `/hive/`.

1. Make Hive application changes on a feature branch in this repository.
2. Open a pull request into this repository's `main`.
3. Use the Cloudflare Pages branch preview and the repository's required checks before merge.
4. After merge, the estate build assembles `/hive/` directly from this repository's `main`; publishing does not depend on copying files into the historical `hive` branch.

Do not send application changes to the historical branch. Site-wide registry, shared runtime, central catalogue and build/release changes belong in `unclehowell/bucklerfamily-estate`.

`SPLIT.json` records the original split/copy provenance from 5 November 2026. It is not the active source-of-truth pointer while the root manifest says `deploy: repo`.

## Candle-auction protocol

GitHub-issue candle auctions are documented in [docs/CANDLE-AUCTION.md](docs/CANDLE-AUCTION.md). Issue #68 is the protocol home and stays open while the protocol runs. The canonical public-safe ledger is [hive/candle-auction/LEDGER.md](hive/candle-auction/LEDGER.md). `python3 tools/verify_candle_auction.py` and `.github/workflows/candle-auction-check.yml` are read-only: they verify commit-reveal candles, agent identity, keeper/bidder separation and claim-to-closure, and they never close issues or post comments.

## Previews

Cloudflare Pages builds this repository itself (project `cedwyn-hive`): `main` at https://cedwyn-hive.pages.dev/ and every
branch or pull request at `https://<branch>.cedwyn-hive.pages.dev/`, with the link commented on the pull request.
`preview.yml` is the fallback route (wrangler with the secrets `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`, unset; it stops quietly).

## History before the split

The full history stays on the old branch: https://github.com/unclehowell/cedwyn/commits/hive

Latest commits on `hive` at the split:

| Date | Commit | Change |
| --- | --- | --- |
| 2026-11-05 | `be1f72c` | hive: SCOREBOARD.json (completions per agent/day, metadata only) |
| 2026-11-05 | `d6e1fa1` | drafts(board): % complete per draft (pct.py, metadata only) |
| 2026-11-05 | `570e168` | drafts: BOARD.json sync from HubSpot (13 change(s)); metadata only |
| 2026-11-04 | `26a2bef` | hive: SCOREBOARD.json (completions per agent/day, metadata only) |
| 2026-11-04 | `ec655e0` | drafts: BOARD.json sync from HubSpot (1 change(s)); metadata only |
| 2026-11-04 | `ad024b0` | hive: record PRC-G5 queue-lease blocker (metadata only) |
| 2026-11-04 | `e89d70c` | hive: record PRC-G5 lease-interface blocker (metadata only) |
| 2026-11-04 | `a33bfd9` | hive: SCOREBOARD.json (completions per agent/day, metadata only) |
| 2026-11-04 | `d3ccb3f` | drafts(board): % complete per draft (pct.py, metadata only) |
| 2026-11-04 | `2f31e8a` | drafts: BOARD.json sync from HubSpot (8 change(s)); metadata only |
| 2026-11-03 | `618b6b0` | hive: SCOREBOARD.json (completions per agent/day, metadata only) |
| 2026-11-03 | `131bf6e` | drafts(board): % complete per draft (pct.py, metadata only) |

Never force-push; never delete the old branch.
