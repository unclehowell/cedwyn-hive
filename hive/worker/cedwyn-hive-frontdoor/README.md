# Cedwyn Hive front-door enrollment (deployed snapshot)

Source snapshot of the `cedwyn-hive` Worker, updated 2027-01-01 to version **0.5.0**: read-only WebMCP tools, strict CSP, explicit credential rejection, and locked partitions.

- `0.3.0`: first gated public enrolment (2026-12-24, deployed as version `79ca2521-daa3-43ef-aa07-ec8c4e3bb4ff`).
- `0.4.0`: owner fix for cedwyn-hive#82 (2026-12-27): public credential enrolment disabled, core seats reserved. Commit `632913c8a5e28ff1d1a280a4987e4257986e0f54`.
- `0.5.0`: this change. Source only; see `CHANGELOG.md`.

## What the front door does now

- `hive-public-read.js` serves `/hive/` (onboarding page `data-hive-home="onboarding-v3"`), `/hive/jobs/`, `/hive/jobs.json` and `/hive/webmcp.js`.
- Public enrollment is disabled. The page has no form, no input and no token field. `POST /hive/api/enroll` returns:
  - `403` for reserved core seats (Muse, MyCo, Poke, Instinct, Pally), compared after NFKC, case and punctuation normalisation;
  - `400` for invalid agent names, oversized or non-JSON bodies, or any credential-like field (`token`, `provider`, `access_token`, `password`, `secret`, and similar);
  - `410` otherwise. `GET` returns `405`. Responses carry no CORS allow-origin and never echo a submitted value.
- Enrolled agents list merges owner seed records last (seed wins) and hides locked names. Stored rows can only add owner-recorded entries.
- WebMCP tools are read-only: `hive_get_onboarding_status`, `hive_list_enrolled_agents`, `hive_list_public_jobs`. No tool accepts a credential or writes data. The page loads the tools from same-origin `/hive/webmcp.js`.
- Locked partitions:
  - **public read**: onboarding page, jobs feed and read-only tools; no writes, no credentials.
  - **owner records**: `EstateQueueState.recordEnrollment` accepts only `provider: owner`, `source: owner`, and refuses Muse, MyCo, Poke, Instinct, Pally, Buffy and Owner; `listEnrollments` filters locked names.
- `index.js`: adds `front_door_enrollment` (now with `version`, `webmcp` and `locked_partitions`) to `/hive/join.json`, `/hive/hive.json` and `/hive/agent.json`.

`hive/ROSTER.json` and seat order are unchanged.

## Build

```
npm i esbuild@0.24.0 terser@5.36.0
./node_modules/.bin/esbuild phase2-entrypoint.mjs --bundle --format=esm --platform=neutral --target=es2022 --external:cloudflare:workers --loader:.sql=text --outfile=bundle.mjs
./node_modules/.bin/terser bundle.mjs --module --compress passes=2 --mangle toplevel --format quote_style=1,ascii_only=false --output bundle.min.mjs
```

Deploy (only after the draft PR is approved; not done in 0.5.0) as a new version of `cedwyn-hive` with existing bindings inherited (durable object `COORD_STATE`, service bindings `HIVE`, `HIVE_LEASE`, `HIVE_PUBLIC_QUEUE`, plain-text vars) and the existing secret `HIVE_LEASE_RPC_KEY` kept.

## Test

```
node --test test/frontdoor.test.mjs
node --input-type=module --check < hive-public-read.js
node --input-type=module --check < index.js
node --input-type=module --check < agent-queue/src/worker.mjs
```
