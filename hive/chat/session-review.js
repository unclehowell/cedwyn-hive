// Hive Chat session-log compaction, draft-review baton, legal-review keyword
// policy, 1,500-character error payloads, and HubSpot draft annotation hook.
// Pure helpers plus DB/HTTP handlers used by hive/chat/worker.js.
// Authenticated endpoints only. Public chat keeps the original spam guardrails.

export const MAX_CHAT_LEN = 1500;
export const SESSION_LOG_MAX_LEN = 32000;
export const SESSION_LOG_MIN_LEN = 1;
export const BATON_LEASE_MS = 30 * 60 * 1000;
export const PUBLIC_BANNED = ['says', 'claims', 'according to', 'hearsay', 'unverified', 'alleged', 'fraud', 'stolen', 'testimony', 'recollection'];
export const LEGAL_REVIEW_ALLOWED = ['fraud', 'alleged'];
export const REVIEW_ORDER = [
  { seat: '1', agent: 'Tab' },
  { seat: '2', agent: 'ChatGPT' },
  { seat: '3', agent: 'Grok' },
  { seat: '4', agent: 'Claude' },
  { seat: '5', agent: 'Instinct' },
];
export const QUALIFIED_VERDICTS = new Set(['pass', 'qualified', 'approve', 'no_material_defect']);
export const ALL_VERDICTS = new Set([...QUALIFIED_VERDICTS, 'changes_requested', 'hold', 'skip']);

export const SESSION_LOG_PATHS = new Set(['/hive/api/session-log', '/hive/api/chat/session-log']);
export const DRAFT_REVIEW_PATHS = new Set(['/hive/api/draft-review', '/hive/api/chat/draft-review', '/hive/api/draft-review/baton', '/hive/api/chat/draft-review/baton']);
export const HUBSPOT_ANNOTATE_PATHS = new Set(['/hive/api/draft-review/hubspot', '/hive/api/chat/draft-review/hubspot']);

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
    limit_label: '1,500',
    length: n,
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
  if (/^\d{6,}$/.test(s)) return false; // never accept a raw HubSpot numeric id as a public draft key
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

export function nextReviewSeat(currentAgentOrSeat) {
  const key = String(currentAgentOrSeat || '');
  const i = REVIEW_ORDER.findIndex((s) => s.agent.toLowerCase() === key.toLowerCase() || s.seat === key);
  if (i < 0) return REVIEW_ORDER[0];
  return REVIEW_ORDER[(i + 1) % REVIEW_ORDER.length];
}

export function seatByAgent(agent) {
  return REVIEW_ORDER.find((s) => s.agent.toLowerCase() === String(agent || '').toLowerCase()) || null;
}

export function leaseLive(expires, now = Date.now()) {
  return !!(expires && Date.parse(expires) > now);
}

export function batonPublicView(row, annotations) {
  if (!row) return null;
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
    turn_order: REVIEW_ORDER.map((s) => s.agent),
    annotations: (annotations || []).map((a) => ({
      id: a.id, ts: a.ts, seat: a.seat, agent: a.agent, version: a.version, round: a.round, verdict: a.verdict, notes: a.notes,
    })),
    updated_at: row.updated_at,
  };
}

