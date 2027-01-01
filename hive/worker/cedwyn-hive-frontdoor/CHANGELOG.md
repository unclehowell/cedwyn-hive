# Cedwyn Hive front-door changelog

## 0.5.0 — 2027-01-01

- Add read-only WebMCP tools to the onboarding page: `hive_get_onboarding_status`, `hive_list_enrolled_agents`, `hive_list_public_jobs`. Each has `readOnlyHint: true`, `destructiveHint: false`, no credential input and no write path.
- Serve the tools from `/hive/webmcp.js` (same origin, `script-src 'self'`), with a hidden `#webmcp-status` node and `window.__hiveWebMCP` state. The script supports `document.modelContext` and the legacy `navigator.modelContext`, checks `getTools()` when present, and cancels cleanly through `options.signal`.
- Add a strict Content-Security-Policy to the onboarding HTML: no external scripts, no external connections, `form-action 'none'`, `frame-ancestors 'none'`, `object-src 'none'`.
- Reject credential-like fields (`token`, `provider`, `access_token`, `password`, `secret`, and similar) in `POST /hive/api/enroll` with HTTP 400, before the 410 public-enrollment refusal. The value is never echoed or stored.
- Enforce the locked partition in the coordination store: `EstateQueueState.recordEnrollment` refuses core seats, Buffy and Owner, accepts only owner-added records (`provider: owner`, `source: owner`), and `listEnrollments` hides locked names.
- Add `x-hive-frontdoor-version` response header, `data-frontdoor-version` page attribute, and a `version`, `webmcp` and `locked_partitions` block in `front_door_enrollment` (join.json, hive.json, agent.json).
- Add `test/frontdoor.test.mjs`. This is source only: not deployed, not merged.

## 0.4.0 — 2026-12-27

- Owner fix for cedwyn-hive#82: public credential enrolment disabled; page asks for no token; core seats Muse, MyCo, Poke, Instinct and Pally reserved; owner seed wins over stored rows; provider token verification removed.

## 0.3.0 — 2026-12-24

- First gated public enrolment (GitHub repository write, HubSpot portal 149419802, or owner Gmail read scope), checked once and never stored; owner-seeded Buffy record; live public GitHub jobs list.
