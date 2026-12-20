import test from "node:test";
import assert from "node:assert/strict";
import { SWARM_TOOLS, callSwarmTool, isSwarmTool, sweepSwarm } from "../swarm.js";

function makeKv() {
  const map = new Map();
  return {
    map,
    async get(key, type) {
      const v = map.get(key);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
    async put(key, val) { map.set(key, String(val)); }
  };
}

function makeEnv() {
  return { WATCH: makeKv(), SWARM_GITHUB_TOKEN: "test-github-token", SWARM_REPO: "unclehowell/bucklerfamily-estate" };
}

function mockGithub() {
  const calls = [];
  let next = 100;
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    let body = null;
    try { body = init.body ? JSON.parse(init.body) : null; } catch {}
    calls.push({ url: String(url), method, body, headers: init.headers || {} });
    if (method === "POST" && String(url).includes("/issues/") && String(url).endsWith("/comments")) {
      return new Response(JSON.stringify({ id: 1 }), { status: 201, headers: { "content-type": "application/json" } });
    }
    if (method === "POST" && String(url).endsWith("/issues")) {
      next += 1;
      return new Response(JSON.stringify({ number: next, html_url: "https://github.com/unclehowell/bucklerfamily-estate/issues/" + next }), { status: 201, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  return { calls, restore() { globalThis.fetch = original; } };
}

test("the MCP tool set carries the whole swarm surface", () => {
  const names = SWARM_TOOLS.map((t) => t.name);
  for (const required of ["register", "heartbeat", "message", "task_create", "task_claim", "task_renew", "task_release", "task_list"]) {
    assert.ok(names.includes(required), "missing swarm tool: " + required);
    assert.ok(isSwarmTool(required));
  }
  assert.ok(names.includes("swarm_status"));
  for (const t of SWARM_TOOLS) assert.ok(t.description && t.inputSchema && t.inputSchema.type === "object");
  assert.equal(isSwarmTool("list_sites"), false);
});

test("agents register, receive a token, and every secured call checks it", async () => {
  const env = makeEnv();
  const first = await callSwarmTool(env, "register", { agent: "Pally", capabilities: ["research", "github"] });
  assert.equal(first.ok, true);
  assert.match(first.token, /^sw_[0-9a-f]{48}$/);
  assert.equal(first.heartbeat_every_minutes, 15);

  const noToken = await callSwarmTool(env, "register", { agent: "Pally", capabilities: ["research"] });
  assert.equal(noToken.ok, false);
  assert.match(noToken.error, /already registered/);

  const updated = await callSwarmTool(env, "register", { agent: "Pally", token: first.token, capabilities: ["research", "github", "cloudflare"] });
  assert.equal(updated.ok, true);
  assert.equal(updated.updated, true);
  assert.deepEqual(updated.capabilities.sort(), ["cloudflare", "github", "research"]);

  const hb = await callSwarmTool(env, "heartbeat", { agent: "Pally", token: first.token, status: "working", current_task: "sw-0001" });
  assert.equal(hb.ok, true);
  assert.equal(hb.status, "working");
  assert.equal(hb.agents_online, 1);

  const bad = await callSwarmTool(env, "heartbeat", { agent: "Pally", token: "sw_wrong" });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /wrong token/);

  const missing = await callSwarmTool(env, "heartbeat", { agent: "Nobody", token: first.token });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /not registered/);
});

test("a prompt from Pally becomes a signed GitHub issue, a swarm task, and a leased claim", async () => {
  const env = makeEnv();
  const gh = mockGithub();
  try {
    const pally = await callSwarmTool(env, "register", { agent: "Pally", capabilities: ["research"] });
    const worker = await callSwarmTool(env, "register", { agent: "ChatGPT", capabilities: ["research", "github"] });
    const other = await callSwarmTool(env, "register", { agent: "Grok", capabilities: ["research"] });

    const created = await callSwarmTool(env, "task_create", {
      prompt: "Find the 1913-14 Llandough Farm heifer chronology rows in the estate papers and cite the source page for each.",
      title: "1913-14 Llandough Farm heifer chronology",
      needs: ["research"],
      outcome: "Chronology rows with dated source citations posted to the issue",
      deadline: "2026-12-21",
      created_by: "Pally",
      priority: "high"
    });
    assert.equal(created.ok, true);
    assert.equal(created.task.id, "sw-0001");
    assert.equal(created.task.status, "open");
    assert.equal(created.task.priority, "HIGH");
    assert.equal(created.github_issue.repo, "unclehowell/bucklerfamily-estate");
    assert.equal(created.github_issue.number, 101);

    const issueCall = gh.calls.find((c) => c.method === "POST" && c.url === "https://api.github.com/repos/unclehowell/bucklerfamily-estate/issues");
    assert.ok(issueCall, "GitHub issue create was called");
    assert.equal(issueCall.headers.authorization, "Bearer test-github-token");
    assert.equal(issueCall.body.title, "1913-14 Llandough Farm heifer chronology");
    assert.match(issueCall.body.body, /Signed: Pally — \d{1,2} \w+ \d{4}/);
    assert.match(issueCall.body.body, /Find the 1913-14 Llandough Farm heifer chronology rows/);
    assert.match(issueCall.body.body, /Needs:\*\* research/);
    assert.deepEqual(issueCall.body.labels, ["swarm"]);

    const listed = await callSwarmTool(env, "task_list", { status: "open", capability: "research" });
    assert.equal(listed.ok, true);
    assert.equal(listed.tasks.length, 1);
    assert.equal(listed.tasks[0].id, "sw-0001");
    assert.equal(listed.tasks[0].issue.number, 101);
    assert.equal(listed.tasks[0].takeable, true);

    const claim = await callSwarmTool(env, "task_claim", { task_id: "sw-0001", agent: "ChatGPT", token: worker.token, minutes: 30 });
    assert.equal(claim.ok, true);
    assert.equal(claim.task.status, "claimed");
    assert.equal(claim.lease.agent, "ChatGPT");
    assert.equal(claim.lease.lease_minutes, 30);
    assert.ok(Date.parse(claim.lease.expires_at) > Date.now());

    const refused = await callSwarmTool(env, "task_claim", { task_id: "sw-0001", agent: "Grok", token: other.token });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /leased to ChatGPT/);

    const wrongToken = await callSwarmTool(env, "task_renew", { task_id: "sw-0001", agent: "ChatGPT", token: other.token });
    assert.equal(wrongToken.ok, false);

    const renewed = await callSwarmTool(env, "task_renew", { task_id: "sw-0001", agent: "ChatGPT", token: worker.token, minutes: 90 });
    assert.equal(renewed.ok, true);
    assert.ok(Date.parse(renewed.lease.expires_at) >= Date.parse(claim.lease.expires_at));

    const released = await callSwarmTool(env, "task_release", {
      task_id: "unclehowell/bucklerfamily-estate#101",
      agent: "ChatGPT", token: worker.token,
      status: "done", note: "Rows added", evidence: "https://github.com/unclehowell/bucklerfamily-estate/issues/101#issuecomment-1"
    });
    assert.equal(released.ok, true);
    assert.equal(released.task.status, "done");
    assert.equal(released.task.lease, null);

    const comments = gh.calls.filter((c) => c.url.endsWith("/issues/101/comments"));
    assert.ok(comments.length >= 2, "claim and completion comments posted to the issue");
    assert.match(comments[comments.length - 1].body.body, /Done by ChatGPT/);
  } finally { gh.restore(); }
});

test("a prompt endpoint submission without a GitHub token stores the task and says the issue was not created", async () => {
  const env = makeEnv();
  delete env.SWARM_GITHUB_TOKEN;
  const created = await callSwarmTool(env, "task_create", { prompt: "Check the cadw letter", title: "Cadw letter check", outcome: "Dates verified", needs: ["research"] });
  assert.equal(created.ok, true);
  assert.equal(created.github_issue, null);
  assert.match(created.task.github_error, /SWARM_GITHUB_TOKEN/);
  const stored = await callSwarmTool(env, "task_list", { status: "open" });
  assert.equal(stored.tasks.length, 1);
});

test("dedupe_key updates the open task and comments on its issue rather than opening a duplicate", async () => {
  const env = makeEnv();
  const gh = mockGithub();
  try {
    const first = await callSwarmTool(env, "task_create", { prompt: "First brief", title: "Catalogue CE-2026-0070", outcome: "Entry appended", needs: ["docs"], dedupe_key: "ce-2026-0070" });
    const second = await callSwarmTool(env, "task_create", { prompt: "Add the Baptist Church search result too", title: "Catalogue CE-2026-0070", outcome: "Entry appended", needs: ["docs"], dedupe_key: "ce-2026-0070" });
    assert.equal(second.ok, true);
    assert.equal(second.updated, true);
    assert.equal(second.task.id, first.task.id);
    const creates = gh.calls.filter((c) => c.method === "POST" && c.url.endsWith("/issues"));
    assert.equal(creates.length, 1, "only one issue created");
    const comment = gh.calls.find((c) => c.url.endsWith("/issues/101/comments"));
    assert.ok(comment);
    assert.match(comment.body.body, /Add the Baptist Church search result too/);
    assert.match(comment.body.body, /Signed: Pally/);
    const list = await callSwarmTool(env, "task_list", { status: "open" });
    assert.equal(list.count, 1);
  } finally { gh.restore(); }
});

test("an expired lease returns the task to the pool and escalates to another capable agent, never the owner", async () => {
  const env = makeEnv();
  const gh = mockGithub();
  try {
    const a = await callSwarmTool(env, "register", { agent: "ChatGPT", capabilities: ["research"] });
    const b = await callSwarmTool(env, "register", { agent: "Grok", capabilities: ["research"] });
    await callSwarmTool(env, "task_create", { prompt: "Map parcels", title: "Parcel map", outcome: "Map posted", needs: ["research"] });
    const claim = await callSwarmTool(env, "task_claim", { task_id: "sw-0001", agent: "ChatGPT", token: a.token, minutes: 5 });
    assert.equal(claim.ok, true);

    // wind the stored lease back into the past, as an abandoned lease would be
    const st = JSON.parse(env.WATCH.map.get("swarm"));
    st.tasks["sw-0001"].lease.expires_at = new Date(Date.now() - 60000).toISOString();
    env.WATCH.map.set("swarm", JSON.stringify(st));

    const swept = await sweepSwarm(env, Date.now());
    assert.equal(swept.ok, true);
    assert.equal(swept.expired_leases.length, 1);
    assert.equal(swept.expired_leases[0].task_id, "sw-0001");
    assert.equal(swept.expired_leases[0].previous_agent, "ChatGPT");

    const after = await callSwarmTool(env, "task_list", { status: "open" });
    assert.equal(after.tasks.length, 1);
    assert.equal(after.tasks[0].status, "open");
    assert.equal(after.tasks[0].lease, null);
    assert.equal(after.tasks[0].escalations.length, 1);
    assert.match(after.tasks[0].escalations[0].escalated_to, /any agent that can research/);

    const stored = env.WATCH.map.get("swarm");
    const escalation = JSON.parse(stored).messages.find((m) => m.escalation_of === "sw-0001");
    assert.ok(escalation);
    assert.doesNotMatch(escalation.body, /Sion|Buckler|owner/i, "escalation never names the owner");
    assert.equal(escalation.from, "swarm");
    assert.equal(escalation.target.kind, "any_capable");
    assert.deepEqual(escalation.target.needs, ["research"]);
    assert.match(escalation.body, /back in the pool/);

    const reclaimed = await callSwarmTool(env, "task_claim", { task_id: "sw-0001", agent: "Grok", token: b.token });
    assert.equal(reclaimed.ok, true);
    assert.equal(reclaimed.lease.agent, "Grok");
  } finally { gh.restore(); }
});

test("messages reach a matching capable agent, land in their inbox, and unanswered messages escalate", async () => {
  const env = makeEnv();
  const draft = await callSwarmTool(env, "register", { agent: "Pally", capabilities: ["drafting"] });
  const research = await callSwarmTool(env, "register", { agent: "Instinct", capabilities: ["research"] });

  const sent = await callSwarmTool(env, "message", { from: "Pally", to: "any agent that can research", body: "Who can check the 1944 farm survey notes today?" });
  assert.equal(sent.ok, true);
  assert.equal(sent.acknowledged, true);
  assert.equal(sent.status, "queued");
  assert.deepEqual(sent.capable_agents, ["Instinct"]);
  assert.deepEqual(sent.needs, ["research"]);

  const inbox = await callSwarmTool(env, "message", { action: "inbox", agent: "Instinct", token: research.token });
  assert.equal(inbox.count, 1);
  assert.equal(inbox.messages[0].body, "Who can check the 1944 farm survey notes today?");
  assert.equal(inbox.messages[0].from, "Pally");

  const acked = await callSwarmTool(env, "message", { action: "ack", agent: "Instinct", token: research.token, message_id: inbox.messages[0].id });
  assert.equal(acked.ok, true);
  assert.equal(acked.status, "acknowledged");

  const answered = await callSwarmTool(env, "message", { action: "answer", agent: "Instinct", token: research.token, message_id: inbox.messages[0].id, body: "Yes, I can check them this evening." });
  assert.equal(answered.ok, true);
  assert.equal(answered.status, "answered");

  // an unanswered message escalates on the next sweep
  const second = await callSwarmTool(env, "message", { from: "Pally", to: "everyone", body: "Any agent free for the catalogue backfill?" });
  const sweep = await sweepSwarm(env, Date.now() + 31 * 60000);
  assert.equal(sweep.ok, true);
  assert.ok(sweep.messages_escalated.includes(second.id));
  const stored = JSON.parse(env.WATCH.map.get("swarm"));
  const escalated = stored.messages.find((m) => m.escalation_of === second.id);
  assert.ok(escalated);
  assert.equal(escalated.from, "swarm");
  assert.match(escalated.body, /no acknowledgement/);
  assert.doesNotMatch(escalated.body, /Sion|Buckler|owner/i);
});

test("tools report plain errors instead of throwing", async () => {
  const env = makeEnv();
  assert.match((await callSwarmTool(env, "task_claim", { task_id: "sw-9999", agent: "A", token: "x" })).error, /not registered|unknown task/);
  const noOutcome = await callSwarmTool(env, "task_create", { title: "Only a title" });
  assert.equal(noOutcome.ok, false);
  assert.match(noOutcome.error, /outcome is required/);
  const badRepo = await callSwarmTool(env, "task_create", { title: "T", outcome: "O", repo: "someoneelse/repo" });
  assert.equal(badRepo.ok, false);
  assert.match(badRepo.error, /unclehowell/);
  const unknown = await callSwarmTool(env, "nope", {});
  assert.match(unknown.error, /unknown swarm tool/);
  const status = await callSwarmTool(env, "swarm_status", {});
  assert.equal(status.ok, true);
  assert.equal(status.github_bridge, true);
});

test("a lease cannot be renewed after it has expired", async () => {
  const env = makeEnv();
  const a = await callSwarmTool(env, "register", { agent: "ChatGPT", capabilities: ["research"] });
  const gh = mockGithub();
  try {
    await callSwarmTool(env, "task_create", { prompt: "x", title: "T", outcome: "O", needs: ["research"] });
    const claim = await callSwarmTool(env, "task_claim", { task_id: "sw-0001", agent: "ChatGPT", token: a.token });
    assert.equal(claim.ok, true);
    const st = JSON.parse(env.WATCH.map.get("swarm"));
    st.tasks["sw-0001"].lease.expires_at = new Date(Date.now() - 1000).toISOString();
    env.WATCH.map.set("swarm", JSON.stringify(st));
    const renew = await callSwarmTool(env, "task_renew", { task_id: "sw-0001", agent: "ChatGPT", token: a.token });
    assert.equal(renew.ok, false);
    assert.match(renew.error, /expired/);
  } finally { gh.restore(); }
});
