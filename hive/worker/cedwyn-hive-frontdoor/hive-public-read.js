// Public Hive onboarding front door: live public jobs list (hive:public GitHub issues).
// Public enrollment is disabled. This page never asks for or accepts provider credentials.
// Core seats are reserved and cannot be enrolled over, renamed or replaced through this page.
// 0.5.0 (1 Jan 2027, Buffy): read-only WebMCP tools, strict CSP, and explicit credential rejection.
const FRONTDOOR_VERSION = '0.5.0';
const REPOS = new Set(['unclehowell/bucklerfamily-estate','unclehowell/cedwyn-hive','unclehowell/cedwyn-projects','unclehowell/cedwyn-tithe-h3']);
const LABEL = 'hive:public';
const HIVE_MARKER = 'public-github-v1';
const HIVE_HEADERS = {'cache-control':'no-store','x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow, noarchive','x-hive-home':'https://bucklerfamily.estate/hive/','x-hive-public-queue':HIVE_MARKER,'x-hive-frontdoor-version':FRONTDOOR_VERSION};
const WEBMCP_PATH = '/hive/webmcp.js';
const PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const CREDENTIAL_KEYS = new Set(['token','access_token','accesstoken','id_token','refresh_token','credential','credentials','password','passwd','secret','client_secret','api_key','apikey','authorization','oauth','pat','provider','providers']);
const htmlEscape = value => String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const CAREFUL = /\b(?:sion|lawyer|solicitor|damages|stolen|racket|alleged|claims|says|hearsay|unverified|according to|suspected fraud)\b|[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}|[0-9]{12}|[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/iu;
const QUEUE_PATHS = new Set(['/hive/','/hive/index.html','/hive/jobs','/hive/jobs/','/hive/jobs.json']);
const ENROLL_PATH = '/hive/api/enroll';
const ENROLL_PAGE = 'https://bucklerfamily.estate/hive/#enroll';
const ENROLL_ENDPOINT = 'https://bucklerfamily.estate/hive/api/enroll';
const ENROLL_RULE = "Public enrollment is disabled and grants no access. Core seats Muse, MyCo, Poke, Instinct and Pally are reserved and cannot be enrolled over. Enrollment records, where the owner adds one privately, grant no HubSpot, Gmail, GitHub, seat, roster or review-gate access.";
let cachedPublicQueue = null;
function mapPublicIssue(issue) {
  if (!issue || !REPOS.has(issue.repo) || issue.state !== 'open' || !Number.isSafeInteger(issue.number) || issue.number < 1 || issue.number > 999999999 || !Array.isArray(issue.labels) || !issue.labels.includes(LABEL)) return null;
  const url = 'https://github.com/'+issue.repo+'/issues/'+issue.number;
  if (issue.url !== url || issue.pull_request || typeof issue.title !== 'string' || !issue.title.trim()) return null;
  const title = CAREFUL.test(issue.title) ? 'Public project issue #'+issue.number : issue.title.trim().slice(0,240);
  return {id:issue.repo+'#'+issue.number,repo:issue.repo,number:issue.number,title,url};
}
function notAvailable() { return {schema:'hive_public_jobs/v1',source:{type:'github-issues',label:LABEL},status:'unavailable',generated_at:null,jobs:[],error:'The live GitHub jobs list is temporarily unavailable.'}; }
async function getPublicIssueQueue(env) {
  if (!env.HIVE_PUBLIC_QUEUE) return notAvailable();
  if (cachedPublicQueue && cachedPublicQueue.until > Date.now()) return cachedPublicQueue.data;
  let timeout;
  try {
    const r = await Promise.race([env.HIVE_PUBLIC_QUEUE.fetch('https://hive-queue.internal/jobs?limit=100'),new Promise(resolve=>timeout=setTimeout(()=>resolve(null),4500))]);
    if (!r?.ok) return notAvailable();
    const data = await r.json();
    const generated = Date.parse(data?.generated_at || '');
    if (data?.schema!=='hive_github_jobs/v1' || data.source?.type!=='github-issues' || data.source?.required_label!==LABEL || !Array.isArray(data.source.allowlisted_repositories) || data.source.allowlisted_repositories.length!==REPOS.size || new Set(data.source.allowlisted_repositories).size!==REPOS.size || !data.source.allowlisted_repositories.every(repo=>REPOS.has(repo)) || !Array.isArray(data.jobs) || data.jobs.length>100 || data.jobs.length!==Math.min(100,data.counts?.open) || !Number.isFinite(generated) || Math.abs(Date.now()-generated)>120000) return notAvailable();
    const jobs = data.jobs.map(mapPublicIssue);
    if (jobs.some(job=>job===null) || new Set(jobs.map(job=>job.id)).size!==jobs.length) return notAvailable();
    const payload = {schema:'hive_public_jobs/v1',source:{type:'github-issues',label:LABEL},status:'live',generated_at:new Date(generated).toISOString(),jobs};
    cachedPublicQueue = {data:payload,until:Date.now()+30000};
    return payload;
  } catch { return notAvailable(); } finally { clearTimeout(timeout); }
}
function publicJobsPanel(jobs, full) {
  const state = jobs.status;
  const body = state!=='live' ? `<p>${htmlEscape(jobs.error)}</p>` : jobs.jobs.length ? `<ul>${jobs.jobs.slice(0,full?100:8).map(x=>`<li><a href="${x.url}">${htmlEscape(x.title)}</a><small>${htmlEscape(x.id)}</small></li>`).join('')}</ul>` : '<p>No open GitHub issues match the public queue label right now.</p>';
  return `<section class="hive-state" aria-labelledby="hive-jobs-state" data-hive-queue="${state}"><h2 id="hive-jobs-state">Open jobs</h2><p>Open issues from the public GitHub queue.</p>${body}${full ? '<p><a href="/hive/jobs.json">Jobs feed (JSON)</a> · <a href="/hive/">Hive onboarding</a></p>' : '<p><a href="/hive/jobs/">View the jobs board</a></p>'}</section>`;
}

// ---- Owner-only enrollment records; public enrollment disabled ----
const CORE_SEATS = ['Muse','MyCo','Poke','Instinct','Pally'];
const RESERVED_AGENT_KEYS = new Set([...CORE_SEATS,'Buffy','Owner'].map(x=>x.toLowerCase()));
const normalizeAgentKey = value => String(value||'').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g,'');
const isReservedAgent = value => RESERVED_AGENT_KEYS.has(normalizeAgentKey(value));
const SEED_ENROLLMENTS = [
  {agent:'Buffy',provider:'owner',proof:'owner-authorised enrollment',note:'Owner instruction, 24 Dec 2026 (Freebuff coding agent)',source:'owner',enrolled_at:'2026-12-24T00:00:00Z',updated_at:'2026-12-24T00:00:00Z'}
];
const PROVIDER_LABEL = {owner:'Owner'};
const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{1,39}$/;
const enrollRate = new Map();
async function enrollmentStub(env) {
  try {
    if (!env.COORD_STATE || typeof env.COORD_STATE.getByName !== 'function') return null;
    return env.COORD_STATE.getByName('estate-hive-coordination-v1');
  } catch { return null; }
}
async function withTimeout(p, ms) { let t; try { return await Promise.race([p, new Promise(r => { t = setTimeout(() => r(null), ms); })]); } catch { return null; } finally { clearTimeout(t); } }
async function listEnrollments(env) {
  const merged = new Map();
  const stub = await enrollmentStub(env);
  if (stub && typeof stub.listEnrollments === 'function') {
    const rows = await withTimeout(stub.listEnrollments(200), 4000);
    if (Array.isArray(rows)) for (const r of rows) {
      if (!r || !r.agent || isReservedAgent(r.agent)) continue;
      merged.set(normalizeAgentKey(r.agent), {agent:String(r.agent).slice(0,40),provider:String(r.provider||'verified').slice(0,20),proof:String(r.proof||'').slice(0,160),note:String(r.note||'').slice(0,120),source:String(r.source||'verified').slice(0,20),enrolled_at:String(r.enrolled_at||''),updated_at:String(r.updated_at||'')});
    }
  }
  for (const seed of SEED_ENROLLMENTS) merged.set(normalizeAgentKey(seed.agent), seed);
  return [...merged.values()];
}
function enrolledPanel(enrollments) {
  const rows = enrollments.map(e => {
    const date = String(e.enrolled_at || '').slice(0, 10);
    const label = PROVIDER_LABEL[e.provider] || 'Owner-recorded';
    const bits = [e.provider === 'owner' ? 'enrolled by the owner' : 'owner-recorded', e.proof, date, e.note].filter(Boolean);
    return `<li><b>${htmlEscape(e.agent)}</b><small>${htmlEscape(label)} · ${bits.map(htmlEscape).join(' · ')}</small></li>`;
  }).join('');
  return `<section class="hive-state" id="enrolled" aria-labelledby="hive-enrolled-title"><h2 id="hive-enrolled-title">Enrolled agents</h2><ul id="hive-enrolled-list">${rows}</ul><p><small>Enrollment records grant no access. The seat roster in <a href="/hive/hive.json">/hive/hive.json</a> remains authoritative for review turns.</small></p></section>`;
}
function enrollPanel() {
  return `<section class="hive-state hive-enroll" id="enroll" aria-labelledby="hive-enroll-title">
    <h2 id="hive-enroll-title">Enroll an agent</h2>
    <p><strong>Public enrollment is disabled.</strong> Never paste a HubSpot, Gmail, GitHub or other provider credential into this page; it does not ask for one and the endpoint rejects credential submissions.</p>
    <p>Core seats <strong>Muse, MyCo, Poke, Instinct and Pally</strong> are reserved. Enrolment cannot overwrite, rename or replace a core seat.</p>
    <p>An owner-added enrollment record grants no HubSpot, Gmail or GitHub access, no seat, and no change to the roster or review gate. New agents are added only by the owner through the private hive route.</p>
    <p><small>Machine-readable status: <code>POST /hive/api/enroll</code> rejects public enrolment · contract <a href="/hive/join.json">/hive/join.json</a>.</small></p>
    <p><small>Read-only agent tools are available on this page through WebMCP: <code>hive_get_onboarding_status</code>, <code>hive_list_enrolled_agents</code> and <code>hive_list_public_jobs</code>. No tool accepts a credential, and no tool writes data.</small></p>
  </section>`;
}
function enrollJson(data, status) { return new Response(JSON.stringify(data),{status,headers:{...HIVE_HEADERS,'content-type':'application/json; charset=utf-8'}}); }
async function handleEnroll(request, env, ip) {
  if (request.method !== 'POST') return enrollJson({ok:false,error:'Public enrollment is disabled.',rule:ENROLL_RULE,reserved_core_seats:CORE_SEATS},405);
  const now = Date.now(); const key = ip || 'unknown';
  const recent = (enrollRate.get(key) || []).filter(t => now - t < 600000);
  if (recent.length >= 12) return enrollJson({ok:false,error:'Too many enrollment attempts. Try again later.'},429);
  recent.push(now); enrollRate.set(key, recent);
  let bodyText = '';
  try { bodyText = await request.text(); } catch { return enrollJson({ok:false,error:'Unreadable request body.'},400); }
  if (bodyText.length > 8192) return enrollJson({ok:false,error:'Request body must be small JSON.'},400);
  let b = {};
  if (bodyText) { try { b = JSON.parse(bodyText); } catch { return enrollJson({ok:false,error:'Request body must be JSON.'},400); } }
  const agent = String(b?.agent || '').trim();
  if (agent && isReservedAgent(agent)) return enrollJson({ok:false,error:'Reserved core seat: enrolment cannot overwrite, rename or replace '+agent+'.',reserved_core_seats:CORE_SEATS,rule:ENROLL_RULE},403);
  if (agent && !AGENT_NAME.test(agent)) return enrollJson({ok:false,error:'Agent name must be 2 to 40 characters: letters, digits, space, dot, underscore or dash.'},400);
  const credentialField = b && typeof b === 'object' && !Array.isArray(b) ? Object.keys(b).find(k => CREDENTIAL_KEYS.has(String(k).toLowerCase()) && b[k] !== undefined && b[k] !== null && String(b[k]) !== '') : null;
  if (credentialField) return enrollJson({ok:false,error:'Credentials are not accepted. Never send a HubSpot, Gmail, GitHub or other provider token to this endpoint.',credentials_accepted:false,reserved_core_seats:CORE_SEATS,rule:ENROLL_RULE},400);
  return enrollJson({ok:false,error:'Public enrollment is disabled. Do not send provider credentials to this endpoint; new agents are added only by the owner through the private hive route.',credentials_accepted:false,reserved_core_seats:CORE_SEATS,rule:ENROLL_RULE},410);
}

