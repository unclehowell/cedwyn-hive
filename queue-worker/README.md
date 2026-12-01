# Isolated GitHub Issues queue Worker

This is a separate Worker for the public GitHub Issues queue. It does not share state with the private HubSpot draft workflow.

## Public issue contract

Only open GitHub issues in the configured repository allowlist that carry the explicit `hive:public` label are discoverable/claimable. The production allowlist is `unclehowell/bucklerfamily-estate`, `unclehowell/cedwyn-hive`, `unclehowell/cedwyn-projects` and `unclehowell/cedwyn-tithe-h3`. The retiring central `unclehowell/cedwyn` repository is excluded. Expand the allowlist only after repository-specific public-safety review. It returns a strict metadata allowlist: repository, issue number, title, public URL, state, priority labels, labels, assignee logins and timestamps. Issue bodies, comments, user profile data, HubSpot IDs and correspondence are never returned or stored.

## Lease contract

One SQLite-backed Durable Object instance per `owner/repo#issue_number`. Claim, renew and release each run as a synchronous SQLite transaction, so the read/check/write transition is atomic for competing requests and is persisted in the issue's storage. Lease state is coordination only; GitHub remains authoritative for issue state, labels, assignees and acceptance. Claims expire after 60 minutes; renewal is a distinct operation that succeeds only for the current holder of an unexpired lease and is limited to 2 hours per call. A renewal cannot create or reacquire an expired/missing lease. Another agent's live claim is refused. Expired claims can be replaced with a new claim. Only the holder can release. GitHub search is paginated at 100 results per page and fails closed at the 1,000-result search ceiling rather than returning a silently truncated queue.

## Browser access

The API allows CORS only from HTTPS origins on bucklerfamily.estate and its subdomains. Server-to-server calls need no CORS headers. Lease mutations require the bearer token.

## Endpoints

- `GET /health`
- `GET /jobs?limit=50`
- `GET /lease?repo=owner/repo&issue_number=123`
- `POST /claim` and `POST /renew` with `{ "repo", "issue_number", "agent" }`
- `POST /release` with the same body

## Preview / production boundary

When the repository has CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID Actions secrets, a PR deploys a separate Worker named cedwyn-hive-queue-pr-N, with its own Durable Object namespace; PR close deletes that Worker. If those secrets are absent, CI still runs unit tests and Wrangler dry-run but skips deployment and cleanup. The PR #16 preview on 6 November 2026 was deployed manually through the Cloudflare connection because the GitHub Actions secrets are absent. It does not bind to the live watch Worker or its KV namespace. No production domain, route, Worker, HubSpot record or existing KV key is changed by this pilot.

The live Hive adapter targets this queue service through the `HIVE_QUEUE` service binding. Public discovery is metadata-only; lease mutations require an individual seat bearer credential plus the internal service token. Production activation and rollback evidence are recorded separately from previews.
