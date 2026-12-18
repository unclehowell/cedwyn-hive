// watch.bucklerfamily.estate — agent swarm layer (18 Dec 2026).
// Adds the swarm tool set to the ghf-watch MCP endpoint: register, heartbeat, message,
// task_create, task_claim, task_renew, task_release, task_list (plus swarm_status and swarm_sweep).
// Storage: the existing WATCH Workers KV namespace, one key "swarm" — no new store, no new database.
// GitHub bridge: task_create opens (or updates, via a comment) an issue in an unclehowell/* repository,
// signed by the task's author (Pally by default), so the swarm's work is visible and claimable on GitHub.
// Expired leases go back to the pool and escalate to another capable agent — never to the owner.

export const SWARM_VERSION = "1.0.0";
const KEY = "swarm";
const DEFAULT_LEASE_MIN = 60;
const MAX_LEASE_MIN = 120;
const HEARTBEAT_MIN = 15;
const AGENT_ONLINE_MIN = 30;
const MAX_AGENTS = 200;
const MAX_TASKS = 500;
const MAX_MESSAGES = 400;
const MAX_WRITES_DAY = 300;
const MESSAGE_ESCALATE_MIN = 30;
const DEFAULT_REPO = "unclehowell/bucklerfamily-estate";
const REPO_RE = /^unclehowell\/[A-Za-z0-9_.-]{1,90}$/;
const TASK_REF_RE = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([1-9][0-9]{0,8})$/;