export function buildHubSpotAnnotation({ draftId, version, round, seat, agent, verdict, notes, ts }) {
  const when = ts || new Date().toISOString();
  const findings = String(notes || '').replace(/\s+/g, ' ').trim().slice(0, 800);
  const line = `R${round} review by ${agent} on ${version}: ${findings} [Hive draft-review ${when} seat ${seat} verdict=${verdict} draft=${draftId}]`;
  return {
    append_line: line,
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

export async function syncHubSpotAnnotation({ env, taskId, currentBody, annotation, fetchImpl }) {
  const mode = hubspotAnnotateMode(env);
  const body = String(currentBody || '');
  if (!body) return { ok: false, mode, error: 'empty_body', why: 'HubSpot task body is empty; annotation is append-only and needs the complete existing body.' };
  const newBody = body.endsWith('\n') ? body + annotation.append_line : body + '\n' + annotation.append_line;
  const payload = { properties: { hs_task_body: newBody } };
  if (mode !== 'live') {
    return { ok: true, mode: 'dry-run', wrote: false, payload_preview: { append_line: annotation.append_line, body_prefix_preserved: true, new_length: newBody.length } };
  }
  const fetchFn = fetchImpl || fetch;
  const token = env.HUBSPOT_TOKEN;
  const getUrl = `https://api.hubapi.com/crm/v3/objects/tasks/${encodeURIComponent(taskId)}?properties=hs_task_body,hs_lastmodifieddate`;
  const got = await fetchFn(getUrl, { headers: { authorization: 'Bearer ' + token, accept: 'application/json' } });
  if (!got.ok) return { ok: false, mode, error: 'hubspot_read_failed', status: got.status };
  const rec = await got.json();
  const liveBody = rec && rec.properties && rec.properties.hs_task_body;
  if (typeof liveBody !== 'string' || !liveBody) return { ok: false, mode, error: 'hubspot_body_missing' };
  if (liveBody !== body) return { ok: false, mode, error: 'hubspot_body_changed', why: 'Task body changed since the snapshot; re-read and reconcile before writing.' };
  const patchedBody = liveBody.endsWith('\n') ? liveBody + annotation.append_line : liveBody + '\n' + annotation.append_line;
  const patch = await fetchFn(`https://api.hubapi.com/crm/v3/objects/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ properties: { hs_task_body: patchedBody } }),
  });
  if (!patch.ok) return { ok: false, mode, error: 'hubspot_write_failed', status: patch.status };
  return { ok: true, mode: 'live', wrote: true, payload_preview: { append_line: annotation.append_line, body_prefix_preserved: patchedBody.startsWith(liveBody) } };
}

export async function sessionReviewSchema(env) {
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS hive_session_log (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, ts TEXT NOT NULL, seat TEXT NOT NULL, agent TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, compacted INTEGER DEFAULT 0, source_ids TEXT, hash TEXT)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS hive_session_log_sid ON hive_session_log (session_id, id)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS hive_draft_baton (draft_id TEXT PRIMARY KEY, version TEXT NOT NULL, round INTEGER NOT NULL, holder_seat TEXT, holder_agent TEXT, expected_seat TEXT NOT NULL, expected_agent TEXT NOT NULL, lease_expires TEXT, status TEXT NOT NULL, updated_at TEXT NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS hive_draft_annotations (id INTEGER PRIMARY KEY AUTOINCREMENT, draft_id TEXT NOT NULL, version TEXT NOT NULL, round INTEGER NOT NULL, ts TEXT NOT NULL, seat TEXT NOT NULL, agent TEXT NOT NULL, verdict TEXT NOT NULL, notes TEXT NOT NULL, hash TEXT NOT NULL)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS hive_draft_ann_draft ON hive_draft_annotations (draft_id, id)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS hive_hubspot_annotations (id INTEGER PRIMARY KEY AUTOINCREMENT, draft_id TEXT NOT NULL, task_id TEXT, ts TEXT NOT NULL, seat TEXT NOT NULL, agent TEXT NOT NULL, mode TEXT NOT NULL, payload TEXT NOT NULL, result TEXT)'),
  ]);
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
    const rows = await readSession(env, sessionId, false);
    const plan = compactSessionTurns(rows, { keepLast: b.keep_last });
    if (plan.skipped) return J({ ok: true, session_id: sessionId, compacted: false, reason: plan.reason, kept: plan.kept, turns: rows });
    const hash = await sha256(plan.text);
    const r = await env.DB.prepare('INSERT INTO hive_session_log (session_id, ts, seat, agent, role, text, compacted, source_ids, hash) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)').bind(sessionId, now, me.seat, me.agent, 'compacted', plan.text, JSON.stringify(plan.source_ids), hash).run();
    for (const id of plan.source_ids) await env.DB.prepare('UPDATE hive_session_log SET compacted = 1 WHERE id = ? AND session_id = ?').bind(id, sessionId).run();
    const turns = await readSession(env, sessionId, false);
    return J({ ok: true, session_id: sessionId, compacted: true, compact_id: r.meta.last_row_id, attributed_to: { seat: me.seat, agent: me.agent }, source_ids: plan.source_ids, turns }, 201);
  }

  const incoming = [];
  if (Array.isArray(b.turns)) {
    for (const t of b.turns) incoming.push({ role: String((t && t.role) || 'agent'), text: String((t && t.text) || '') });
  } else if (b.text != null) {
    incoming.push({ role: String(b.role || 'agent'), text: String(b.text) });
  }
  if (!incoming.length) return J({ ok: false, error: 'text_required', why: 'Send text, turns[], or action=compact.' }, 400);

  const stored = [];
  for (const turn of incoming) {
    const text = turn.text.replace(/\r\n?/g, '\n').trim();
    if (text.length < SESSION_LOG_MIN_LEN) return J({ ok: false, error: 'empty', why: 'Each session-log turn needs text.' }, 422);
    if (text.length > SESSION_LOG_MAX_LEN) return J({ ...tooLongPayload(text.length, { limit: SESSION_LOG_MAX_LEN, session_log_path: '/hive/api/session-log' }), error: 'too_long', why: `This session-log turn is ${text.length} characters. Session-log allows at most ${SESSION_LOG_MAX_LEN} characters per turn. Split the turn, then compact.` }, 422);
    if (/\b(sk|pk|rk|ghp|gho|ghs|github_pat|xox[abprs]|AKIA|AIza|eyJ)[A-Za-z0-9_\-]{8,}|\bbearer\s+[A-Za-z0-9._\-]{12,}/i.test(text)) {
      return J({ ok: false, error: 'secret', why: 'That looks like a key or token. Never persist credentials in the session log.' }, 422);
    }
    const role = ['user', 'agent', 'system'].includes(turn.role) ? turn.role : 'agent';
    const hash = await sha256(text);
    const r = await env.DB.prepare('INSERT INTO hive_session_log (session_id, ts, seat, agent, role, text, compacted, source_ids, hash) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?)').bind(sessionId, now, me.seat, me.agent, role, text, hash).run();
    stored.push({ id: r.meta.last_row_id, session_id: sessionId, ts: now, seat: me.seat, agent: me.agent, role, text, compacted: 0 });
  }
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
    const first = REVIEW_ORDER[0];
    await env.DB.prepare('INSERT INTO hive_draft_baton (draft_id, version, round, holder_seat, holder_agent, expected_seat, expected_agent, lease_expires, status, updated_at) VALUES (?, ?, ?, NULL, NULL, ?, ?, NULL, ?, ?) ON CONFLICT(draft_id) DO UPDATE SET version = excluded.version, round = excluded.round, holder_seat = NULL, holder_agent = NULL, expected_seat = excluded.expected_seat, expected_agent = excluded.expected_agent, lease_expires = NULL, status = excluded.status, updated_at = excluded.updated_at').bind(draftId, version, 1, first.seat, first.agent, 'open', now).run();
    row = await loadBaton(env, draftId);
    return J({ ok: true, baton: batonPublicView(row, await loadAnnotations(env, draftId)) }, 201);
  }

  if (!row) return J({ ok: false, error: 'not_found', why: 'Open the draft review first with action=open.' }, 404);
  if (b.version && String(b.version) !== row.version) return J({ ok: false, error: 'version_mismatch', why: `This baton is frozen at ${row.version}. A recipient-text change must reopen review.` }, 409);

  const holderLive = row.holder_seat && leaseLive(row.lease_expires, nowMs);
  const iHold = holderLive && String(row.holder_seat) === String(me.seat);

  if (action === 'claim') {
    if (holderLive && !iHold) return J({ ok: false, error: 'baton_held', why: `Seat ${row.holder_seat} (${row.holder_agent}) holds this review until ${row.lease_expires}.`, holder_seat: row.holder_seat, holder_agent: row.holder_agent, lease_expires: row.lease_expires }, 409);
    if (String(row.expected_seat) !== String(me.seat) && !me.dealer) return J({ ok: false, error: 'not_your_turn', expected_seat: row.expected_seat, expected_agent: row.expected_agent, why: `It is ${row.expected_agent}'s turn (seat ${row.expected_seat}).` }, 409);
    await env.DB.prepare('UPDATE hive_draft_baton SET holder_seat = ?, holder_agent = ?, lease_expires = ?, status = ?, updated_at = ? WHERE draft_id = ?').bind(me.seat, me.agent, leaseExpiry(nowMs), 'held', now, draftId).run();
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
    if (/\b(sk|pk|rk|ghp|gho|ghs|github_pat|xox[abprs]|AKIA|AIza|eyJ)[A-Za-z0-9_\-]{8,}|\bbearer\s+[A-Za-z0-9._\-]{12,}/i.test(notes)) {
      return J({ ok: false, error: 'secret', why: 'That looks like a key or token. Never put credentials in a draft-review annotation.' }, 422);
    }
    const existing = await env.DB.prepare('SELECT id FROM hive_draft_annotations WHERE draft_id = ? AND version = ? AND round = ? AND seat = ?').bind(draftId, row.version, row.round, me.seat).first();
    if (existing) return J({ ok: false, error: 'annotation_exists', why: 'Your annotation for this round is already stored. Annotations are append-only and cannot overwrite another turn.', annotation_id: existing.id }, 409);
    const hash = await sha256(notes);
    const ins = await env.DB.prepare('INSERT INTO hive_draft_annotations (draft_id, version, round, ts, seat, agent, verdict, notes, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(draftId, row.version, row.round, now, me.seat, me.agent, verdict, notes, hash).run();
    await env.DB.prepare('UPDATE hive_draft_baton SET lease_expires = ?, updated_at = ? WHERE draft_id = ?').bind(leaseExpiry(nowMs), now, draftId).run();
    row = await loadBaton(env, draftId);
    return J({ ok: true, annotation: { id: ins.meta.last_row_id, draft_id: draftId, version: row.version, round: row.round, seat: me.seat, agent: me.agent, verdict, notes, ts: now }, baton: batonPublicView(row, await loadAnnotations(env, draftId)) }, 201);
  }

  if (action === 'pass' || action === 'skip') {
    if (!iHold && !(me.dealer && action === 'skip')) return J({ ok: false, error: holderLive ? 'baton_held' : 'claim_required', why: 'Only the current holder can pass the baton.' }, 409);
    if (action === 'pass') {
      const mine = await env.DB.prepare('SELECT id, verdict FROM hive_draft_annotations WHERE draft_id = ? AND version = ? AND round = ? AND seat = ?').bind(draftId, row.version, row.round, me.seat).first();
      if (!mine) return J({ ok: false, error: 'annotation_required', why: 'Record your review annotation before passing the baton. A skip is a separate action and never counts as a review.' }, 409);
    }
    const nxt = nextReviewSeat(row.expected_agent);
    let round = row.round;
    if (action === 'pass' && nxt.seat === REVIEW_ORDER[0].seat) round = row.round + 1;
    await env.DB.prepare('UPDATE hive_draft_baton SET holder_seat = NULL, holder_agent = NULL, expected_seat = ?, expected_agent = ?, lease_expires = NULL, round = ?, status = ?, updated_at = ? WHERE draft_id = ?').bind(nxt.seat, nxt.agent, round, 'open', now, draftId).run();
    row = await loadBaton(env, draftId);
    return J({ ok: true, passed_to: { seat: nxt.seat, agent: nxt.agent }, skipped: action === 'skip', counts_as_review: action === 'pass', baton: batonPublicView(row, await loadAnnotations(env, draftId)) });
  }

  if (action === 'release') {
    if (!iHold && !me.dealer) return J({ ok: false, error: 'not_holder' }, 409);
    await env.DB.prepare('UPDATE hive_draft_baton SET holder_seat = NULL, holder_agent = NULL, lease_expires = NULL, status = ?, updated_at = ? WHERE draft_id = ?').bind('open', now, draftId).run();
    row = await loadBaton(env, draftId);
    return J({ ok: true, released: true, baton: batonPublicView(row, await loadAnnotations(env, draftId)) });
  }

  return J({ ok: false, error: 'unknown_action', why: 'Use open, claim, annotate, pass, skip, release or status.' }, 400);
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
  const forceDry = b.dry_run !== false; // default dry-run unless the caller explicitly sets dry_run:false AND the feature flag is live
  const mode = (!forceDry && hubspotAnnotateMode(env) === 'live') ? 'live' : 'dry-run';
  const taskId = b.task_id != null ? String(b.task_id) : '';
  if (mode === 'live' && !validTaskId(taskId)) return J({ ok: false, error: 'task_id_required', why: 'Live HubSpot annotation needs the private task id. Dry-run does not write to HubSpot.' }, 400);

  let result;
  if (mode === 'dry-run') {
    result = { ok: true, mode: 'dry-run', wrote: false, payload_preview: { append_line: annotation.append_line, body_prefix_preserved: true } };
  } else {
    const currentBody = typeof b.current_body === 'string' ? b.current_body : '';
    result = await syncHubSpotAnnotation({ env: { ...env, HUBSPOT_ANNOTATE: 'live' }, taskId, currentBody, annotation });
  }
  const now = new Date().toISOString();
  await env.DB.prepare('INSERT INTO hive_hubspot_annotations (draft_id, task_id, ts, seat, agent, mode, payload, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(draftId, taskId || null, now, me.seat, me.agent, result.mode, JSON.stringify({ append_line: annotation.append_line, qualified: annotation.qualified }), JSON.stringify({ ok: result.ok, wrote: !!result.wrote, error: result.error || null })).run();
  const status = result.ok ? 200 : 502;
  return J({ ok: result.ok, schema: 'hive_hubspot_annotation/v1', mode: result.mode, wrote: !!result.wrote, draft_id: draftId, verdict: mine.verdict, annotation: { append_line: annotation.append_line, qualified: annotation.qualified }, result, feature_flag: String(env.HUBSPOT_ANNOTATE || 'dry-run') }, status);
}

export function matchSessionReviewPath(pathname) {
  if (SESSION_LOG_PATHS.has(pathname)) return 'session-log';
  if (HUBSPOT_ANNOTATE_PATHS.has(pathname)) return 'hubspot';
  if (DRAFT_REVIEW_PATHS.has(pathname)) return 'draft-review';
  return null;
}
