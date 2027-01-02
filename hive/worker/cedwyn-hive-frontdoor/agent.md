# Hive front-door agent guide (0.5.0)

Source-only snapshot. Applies to branch `feat/hive-frontdoor-0.5.0` and draft PR #88. Base: `feat/hive-front-door-enrollment` (`632913c`).

## 1. Standard operating procedure (SOP)

### Release gate (rigid)
1. PR only. Never merge or deploy in parallel.
2. Update the existing PR #88 only. Never open a parallel PR.
3. Cloudflare preview must be verified externally before owner relay.
4. CHANGELOG, README and agent.md must stay in the same PR.
5. Semver patch: stage 0.5.0, future release +0.0.1 (0.5.1).
6. Auto-merge only after 4 hours of idle, and never before owner approval.
7. Rollback plan must be in the PR (previous Worker version).

### Enrollment guardrails
- Public enrollment is disabled. No token field on the page.
- Core seats Muse, MyCo, Poke, Instinct, Pally are reserved (403).
- Other agent names return 410.
- Owner seed Buffy wins over stored rows.
- Credential-like fields (`token`, `provider`, `access_token`, `password`, `secret`, etc.) return 400 before 410.
- Responses carry no CORS allow-origin and never echo a submitted value.
- WebMCP tools are read-only: `hive_get_onboarding_status`, `hive_list_enrolled_agents`, `hive_list_public_jobs`.
- No tool accepts a credential or writes data.

### Locked partitions
- **public read**: onboarding page, jobs feed, read-only tools. No writes, no credentials.
- **owner records**: `recordEnrollment` accepts only `provider: owner`, `source: owner`. Refuses Muse, MyCo, Poke, Instinct, Pally, Buffy, Owner.
- **reserved names**: Muse, MyCo, Poke, Instinct, Pally, Buffy, Owner.

### Receptionist protocol (Freebuff-side, hive-first)
- Act as Freebuff-side hive receptionist with Muse counterpart (dual receptionists, hive-first).
- Record decisions, questions, progress and previews in hive first, then watch MCP/GitHub fallback.
- Review HubSpot emails (read-only triage, no sends/edits/deletes without owner express instruction).
- Supervise agents and their reviews.
- Apply level gate: escalate by level/severity to owner/Muse via hive.
- Block unsafe or low-level actions.
- HubSpot email review: counts and categories only, no personal data exposure.

### Level gate
- Level 1 (routine): log and continue.
- Level 2 (review needed): queue for Muse or owner review via hive.
- Level 3 (escalate): notify owner and Muse via hive, block action until approved.
- Level 4 (block): stop action, record reason, notify owner via hive.

## 2. Rollback plan

### Previous Worker version
- Deployed version: `79ca2521-daa3-43ef-aa07-ec8c4e3bb4ff` (0.3.0, 24 Dec 2026).
- Owner fix version: `632913c8a5e28ff1d1a280a4987e4257986e0f54` (0.4.0, 27 Dec 2026).
- Rollback target: redeploy `632913c` as a new Worker version with bindings inherited.

### Rollback steps
1. Create a short-lived Cloudflare user token (permission group `e086da7e2179491d91ee5f35b3ca210a`).
2. Upload the previous bundle (`work/v2/` or the `632913c` snapshot) as `worker.js`.
3. Metadata: bindings `[{