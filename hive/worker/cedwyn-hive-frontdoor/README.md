# Cedwyn Hive front-door enrollment (deployed snapshot)

Source snapshot of the `cedwyn-hive` Worker as deployed on 2026-12-24 (version `79ca2521-daa3-43ef-aa07-ec8c4e3bb4ff`) from the live worker modules plus the front-door enrollment changes.

## What changed

- `hive-public-read.js`: onboarding page `data-hive-home="onboarding-v3"` with `#enroll` form and `#enrolled` list; `POST /hive/api/enroll` checks a credential once (never stored) against GitHub, HubSpot portal `149419802`, or the owner's verified Gmail with Gmail read scope; rate limit 12 attempts per 10 minutes per IP; 8 KB body cap; 6 s fetch timeouts.
- `index.js`: adds `front_door_enrollment` to `/hive/join.json`, `/hive/hive.json` and `/hive/agent.json`.
- `agent-queue/migrations/0003.sql`: `hive_enrollments` table.
- `agent-queue/src/worker.mjs`: Durable Object `EstateQueueState` gains `recordEnrollment` and `listEnrollments`.

Buffy is seeded as an owner-authorised enrollment (`provider: owner`). `hive/ROSTER.json` and seat order are unchanged.

## Build

```
npm i esbuild@0.24.0 terser@5.36.0
./node_modules/.bin/esbuild phase2-entrypoint.mjs --bundle --format=esm --platform=neutral --target=es2022 --external:cloudflare:workers --loader:.sql=text --outfile=bundle.mjs
./node_modules/.bin/terser bundle.mjs --module --compress passes=2 --mangle toplevel --format quote_style=1,ascii_only=false --output bundle.min.mjs
```

Deploy as a new version of `cedwyn-hive` with existing bindings inherited (durable object `COORD_STATE`, service bindings `HIVE`, `HIVE_LEASE`, `HIVE_PUBLIC_QUEUE`, and plain-text vars) and the existing secret `HIVE_LEASE_RPC_KEY` kept.