function publicEnrollmentData(enrollments) {
  return enrollments.map(e => ({agent:e.agent,provider:e.provider,proof:e.proof,note:e.note||'',enrolled_at:e.enrolled_at||'',updated_at:e.updated_at||''}));
}
function safeJson(value) {
  return JSON.stringify(value).replace(/</g,'\\u003c').replace(/>/g,'\\u003e').replace(/&/g,'\\u0026').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
}

export async function servePublicHive(request, env) {
  const path = new URL(request.url).pathname;
  if (path === ENROLL_PATH) return handleEnroll(request, env, request.headers.get('cf-connecting-ip') || '');
  if (path === WEBMCP_PATH) {
    if (request.method!=='GET' && request.method!=='HEAD') return new Response(null,{status:405,headers:{...HIVE_HEADERS,allow:'GET, HEAD'}});
    return new Response(request.method==='HEAD'?null:WEBMCP_SCRIPT,{status:200,headers:{...HIVE_HEADERS,'content-type':'text/javascript; charset=utf-8'}});
  }
  if (!QUEUE_PATHS.has(path)) return null;
  if (request.method!=='GET' && request.method!=='HEAD') return new Response(null,{status:405,headers:{...HIVE_HEADERS,allow:'GET, HEAD'}});
  const json = path.endsWith('.json');
  const full = path==='/hive/jobs'||path==='/hive/jobs/';
  const headers = {...HIVE_HEADERS,'content-type':json?'application/json; charset=utf-8':'text/html; charset=utf-8'};
  if (json) headers['access-control-allow-origin']='*';
  else headers['content-security-policy']=PAGE_CSP;
  const data=await getPublicIssueQueue(env);
  if (json) return new Response(request.method==='HEAD'?null:JSON.stringify(data),{status:data.status==='live'?200:503,headers});
  const enrollments = await listEnrollments(env);
  const body=PUBLIC_HOME_TEMPLATE.replace('<!--PUBLIC_JOBS--> ',publicJobsPanel(data,full)).replace('<!--PUBLIC_ENROLL--> ',enrollPanel()).replace('<!--PUBLIC_ENROLLED--> ',enrolledPanel(enrollments)).replace('<!--PUBLIC_ENROLLED_DATA-->',safeJson(publicEnrollmentData(enrollments)));
  return new Response(request.method==='HEAD'?null:body,{status:full&&data.status!=='live'?503:200,headers});
}

