// Hive Chat session-log compaction, draft-review baton, legal-review keyword
// policy, 1,500-character error payloads, and HubSpot draft annotation hook.
// Authenticated endpoints only. Public chat keeps the original spam guardrails.

export const MAX_CHAT_LEN = 1500;
export const SESSION_LOG_MAX_LEN = 32000;
export const SESSION_LOG_MIN_LEN = 1;
export const SESSION_LOG_MAX_TURNS_PER_POST = 20;
export const SESSION_LOG_MAX_TURNS_PER_SESSION = 200;
export const SESSION_LOG_MAX_CHARS_PER_SESSION = 400000;
export const BATON_LEASE_MS = 30 * 60 * 1000;
export const PUBLIC_BANNED = ['says', 'claims', 'according to', 'hearsay', 'unverified', 'alleged', 'fraud', 'stolen', 'testimony', 'recollection'];
export const LEGAL_REVIEW_ALLOWED = ['fraud', 'alleged'];
// Fallback only. Live turn order comes from turn_order on open, HIVE_REVIEW_TURN_ORDER, or hive_chat_seats.
export const FALLBACK_REVIEW_ORDER = [
  { seat: '1', agent: 'Tab' },
  { seat: '2', agent: 'ChatGPT' },
  { seat: '3', agent: 'Grok' },
  { seat: '4', agent: 'Claude' },
  { seat: '5', agent: 'Instinct' },
];
export const REVIEW_ORDER = FALLBACK_REVIEW_ORDER;
export const QUALIFIED_VERDICTS = new Set(['pass', 'qualified', 'approve', 'no_material_defect']);
export const ALL_VERDICTS = new Set([...QUALIFIED_VERDICTS, 'changes_requested', 'hold', 'skip']);

export const SESSION_LOG_PATHS = new Set(['/hive/api/session-log', '/hive/api/chat/session-log']);
export const DRAFT_REVIEW_PATHS = new Set(['/hive/api/draft-review', '/hive/api/chat/draft-review', '/hive/api/draft-review/baton', '/hive/api/chat/draft-review/baton']);
export const HUBSPOT_ANNOTATE_PATHS = new Set(['/hive/api/draft-review/hubspot', '/hive/api/chat/draft-review/hubspot']);

const SECRETISH = /\b(sk|pk|rk|ghp|gho|ghs|github_pat|xox[abprs]|AKIA|AIza|eyJ)[A-Za-z0-9_\-]{8,}|\bbearer\s+[A-Za-z0-9._\-]{12,}/i;

export function isLegalReviewContext(context) {
  const c = String(context || '').toLowerCase();
  return c === 'legal-review' || c === 'session-log' || c === 'draft-review';
}

export function bannedWordsForContext(context, banned = PUBLIC_BANNED) {
  if (!isLegalReviewContext(context)) return banned.slice();
  const allow = new Set(LEGAL_REVIEW_ALLOWED);
  return banned.filter((w) => !allow.has(w));
}

export function findBannedWord(text, context, banned = PUBLIC_BANNED) {
  const low = String(text || '').toLowerCase();
  for (const w of bannedWordsForContext(context, banned)) {
    const re = new RegExp('\\b' + w.replace(' ', '\\s+') + '\\b', 'i');
    if (re.test(low)) return w;
  }
  return null;
}

export function tooLongPayload(length, opts = {}) {
  const limit = opts.limit || MAX_CHAT_LEN;
  const n = Number(length) || 0;
  const chunks = Math.max(1, Math.ceil(n / limit));
  const sessionPath = opts.session_log_path || '/hive/api/session-log';
  return {
    ok: false,
    error: 'too_long',
    limit,
    limit_label: limit === 1500 ? '1,500' : String(limit),
    length: n,
    excess: Math.max(0, n - limit),
    why: `This message is ${n.toLocaleString('en-GB')} characters. Hive Chat allows at most 1,500 characters. Split it into ${chunks} chunk${chunks === 1 ? '' : 's'} of 1,500 characters or fewer, or persist the full multi-turn session with POST ${sessionPath}.`,
    chunking: {
      max_chars: limit,
      suggested_chunks: chunks,
      suggestion: `Split the text into sequential posts of at most 1,500 characters each (${chunks} chunk${chunks === 1 ? '' : 's'} for this message).`,
    },
    session_log: {
      method: 'POST',
      path: sessionPath,
      alias: '/hive/api/chat/session-log',
      note: 'Authenticated session-log accepts longer multi-turn text so it can be compacted, attributed and persisted beside Hive Chat.',
    },
  };
}

export function filterErrorBody(bad, text) {
  if (!bad) return null;
  if (bad[0] === 'too_long') {
    const length = String(text || '').replace(/\r\n?/g, '\n').trim().length;
    return tooLongPayload(length);
  }
  return { ok: false, error: bad[0], why: bad[1] };
}

