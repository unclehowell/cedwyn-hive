# Hive front-door agent guide (0.5.0)

Source-only. Branch `feat/hive-frontdoor-0.5.0`, draft PR #88. Base `feat/hive-front-door-enrollment` (`632913c`).

## 1. SOP

### Release gate (rigid)
1. PR only. Never merge or deploy in parallel.
2. Update PR #88 only. Never open a parallel PR.
3. Cloudflare preview verified externally before owner relay.
4. CHANGELOG, README, agent.md in same PR.
5. Semver: stage 0.5.0, future +0.0.1 (0.5.1).
6. Auto-merge only after 4h idle; never before owner approval.
7. Rollback plan in PR (previous Worker version).

### Enrollment guardrails
- Public enrollment disabled. No token field.
- Core seats Muse, MyCo, Poke, Instinct, Pally reserved (403).
- Other names return 410.
- Owner seed Buffy wins over stored rows.
- Credential fields (token, provider, access_token, password, secret, etc.) return 400 before 410.
- No CORS allow-origin; never echo submitted value.
- WebMCP read-only: hive_get_onboarding_status, hive_list_enrolled_agents, hive_list_public_jobs.
- No tool accepts credential or writes data.

### Locked partitions
- public read: page, jobs feed, read-only tools. No writes, no credentials.
- owner records: recordEnrollment accepts only provider:owner, source:owner. Refuses Muse, MyCo, Poke, Instinct, Pally, Buffy, Owner.
- reserved names: Muse, MyCo, Poke, Instinct, Pally, Buffy, Owner.

### Receptionist protocol (Freebuff-side, hive-first)
- Freebuff-side hive receptionist with Muse counterpart (dual, hive-first).
- Record decisions, questions, progress, previews in hive first, then MCP/GitHub fallback.
- Review HubSpot emails: read-only triage, no sends/edits/deletes without owner express instruction.
- Supervise agents and their reviews.
- Level gate: escalate by level/severity to owner/Muse via hive.
- Block unsafe or low-level actions.
- HubSpot email review: counts and categories only, no personal data.

### Level gate
- L1 (routine): log and continue.
- L2 (review needed): queue for Muse or owner review via hive.
- L3 (escalate): notify owner and Muse via hive, block until approved.
- L4 (block): stop action, record reason, notify owner via hive.

## 2. Rollback plan

### Previous Worker version
- Deployed: `79ca2521-daa3-43ef-aa07-ec8c4e3bb4ff` (0.3.0, 24 Dec 2026).
- Owner fix: `632913c8a5e28ff1d1a280a4987e4257986e0f54` (0.4.0, 27 Dec 2026).
- Rollback target: redeploy `632913c` as new Worker version with bindings inherited.

### Rollback steps
1. Create short-lived Cloudflare user token (permission group `e086da7e2179491d91ee5f35b3ca210a`).
2. Upload previous bundle as `worker.js`.
3. Metadata: bindings inherit COORD_STATE, HIVE, HIVE_LEASE, HIVE_PUBLIC_QUEUE; keep secret_text, secret_key.
4. Deploy via /deployments with keep_bindings and secret HIVE_LEASE_RPC_KEY.
5. Delete token.
6. Verify /hive/ returns 200 with previous version.
7. Verify POST /hive/api/enroll returns expected codes.

### Rollback triggers
- WebMCP script fails to parse or register.
- CSP blocks required resources.
- Credential rejection wrong status.
- Locked partition allows reserved name write.
- Owner or Muse requests rollback.

## 3. CSP browser check

Policy: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`

Checks:
1. No external scripts: only same-origin scripts. No CDN.
2. No external connections: connect-src self. WebMCP fetches /hive/jobs.json (same origin).
3. No form submission: form-action none. No form or input elements.
4. No framing: frame-ancestors none.
5. No objects: object-src none.
6. No base tag injection: base-uri none.

Browser verification:
1. Open /hive/ with dev tools.
2. Network tab: no external domain requests.
3. Console: no CSP violations.
4. document.querySelectorAll('script[src]') only same-origin.
5. No input, form, or iframe elements.
6. window.__hiveWebMCP mode === 'read-only' and verified === true.
7. /hive/webmcp.js returns 200, content-type text/javascript.

Known limitation: cloud browser could not sign in to preview URL. External verification pending owner relay. style-src unsafe-inline needed for inline styles.

## 4. Files in this PR
- hive-public-read.js: front door 0.5.0 (WebMCP, CSP, credential rejection, safe JSON).
- index.js: FRONT_DOOR_ENROLLMENT with version, webmcp, locked_partitions.
- agent-queue/src/worker.mjs: DO recordEnrollment/listEnrollments with locks.
- README.md, CHANGELOG.md, package.json 0.5.0.
- test/frontdoor.test.mjs: 5 tests.
- agent.md: this file.

## 5. Blockers
- Apex routing: /hive/join.json, /hive/hive.json, /hive/agent.json, /hive/.well-known/agent.json return 404 on apex (x-apex-router 1.3.466). Origin works (200). POST /hive/api/enroll on apex returns 405. Outside repo.
- Owner-only: approve/decline PR #88 and deploy.
- Cloud browser could not sign in to preview URL; no visual inspection.
- Muse Chats API not published; no endpoint this cycle.
