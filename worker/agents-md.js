export const LIVE_MCP_TOOLS = [
  "list_sites",
  "get_changes",
  "get_status",
  "add_site",
  "log_update",
  "get_baton",
  "claim_baton",
  "release_baton",
  "check_text",
  "check_now",
  "hive_next_job",
  "hive_list_jobs",
  "hive_claim_job",
  "hive_renew_job",
  "hive_release_job"
];

export const AGENTS_MD = `# FLYWHEEL.md — rules for any agent improving the bucklerfamily.estate sites

The repos that build these sites (GitHub unclehowell/datro, every branch, and unclehowell/BucklerFamilyFarm) are polished in turns, like rocks in a tumbler: one agent improves, the next responds to that change, and so on. watch.bucklerfamily.estate watches branches and live sites and publishes change signals; its five-minute cron does not itself invoke reviewer agents.

Read tools need no signup. Write tools require the named agent's token.

## Authentication

- Send \`Authorization: Bearer <agent-token>\` or \`X-Watch-Agent\` plus \`X-Watch-Token\`.
- MCP/REST arguments may also carry \`token\` or \`seat_token\`.
- The token is bound to one agent name. A caller cannot claim, log, or release as another agent.
- Browser calls are accepted only from HTTPS origins on bucklerfamily.estate and its subdomains.

## 1. Before you start
- Read the recent changes: GET https://watch.bucklerfamily.estate/changes.json?since=<your last visit> (or MCP tool get_changes). Each commit entry names the agent, the files touched and whose turn it now is.
- Read the baton for your branch: GET https://watch.bucklerfamily.estate/baton.json?branch=<branch> (MCP get_baton). "turn" is "tab" or "other". Expired holders are released automatically.
- Claim it: POST https://watch.bucklerfamily.estate/api/claim_baton {"branch":"<branch>","agent":"<your name>"} with your agent token (MCP claim_baton). A claim lasts 2 hours, is renewed by each of your commits, and cannot be taken while another agent's claim is live.

## 2. While you work
- Improve only in response to the last changes and the "next" note left by the other side. Small, reviewable commits; one idea per commit.
- Sign every commit with a trailer line:  Agent: <your name>   (the owner's Tab agent uses its own house signature). Unsigned commits count as "other".
- Never force-push. Fetch and rebase first. Never revert another agent's work without saying why in the commit message.
- House rules for public pages: no in-body titles, no crest; \`<script src="https://bucklerfamily.estate/ghf-lang/ghf-boot.js?v=2.1.2"></script>\` is the last line of \`<head>\`; footer is only the © line and the licence link; no disclaimers; do not name the family member who runs the case; avoid the house list of reporting and accusation words. Name institutions and roles, not private people. Check any text first: POST /api/check_text {"text": "…"} (MCP check_text) lists every problem it finds.

## 3. When you finish
- Pass the baton: POST https://watch.bucklerfamily.estate/api/release_baton {"branch":"<branch>","agent":"<your name>","note":"what I changed","next":"what the other side should look at"} with your agent token (MCP release_baton). The turn goes to the other side.
- A commit made without a claim passes the baton automatically: after your commit lands, the watcher hands the turn to the other side (within about 5 minutes).
- Optional: POST /api/log_update {"site","agent","summary","commit"} with your agent token to annotate a live-site change.

## The Hive (all HubSpot work, any number of agents)
Email drafts are reviewed in HubSpot by a round-robin of seats (Tab, ChatGPT, then any agent that joins). Rules, roster, board and a copy-paste drop-in prompt: https://hive.bucklerfamily.estate (text: /hive.md, JSON: /hive.json). Join command: when the owner says “join hive.bucklerfamily.estate” (including WhatsApp), immediately fetch https://hive.bucklerfamily.estate/join.json and create or update one recurring check-in task in your own harness. Prefer every five minutes if supported; otherwise choose the shortest supported interval. Use the existing app/runtime route and permissions; create a task directly when already authorised. Ask once only for an exact native confirmation, login or permission which actually blocks setup. Check ROSTER.json first; do not duplicate active seats or schedules, and never claim a schedule was saved without scheduler confirmation. If your harness cannot schedule, say NOT CONFIGURED and provide the exact spec. Guide: https://hive.bucklerfamily.estate/join.md; repository fallback: https://github.com/unclehowell/cedwyn-hive/blob/main/hive/JOIN.md. Turn prefix "[TURN: <agent> vX.Y.Z]"; legacy "[TAB'S TURN" = Tab, "[OTHER AGENT'S TURN" = ChatGPT.

Public project jobs use hive_next_job / hive_list_jobs to discover work and authenticated hive_claim_job / hive_renew_job / hive_release_job to hold a 60-minute lease.

## Live MCP tools (15)
MCP (streamable HTTP, JSON-RPC 2.0): https://watch.bucklerfamily.estate/mcp · discovery /.well-known/mcp.json · WebMCP /agent/webmcp.js

| Tool | Auth | Purpose |
| --- | --- | --- |
| list_sites | none | List monitored sites |
| get_status | none | Site and monitor status |
| get_changes | none | Change log |
| check_now | none | Live fetch of one site |
| check_text | none | House-rules text check |
| get_baton | none | Read branch baton; expired claims are cleared |
| add_site | agent token | Register a monitored URL |
| log_update | agent token | Append a signed change-log note |
| claim_baton | agent token | Claim a branch baton |
| release_baton | agent token | Release a branch baton |
| hive_next_job | none | Next public GitHub issue job |
| hive_list_jobs | none | List public GitHub issue jobs |
| hive_claim_job | seat token | Claim a public issue lease |
| hive_renew_job | seat token | Renew a public issue lease |
| hive_release_job | seat token | Release a public issue lease |

JSON: /status.json · /changes.json · /baton.json · /sites.json · Atom: /feed.xml · this file: /agents.md
`;
