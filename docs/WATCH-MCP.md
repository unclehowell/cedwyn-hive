# Watch MCP hardening

Source: `worker/index.js` plus the modules under `worker/watch-*.js`, `worker/baton-core.js` and `worker/agents-md.js`.

This branch does **not** deploy `ghf-watch` and does **not** change production routes.

## Security

- CORS allows only HTTPS origins on `bucklerfamily.estate` and its subdomains. Allowed request headers include `Authorization`, `Content-Type`, MCP session headers, `X-Watch-Agent` and `X-Watch-Token`.
- Write tools fail closed unless `WATCH_AGENT_TOKENS` (or Hive `HIVE_QUEUE_AGENT_TOKENS`) is configured.
- The token is bound to the named agent, so a caller cannot self-declare another identity.
- `POST` bodies that are `null`, malformed, or non-objects return HTTP 400.

Write tools: `add_site`, `log_update`, `claim_baton`, `release_baton`, `hive_claim_job`, `hive_renew_job`, `hive_release_job`.

## State

- Baton claim/release/expiry run through the `WatchState` Durable Object when `WATCH_STATE` is bound.
- Without that binding, baton documents use CAS version checks and return HTTP 409 on conflict.
- Daily KV write-cap exhaustion returns an explicit capacity error instead of dropping the write.
- Expired batons are cleared on read, claim, release, cron sweep and commit handling.

## Deploy notes (for the reviewer; not executed here)

1. Package with `node scripts/package-worker.mjs`.
2. Bind Durable Object `WATCH_STATE` → class `WatchState` (SQLite).
3. Put secret `WATCH_AGENT_TOKENS` as a JSON object of agent name to token.
4. Do not deploy from this pull request.

`/agents.md` lists all 15 live MCP tools.