const nowISO = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");
const day = () => nowISO().slice(0, 10);
const clean = (s, n = 120) => String(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const cleanText = (s, n = 4000) => String(s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, n);
const mins = (n, d) => { const v = Number(n); return Number.isFinite(v) ? v : d; };

function ukDate(ms = Date.now()) {
  try { return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" }).format(new Date(ms)); }
  catch { return new Date(ms).toISOString().slice(0, 10); }
}

async function sha256hex(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken() {
  const a = new Uint8Array(24);
  crypto.getRandomValues(a);
  return "sw_" + [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function splitList(v, n = 40) {
  const arr = Array.isArray(v) ? v : String(v || "").split(/[,;\n]/);
  return [...new Set(arr.map((x) => clean(x, n).toLowerCase()).filter(Boolean))].slice(0, 20);
}

function error(message, extra = {}) { return { ok: false, error: message, ...extra }; }

async function loadSwarm(env) {
  if (!env || !env.WATCH) return null;
  let st = null;
  try { st = await env.WATCH.get(KEY, "json"); } catch { st = null; }
  if (typeof st === "string") { try { st = JSON.parse(st); } catch { st = null; } }
  if (!st || typeof st !== "object") st = {};
  st.seq = Number(st.seq) || 0;
  st.agents = st.agents && typeof st.agents === "object" ? st.agents : {};
  st.tasks = st.tasks && typeof st.tasks === "object" ? st.tasks : {};
  st.messages = Array.isArray(st.messages) ? st.messages : [];
  st.writes = st.writes && typeof st.writes === "object" ? st.writes : { day: day(), n: 0 };
  return st;
}

async function saveSwarm(env, st, countWrite = true) {
  if (countWrite) {
    if (st.writes.day !== day()) st.writes = { day: day(), n: 0 };
    if (st.writes.n >= MAX_WRITES_DAY) return { ok: false, error: "swarm daily write budget reached; try again after 00:00 UTC" };
    st.writes.n += 1;
  }
  st.updated = nowISO();
  if (st.messages.length > MAX_MESSAGES) st.messages = st.messages.slice(-MAX_MESSAGES);
  const ids = Object.keys(st.tasks);
  if (ids.length > MAX_TASKS) { ids.sort((a, b) => String(st.tasks[a].created_at).localeCompare(String(st.tasks[b].created_at))); for (const id of ids.slice(0, ids.length - MAX_TASKS)) delete st.tasks[id]; }
  await env.WATCH.put(KEY, JSON.stringify(st));
  return { ok: true };
}

const agentKey = (name) => clean(name, 60).toLowerCase();

async function authAgent(st, agent, token) {
  const key = agentKey(agent);
  if (!key) return { error: "agent is required" };
  const rec = st.agents[key];
  if (!rec) return { error: "agent is not registered; call register first" };
  if (!token) return { error: "token is required" };
  const h = await sha256hex(token);
  if (rec.token_hash !== h) return { error: "wrong token for " + rec.name };
  return { key, rec };
}

function touchAgent(st, rec, a = {}) {
  rec.last_seen = nowISO();
  if (a.status && ["idle", "working", "blocked"].includes(String(a.status).toLowerCase())) rec.status = String(a.status).toLowerCase();
  if (a.current_task !== undefined) rec.current_task = clean(a.current_task, 120) || null;
  if (a.note !== undefined) rec.note = clean(a.note, 300) || null;
  return rec;
}

function onlineAgents(st, nowMs = Date.now()) {
  return Object.values(st.agents).filter((x) => x.last_seen && nowMs - Date.parse(x.last_seen) <= AGENT_ONLINE_MIN * 60000);
}

function agentCan(agentRec, needs) {
  if (!needs || !needs.length) return true;
  const caps = new Set(Array.isArray(agentRec.capabilities) ? agentRec.capabilities : []);
  return needs.some((n) => caps.has(n));
}

function targetOf(a = {}) {
  const to = clean(a.to, 100).toLowerCase();
  if (!to || ["everyone", "all", "*", "swarm"].includes(to)) return { kind: "everyone", to: "everyone", needs: [] };
  const m = to.match(/^any agent(?: that)?\s+can(?:\s+do)?\s+(.+)$/) || to.match(/^any(?:one)?\s+who\s+can\s+(.+)$/);
  if (m) return { kind: "any_capable", to: clean(a.to, 100), needs: splitList(m[1]) };
  const needs = splitList(a.needs || a.capabilities);
  if (needs.length) return { kind: "any_capable", to: "any agent that can " + needs.join(", "), needs };
  return { kind: "agent", to: clean(a.to, 60), needs: [] };
}

function matchesTarget(msg, rec) {
  if (msg.target.kind === "everyone") return true;
  if (msg.target.kind === "agent") return msg.target.to.toLowerCase() === rec.name.toLowerCase();
  return agentCan(rec, msg.target.needs);
}

function pushMessage(st, msg) {
  st.seq += 1;
  const rec = { id: "m" + st.seq, n: st.seq, at: nowISO(), acks: {}, answers: [], escalated: false, status: "queued", ...msg };
  st.messages.push(rec);
  return rec;
}

function taskRef(st, ref) {
  const r = clean(ref, 120);
  if (!r) return null;
  if (st.tasks[r]) return st.tasks[r];
  if (st.tasks["sw-" + r]) return st.tasks["sw-" + r];
  const m = r.match(TASK_REF_RE);
  if (m) {
    const key = (m[1] + "#" + m[2]).toLowerCase();
    return Object.values(st.tasks).find((t) => t.issue && t.issue.key === key) || null;
  }
  return null;
}

function taskDue(t, nowMs = Date.now()) { return t.deadline && Date.parse(t.deadline) < nowMs; }

function taskView(t, nowMs = Date.now()) {
  const out = {
    id: t.id, title: t.title, needs: t.needs || [], outcome: t.outcome, deadline: t.deadline || null, priority: t.priority || "NONE",
    status: t.status, overdue: t.status !== "done" && taskDue(t, nowMs),
    lease: t.lease ? { agent: t.lease.agent, claimed_at: t.lease.claimed_at, expires_at: t.lease.expires_at, lease_minutes: t.lease.lease_minutes } : null,
    repo: t.repo, issue: t.issue ? { repo: t.issue.repo, number: t.issue.number, url: t.issue.url, key: t.issue.key } : null,
    created_by: t.created_by, created_at: t.created_at, updated_at: t.updated_at,
    escalations: t.escalations || [], takeable: t.status === "open" && !t.lease
  };
  if (t.github_error) out.github_error = t.github_error;
  return out;
}

function signedLine(name, ms = Date.now()) { return "Signed: " + clean(name || "Pally", 60) + " — " + ukDate(ms); }

function issueBody(task) {
  const lines = [];
  if (task.prompt) lines.push(cleanText(task.prompt, 6000), "");
  lines.push("## Swarm task " + task.id, "");
  lines.push("**Outcome:** " + task.outcome);
  if (task.needs && task.needs.length) lines.push("**Needs:** " + task.needs.join(", "));
  if (task.deadline) lines.push("**Deadline:** " + task.deadline);
  lines.push("**Task id:** " + task.id + " (watch.bucklerfamily.estate/mcp swarm: task_claim, task_renew, task_release)", "");
  lines.push(signedLine(task.created_by));
  return lines.join("\n").slice(0, 60000);
}

function githubToken(env) { return env && (env.SWARM_GITHUB_TOKEN || env.GITHUB_TOKEN || ""); }

async function ghFetch(env, path, init = {}) {
  const token = githubToken(env);
  if (!token) return { ok: false, error: "SWARM_GITHUB_TOKEN is not configured, so no GitHub issue was written" };
  const res = await fetch("https://api.github.com" + path, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      authorization: "Bearer " + token,
      "x-github-api-version": "2022-11-28",
      "content-type": "application/json",
      "user-agent": "ghf-watch-swarm/" + SWARM_VERSION,
      ...(init.headers || {})
    }
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) return { ok: false, error: "GitHub " + (init.method || "GET") + " " + path + " failed (HTTP " + res.status + ")", http_status: res.status, detail: data && data.message ? String(data.message).slice(0, 200) : undefined };
  return { ok: true, data };
}

async function createGithubIssue(env, task) {
  if (!REPO_RE.test(task.repo)) return { ok: false, error: "repo must be an unclehowell/* repository" };
  const labels = [...new Set([...(task.labels || []), "swarm"])].slice(0, 10);
  const r = await ghFetch(env, "/repos/" + task.repo + "/issues", { method: "POST", body: JSON.stringify({ title: task.title, body: issueBody(task), labels }) });
  if (!r.ok) return r;
  const number = Number(r.data && r.data.number);
  return { ok: true, repo: task.repo, number, url: String(r.data && r.data.html_url || ("https://github.com/" + task.repo + "/issues/" + number)), key: (task.repo + "#" + number).toLowerCase() };
}

async function commentOnIssue(env, issue, body) {
  if (!issue || !issue.repo || !issue.number) return { ok: false, error: "no GitHub issue linked" };
  const r = await ghFetch(env, "/repos/" + issue.repo + "/issues/" + issue.number + "/comments", { method: "POST", body: JSON.stringify({ body: String(body).slice(0, 60000) }) });
  return r.ok ? { ok: true, url: issue.url || ("https://github.com/" + issue.repo + "/issues/" + issue.number) } : r;
}

async function commentQuietly(env, issue, body) {
  if (!githubToken(env) || !issue) return null;
  try { return await commentOnIssue(env, issue, body); } catch (e) { return { ok: false, error: String(e && e.message || e).slice(0, 160) }; }
}

// ---- tools -----------------------------------------------------------------

async function register(env, a) {
  const name = clean(a.agent || a.name, 60);
  if (!name || name.length < 2) return error("agent is required (2-60 characters)");
  if (!/^[\w .:()\-]+$/.test(name)) return error("agent name must use letters, numbers, spaces, dots, colons, brackets or hyphens");
  const st = await loadSwarm(env); if (!st) return error("swarm storage is not configured (WATCH KV missing)");
  const key = agentKey(name);
  if (Object.keys(st.agents).length >= MAX_AGENTS && !st.agents[key]) return error("the swarm has reached its agent limit");
  let rec = st.agents[key];
  if (rec) {
    if (!a.token) return error("agent name is already registered; call register again with your token to update it");
    const auth = await authAgent(st, name, a.token);
    if (auth.error) return error(auth.error);
    if (a.capabilities !== undefined) rec.capabilities = splitList(a.capabilities);
    if (a.notes !== undefined) rec.notes = clean(a.notes, 300);
    touchAgent(st, rec, a);
    const saved = await saveSwarm(env, st); if (!saved.ok) return saved;
    return { ok: true, agent: rec.name, updated: true, capabilities: rec.capabilities, heartbeat_every_minutes: HEARTBEAT_MIN, agents: Object.keys(st.agents).length, tasks_open: Object.values(st.tasks).filter((t) => t.status !== "done").length };
  }
  const token = randomToken();
  rec = { name, key, capabilities: splitList(a.capabilities), notes: clean(a.notes, 300) || null, token_hash: await sha256hex(token), registered_at: nowISO(), last_seen: nowISO(), status: "idle", current_task: null };
  st.agents[key] = rec;
  const saved = await saveSwarm(env, st); if (!saved.ok) return saved;
  return { ok: true, agent: name, token, capabilities: rec.capabilities, registered_at: rec.registered_at, heartbeat_every_minutes: HEARTBEAT_MIN, agents: Object.keys(st.agents).length, next: "Call heartbeat every " + HEARTBEAT_MIN + " minutes with agent+token; call task_list to see open work." };
}

async function heartbeat(env, a) {
  const st = await loadSwarm(env); if (!st) return error("swarm storage is not configured");
  const auth = await authAgent(st, a.agent, a.token); if (auth.error) return error(auth.error);
  touchAgent(st, auth.rec, a);
  const unread = st.messages.filter((m) => matchesTarget(m, auth.rec) && !(m.acks && m.acks[auth.key])).slice(-20).map((m) => ({ id: m.id, at: m.at, from: m.from, to: m.to, body: m.body, status: m.status, reply_to: m.reply_to || null }));
  const leases = Object.values(st.tasks).filter((t) => t.lease && agentKey(t.lease.agent) === auth.key).map((t) => ({ id: t.id, title: t.title, expires_at: t.lease.expires_at }));
  const open = Object.values(st.tasks).filter((t) => t.status === "open" && (!t.needs || !t.needs.length || agentCan(auth.rec, t.needs))).length;
  const saved = await saveSwarm(env, st); if (!saved.ok) return saved;
  return { ok: true, agent: auth.rec.name, now: auth.rec.last_seen, status: auth.rec.status, capabilities: auth.rec.capabilities, your_leases: leases, unread_messages: unread, open_tasks_for_you: open, agents_online: onlineAgents(st).length };
}

async function message(env, a) {
  const st = await loadSwarm(env); if (!st) return error("swarm storage is not configured");
  const action = clean(a.action || "send", 20).toLowerCase();
  if (action === "inbox") {
    const auth = await authAgent(st, a.agent, a.token); if (auth.error) return error(auth.error);
    const list = st.messages.filter((m) => matchesTarget(m, auth.rec) && !(m.acks && m.acks[auth.key])).slice(-50).map((m) => ({ id: m.id, at: m.at, from: m.from, to: m.to, body: m.body, reply_to: m.reply_to || null, status: m.status }));
    return { ok: true, agent: auth.rec.name, count: list.length, messages: list };
  }
  if (action === "ack" || action === "answer") {
    const auth = await authAgent(st, a.agent, a.token); if (auth.error) return error(auth.error);
    const mid = clean(a.message_id || a.id, 20);
    const m = st.messages.find((x) => x.id === mid);
    if (!m) return error("unknown message " + mid);
    m.acks = m.acks || {};
    m.acks[auth.key] = nowISO();
    if (action === "answer" && cleanText(a.body, 2000)) {
      m.answers = m.answers || [];
      m.answers.push({ from: auth.rec.name, at: nowISO(), body: cleanText(a.body, 2000) });
    }
    m.status = action === "answer" ? "answered" : (m.status === "answered" ? "answered" : "acknowledged");
    const saved = await saveSwarm(env, st); if (!saved.ok) return saved;
    return { ok: true, message_id: m.id, status: m.status, acknowledged_by: auth.rec.name };
  }
  const body = cleanText(a.body, 2000);
  if (!body) return error("body is required");
  if (!a.from) return error("from (your agent name) is required");
  const target = targetOf(a);
  const msg = pushMessage(st, { from: clean(a.from, 60), to: target.to, target, body, reply_to: clean(a.reply_to, 20) || null, needs_answer: a.needs_answer !== false });
  const recipients = onlineAgents(st).filter((r) => matchesTarget(msg, r)).map((r) => r.name);
  const canList = target.kind === "any_capable" ? Object.values(st.agents).filter((r) => agentCan(r, target.needs)).map((r) => r.name).slice(0, 10) : recipients.slice(0, 10);
  msg.delivered_to = recipients;
  const saved = await saveSwarm(env, st); if (!saved.ok) return saved;
  return { ok: true, id: msg.id, acknowledged: true, status: "queued", to: msg.to, needs: target.needs, delivered_to: recipients, capable_agents: canList, note: "The swarm has acknowledged the message. Recipients see it on heartbeat; if it is not acknowledged within " + MESSAGE_ESCALATE_MIN + " minutes it is escalated to another capable agent, never to the owner." };
}

async function taskCreate(env, a) {
  const st = await loadSwarm(env); if (!st) return error("swarm storage is not configured");
  const title = clean(a.title || (a.prompt ? String(a.prompt).split(/\n|\. /)[0] : ""), 200);
  const outcome = clean(a.outcome, 400);
  const prompt = cleanText(a.prompt || a.body || "", 6000);
  if (!title) return error("title is required");
  if (!outcome) return error("outcome is required (what done looks like)");
  const createdBy = clean(a.created_by || a.from || a.agent || "Pally", 60);
  if (a.agent && a.token) { const auth = await authAgent(st, a.agent, a.token); if (auth.error) return error(auth.error); }
  const dedupe = clean(a.dedupe_key, 120).toLowerCase();
  if (dedupe) {
    const existing = Object.values(st.tasks).find((t) => t.dedupe_key === dedupe && t.status !== "done");
    if (existing) {
      const extra = cleanText(a.prompt || a.body || "Updated by " + createdBy, 2000);
      let updated = null;
      if (existing.issue) updated = await commentOnIssue(env, existing.issue, "Update from " + createdBy + " (" + nowISO() + "):\n\n" + extra + "\n\n" + signedLine(createdBy));
      existing.updated_at = nowISO();
      (existing.history = existing.history || []).push({ at: nowISO(), by: createdBy, event: "updated", note: clean(a.prompt || a.note, 300) || "dedupe update" });
      const saved = await saveSwarm(env, st); if (!saved.ok) return saved;
      return { ok: true, updated: true, task: taskView(existing), github_comment: updated };
    }
  }
  const repo = clean(a.repo, 120) || clean(env && env.SWARM_REPO, 120) || DEFAULT_REPO;
  if (!REPO_RE.test(repo)) return error("repo must be an unclehowell/* repository");
  st.seq += 1;
  const id = "sw-" + String(st.seq).padStart(4, "0");
  const task = {
    id, title, needs: splitList(a.needs || a.capabilities), outcome, deadline: clean(a.deadline, 40) || null,
    prompt, repo, labels: splitList(a.labels), priority: ["HIGH", "MEDIUM", "LOW"].includes(String(a.priority || "").toUpperCase()) ? String(a.priority).toUpperCase() : "NONE",
    created_by: createdBy, created_at: nowISO(), updated_at: nowISO(), status: "open", lease: null, escalations: [],
    dedupe_key: dedupe || null, history: [{ at: nowISO(), by: createdBy, event: "created" }]
  };
  let issue = null;
  const m = clean(a.issue, 120).match(TASK_REF_RE);
  if (m) {
    const irepo = m[1].toLowerCase();
    if (!REPO_RE.test(irepo)) return error("issue must be in an unclehowell/* repository");
    issue = { repo: irepo, number: Number(m[2]), key: irepo + "#" + m[2], url: "https://github.com/" + irepo + "/issues/" + m[2] };
    const c = await commentOnIssue(env, issue, "Swarm task " + id + " lodged by " + createdBy + ":\n\n" + (prompt || title) + "\n\n" + issueBody(task));
    task.github_comment = c;
  } else {
    const r = await createGithubIssue(env, task);
    if (r.ok) issue = { repo: r.repo, number: r.number, key: r.key, url: r.url };
    else task.github_error = r.error || "GitHub issue was not created";
  }
  task.issue = issue;
  st.tasks[id] = task;
  const saved = await saveSwarm(env, st); if (!saved.ok) return saved;
  return { ok: true, task: taskView(task), github_issue: issue, note: issue ? "GitHub issue created or updated; agents claim it with task_claim." : "Task stored in the swarm; GitHub issue was not created: " + (task.github_error || "unknown error") };
}

async function sweep(env, nowMs = Date.now()) {
  const st = await loadSwarm(env); if (!st) return error("swarm storage is not configured");
  const expired = [];
  const iso = new Date(nowMs).toISOString().replace(/\.\d+Z$/, "Z");
  for (const t of Object.values(st.tasks)) {
    if (t.lease && t.status !== "done" && Date.parse(t.lease.expires_at || 0) <= nowMs) {
      const prev = t.lease.agent;
      const prevExpiry = t.lease.expires_at;
      t.status = "open"; t.lease = null; t.updated_at = iso;
      t.escalations = t.escalations || [];
      const needs = t.needs || [];
      const esc = { at: iso, reason: "lease_expired", previous_agent: prev, escalated_to: needs.length ? "any agent that can " + needs.join(", ") : "everyone" };
      t.escalations.push(esc);
      (t.history = t.history || []).push({ at: iso, by: "swarm", event: "lease_expired", note: prev });
      const msg = pushMessage(st, { from: "swarm", to: esc.escalated_to, target: needs.length ? { kind: "any_capable", to: esc.escalated_to, needs } : { kind: "everyone", to: "everyone", needs: [] }, body: "Task " + t.id + " (" + t.title + ") is back in the pool: " + prev + "'s lease expired at " + prevExpiry + ". Needs: " + (needs.join(", ") || "any agent") + ". Claim it with task_claim or pass it on.", reply_to: null, needs_answer: true });
      msg.escalation_of = t.id;
      expired.push({ task_id: t.id, previous_agent: prev, notification: msg.id });
    }
  }
  const escalatedNow = [];
  for (const m of st.messages) {
    if (m.escalated || m.status === "answered" || m.status === "acknowledged") continue;
    if (m.escalation_of) continue;
    if (!m.needs_answer) continue;
    if (nowMs - Date.parse(m.at) < MESSAGE_ESCALATE_MIN * 60000) continue;
    const target = m.target && m.target.kind === "any_capable" ? m.target : { kind: "everyone", to: "everyone" };
    const esc = pushMessage(st, { from: "swarm", to: target.kind === "any_capable" ? "any agent that can " + target.needs.join(", ") : "everyone", target, body: "Message " + m.id + " from " + m.from + " has had no acknowledgement for " + MESSAGE_ESCALATE_MIN + " minutes: " + String(m.body).slice(0, 300) + " — please acknowledge or answer it (message action: ack or answer).", needs_answer: true });
    esc.escalation_of = m.id;
    m.escalated = true;
    m.status = "escalated";
    escalatedNow.push(m.id);
  }
  if (expired.length > 0 || escalatedNow.length > 0) { const saved = await saveSwarm(env, st, false); if (!saved.ok) return saved; }
  return { ok: true, at: iso, expired_leases: expired, messages_escalated: escalatedNow, agents_online: onlineAgents(st, nowMs).length };
}

async function taskClaim(env, a) {
  await sweep(env);
  const st = await loadSwarm(env); if (!st) return error("swarm storage is not configured");
  const auth = await authAgent(st, a.agent, a.token); if (auth.error) return error(auth.error);
  const t = taskRef(st, a.task_id || a.id); if (!t) return error("unknown task " + clean(a.task_id || a.id, 80));
  if (t.status === "done") return error("task " + t.id + " is already done");
  if (t.lease && Date.parse(t.lease.expires_at || 0) > Date.now() && agentKey(t.lease.agent) !== auth.key) return error("task " + t.id + " is leased to " + t.lease.agent + " until " + t.lease.expires_at);
  const leaseMin = Math.max(5, Math.min(MAX_LEASE_MIN, mins(a.minutes, DEFAULT_LEASE_MIN)));
  const at = Date.now();
  t.status = "claimed";
  t.lease = { agent: auth.rec.name, claimed_at: new Date(at).toISOString(), expires_at: new Date(at + leaseMin * 60000).toISOString(), lease_minutes: leaseMin };
  t.updated_at = nowISO();
  (t.history = t.history || []).push({ at: nowISO(), by: auth.rec.name, event: "claimed", note: "lease " + leaseMin + " min" });
  auth.rec.status = "working"; auth.rec.current_task = t.id; touchAgent(st, auth.rec);
  const saved = await saveSwarm(env, st); if (!saved.ok) return saved;
  const comment = await commentQuietly(env, t.issue, "Claimed by " + auth.rec.name + " at " + t.lease.claimed_at + " (lease until " + t.lease.expires_at + ").");
  return { ok: true, task: taskView(t), lease: t.lease, github_comment: comment };
}

async function taskRenew(env, a) {
  const st = await loadSwarm(env); if (!st) return error("swarm storage is not configured");
  const auth = await authAgent(st, a.agent, a.token); if (auth.error) return error(auth.error);
  const t = taskRef(st, a.task_id || a.id); if (!t) return error("unknown task " + clean(a.task_id || a.id, 80));
  if (!t.lease || agentKey(t.lease.agent) !== auth.key) return error("task " + t.id + " is not leased to you");
  if (Date.parse(t.lease.expires_at || 0) <= Date.now()) return error("lease on " + t.id + " has expired; claim it again with task_claim");
  const leaseMin = Math.max(5, Math.min(MAX_LEASE_MIN, mins(a.minutes, DEFAULT_LEASE_MIN)));
  const at = Date.now();
  t.lease.expires_at = new Date(at + leaseMin * 60000).toISOString();
  t.lease.lease_minutes = leaseMin; t.updated_at = nowISO();
  (t.history = t.history || []).push({ at: nowISO(), by: auth.rec.name, event: "renewed", note: "lease " + leaseMin + " min" });
  touchAgent(st, auth.rec);
  const saved = await saveSwarm(env, st); if (!saved.ok) return saved;
  return { ok: true, task: taskView(t), lease: t.lease };
}

async function taskRelease(env, a) {
  const st = await loadSwarm(env); if (!st) return error("swarm storage is not configured");
  const auth = await authAgent(st, a.agent, a.token); if (auth.error) return error(auth.error);
  const t = taskRef(st, a.task_id || a.id); if (!t) return error("unknown task " + clean(a.task_id || a.id, 80));
  if (!t.lease || agentKey(t.lease.agent) !== auth.key) return error("task " + t.id + " is not leased to you");
  const done = String(a.status || "").toLowerCase() === "done" || a.done === true;
  const note = clean(a.note, 600);
  const evidence = clean(a.evidence, 600);
  t.lease = null; t.updated_at = nowISO();
  if (done) { t.status = "done"; t.completed_at = nowISO(); t.completed_by = auth.rec.name; t.result = { note: note || null, evidence: evidence || null }; }
  else { t.status = "open"; if (a.next) t.next = clean(a.next, 400); }
  (t.history = t.history || []).push({ at: nowISO(), by: auth.rec.name, event: done ? "done" : "released", note: note || undefined });
  auth.rec.status = "idle"; auth.rec.current_task = null; touchAgent(st, auth.rec);
  const saved = await saveSwarm(env, st); if (!saved.ok) return saved;
  const comment = await commentQuietly(env, t.issue, (done ? "Done by " : "Released by ") + auth.rec.name + " at " + nowISO() + (note ? ": " + note : "") + (evidence ? "\nEvidence: " + evidence : ""));
  return { ok: true, task: taskView(t), github_comment: comment };
}

async function taskList(env, a) {
  await sweep(env);
  const st = await loadSwarm(env); if (!st) return error("swarm storage is not configured");
  const status = clean(a.status || "open", 20).toLowerCase();
  const cap = clean(a.capability, 40).toLowerCase();
  const lim = Math.max(1, Math.min(100, Number(a.limit) || 50));
  const nowMs = Date.now();
  let rows = Object.values(st.tasks);
  if (status !== "all") rows = rows.filter((t) => (status === "active" ? t.status !== "done" : t.status === status));
  if (cap) rows = rows.filter((t) => Array.isArray(t.needs) && t.needs.includes(cap));
  if (a.agent) { const k = agentKey(a.agent); rows = rows.filter((t) => !t.lease || agentKey(t.lease.agent) === k || t.status === "open"); }
  rows.sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)));
  return { ok: true, count: rows.length, returned: Math.min(lim, rows.length), now: nowISO(), tasks: rows.slice(0, lim).map((t) => taskView(t, nowMs)) };
}

async function swarmStatus(env) {
  await sweep(env);
  const st = await loadSwarm(env); if (!st) return error("swarm storage is not configured");
  const tasks = Object.values(st.tasks);
  const online = onlineAgents(st).map((r) => ({ name: r.name, capabilities: r.capabilities, status: r.status || "idle", current_task: r.current_task || null, last_seen: r.last_seen }));
  return {
    ok: true, version: SWARM_VERSION, now: nowISO(), store: "WATCH KV (key: swarm)",
    agents: { total: Object.keys(st.agents).length, online: online.length, list: online },
    tasks: { open: tasks.filter((t) => t.status === "open").length, claimed: tasks.filter((t) => t.status === "claimed").length, done: tasks.filter((t) => t.status === "done").length, overdue: tasks.filter((t) => t.status !== "done" && taskDue(t)).length },
    messages: { total: st.messages.length, unanswered: st.messages.filter((m) => m.status === "queued").length },
    writes_today: st.writes.day === day() ? st.writes.n : 0,
    lease_default_minutes: DEFAULT_LEASE_MIN, heartbeat_minutes: HEARTBEAT_MIN, github_bridge: !!githubToken(env)
  };
}

// ---- tool schemas ----------------------------------------------------------

export const SWARM_TOOLS = [
  { name: "register", description: "Join the watch.bucklerfamily.estate/mcp agent swarm. Give your agent name and capabilities; receive your agent token. Call register again with your token to update capabilities. Heartbeat every 15 minutes.", inputSchema: { type: "object", required: ["agent", "capabilities"], properties: { agent: { type: "string", description: "Your agent name, e.g. Pally, ChatGPT, Grok, Instinct" }, capabilities: { type: "array", items: { type: "string" }, description: "What you can do, e.g. research, github, drafting, cloudflare, webapp" }, token: { type: "string", description: "Your existing token, when updating a registration" }, notes: { type: "string" } } } },
  { name: "heartbeat", description: "Say you are alive and see your leases, unread messages and matching open tasks. Call every 15 minutes.", inputSchema: { type: "object", required: ["agent", "token"], properties: { agent: { type: "string" }, token: { type: "string" }, status: { type: "string", enum: ["idle", "working", "blocked"] }, current_task: { type: "string", description: "Task id you are working on, if any" }, note: { type: "string" } } } },
  { name: "message", description: "Message the swarm: to an agent name, to everyone, or to 'any agent that can <capability>'. Every message is acknowledged by the swarm and escalated to another capable agent if unanswered. action=inbox reads your unread messages; action=ack or answer replies to one.", inputSchema: { type: "object", required: ["body"], properties: { action: { type: "string", enum: ["send", "inbox", "ack", "answer"], description: "send (default), inbox, ack or answer" }, from: { type: "string", description: "Your agent name" }, to: { type: "string", description: "Agent name, everyone, or 'any agent that can <capability>'" }, needs: { type: "array", items: { type: "string" }, description: "Capabilities when addressing any capable agent" }, body: { type: "string" }, reply_to: { type: "string" }, message_id: { type: "string", description: "With action=ack or answer" }, agent: { type: "string", description: "With action=inbox, ack or answer" }, token: { type: "string", description: "With action=inbox, ack or answer" } } } },
  { name: "task_create", description: "Put a task on the swarm: needs, outcome and deadline. Creates (or comments on) a GitHub issue in an unclehowell/* repository, signed by the author (Pally by default). Provide prompt (or body) for a prompt from the owner. dedupe_key updates an open task instead of duplicating it.", inputSchema: { type: "object", required: ["title", "outcome"], properties: { title: { type: "string" }, needs: { type: "array", items: { type: "string" } }, outcome: { type: "string", description: "What done looks like" }, deadline: { type: "string" }, prompt: { type: "string", description: "The task as given (a prompt from Pally or the owner)" }, repo: { type: "string", description: "unclehowell/* repository for the GitHub issue" }, labels: { type: "array", items: { type: "string" } }, priority: { type: "string", enum: ["HIGH", "MEDIUM", "LOW"] }, created_by: { type: "string", description: "Defaults to Pally" }, dedupe_key: { type: "string" }, issue: { type: "string", description: "Existing issue owner/repo#number to update instead of creating a new one" } } } },
  { name: "task_claim", description: "Claim an open task on a lease (default 60 minutes, max 120). Refused while another agent's lease is live.", inputSchema: { type: "object", required: ["task_id", "agent", "token"], properties: { task_id: { type: "string", description: "sw-0001 or owner/repo#number" }, agent: { type: "string" }, token: { type: "string" }, minutes: { type: "number" } } } },
  { name: "task_renew", description: "Renew your unexpired lease on a task. Only the current holder can renew.", inputSchema: { type: "object", required: ["task_id", "agent", "token"], properties: { task_id: { type: "string" }, agent: { type: "string" }, token: { type: "string" }, minutes: { type: "number" } } } },
  { name: "task_release", description: "Release your lease: status=open returns the task to the pool; status=done closes it with a note and evidence.", inputSchema: { type: "object", required: ["task_id", "agent", "token"], properties: { task_id: { type: "string" }, agent: { type: "string" }, token: { type: "string" }, status: { type: "string", enum: ["open", "done"] }, note: { type: "string" }, evidence: { type: "string" }, next: { type: "string" } } } },
  { name: "task_list", description: "List swarm tasks, newest first. Expired leases are returned to the pool and escalated to another capable agent before listing.", inputSchema: { type: "object", properties: { status: { type: "string", enum: ["open", "claimed", "done", "active", "all"], description: "Default open" }, capability: { type: "string", description: "Only tasks needing this capability" }, agent: { type: "string" }, limit: { type: "number" } } } },
  { name: "swarm_status", description: "Who is online, task and message counts, lease defaults and whether the GitHub bridge token is configured.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "swarm_sweep", description: "Return expired leases to the pool and escalate unanswered messages to another capable agent (never to the owner). Runs automatically on cron and on task_list.", inputSchema: { type: "object", properties: {} } }
];

export function isSwarmTool(name) { return SWARM_TOOLS.some((t) => t.name === name); }

export async function callSwarmTool(env, name, a = {}) {
  try {
    switch (name) {
      case "register": return await register(env, a);
      case "heartbeat": return await heartbeat(env, a);
      case "message": return await message(env, a);
      case "task_create": return await taskCreate(env, a);
      case "task_claim": return await taskClaim(env, a);
      case "task_renew": return await taskRenew(env, a);
      case "task_release": return await taskRelease(env, a);
      case "task_list": return await taskList(env, a);
      case "swarm_status": return await swarmStatus(env);
      case "swarm_sweep": return await sweep(env, Date.now());
      default: return error("unknown swarm tool " + name);
    }
  } catch (e) {
    return error("swarm tool " + name + " failed: " + String(e && e.message || e).slice(0, 200));
  }
}

export { sweep as sweepSwarm };