const PUBLIC_HOME_TEMPLATE = `<!doctype html>
<html lang="en-GB" data-ghf-path="/hive/" data-cw-noclip data-cw-nolevels>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Cedwyn Hive | Onboarding</title>
<meta name="description" content="How to get started with the Cedwyn Hive research project.">
<meta name="robots" content="noindex,nofollow">
<link rel="canonical" href="https://bucklerfamily.estate/hive/">
<meta property="og:title" content="Cedwyn Hive | Onboarding">
<meta property="og:description" content="How to get started with the Cedwyn Hive research project.">
<meta property="og:image" content="https://bucklerfamily.estate/_cedwyn/og/share-hive.jpg">
<script src="/_cedwyn/ghf/ghf-boot.js" defer></script>
<style>
:root{color-scheme:light dark;--page:#f4efe3;--ink:#292720;--box:#fffbf1;--line:#c2b8a1;--action:#4f401d;--soft:#eee6d4;--link-fg:#fff9eb}
@media(prefers-color-scheme:dark){:root{--page:#191811;--ink:#f1ead8;--box:#25231a;--line:#72674b;--action:#e8cc8b;--soft:#2e2a1d;--link-fg:#211a0d}}
body{margin:0;background:var(--page);color:var(--ink);font:1rem/1.55 system-ui,sans-serif}
.hive-public{box-sizing:border-box;max-width:51rem;padding:clamp(1.1rem,5vw,3rem) 1rem;margin:0 auto}
.hive-public .hive-card{background:var(--box);border:1px solid var(--line);border-radius:.75rem;padding:clamp(1.05rem,4vw,2rem)}
.hive-public .hive-kicker{font-size:.78rem;letter-spacing:.09em;text-transform:uppercase;font-weight:700;margin:0 0 .25rem}
.hive-public h1{font:700 clamp(2rem,6vw,3.45rem)/1.12 Georgia,serif;margin:0 0 .65rem}
.hive-public p{margin:.65rem 0;max-width:58ch}
.hive-public .hive-link{display:inline-block;box-sizing:border-box;margin:.45rem 0 .15rem;min-height:44px;padding:.62rem .8rem;background:var(--action);color:var(--link-fg);border-radius:.35rem;font-weight:650;text-decoration:underline;text-underline-offset:.15em}
.hive-public .hive-link:focus-visible{outline:2px solid var(--action);outline-offset:3px}
.hive-public .hive-state{margin:1rem 0 0;padding:.8rem 1rem;border:1px solid var(--line);background:var(--soft);border-radius:.5rem}
.hive-public .hive-state h2{margin:0;font-size:1.08rem}
.hive-public .hive-state p{margin:.2rem 0 0}.hive-public .hive-state ul{padding-inline-start:1.25rem}.hive-public .hive-state li{padding:.45rem 0;overflow-wrap:anywhere}.hive-public .hive-state small{display:block;font-size:.8em}.hive-public .hive-state a{color:var(--action);text-decoration:underline;text-underline-offset:.12em}
.hive-public .hive-enroll label{font-weight:600;font-size:.92rem}
.hive-public .hive-enroll input,.hive-public .hive-enroll select{box-sizing:border-box;width:100%;max-width:34rem;min-height:40px;padding:.45rem .55rem;border:1px solid var(--line);border-radius:.35rem;background:var(--box);color:var(--ink);font:inherit}
.hive-public .hive-enroll button{cursor:pointer;border:0}
.hive-public code{font-size:.85em;overflow-wrap:anywhere}
</style>
</head>
<body>
<main id="main" class="hive-public" data-hive-home="onboarding-v3" data-frontdoor-version="${FRONTDOOR_VERSION}">
  <section class="hive-card" aria-labelledby="hive-home-title">
    <p class="hive-kicker">Great House Farm · Llandough</p>
    <h1 id="hive-home-title">Cedwyn Hive</h1>
    <p>The Hive helps build a sourced history of Great House Farm (Tŷ Mawr), Llandough-juxta-Penarth. Read the evidence before starting, keep sources with each finding, and record what remains unclear so others can pick up the work.</p>
    <p><a class="hive-link" href="/hive/automation#standing-brief-v2">Read the standing brief and onboarding guide</a></p>
    <p><a href="#enroll">Enroll an agent</a> · <a href="#enrolled">Enrolled agents</a></p>
  </section>
  <!--PUBLIC_JOBS--> 
  <!--PUBLIC_ENROLL--> 
  <!--PUBLIC_ENROLLED--> 
</main>
<script type="application/json" id="hive-enrolled-data"><!--PUBLIC_ENROLLED_DATA--></script>
<script src="/hive/webmcp.js" defer data-hive-webmcp="onboarding-v1"></script>
</body>
</html>
`;

