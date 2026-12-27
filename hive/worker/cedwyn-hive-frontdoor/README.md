# Cedwyn Hive front-door enrollment (deployed snapshot)

Source snapshot of the `cedwyn-hive` Worker, updated 2026-12-27 to lock core seats and disable public credential enrolment (cedwyn-hive#82).

## What changed

- `hive-public-read.js`: onboarding page with public enrolment disabled, no credential field, reserved core seats Muse/MyCo/Poke/Instinct/Pally rejected by `POST /hive/api/enroll`, and owner seed records taking precedence over stored rows.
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