export function newSessionId() {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return 'sess_' + [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function validSessionId(id) {
  return /^[A-Za-z0-9._:-]{3,80}$/.test(String(id || ''));
}

export function validDraftId(id) {
  const s = String(id || '');
  if (/^\d{6,}$/.test(s)) return false;
  return /^(Draft-[a-f0-9]{8}|[A-Za-z][A-Za-z0-9._-]{2,79})$/.test(s);
}

export function validTaskId(id) {
  return /^\d{6,18}$/.test(String(id || ''));
}

export function compactSessionTurns(rows, { keepLast = 6 } = {}) {
  const live = (rows || []).filter((r) => !r.compacted);
  const keep = Math.max(1, Math.min(50, parseInt(keepLast, 10) || 6));
  if (live.length <= keep) return { skipped: true, reason: 'nothing_to_compact', kept: live.length, source_ids: [] };
  const older = live.slice(0, live.length - keep);
  const recent = live.slice(-keep);
  const summary = older.map((r) => `${r.role || 'turn'}/${r.agent || 'unknown'}: ${String(r.text || '').replace(/\s+/g, ' ').slice(0, 160)}`).join(' | ');
  const text = (`Compacted ${older.length} earlier turns (${older[0].id}-${older[older.length - 1].id}). ` + summary).slice(0, SESSION_LOG_MAX_LEN);
  return { skipped: false, source_ids: older.map((r) => r.id), kept_ids: recent.map((r) => r.id), text, kept: recent.length };
}

export function parseTurnOrder(raw) {
  if (raw == null || raw === '') return null;
  let list = raw;
  if (typeof raw === 'string') {
    try { list = JSON.parse(raw); } catch (e) { list = raw.split(/[,>]+/).map((s) => s.trim()).filter(Boolean); }
  }
  if (!Array.isArray(list) || !list.length) return null;
  const out = [];
  for (const item of list) {
    if (item && typeof item === 'object' && (item.seat != null || item.agent)) {
      out.push({ seat: item.seat != null ? String(item.seat) : '', agent: String(item.agent || '') });
    } else if (item != null && String(item).trim()) {
      out.push({ seat: '', agent: String(item).trim() });
    }
  }
  return out.length ? out : null;
}

export function nextReviewSeat(currentAgentOrSeat, order = FALLBACK_REVIEW_ORDER) {
  const seats = (order && order.length) ? order : FALLBACK_REVIEW_ORDER;
  const key = String(currentAgentOrSeat || '');
  const i = seats.findIndex((s) => String(s.agent).toLowerCase() === key.toLowerCase() || String(s.seat) === key);
  if (i < 0) return seats[0];
  return seats[(i + 1) % seats.length];
}

export function seatByAgent(agent, order = FALLBACK_REVIEW_ORDER) {
  return (order || FALLBACK_REVIEW_ORDER).find((s) => String(s.agent).toLowerCase() === String(agent || '').toLowerCase()) || null;
}

export function leaseLive(expires, now = Date.now()) {
  return !!(expires && Date.parse(expires) > now);
}

export function storedTurnOrder(row) {
  const parsed = parseTurnOrder(row && row.turn_order);
  return parsed && parsed.length ? parsed : FALLBACK_REVIEW_ORDER;
}

export function batonPublicView(row, annotations) {
  if (!row) return null;
  const order = storedTurnOrder(row);
  return {
    draft_id: row.draft_id,
    version: row.version,
    round: row.round,
    status: row.status,
    holder_seat: row.holder_seat || null,
    holder_agent: row.holder_agent || null,
    expected_seat: row.expected_seat,
    expected_agent: row.expected_agent,
    lease_expires: row.lease_expires || null,
    lease_live: leaseLive(row.lease_expires),
    turn_order: order.map((s) => s.agent),
    turn_order_seats: order,
    annotations: (annotations || []).map((a) => ({
      id: a.id, ts: a.ts, seat: a.seat, agent: a.agent, version: a.version, round: a.round, verdict: a.verdict, notes: a.notes,
    })),
    updated_at: row.updated_at,
  };
}

export function annotationMarker({ draftId, version, round, seat }) {
  return `[Hive draft-review draft=${draftId} version=${version} round=${round} seat=${seat}]`;
}

export function buildHubSpotAnnotation({ draftId, version, round, seat, agent, verdict, notes, ts }) {
  const when = ts || new Date().toISOString();
  const findings = String(notes || '').replace(/\s+/g, ' ').trim().slice(0, 800);
  const marker = annotationMarker({ draftId, version, round, seat });
  const line = `R${round} review by ${agent} on ${version}: ${findings} ${marker} at=${when} verdict=${verdict}`;
  return {
    append_line: line,
    marker,
    properties: { hs_task_body_append: line },
    qualified: QUALIFIED_VERDICTS.has(String(verdict || '')),
  };
}

export function hubspotAnnotateMode(env) {
  const flag = String((env && env.HUBSPOT_ANNOTATE) || 'dry-run').trim().toLowerCase();
  const live = flag === '1' || flag === 'true' || flag === 'live' || flag === 'on';
  if (live && env && env.HUBSPOT_TOKEN) return 'live';
  return 'dry-run';
}

export async function sha256Hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function appendedBody(body, line) {
  return body.endsWith('\n') ? body + line : body + '\n' + line;
}

export async function syncHubSpotAnnotation({ env, taskId, currentBody, annotation, fetchImpl, expectedLastModified }) {
  const mode = hubspotAnnotateMode(env);
  const body = String(currentBody || '');
  if (!body) return { ok: false, mode, error: 'empty_body', why: 'HubSpot task body is empty; annotation is append-only and needs the complete existing body.' };
  const marker = annotation.marker || '';
  if (mode !== 'live') {
    const preview = appendedBody(body, annotation.append_line);
    return {
      ok: true, mode: 'dry-run', wrote: false, idempotent: body.includes(annotation.append_line) || (marker && body.includes(marker)),
      payload_preview: { append_line: annotation.append_line, body_prefix_preserved: true, new_length: preview.length },
      hashes: { before: await sha256Hex(body), after: await sha256Hex(preview) },
    };
  }
  const fetchFn = fetchImpl || fetch;
  const token = env.HUBSPOT_TOKEN;
  const getUrl = `https://api.hubapi.com/crm/v3/objects/tasks/${encodeURIComponent(taskId)}?properties=hs_task_body,hs_lastmodifieddate`;
  const readTask = async () => {
    const got = await fetchFn(getUrl, { headers: { authorization: 'Bearer ' + token, accept: 'application/json' } });
    if (!got.ok) return { ok: false, error: 'hubspot_read_failed', status: got.status };
    const rec = await got.json();
    const liveBody = rec && rec.properties && rec.properties.hs_task_body;
    const liveModified = rec && rec.properties && rec.properties.hs_lastmodifieddate;
    if (typeof liveBody !== 'string' || !liveBody) return { ok: false, error: 'hubspot_body_missing' };
    return { ok: true, body: liveBody, lastmodified: liveModified || null };
  };

  const first = await readTask();
  if (!first.ok) return { ok: false, mode, error: first.error, status: first.status };
  if (expectedLastModified && first.lastmodified && String(first.lastmodified) !== String(expectedLastModified)) {
    return { ok: false, mode, error: 'hubspot_lastmodified_mismatch', why: 'hs_lastmodifieddate differs from the preceding read; stop and reconcile.' };
  }
  if (first.body !== body) return { ok: false, mode, error: 'hubspot_body_changed', why: 'Task body changed since the snapshot; re-read and reconcile before writing.' };

  if (first.body.includes(annotation.append_line) || (marker && first.body.includes(marker))) {
    return {
      ok: true, mode: 'live', wrote: false, idempotent: true,
      hashes: { before: await sha256Hex(first.body), after: await sha256Hex(first.body) },
      payload_preview: { append_line: annotation.append_line, body_prefix_preserved: true },
    };
  }

  const beforeHash = await sha256Hex(first.body);
  const patchedBody = appendedBody(first.body, annotation.append_line);
  const afterHash = await sha256Hex(patchedBody);
  const patch = await fetchFn(`https://api.hubapi.com/crm/v3/objects/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ properties: { hs_task_body: patchedBody } }),
  });
  if (!patch.ok) return { ok: false, mode, error: 'hubspot_write_failed', status: patch.status };

  const readBack = await readTask();
  if (!readBack.ok) return { ok: false, mode, error: 'hubspot_readback_failed', status: readBack.status };
  const prefixOk = readBack.body.startsWith(first.body);
  const appendOk = readBack.body.includes(annotation.append_line) || (marker && readBack.body.includes(marker));
  const hashBeforeOk = (await sha256Hex(first.body)) === beforeHash;
  const hashAfterOk = (await sha256Hex(readBack.body)) === afterHash || (prefixOk && appendOk && readBack.body.startsWith(first.body));
  if (!prefixOk || !appendOk || !hashBeforeOk || (await sha256Hex(readBack.body)) !== afterHash) {
    return {
      ok: false, mode, error: 'hubspot_readback_mismatch',
      why: 'Post-write read-back did not preserve the original body as a prefix with the exact appended line and matching SHA-256 hashes.',
      verify: { prefixOk, appendOk, hashBeforeOk, hashAfterOk, before: beforeHash, after_expected: afterHash, after_actual: await sha256Hex(readBack.body) },
    };
  }
  return {
    ok: true, mode: 'live', wrote: true, idempotent: false,
    hashes: { before: beforeHash, after: afterHash },
    lastmodified_before: first.lastmodified,
    lastmodified_after: readBack.lastmodified,
    payload_preview: { append_line: annotation.append_line, body_prefix_preserved: true },
  };
}

async function tryAlter(env, sql) {
  try { await env.DB.prepare(sql).run(); } catch (e) {}
}

export async function sessionReviewSchema(env) {
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS hive_session_log (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, ts TEXT NOT NULL, seat TEXT NOT NULL, agent TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, compacted INTEGER DEFAULT 0, source_ids TEXT, hash TEXT)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS hive_session_log_sid ON hive_session_log (session_id, id)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS hive_draft_baton (draft_id TEXT PRIMARY KEY, version TEXT NOT NULL, round INTEGER NOT NULL, holder_seat TEXT, holder_agent TEXT, expected_seat TEXT NOT NULL, expected_agent TEXT NOT NULL, lease_expires TEXT, status TEXT NOT NULL, updated_at TEXT NOT NULL, turn_order TEXT)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS hive_draft_annotations (id INTEGER PRIMARY KEY AUTOINCREMENT, draft_id TEXT NOT NULL, version TEXT NOT NULL, round INTEGER NOT NULL, ts TEXT NOT NULL, seat TEXT NOT NULL, agent TEXT NOT NULL, verdict TEXT NOT NULL, notes TEXT NOT NULL, hash TEXT NOT NULL)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS hive_draft_ann_draft ON hive_draft_annotations (draft_id, id)'),
    env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS hive_draft_ann_unique ON hive_draft_annotations (draft_id, version, round, seat)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS hive_hubspot_annotations (id INTEGER PRIMARY KEY AUTOINCREMENT, draft_id TEXT NOT NULL, task_id TEXT, ts TEXT NOT NULL, seat TEXT NOT NULL, agent TEXT NOT NULL, mode TEXT NOT NULL, payload TEXT NOT NULL, result TEXT)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS hive_draft_baton_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, draft_id TEXT NOT NULL, ts TEXT NOT NULL, seat TEXT NOT NULL, agent TEXT NOT NULL, action TEXT NOT NULL, detail TEXT)'),
  ]);
  await tryAlter(env, 'ALTER TABLE hive_draft_baton ADD COLUMN turn_order TEXT');
}

function changesOf(result) {
  return Number((result && result.meta && (result.meta.changes ?? result.meta.changed_rows)) || 0);
}

async function withTransaction(env, fn) {
  await env.DB.prepare('BEGIN IMMEDIATE').run();
  try {
    const out = await fn();
    await env.DB.prepare('COMMIT').run();
    return out;
  } catch (e) {
    try { await env.DB.prepare('ROLLBACK').run(); } catch (e2) {}
    throw e;
  }
}

async function readSession(env, sessionId, includeCompacted) {
  const q = includeCompacted
    ? env.DB.prepare('SELECT id, session_id, ts, seat, agent, role, text, compacted, source_ids FROM hive_session_log WHERE session_id = ? ORDER BY id ASC').bind(sessionId)
    : env.DB.prepare('SELECT id, session_id, ts, seat, agent, role, text, compacted, source_ids FROM hive_session_log WHERE session_id = ? AND compacted = 0 ORDER BY id ASC').bind(sessionId);
  const { results } = await q.all();
  const rows = results || [];
  return rows.sort((a, b) => {
    const ac = a.role === 'compacted' ? 0 : 1;
    const bc = b.role === 'compacted' ? 0 : 1;
    if (ac !== bc) return ac - bc;
    return a.id - b.id;
  });
}

async function sessionUsage(env, sessionId) {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(text)), 0) AS chars FROM hive_session_log WHERE session_id = ?').bind(sessionId).first();
  return { turns: Number(row && row.n || 0), chars: Number(row && row.chars || 0) };
}

function rejectLegalReviewText(text) {
  if (SECRETISH.test(text)) return { error: 'secret', why: 'That looks like a key or token. Never persist credentials.' };
  const banned = findBannedWord(text, 'legal-review');
  if (banned) return { error: 'banned_word', why: `Authenticated legal-review paths still refuse the public-chat word "${banned}". Only "fraud" and "alleged" are allowed in this context.` };
  return null;
}

async function resolveTurnOrder(env, explicit) {
  const fromBody = parseTurnOrder(explicit);
  const roster = await loadRosterOrder(env);
  const fill = (order) => order.map((item) => {
    if (item.seat && item.agent) return { seat: String(item.seat), agent: String(item.agent) };
    const hit = roster.find((s) => s.agent.toLowerCase() === String(item.agent || item.seat).toLowerCase() || s.seat === String(item.seat || item.agent));
    return hit || { seat: String(item.seat || ''), agent: String(item.agent || item.seat || '') };
  }).filter((s) => s.seat && s.agent);
  if (fromBody) {
    const filled = fill(fromBody);
    if (filled.length) return filled;
  }
  const fromEnv = parseTurnOrder(env && env.HIVE_REVIEW_TURN_ORDER);
  if (fromEnv) {
    const filled = fill(fromEnv);
    if (filled.length) return filled;
  }
  if (roster.length) return roster;
  return FALLBACK_REVIEW_ORDER.map((s) => ({ ...s }));
}

async function loadRosterOrder(env) {
  try {
    const { results } = await env.DB.prepare('SELECT seat, agent FROM hive_chat_seats ORDER BY CAST(seat AS INTEGER)').all();
    return (results || [])
      .filter((r) => String(r.seat) !== '0' && !/telegram/i.test(String(r.agent || '')) && !/^owner\b/i.test(String(r.agent || '')))
      .map((r) => ({ seat: String(r.seat), agent: String(r.agent) }));
  } catch (e) {
    return [];
  }
}

async function audit(env, { draftId, me, action, detail, ts }) {
  await env.DB.prepare('INSERT INTO hive_draft_baton_audit (draft_id, ts, seat, agent, action, detail) VALUES (?, ?, ?, ?, ?, ?)').bind(draftId, ts, me.seat, me.agent, action, detail || null).run();
}

export async function handleSessionLog(req, env, { J, whoami, sha256 }) {
  const me = await whoami(req, env);
  if (!me) return J({ ok: false, error: 'unauthorised', why: 'Send your seat key as "Authorization: Bearer <key>". Session logs are authenticated and are not public Hive Chat.' }, 401);
  const url = new URL(req.url);
  if (req.method === 'GET') {
    const sessionId = String(url.searchParams.get('session_id') || '');
    if (!validSessionId(sessionId)) return J({ ok: false, error: 'session_id_required', why: 'Pass session_id as a query parameter.' }, 400);
    const include = url.searchParams.get('include_compacted') === '1';
    const turns = await readSession(env, sessionId, include);
    return J({ ok: true, schema: 'hive_session_log/v1', session_id: sessionId, turns, compacted_hidden: !include });
  }
  if (req.method !== 'POST') return J({ ok: false, error: 'method_not_allowed' }, 405);
  let b; try { b = await req.json(); } catch (e) { return J({ ok: false, error: 'bad_json' }, 400); }
  if (b.seat != null && String(b.seat) !== String(me.seat)) return J({ ok: false, error: 'seat_mismatch', why: `This key belongs to seat ${me.seat} (${me.agent}).` }, 403);
  if (b.agent != null && String(b.agent).toLowerCase() !== String(me.agent).toLowerCase()) return J({ ok: false, error: 'seat_mismatch', why: `This key belongs to seat ${me.seat} (${me.agent}).` }, 403);
  const action = String(b.action || (b.text || b.turns ? 'append' : 'append'));
  let sessionId = String(b.session_id || '');
  if (sessionId && !validSessionId(sessionId)) return J({ ok: false, error: 'bad_session_id' }, 400);
  if (!sessionId) sessionId = newSessionId();
  const now = new Date().toISOString();

  if (action === 'compact') {
    try {
      const result = await withTransaction(env, async () => {
        const rows = await readSession(env, sessionId, false);
        const plan = compactSessionTurns(rows, { keepLast: b.keep_last });
        if (plan.skipped) return { skipped: true, plan, rows };
        const hash = await sha256(plan.text);
        const r = await env.DB.prepare('INSERT INTO hive_session_log (session_id, ts, seat, agent, role, text, compacted, source_ids, hash) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)').bind(sessionId, now, me.seat, me.agent, 'compacted', plan.text, JSON.stringify(plan.source_ids), hash).run();
        let marked = 0;
        for (const id of plan.source_ids) {
          const u = await env.DB.prepare('UPDATE hive_session_log SET compacted = 1 WHERE id = ? AND session_id = ? AND compacted = 0').bind(id, sessionId).run();
          marked += changesOf(u);
        }
        if (marked !== plan.source_ids.length) {
          const err = new Error('compact_conflict');
          err.code = 'compact_conflict';
          throw err;
        }
        return { skipped: false, plan, compact_id: r.meta.last_row_id };
      });
      if (result.skipped) return J({ ok: true, session_id: sessionId, compacted: false, reason: result.plan.reason, kept: result.plan.kept, turns: result.rows });
      const turns = await readSession(env, sessionId, false);
      return J({ ok: true, session_id: sessionId, compacted: true, compact_id: result.compact_id, attributed_to: { seat: me.seat, agent: me.agent }, source_ids: result.plan.source_ids, turns }, 201);
    } catch (e) {
      if (e && e.code === 'compact_conflict') return J({ ok: false, error: 'compact_conflict', why: 'Another compaction changed this session. Re-read and retry.' }, 409);
      throw e;
    }
  }

  const incoming = [];
  if (Array.isArray(b.turns)) {
    for (const t of b.turns) incoming.push({ role: String((t && t.role) || 'agent'), text: String((t && t.text) || '') });
  } else if (b.text != null) {
    incoming.push({ role: String(b.role || 'agent'), text: String(b.text) });
  }
  if (!incoming.length) return J({ ok: false, error: 'text_required', why: 'Send text, turns[], or action=compact.' }, 400);
  if (incoming.length > SESSION_LOG_MAX_TURNS_PER_POST) {
    return J({ ok: false, error: 'too_many_turns', why: `A session-log POST may include at most ${SESSION_LOG_MAX_TURNS_PER_POST} turns.`, limit: SESSION_LOG_MAX_TURNS_PER_POST, length: incoming.length }, 422);
  }

  const prepared = [];
  for (const turn of incoming) {
    const text = turn.text.replace(/\r\n?/g, '\n').trim();
    if (text.length < SESSION_LOG_MIN_LEN) return J({ ok: false, error: 'empty', why: 'Each session-log turn needs text.' }, 422);
    if (text.length > SESSION_LOG_MAX_LEN) return J({ ...tooLongPayload(text.length, { limit: SESSION_LOG_MAX_LEN, session_log_path: '/hive/api/session-log' }), error: 'too_long', why: `This session-log turn is ${text.length} characters. Session-log allows at most ${SESSION_LOG_MAX_LEN} characters per turn. Split the turn, then compact.` }, 422);
    const bad = rejectLegalReviewText(text);
    if (bad) return J({ ok: false, ...bad }, 422);
    const role = ['user', 'agent', 'system'].includes(turn.role) ? turn.role : 'agent';
    prepared.push({ role, text, hash: await sha256(text) });
  }

  const usage = await sessionUsage(env, sessionId);
  const addChars = prepared.reduce((n, t) => n + t.text.length, 0);
  if (usage.turns + prepared.length > SESSION_LOG_MAX_TURNS_PER_SESSION) {
    return J({ ok: false, error: 'session_turn_cap', why: `A session may store at most ${SESSION_LOG_MAX_TURNS_PER_SESSION} turns. Compact older turns first.`, limit: SESSION_LOG_MAX_TURNS_PER_SESSION, length: usage.turns + prepared.length }, 422);
  }
  if (usage.chars + addChars > SESSION_LOG_MAX_CHARS_PER_SESSION) {
    return J({ ok: false, error: 'session_size_cap', why: `A session may store at most ${SESSION_LOG_MAX_CHARS_PER_SESSION} characters.`, limit: SESSION_LOG_MAX_CHARS_PER_SESSION, length: usage.chars + addChars }, 422);
  }

  const stored = await withTransaction(env, async () => {
    const out = [];
    for (const turn of prepared) {
      const r = await env.DB.prepare('INSERT INTO hive_session_log (session_id, ts, seat, agent, role, text, compacted, source_ids, hash) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?)').bind(sessionId, now, me.seat, me.agent, turn.role, turn.text, turn.hash).run();
      out.push({ id: r.meta.last_row_id, session_id: sessionId, ts: now, seat: me.seat, agent: me.agent, role: turn.role, text: turn.text, compacted: 0 });
    }
    return out;
  });
  return J({ ok: true, schema: 'hive_session_log/v1', session_id: sessionId, attributed_to: { seat: me.seat, agent: me.agent }, turns: stored }, 201);
}

async function loadBaton(env, draftId) {
  return env.DB.prepare('SELECT * FROM hive_draft_baton WHERE draft_id = ?').bind(draftId).first();
}
async function loadAnnotations(env, draftId) {
  const { results } = await env.DB.prepare('SELECT id, draft_id, version, round, ts, seat, agent, verdict, notes FROM hive_draft_annotations WHERE draft_id = ? ORDER BY id ASC').bind(draftId).all();
  return results || [];
}

function leaseExpiry(now = Date.now()) { return new Date(now + BATON_LEASE_MS).toISOString(); }

async function claimLost(env, draftId, me, J) {
  const row = await loadBaton(env, draftId);
  if (!row) return J({ ok: false, error: 'not_found' }, 404);
  if (row.status === 'closed') return J({ ok: false, error: 'review_closed', why: 'This review is closed. Reopen it with action=open for a new version.' }, 409);
  if (row.holder_seat && leaseLive(row.lease_expires) && String(row.holder_seat) !== String(me.seat)) {
    return J({ ok: false, error: 'baton_held', why: `Seat ${row.holder_seat} (${row.holder_agent}) holds this review until ${row.lease_expires}.`, holder_seat: row.holder_seat, holder_agent: row.holder_agent, lease_expires: row.lease_expires }, 409);
  }
  if (String(row.expected_seat) !== String(me.seat)) {
    return J({ ok: false, error: 'not_your_turn', expected_seat: row.expected_seat, expected_agent: row.expected_agent, why: `It is ${row.expected_agent}'s turn (seat ${row.expected_seat}).` }, 409);
  }
  return J({ ok: false, error: 'baton_held', why: 'The baton could not be claimed because another writer updated it first.', holder_seat: row.holder_seat, holder_agent: row.holder_agent, lease_expires: row.lease_expires }, 409);
}

export async function handleDraftReview(req, env, { J, whoami, sha256 }) {
  const me = await whoami(req, env);
  if (!me) return J({ ok: false, error: 'unauthorised', why: 'Draft-review baton endpoints require a seat key. Public chat stays separate.' }, 401);
  const url = new URL(req.url);
  if (req.method === 'GET') {
    const draftId = String(url.searchParams.get('draft_id') || '');
    if (!validDraftId(draftId)) return J({ ok: false, error: 'draft_id_required', why: 'Pass draft_id such as Draft-1a2b3c4d. Do not use a raw HubSpot task id on this route.' }, 400);
    const row = await loadBaton(env, draftId);
    if (!row) return J({ ok: false, error: 'not_found', draft_id: draftId }, 404);
    return J({ ok: true, schema: 'hive_draft_baton/v1', baton: batonPublicView(row, await loadAnnotations(env, draftId)) });
  }
  if (req.method !== 'POST') return J({ ok: false, error: 'method_not_allowed' }, 405);
  let b; try { b = await req.json(); } catch (e) { return J({ ok: false, error: 'bad_json' }, 400); }
  if (b.seat != null && String(b.seat) !== String(me.seat)) return J({ ok: false, error: 'seat_mismatch', why: `This key belongs to seat ${me.seat} (${me.agent}).` }, 403);
  if (b.agent != null && String(b.agent).toLowerCase() !== String(me.agent).toLowerCase()) return J({ ok: false, error: 'seat_mismatch', why: `This key belongs to seat ${me.seat} (${me.agent}).` }, 403);
  const action = String(b.action || 'status');
  const draftId = String(b.draft_id || '');
  if (!validDraftId(draftId)) return J({ ok: false, error: 'draft_id_required', why: 'Use a public draft id such as Draft-1a2b3c4d.' }, 400);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  let row = await loadBaton(env, draftId);

  if (action === 'status') {
    if (!row) return J({ ok: false, error: 'not_found', draft_id: draftId }, 404);
    return J({ ok: true, baton: batonPublicView(row, await loadAnnotations(env, draftId)) });
  }

  if (action === 'open') {
    const version = String(b.version || '').trim();
    if (!/^v\d+\.\d+\.\d+$/.test(version)) return J({ ok: false, error: 'version_required', why: 'Open a review with version like v0.1.0.' }, 400);
    if (row && row.status !== 'closed') return J({ ok: false, error: 'already_open', baton: batonPublicView(row, await loadAnnotations(env, draftId)) }, 409);
    const order = await resolveTurnOrder(env, b.turn_order);
    const first = order[0];
    const orderJson = JSON.stringify(order);
    let wrote;
    try {
      if (!row) {
        wrote = await env.DB.prepare('INSERT INTO hive_draft_baton (draft_id, version, round, holder_seat, holder_agent, expected_seat, expected_agent, lease_expires, status, updated_at, turn_order) VALUES (?, ?, ?, NULL, NULL, ?, ?, NULL, ?, ?, ?)').bind(draftId, version, 1, first.seat, first.agent, 'open', now, orderJson).run();
      } else {
        wrote = await env.DB.prepare('UPDATE hive_draft_baton SET version = ?, round = 1, holder_seat = NULL, holder_agent = NULL, expected_seat = ?, expected_agent = ?, lease_expires = NULL, status = ?, updated_at = ?, turn_order = ? WHERE draft_id = ? AND status = ?').bind(version, first.seat, first.agent, 'open', now, orderJson, draftId, 'closed').run();
      }
    } catch (e) {
      return J({ ok: false, error: 'already_open', why: 'The review was opened by another writer.' }, 409);
    }
    if (row && !changesOf(wrote)) return J({ ok: false, error: 'already_open', why: 'The review was reopened by another writer.' }, 409);
    row = await loadBaton(env, draftId);
    return J({ ok: true, baton: batonPublicView(row, await loadAnnotations(env, draftId)) }, 201);
  }

  if (!row) return J({ ok: false, error: 'not_found', why: 'Open the draft review first with action=open.' }, 404);
  if (row.status === 'closed' && action !== 'open') return J({ ok: false, error: 'review_closed', why: 'This review is closed. Reopen it with action=open for a new version.' }, 409);
  if (b.version && String(b.version) !== row.version) return J({ ok: false, error: 'version_mismatch', why: `This baton is frozen at ${row.version}. A recipient-text change must reopen review.` }, 409);

  const holderLive = row.holder_seat && leaseLive(row.lease_expires, nowMs);
  const iHold = holderLive && String(row.holder_seat) === String(me.seat);
  const order = storedTurnOrder(row);

  if (action === 'claim') {
    const claimed = await env.DB.prepare('UPDATE hive_draft_baton SET holder_seat = ?, holder_agent = ?, lease_expires = ?, status = ?, updated_at = ? WHERE draft_id = ? AND status != ? AND expected_seat = ? AND (holder_seat IS NULL OR lease_expires IS NULL OR lease_expires <= ? OR holder_seat = ?)').bind(me.seat, me.agent, leaseExpiry(nowMs), 'held', now, draftId, 'closed', me.seat, now, me.seat).run();
    if (!changesOf(claimed)) return claimLost(env, draftId, me, J);
    row = await loadBaton(env, draftId);
    return J({ ok: true, claimed: true, baton: batonPublicView(row, await loadAnnotations(env, draftId)) });
  }

  if (action === 'annotate') {
    if (!iHold) return J({ ok: false, error: holderLive ? 'baton_held' : 'claim_required', why: holderLive ? `Seat ${row.holder_seat} (${row.holder_agent}) holds this review.` : 'Claim the baton before annotating.', holder_seat: row.holder_seat, holder_agent: row.holder_agent }, 409);
    const verdict = String(b.verdict || '').trim();
    const notes = String(b.notes || '').replace(/\r\n?/g, '\n').trim();
    if (!ALL_VERDICTS.has(verdict)) return J({ ok: false, error: 'bad_verdict', why: 'Use pass, qualified, approve, no_material_defect, changes_requested, hold or skip.' }, 400);
    if (notes.length < 2) return J({ ok: false, error: 'notes_required' }, 400);
    if (notes.length > SESSION_LOG_MAX_LEN) return J(tooLongPayload(notes.length, { limit: SESSION_LOG_MAX_LEN }), 422);
    const bad = rejectLegalReviewText(notes);
    if (bad) return J({ ok: false, ...bad }, 422);
    const hash = await sha256(notes);
    try {
      const ins = await withTransaction(env, async () => {
        const held = await env.DB.prepare('UPDATE hive_draft_baton SET lease_expires = ?, updated_at = ? WHERE draft_id = ? AND holder_seat = ? AND status = ? AND lease_expires > ?').bind(leaseExpiry(nowMs), now, draftId, me.seat, 'held', now).run();
        if (!changesOf(held)) {
          const err = new Error('baton_held');
          err.code = 'baton_held';
          throw err;
        }
        return env.DB.prepare('INSERT INTO hive_draft_annotations (draft_id, version, round, ts, seat, agent, verdict, notes, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(draftId, row.version, row.round, now, me.seat, me.agent, verdict, notes, hash).run();
      });
      row = await loadBaton(env, draftId);
      return J({ ok: true, annotation: { id: ins.meta.last_row_id, draft_id: draftId, version: row.version, round: row.round, seat: me.seat, agent: me.agent, verdict, notes, ts: now }, baton: batonPublicView(row, await loadAnnotations(env, draftId)) }, 201);
    } catch (e) {
      if (e && (e.code === 'baton_held' || /UNIQUE|constraint/i.test(String(e && e.message || e)))) {
        const existing = await env.DB.prepare('SELECT id FROM hive_draft_annotations WHERE draft_id = ? AND version = ? AND round = ? AND seat = ?').bind(draftId, row.version, row.round, me.seat).first();
        if (existing) return J({ ok: false, error: 'annotation_exists', why: 'Your annotation for this round is already stored. Annotations are append-only and cannot overwrite another turn.', annotation_id: existing.id }, 409);
        return J({ ok: false, error: 'baton_held', why: 'The baton changed before the annotation could be stored.' }, 409);
      }
      throw e;
    }
  }

  if (action === 'pass' || action === 'skip') {
    if (!iHold) return J({ ok: false, error: holderLive ? 'baton_held' : 'claim_required', why: 'Only the current holder can pass or skip the baton. A dealer cannot silently skip the expected seat.' }, 409);
    if (action === 'pass') {
      const mine = await env.DB.prepare('SELECT id, verdict FROM hive_draft_annotations WHERE draft_id = ? AND version = ? AND round = ? AND seat = ?').bind(draftId, row.version, row.round, me.seat).first();
      if (!mine) return J({ ok: false, error: 'annotation_required', why: 'Record your review annotation before passing the baton. A skip is a separate action and never counts as a review.' }, 409);
    }
    const nxt = nextReviewSeat(row.expected_agent, order);
    let round = row.round;
    if (action === 'pass' && String(nxt.seat) === String(order[0].seat)) round = row.round + 1;
    const moved = await env.DB.prepare('UPDATE hive_draft_baton SET holder_seat = NULL, holder_agent = NULL, expected_seat = ?, expected_agent = ?, lease_expires = NULL, round = ?, status = ?, updated_at = ? WHERE draft_id = ? AND holder_seat = ? AND status = ?').bind(nxt.seat, nxt.agent, round, 'open', now, draftId, me.seat, 'held').run();
    if (!changesOf(moved)) return J({ ok: false, error: 'baton_held', why: 'The baton changed before it could be passed.' }, 409);
    row = await loadBaton(env, draftId);
    return J({ ok: true, passed_to: { seat: nxt.seat, agent: nxt.agent }, skipped: action === 'skip', counts_as_review: action === 'pass', baton: batonPublicView(row, await loadAnnotations(env, draftId)) });
  }

  if (action === 'release') {
    const emergency = !!(me.dealer && b.emergency === true);
    if (!iHold && !emergency) return J({ ok: false, error: 'not_holder', why: 'Only the current holder can release the baton. A dealer emergency release requires emergency:true and is audited.' }, 409);
    const released = emergency
      ? await env.DB.prepare('UPDATE hive_draft_baton SET holder_seat = NULL, holder_agent = NULL, lease_expires = NULL, status = ?, updated_at = ? WHERE draft_id = ? AND status != ?').bind('open', now, draftId, 'closed').run()
      : await env.DB.prepare('UPDATE hive_draft_baton SET holder_seat = NULL, holder_agent = NULL, lease_expires = NULL, status = ?, updated_at = ? WHERE draft_id = ? AND holder_seat = ? AND status = ?').bind('open', now, draftId, me.seat, 'held').run();
    if (!changesOf(released)) return J({ ok: false, error: 'not_holder' }, 409);
    if (emergency) await audit(env, { draftId, me, action: 'emergency_release', detail: JSON.stringify({ previous_holder: row.holder_seat, expected_seat: row.expected_seat }), ts: now });
    row = await loadBaton(env, draftId);
    return J({ ok: true, released: true, emergency: emergency, audited: emergency, baton: batonPublicView(row, await loadAnnotations(env, draftId)) });
  }

  if (action === 'close') {
    const emergency = !!(me.dealer && b.emergency === true);
    if (!iHold && !emergency && holderLive) return J({ ok: false, error: 'baton_held', why: 'Only the current holder can close a live review. A dealer emergency close requires emergency:true and is audited.' }, 409);
    const closed = (iHold || emergency || !holderLive)
      ? await env.DB.prepare('UPDATE hive_draft_baton SET holder_seat = NULL, holder_agent = NULL, lease_expires = NULL, status = ?, updated_at = ? WHERE draft_id = ? AND status != ?').bind('closed', now, draftId, 'closed').run()
      : { meta: { changes: 0 } };
    if (!changesOf(closed)) return J({ ok: false, error: 'review_closed', why: 'The review was already closed or changed.' }, 409);
    if (emergency) await audit(env, { draftId, me, action: 'emergency_close', detail: JSON.stringify({ version: row.version, round: row.round }), ts: now });
    row = await loadBaton(env, draftId);
    return J({ ok: true, closed: true, emergency: emergency, baton: batonPublicView(row, await loadAnnotations(env, draftId)) });
  }

  return J({ ok: false, error: 'unknown_action', why: 'Use open, claim, annotate, pass, skip, release, close or status.' }, 400);
}

export async function handleHubSpotAnnotate(req, env, { J, whoami, sha256 }) {
  const me = await whoami(req, env);
  if (!me) return J({ ok: false, error: 'unauthorised', why: 'HubSpot draft annotation requires a seat key.' }, 401);
  if (req.method === 'GET') {
    const url = new URL(req.url);
    const draftId = String(url.searchParams.get('draft_id') || '');
    if (!validDraftId(draftId)) return J({ ok: false, error: 'draft_id_required' }, 400);
    const { results } = await env.DB.prepare('SELECT id, draft_id, ts, seat, agent, mode, payload, result FROM hive_hubspot_annotations WHERE draft_id = ? ORDER BY id ASC').bind(draftId).all();
    return J({ ok: true, mode: hubspotAnnotateMode(env), annotations: results || [] });
  }
  if (req.method !== 'POST') return J({ ok: false, error: 'method_not_allowed' }, 405);
  let b; try { b = await req.json(); } catch (e) { return J({ ok: false, error: 'bad_json' }, 400); }
  if (b.seat != null && String(b.seat) !== String(me.seat)) return J({ ok: false, error: 'seat_mismatch', why: `This key belongs to seat ${me.seat} (${me.agent}).` }, 403);
  const draftId = String(b.draft_id || '');
  if (!validDraftId(draftId)) return J({ ok: false, error: 'draft_id_required' }, 400);
  const row = await loadBaton(env, draftId);
  if (!row) return J({ ok: false, error: 'not_found' }, 404);
  const annotations = await loadAnnotations(env, draftId);
  const mine = [...annotations].reverse().find((a) => String(a.seat) === String(me.seat) && a.version === row.version);
  if (!mine) return J({ ok: false, error: 'annotation_required', why: 'Record a draft-review annotation before syncing to HubSpot.' }, 409);
  if (!QUALIFIED_VERDICTS.has(mine.verdict) && b.include_unqualified !== true) {
    return J({ ok: false, error: 'not_qualified', why: 'Only qualified review verdicts (pass, qualified, approve, no_material_defect) sync to HubSpot by default.', verdict: mine.verdict }, 409);
  }
  const annotation = buildHubSpotAnnotation({ draftId, version: mine.version, round: mine.round, seat: mine.seat, agent: mine.agent, verdict: mine.verdict, notes: mine.notes, ts: mine.ts });
  const forceDry = b.dry_run !== false;
  const mode = (!forceDry && hubspotAnnotateMode(env) === 'live') ? 'live' : 'dry-run';
  const taskId = b.task_id != null ? String(b.task_id) : '';
  if (mode === 'live' && !validTaskId(taskId)) return J({ ok: false, error: 'task_id_required', why: 'Live HubSpot annotation needs the private task id. Dry-run does not write to HubSpot.' }, 400);

  let result;
  if (mode === 'dry-run') {
    result = await syncHubSpotAnnotation({ env: {}, taskId, currentBody: typeof b.current_body === 'string' && b.current_body ? b.current_body : 'DRY-RUN PLACEHOLDER BODY', annotation });
  } else {
    const currentBody = typeof b.current_body === 'string' ? b.current_body : '';
    result = await syncHubSpotAnnotation({
      env: { ...env, HUBSPOT_ANNOTATE: 'live' },
      taskId,
      currentBody,
      annotation,
      expectedLastModified: b.expected_lastmodified_at || b.hs_lastmodifieddate || null,
    });
  }
  const now = new Date().toISOString();
  await env.DB.prepare('INSERT INTO hive_hubspot_annotations (draft_id, task_id, ts, seat, agent, mode, payload, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(draftId, taskId || null, now, me.seat, me.agent, result.mode, JSON.stringify({ append_line: annotation.append_line, qualified: annotation.qualified, marker: annotation.marker }), JSON.stringify({ ok: result.ok, wrote: !!result.wrote, idempotent: !!result.idempotent, error: result.error || null })).run();
  const status = result.ok ? 200 : 502;
  return J({ ok: result.ok, schema: 'hive_hubspot_annotation/v1', mode: result.mode, wrote: !!result.wrote, idempotent: !!result.idempotent, draft_id: draftId, verdict: mine.verdict, annotation: { append_line: annotation.append_line, marker: annotation.marker, qualified: annotation.qualified }, result, feature_flag: String(env.HUBSPOT_ANNOTATE || 'dry-run'), email_sent: false, gmail_draft_created: false }, status);
}

export function matchSessionReviewPath(pathname) {
  if (SESSION_LOG_PATHS.has(pathname)) return 'session-log';
  if (HUBSPOT_ANNOTATE_PATHS.has(pathname)) return 'hubspot';
  if (DRAFT_REVIEW_PATHS.has(pathname)) return 'draft-review';
  return null;
}
