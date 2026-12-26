// Per-agent Watch credentials. Agents cannot self-declare another identity:
// the supplied token must match the named agent in WATCH_AGENT_TOKENS
// (Hive seat tokens in HIVE_QUEUE_AGENT_TOKENS are accepted as the same map).

const WRITE_TOOLS = new Set([
  "add_site",
  "log_update",
  "claim_baton",
  "release_baton",
  "hive_claim_job",
  "hive_renew_job",
  "hive_release_job"
]);

export function isWriteTool(name) {
  return WRITE_TOOLS.has(String(name || ""));
}

export function parseTokenMap(env) {
  const maps = [];
  for (const raw of [env && env.WATCH_AGENT_TOKENS, env && env.HIVE_QUEUE_AGENT_TOKENS]) {
    if (!raw) continue;
    try {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) maps.push(parsed);
    } catch {
      // ignore malformed maps; fail closed below if no usable tokens remain
    }
  }
  const out = {};
  for (const map of maps) {
    for (const [agent, token] of Object.entries(map)) {
      if (typeof token === "string" && token && agent) out[String(agent)] = token;
    }
  }
  return out;
}

export function constantTimeEqual(left, right) {
  const a = new TextEncoder().encode(String(left || ""));
  const b = new TextEncoder().encode(String(right || ""));
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  return diff === 0;
}

export function extractCredential({ authorization = "", args = {}, headers } = {}) {
  const bearer = String(authorization || "").replace(/^Bearer\s+/i, "").trim();
  if (bearer) return bearer;
  if (headers && typeof headers.get === "function") {
    const headerToken = String(headers.get("x-watch-token") || "").trim();
    if (headerToken) return headerToken;
    const headerAuth = String(headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (headerAuth) return headerAuth;
  }
  return String(args.token || args.seat_token || args.agent_token || "").trim();
}

export function claimedAgent(args = {}, headers) {
  const fromArgs = String(args.agent || args.added_by || args.from || args.created_by || "").trim();
  if (fromArgs) return fromArgs.slice(0, 80);
  if (headers && typeof headers.get === "function") {
    return String(headers.get("x-watch-agent") || "").trim().slice(0, 80);
  }
  return "";
}

export function authenticateAgent(env, agentName, credential) {
  const tokens = parseTokenMap(env);
  if (!Object.keys(tokens).length) {
    return { ok: false, status: 503, error: "Watch agent tokens are not configured; write tools fail closed" };
  }
  const agent = String(agentName || "").trim();
  if (!agent) return { ok: false, status: 401, error: "agent identity is required" };
  const expected = tokens[agent];
  if (typeof expected !== "string" || !expected) {
    return { ok: false, status: 401, error: "unknown agent identity" };
  }
  if (!credential) return { ok: false, status: 401, error: "agent token is required" };
  if (!constantTimeEqual(expected, credential)) {
    return { ok: false, status: 401, error: "agent token does not match the named identity" };
  }
  return { ok: true, agent };
}

export function authorizeWrite(env, toolName, args, request) {
  if (!isWriteTool(toolName)) return { ok: true };
  const headers = request && request.headers;
  const agent = claimedAgent(args, headers);
  const credential = extractCredential({
    authorization: headers && headers.get ? headers.get("authorization") || "" : "",
    args,
    headers
  });
  const auth = authenticateAgent(env, agent, credential);
  if (!auth.ok) return auth;
  if (args && typeof args === "object") {
    args.agent = auth.agent;
    if (toolName === "add_site") args.added_by = auth.agent;
    if (toolName === "log_update") args.agent = auth.agent;
  }
  return auth;
}
