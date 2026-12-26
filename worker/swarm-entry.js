// watch.bucklerfamily.estate — swarm entry point (18 Dec 2026).
// Wraps the existing ghf-watch Worker without editing worker/index.js:
//   - POST /mcp: tools/list adds the swarm tools; tools/call handles them; everything else passes to ghf-watch untouched.
//   - POST /api/swarm/<tool> (and /api/swarm/prompt): REST access to the same swarm tools.
//   - GET /.well-known/mcp.json: discovery lists both the monitor/Hive tools and the swarm tools.
//   - scheduled: runs the existing monitor cron, then the swarm lease-expiry sweep.
// Deploy: package-worker.mjs copies this file and swarm.js beside index.js; the Worker's main entry becomes
// .worker-build/ghf-watch/swarm-entry.js (the existing WATCH KV binding is the only store).

import base from "./index.js";
import { SWARM_TOOLS, SWARM_VERSION, callSwarmTool, isSwarmTool, sweepSwarm } from "./swarm.js";
import { corsPreflight, withCors } from "./watch-cors.js";
import { readJsonBody } from "./watch-json.js";
export { WatchState } from "./watch-state.js";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });

function toolResult(id, result) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    result: { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result, isError: !!result.error }
  };
}

async function handleRpc(origin, msg, env) {
  if (!msg || typeof msg !== "object") return undefined;
  if (msg.method === "tools/call" && isSwarmTool(msg.params && msg.params.name)) {
    const result = await callSwarmTool(env, msg.params.name, (msg.params && msg.params.arguments) || {});
    return toolResult(msg.id, result);
  }
  if (msg.method === "tools/list") {
    const res = await base.fetch(new Request(origin + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(msg)
    }), env, { waitUntil() {} });
    const data = await res.json().catch(() => null);
    if (data && data.result && Array.isArray(data.result.tools)) {
      data.result.tools = data.result.tools.concat(SWARM_TOOLS);
    }
    return data;
  }
  return undefined;
}

async function swarmRest(request, env, p, searchParams) {
  const raw = p.slice("/api/swarm/".length).replace(/\/$/, "");
  const name = raw === "prompt" ? "task_create" : raw;
  if (!isSwarmTool(name)) return json({ error: "unknown swarm tool", tools: SWARM_TOOLS.map((t) => t.name) }, 404);
  const readOnly = ["task_list", "swarm_status"].includes(name);
  if (request.method !== "POST" && !readOnly) return json({ error: "POST a JSON body" }, 405);
  const a = Object.fromEntries(searchParams);
  if (request.method === "POST") {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    Object.assign(a, parsed.value);
  }
  if (raw === "prompt") { a.prompt = a.prompt || a.text || ""; a.created_by = a.created_by || "Pally"; }
  return json(await callSwarmTool(env, name, a));
}

export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    const p = u.pathname;
    if (req.method === "OPTIONS") return corsPreflight(req);

    if (p.startsWith("/api/swarm/")) return withCors(req, await swarmRest(req, env, p, u.searchParams));

    if (p === "/mcp" && req.method === "POST") {
      const parsed = await readJsonBody(req, { allowArray: true });
      if (!parsed.ok) return withCors(req, json({ jsonrpc: "2.0", id: null, error: { code: parsed.error === "malformed JSON" ? -32700 : -32600, message: parsed.error } }, 400));
      const body = parsed.value;
      const batch = Array.isArray(body);
      const msgs = batch ? body : [body];
      const out = [];
      let delegated = false;
      for (const m of msgs) {
        const handled = await handleRpc(u.origin, m, env);
        if (handled === undefined) { out.push({ __delegate: m }); delegated = true; }
        else out.push(handled);
      }
      if (delegated) {
        const pending = out.filter((x) => x && x.__delegate).map((x) => x.__delegate);
        const payload = batch ? pending : pending[0];
        const res = await base.fetch(new Request(req.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        }), env, ctx);
        const data = await res.json().catch(() => null);
        const answers = Array.isArray(data) ? data : [data];
        let i = 0;
        for (let k = 0; k < out.length; k++) if (out[k] && out[k].__delegate) out[k] = answers[i++];
      }
      const final = batch ? out : out[0];
      if (final === null || final === undefined) return withCors(req, new Response(null, { status: 202, headers: JSON_HEADERS }));
      return withCors(req, json(final));
    }

    if (p === "/.well-known/mcp.json" || p === "/.well-known/webmcp.json" || p === "/agent/tools.json") {
      const res = await base.fetch(req, env, ctx);
      const data = await res.json().catch(() => null);
      if (data && Array.isArray(data.tools)) {
        data.tools = data.tools.concat(SWARM_TOOLS);
        data.swarm = {
          version: SWARM_VERSION,
          tools: SWARM_TOOLS.map((t) => t.name),
          store: "existing WATCH KV namespace, key swarm",
          rest: "/api/swarm/<tool>",
          prompt_endpoint: "POST /api/swarm/prompt {prompt, title, outcome, needs[], deadline}",
          heartbeat_minutes: 15,
          lease_minutes: 60
        };
      }
      return withCors(req, json(data));
    }

    return withCors(req, await base.fetch(req, env, ctx));
  },

  async scheduled(ev, env, ctx) {
    try { if (base.scheduled) await base.scheduled(ev, env, ctx); } catch (e) {}
    try { await sweepSwarm(env, Date.now()); } catch (e) {}
  }
};
