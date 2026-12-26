// Strict JSON body parsing for Watch MCP and REST writes.
// `null`, arrays (unless allowed), primitives and malformed JSON all become HTTP 400.

export async function readJsonBody(request, { allowArray = false, maxBytes = 200_000 } = {}) {
  let text;
  try {
    text = await request.text();
  } catch {
    return { ok: false, status: 400, error: "request body could not be read" };
  }
  if (text.length > maxBytes) return { ok: false, status: 400, error: "JSON body is too large" };
  if (!String(text || "").trim()) return { ok: false, status: 400, error: "JSON body is required" };
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, status: 400, error: "malformed JSON" };
  }
  if (value === null || typeof value !== "object") {
    return { ok: false, status: 400, error: "JSON body must be an object" + (allowArray ? " or array" : "") };
  }
  if (Array.isArray(value)) {
    if (!allowArray) return { ok: false, status: 400, error: "JSON body must be an object" };
    if (!value.length) return { ok: false, status: 400, error: "JSON-RPC batch must not be empty" };
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return { ok: false, status: 400, error: "each JSON-RPC batch item must be an object" };
      }
    }
  }
  return { ok: true, value };
}

export function jsonRpcError(id, code, message, status = 400) {
  return { body: { jsonrpc: "2.0", id: id ?? null, error: { code, message } }, status };
}
