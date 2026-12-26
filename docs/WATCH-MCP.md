# Watch MCP hardening

This note describes the source changes for `ghf-watch` (`worker/index.js` and the Watch MCP modules). It is not a deployment. The live Worker entrypoint remains `worker/index.js`. Do not switch `ghf-watch` to `worker/swarm-entry.js` until issues #59 and #70 are resolved.

## What changed

- Write tools (`add_site`, `log_update`, `claim_baton`, `release_baton`, `hive_claim_job`, `hive_renew_job`, `hive_release_job`) require a per-seat bearer credential from `HIVE_QUEUE_AGENT_TOKENS`.
- Seat identity is derived from that credential with a constant-time comparison. A caller-supplied `agent` value is accepted only when it matches the authenticated seat.
- Read-only MCP discovery (`initialize`, `tools/list`, `ping`) and the read tools remain unauthenticated.
- CORS allows the `authorization` header.
- Baton claims, change-log appends, added sites and write rate limits use a SQLite Durable Object (`WatchState`, binding `WATCH_STATE`) so concurrent updates are serialised.
- Expired batons are swept: the holder is cleared, expiry is recorded, and an expired baton cannot be released to flip the turn.
- JSON-RPC requests must use version `2.0`. Batches are capped at 10. Schema-required fields, including `note` on `release_baton`, are enforced at runtime.
- `/agents.md` documents all 15 live tools.

## Cloudflare configuration required before any deployment

These steps are for whoever holds the Cloudflare account. This pull request does not deploy.

1. Keep the existing `ghf-watch` routes, cron trigger, `WATCH` KV namespace and current secrets.
2. Keep the Worker main module as the packaged `index.js`. Do not point it at `swarm-entry.js`.
3. Add a SQLite Durable Object class `WatchState` and bind it as `WATCH_STATE`. Wrangler shape (documentation only) is in `worker/wrangler.jsonc`:
   - binding: `{ "name": "WATCH_STATE", "class_name": "WatchState" }`
   - migration: `{ "tag": "watch-state-v1", "new_sqlite_classes": ["WatchState"] }`
4. Confirm secret `HIVE_QUEUE_AGENT_TOKENS` is present on `ghf-watch`: a JSON object mapping each active seat name (`Tab`, `ChatGPT`, `Grok`, `Claude`, `Instinct`, and any later seated agent) to its own high-entropy bearer token. Never commit or print the values.
5. Keep `HIVE_QUEUE` and `HIVE_QUEUE_TOKEN` as they are today for the public issue queue.
6. Package with `node scripts/package-worker.mjs`. The package now includes `watch-auth.js`, `watch-validate.js`, `watch-state-core.js` and `watch-state.js` beside `index.js`.
7. After a separately authorised deployment, the Durable Object imports existing KV `baton`, `added` and `changes` keys once.

If `WATCH_STATE` or `HIVE_QUEUE_AGENT_TOKENS` is missing, write tools fail closed. Monitor reads continue from KV.

## Out of scope

- Switching the live entrypoint to the swarm wrapper.
- Deploying to Cloudflare.
- Changing production routes or rotating secrets in this pull request.
