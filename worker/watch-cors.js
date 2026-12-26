// Watch MCP CORS: explicit estate origins only. Server-to-server calls send no Origin
// and receive no Access-Control-Allow-Origin header.

const ALLOW_HEADERS = "Authorization, Content-Type, mcp-session-id, mcp-protocol-version, X-Watch-Agent, X-Watch-Token";
const ALLOW_METHODS = "GET, POST, OPTIONS";

export function isAllowedOrigin(origin) {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    return parsed.protocol === "https:" && (host === "bucklerfamily.estate" || host.endsWith(".bucklerfamily.estate"));
  } catch {
    return false;
  }
}

export function corsHeaders(request) {
  const origin = request && request.headers ? request.headers.get("origin") : null;
  if (!origin) return { vary: "Origin" };
  if (!isAllowedOrigin(origin)) return null;
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": ALLOW_METHODS,
    "access-control-allow-headers": ALLOW_HEADERS,
    "access-control-max-age": "600",
    vary: "Origin"
  };
}

export function corsPreflight(request) {
  const headers = corsHeaders(request);
  if (request.headers.get("origin") && !headers?.["access-control-allow-origin"]) {
    return new Response(JSON.stringify({ error: "origin is not allowed" }), {
      status: 403,
      headers: { "content-type": "application/json; charset=utf-8", vary: "Origin", "cache-control": "no-store" }
    });
  }
  return new Response(null, { status: 204, headers: headers || { vary: "Origin" } });
}

export function withCors(request, response) {
  const headers = corsHeaders(request);
  const out = new Response(response.body, response);
  out.headers.delete("access-control-allow-origin");
  out.headers.delete("access-control-allow-headers");
  out.headers.delete("access-control-allow-methods");
  if (!headers) {
    out.headers.set("vary", "Origin");
    return out;
  }
  for (const [key, value] of Object.entries(headers)) out.headers.set(key, value);
  return out;
}
