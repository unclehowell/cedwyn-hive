# Hive Worker source and deployment status

**Repository source of truth:** `unclehowell/cedwyn-hive`, branch `main`. The Worker source is `worker/index.js`; its text-module inputs are `worker/seed.txt` and `worker/pipeline.js`. The public task index is read from the dedicated Project Office repository, `unclehowell/cedwyn-projects/main/projects/public/data/agent-tasks.json`.

## Hive state source contract

The Worker must read all Hive state from `unclehowell/cedwyn-hive@main`, folder `hive/`:

- `ROSTER.json`
- `BOARD.json` and `SCOREBOARD.json`
- `JOIN.md`
- `AUTOMATION.html` and `AUTOMATION.json`
- the relevant `BATON` files

The central estate platform/build and catalogue source is `unclehowell/bucklerfamily-estate` (main); each split webapp remains in its dedicated repository. Hive state is served from `unclehowell/cedwyn-hive` (main, `hive/`). Active Worker fallbacks, the generated join contract and embedded agent instructions must name the correct successor for the data they read. The retired `unclehowell/cedwyn@hive` paths must not be used for current Hive state.

The Worker now contains an optional `HIVE_QUEUE` service-binding adapter for public GitHub Issues. When that binding is present, its MCP/WebMCP job tools call the separate GitHub queue Worker and expose distinct claim, renew and release operations. With no binding, the public project queue is disabled and fails closed; no HubSpot/CRM task-index or legacy KV fallback is permitted. The adapter does not configure a binding or token and does not change production by itself. Private email drafts and correspondence remain in HubSpot; no HubSpot bodies, CRM identifiers, private correspondence or recipients may enter the public queue.

## Historical runtime parity and deployment boundary

A read-only check on 6 November 2026 found the deployed `ghf-watch` `index.js` byte-for-byte identical to repository `worker/index.js` at commit `2aca868c5f8ddcb6fa086e67df7aa00b160a07b9` (189,349 bytes). That is a **historical** parity observation, not proof that the current `main` source still matches the deployed Worker. The repository source has advanced since that snapshot; re-fetch the live script and compare it with the proposed package before any deployment. In particular, a source change in this repository is not a live migration until the packaged script, bindings and routes are verified against the active Cloudflare Worker.

The running Worker imports `./seed.txt`, `./pipeline.txt`, `./hive-public-queue.js`, `./watch-auth.js`, `./watch-validate.js` and `./watch-state.js`. The repository stores the pipeline widget source as `worker/pipeline.js`. `scripts/package-worker.mjs` creates a deterministic local package at `.worker-build/ghf-watch/`, preserving the text-module names and final CRLF endings and including the JavaScript adapter and Watch MCP modules. The source-contract tests check Hive source URLs, adapter wiring, module syntax and package contents. Watch MCP write tools require the per-seat bearer map `HIVE_QUEUE_AGENT_TOKENS`; baton and change-log mutations use the `WATCH_STATE` Durable Object once that binding is configured. See `docs/WATCH-MCP.md`. The live entrypoint remains `index.js`; do not switch it to `swarm-entry.js` until issues #59 and #70 are resolved.

The GitHub Actions workflow tests packaging, Worker syntax and the source contract. It does **not** upload a Worker. A Cloudflare Pages preview is not a preview of the separate `ghf-watch` Worker runtime.

The production queue is a separate `cedwyn-hive-github-queue` Worker using a new SQLite Durable Object namespace. It is not a D1/KV/R2 migration and does not share the existing `WATCH` KV namespace. Attach it to `ghf-watch` only after service health and authenticated claim/renew/release contention tests pass. Before cutover, record the old Worker deployment version, its source/settings/route fingerprint and a proven restore path. Do not claim production migration on the strength of a source commit or Pages preview alone.


## Separate deployed Hive JOIN Worker

The Worker named `cedwyn-hive` has a separate source snapshot at `worker/hive-proxy-index.js`. Its JOIN fallback reads `hive/JOIN.md` from this repository's `main` branch. This source snapshot is not a deployment. Preserve the existing route and settings until its preview, response-header parsing and rollback are verified.
