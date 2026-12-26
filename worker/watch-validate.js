export const JSONRPC_BATCH_MAX = 10;
export const MCP_BODY_MAX = 256 * 1024;

const LIMITS = {
  branch: 120,
  agent: 80,
  note: 800,
  next: 800,
  url: 500,
  id: 60,
  site: 120,
  summary: 600,
  commit: 40,
  text: 400000,
  task_id: 120,
  workstream: 80,
  status: 40,
  priority: 20,
  kind: 40,
  side: 16,
  since: 40,
  seat_token: 256,
  token: 256,
  added_by: 80
};

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function asString(value, field, { required = false, max = 200, allowEmpty = false } = {}) {
  if (value === undefined || value === null) {
    if (required) return { error: field + " is required" };
    return { value: undefined };
  }
  if (typeof value !== "string" && typeof value !== "number") {
    return { error: field + " must be a string" };
  }
  const text = String(value).trim();
  if (!text && required && !allowEmpty) return { error: field + " is required" };
  if (text.length > max) return { error: field + " exceeds " + max + " characters" };
  return { value: text };
}

function asBoolean(value, field) {
  if (value === undefined || value === null || value === "") return { value: undefined };
  if (typeof value === "boolean") return { value };
  if (value === "true" || value === "1" || value === 1) return { value: true };
  if (value === "false" || value === "0" || value === 0) return { value: false };
  return { error: field + " must be a boolean" };
}

function asInteger(value, field, { min, max } = {}) {
  if (value === undefined || value === null || value === "") return { value: undefined };
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n)) return { error: field + " must be an integer" };
  if (min !== undefined && n < min) return { error: field + " must be >= " + min };
  if (max !== undefined && n > max) return { error: field + " must be <= " + max };
  return { value: n };
}

export function validateJsonRpcMessage(message) {
  if (!isPlainObject(message)) {
    return { ok: false, error: { code: -32600, message: "invalid request" }, id: null };
  }
  const id = Object.prototype.hasOwnProperty.call(message, "id") ? message.id : null;
  if (message.jsonrpc !== "2.0") {
    return { ok: false, error: { code: -32600, message: "jsonrpc must be \"2.0\"" }, id: id ?? null };
  }
  if (typeof message.method !== "string" || !message.method) {
    return { ok: false, error: { code: -32600, message: "method must be a non-empty string" }, id: id ?? null };
  }
  if (id !== null && id !== undefined && typeof id !== "string" && typeof id !== "number") {
    return { ok: false, error: { code: -32600, message: "id must be a string, number or null" }, id: null };
  }
  if (message.params !== undefined && !isPlainObject(message.params) && !Array.isArray(message.params)) {
    return { ok: false, error: { code: -32602, message: "params must be an object or array" }, id: id ?? null };
  }
  return { ok: true, id: id ?? null, notification: !Object.prototype.hasOwnProperty.call(message, "id") };
}

export function validateJsonRpcPayload(payload) {
  if (Array.isArray(payload)) {
    if (!payload.length) {
      return { ok: false, status: 400, body: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "empty batch" } } };
    }
    if (payload.length > JSONRPC_BATCH_MAX) {
      return {
        ok: false,
        status: 400,
        body: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "batch exceeds " + JSONRPC_BATCH_MAX + " requests" } }
      };
    }
    return { ok: true, batch: true, messages: payload };
  }
  return { ok: true, batch: false, messages: [payload] };
}

export function validateToolArguments(name, raw) {
  if (raw === undefined || raw === null) raw = {};
  if (!isPlainObject(raw)) return { ok: false, error: "arguments must be an object" };
  const a = { ...raw };
  const take = (field, opts) => {
    const result = asString(a[field], field, { max: LIMITS[field] || 200, ...opts });
    if (result.error) return result.error;
    if (result.value === undefined) delete a[field];
    else a[field] = result.value;
    return null;
  };

  const requiredByTool = {
    add_site: ["url"],
    log_update: ["site", "summary"],
    claim_baton: ["branch"],
    release_baton: ["branch", "note"],
    check_text: ["text"],
    check_now: ["site"],
    hive_claim_job: ["task_id"],
    hive_renew_job: ["task_id"],
    hive_release_job: ["task_id"]
  };

  for (const field of requiredByTool[name] || []) {
    const err = take(field, { required: true });
    if (err) return { ok: false, error: err };
  }

  const optionalStrings = {
    list_sites: [],
    get_status: ["site"],
    get_changes: ["since", "site", "kind", "side", "branch"],
    add_site: ["id", "branch", "added_by", "agent", "seat_token"],
    log_update: ["agent", "commit", "seat_token"],
    get_baton: ["branch"],
    claim_baton: ["agent", "seat_token", "token"],
    release_baton: ["agent", "next", "seat_token", "token"],
    check_text: [],
    check_now: [],
    hive_next_job: ["agent", "workstream"],
    hive_list_jobs: ["status", "priority", "workstream"],
    hive_claim_job: ["agent", "note", "seat_token"],
    hive_renew_job: ["agent", "seat_token"],
    hive_release_job: ["agent", "note", "seat_token"]
  };

  for (const field of optionalStrings[name] || []) {
    if (a[field] === undefined) continue;
    const err = take(field, { required: false });
    if (err) return { ok: false, error: err };
  }

  if (name === "list_sites" && a.only_down !== undefined) {
    const flag = asBoolean(a.only_down, "only_down");
    if (flag.error) return { ok: false, error: flag.error };
    a.only_down = flag.value;
  }
  if (name === "get_changes" && a.limit !== undefined) {
    const lim = asInteger(a.limit, "limit", { min: 1, max: 500 });
    if (lim.error) return { ok: false, error: lim.error };
    a.limit = lim.value;
  }
  if (name === "hive_list_jobs") {
    if (a.limit !== undefined) {
      const lim = asInteger(a.limit, "limit", { min: 1, max: 100 });
      if (lim.error) return { ok: false, error: lim.error };
      a.limit = lim.value;
    }
    if (a.include_claimed !== undefined) {
      const flag = asBoolean(a.include_claimed, "include_claimed");
      if (flag.error) return { ok: false, error: flag.error };
      a.include_claimed = flag.value;
    }
  }
  if (name === "check_text" && typeof a.text === "string" && a.text.length > LIMITS.text) {
    a.text = a.text.slice(0, LIMITS.text);
  }
  return { ok: true, arguments: a };
}