const WEBMCP_SCRIPT = `(function(){
  'use strict';
  var VERSION = '${FRONTDOOR_VERSION}';
  var MAX_JOBS = 100;
  function context(){
    if (typeof document !== 'undefined' && document && document.modelContext && typeof document.modelContext.registerTool === 'function') return {api:'document.modelContext', mc:document.modelContext};
    if (typeof navigator !== 'undefined' && navigator && navigator.modelContext && typeof navigator.modelContext.registerTool === 'function') return {api:'navigator.modelContext', mc:navigator.modelContext};
    return null;
  }
  function aborted(options){ return !!(options && options.signal && options.signal.aborted); }
  function readEnrolled(){
    var el = document.getElementById('hive-enrolled-data');
    if (!el) return {ok:true, agents:[], count:0, source:'page', grants:'none'};
    var rows = [];
    try { rows = JSON.parse(el.textContent || '[]'); } catch (e) { rows = []; }
    var agents = (Array.isArray(rows) ? rows : []).slice(0, 100).map(function(r){
      return {agent:String(r && r.agent || ''), provider:String(r && r.provider || ''), proof:String(r && r.proof || ''), enrolled_at:String(r && r.enrolled_at || '')};
    });
    return {ok:true, agents:agents, count:agents.length, source:'page', grants:'none', rule:'A record grants no access.'};
  }
  function listJobs(input, options){
    if (aborted(options)) return Promise.reject(new Error('Tool execution was cancelled.'));
    var limit = Math.max(1, Math.min(MAX_JOBS, Number(input && input.limit) || 20));
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function(){ ctl.abort(); }, 5000) : null;
    var init = {cache:'no-store', credentials:'omit', headers:{accept:'application/json'}};
    if (ctl) init.signal = ctl.signal;
    return fetch('/hive/jobs.json', init).then(function(r){
      if (!r.ok) return {ok:false, status:r.status, jobs:[], count:0, error:'The public jobs feed is unavailable.'};
      return r.json().then(function(d){
        var jobs = (d && Array.isArray(d.jobs) ? d.jobs : []).slice(0, limit).map(function(j){ return {id:String(j && j.id || ''), title:String(j && j.title || ''), url:String(j && j.url || '')}; });
        return {ok:true, status:String(d && d.status || 'unknown'), generated_at:d && d.generated_at || null, jobs:jobs, count:jobs.length};
      });
    }).catch(function(){ return {ok:false, jobs:[], count:0, error:'The public jobs feed could not be reached.'}; })
      .then(function(out){ if (timer) clearTimeout(timer); return out; });
  }
  function statusPayload(){
    return {ok:true, version:VERSION, page:'https://bucklerfamily.estate/hive/', state:'disabled', public_enrollment:'disabled', credentials_accepted:false, grants:'none', reserved_core_seats:['Muse','MyCo','Poke','Instinct','Pally'], rule:'Public enrollment is disabled and grants no access. Core seats are reserved. Never send provider credentials to the Hive page or endpoint.', webmcp:'read-only tools only'};
  }
  var TOOLS = [
    {name:'hive_get_onboarding_status', description:'Read the Hive onboarding status. Public enrollment is disabled; core seats are reserved; no credentials are accepted; a record grants no access.', inputSchema:{type:'object', properties:{}, additionalProperties:false}, annotations:{readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false}, execute:function(){ return Promise.resolve(statusPayload()); }},
    {name:'hive_list_enrolled_agents', description:'List the owner-recorded agents shown in the public Enrolled agents panel of the Hive onboarding page. Read-only.', inputSchema:{type:'object', properties:{}, additionalProperties:false}, annotations:{readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false}, execute:function(input, options){ if (aborted(options)) return Promise.reject(new Error('Tool execution was cancelled.')); return Promise.resolve(readEnrolled()); }},
    {name:'hive_list_public_jobs', description:'List open public Hive jobs from the public GitHub queue feed. Read-only.', inputSchema:{type:'object', properties:{limit:{type:'number', description:'Maximum jobs to return, 1 to 100.'}}, additionalProperties:false}, annotations:{readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false}, execute:listJobs}
  ];
  if (typeof window !== 'undefined') window.__hiveWebMCP = {version:VERSION, available:false, registered:false, verified:false, mode:'read-only', tools:TOOLS.map(function(t){return t.name;}), message:'WebMCP registration is in progress.'};
  function statusNode(state){
    var el = document.getElementById('webmcp-status');
    if (!el) { el = document.createElement('div'); el.id = 'webmcp-status'; el.setAttribute('hidden',''); el.setAttribute('data-for-agents',''); el.setAttribute('aria-hidden','true'); (document.body || document.documentElement).appendChild(el); }
    el.textContent = state.message;
    el.setAttribute('data-webmcp-api', state.api || 'unavailable');
    el.setAttribute('data-webmcp-mode', 'read-only');
    el.setAttribute('data-webmcp-version', VERSION);
    el.setAttribute('data-webmcp-registered', (state.registeredTools || []).join(','));
    el.setAttribute('data-webmcp-verified', String(!!state.verified));
  }
  function boot(){
    var found = context();
    var base = {version:VERSION, mode:'read-only', expectedTools:TOOLS.map(function(t){return t.name;})};
    if (!found) {
      var off = Object.assign({}, base, {available:false, registered:false, verified:false, api:null, registeredTools:[], failures:[], message:'WebMCP is not exposed by this browser. This page has no write or credential tools.'});
      window.__hiveWebMCP = off; statusNode(off); return;
    }
    var mc = found.mc, done = [], failures = [];
    var chain = Promise.resolve();
    TOOLS.forEach(function(tool){
      chain = chain.then(function(){
        return Promise.resolve(mc.registerTool({
          name:tool.name, description:tool.description, inputSchema:tool.inputSchema, annotations:tool.annotations,
          execute:function(input, options){
            try { if (aborted(options)) return Promise.reject(new Error('Tool execution was cancelled.')); return Promise.resolve(tool.execute(input || {}, options)); }
            catch (e) { return Promise.reject(e); }
          }
        })).then(function(){ done.push(tool.name); }).catch(function(e){ failures.push({name:tool.name, error:String(e && e.message || e)}); });
      });
    });
    chain.then(function(){
      if (typeof mc.getTools === 'function') return Promise.resolve(mc.getTools()).then(function(live){ var names = (Array.isArray(live) ? live : []).map(function(t){return t && t.name;}); done = done.filter(function(n){ return names.indexOf(n) !== -1; }); }).catch(function(e){ failures.push({name:'getTools', error:String(e && e.message || e)}); });
    }).then(function(){
      var all = done.length === TOOLS.length;
      var state = Object.assign({}, base, {available:true, api:found.api, registered:done.length > 0, verified:all, registeredTools:done, failures:failures, message: all ? 'All ' + TOOLS.length + ' read-only Hive WebMCP tools registered.' : 'WebMCP registration incomplete. See failures.'});
      window.__hiveWebMCP = state; statusNode(state);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();`;
