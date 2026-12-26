const TOKEN_MAX = 256;
const SEAT_MAX = 60;

export function constantTimeEqual(left, right) {
  const a = new TextEncoder().encode(String(left ?? ""));
  const b = new TextEncoder().encode(String(right ?? ""));
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  return diff === 0;
}

export function parseSeatTokens(raw) {
  if (!raw) return {};
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out = {};
    for (const [seat, token] of Object.entries(parsed)) {
      const name = String(seat || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, SEAT_MAX);
      if (!name || typeof token !== "string" || !token || token.length > TOKEN_MAX) continue;
      out[name] = token;
    }
    return out;
  } catch {
    return {};
  }
}

export function extractBearer(authorization) {
  const value = String(authorization || "").trim();
  if (!value) return "";
  const match = value.match(/^Bearer\s+(\S.*)$/i);
  return match ? match[1].trim().slice(0, TOKEN_MAX) : "";
}

export function identifySeat(seatTokens, supplied) {
  const token = String(supplied || "");
  let matched = null;
  let hits = 0;
  for (const [seat, expected] of Object.entries(seatTokens || {})) {
    if (typeof expected !== "string" || !expected) continue;
    if (constantTimeEqual(expected, token) && token) {
      matched = seat;
      hits++;
    }
  }
  return hits === 1 ? matched : null;
}

export function authenticateSeat(env, authorization, args = {}) {
  const seatTokens = parseSeatTokens(env && env.HIVE_QUEUE_AGENT_TOKENS);
  if (!Object.keys(seatTokens).length) {
    return {
      ok: false,
      error: "Watch write tools require configured per-seat credentials (HIVE_QUEUE_AGENT_TOKENS)",
      http_status: 503
    };
  }
  const headerToken = extractBearer(authorization);
  const argToken = typeof args?.seat_token === "string" ? args.seat_token.trim().slice(0, TOKEN_MAX) : "";
  if (headerToken && argToken && !constantTimeEqual(headerToken, argToken)) {
    return { ok: false, error: "Authorization bearer and seat_token do not match", http_status: 401 };
  }
  const supplied = headerToken || argToken;
  if (!supplied) {
    return { ok: false, error: "unauthorized: seat bearer credential required", http_status: 401 };
  }
  const seat = identifySeat(seatTokens, supplied);
  if (!seat) {
    return { ok: false, error: "unauthorized Hive seat credential", http_status: 401 };
  }
  const claimed = args && typeof args.agent === "string" ? args.agent.trim() : "";
  if (claimed && claimed !== seat) {
    return { ok: false, error: "agent must match the authenticated seat", http_status: 403 };
  }
  return { ok: true, seat, http_status: 200 };
}

export const WRITE_TOOLS = new Set([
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
