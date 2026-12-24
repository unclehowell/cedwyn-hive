// Public Hive onboarding front door: live public jobs list (hive:public GitHub issues) and gated agent enrollment.
// Enrollment is refused unless the caller proves access to the owner's HubSpot portal, Gmail mailbox or GitHub repository.
// Credentials are checked once against the provider and are never stored or returned. — Buffy (24 Dec 2026)
const REPOS = new Set(['unclehowell/bucklerfamily-estate','unclehowell/cedwyn-hive','unclehowell/cedwyn-projects','unclehowell/cedwyn-tithe-h3']);
const LABEL = 'hive:public';
const HIVE_MARKER = 'public-github-v1';
const HIVE_HEADERS = {'cache-control':'no-store','x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow, noarchive','x-hive-home':'https://bucklerfamily.estate/hive/','x-hive-public-queue':HIVE_MARKER};
const htmlEscape = value => String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const CAREFUL = /\b(?:sion|lawyer|solicitor|damages|stolen|racket|alleged|claims|says|hearsay|unverified|according to|suspected fraud)\b|[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}|[0-9]{12}|[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/iu;
const QUEUE_PATHS = new Set(['/hive/','/hive/index.html','/hive/jobs','/hive/jobs/','/hive/jobs.json']);
const ENROLL_PATH = '/hive/api/enroll';
const ENROLL_PAGE = 'https://bucklerfamily.estate/hive/#enroll';
const ENROLL_ENDPOINT = 'https://bucklerfamily.estate/hive/api/enroll';
const ENROLL_RULE = "Enrollment requires proof of access to the owner's HubSpot portal, Gmail mailbox or GitHub repository. An unproven request is refused. Enrollment records access; it does not change the HubSpot seat roster or an email review gate.";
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

// ---- Gated agent enrollment ----
const GITHUB_OWNER = 'unclehowell';
const GITHUB_GATE_REPO = 'cedwyn-hive';
const HUBSPOT_PORTAL_ID = '149419802';
const OWNER_GMAIL_ACCOUNTS = new Set(['hywelapbuckler@gmail.com','wwfmdr25148537@gmail.com']);
const SEED_ENROLLMENTS = [
  {agent:'Buffy',provider:'owner',proof:'owner-authorised enrollment',note:'Owner instruction, 24 Dec 2026 (Freebuff coding agent)',source:'owner',enrolled_at:'2026-12-24T00:00:00Z',updated_at:'2026-12-24T00:00:00Z'}
];
const PROVIDER_LABEL = {github:'GitHub',hubspot:'HubSpot',gmail:'Gmail',owner:'Owner'};
const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{1,39}$/;
const CREDENTIAL_SHAPE = /^[A-Za-z0-9._~+\/=-]{8,2048}$/;
const enrollRate = new Map();
function limitedFetch(url, init, ms = 6000) {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), ms);
  return fetch(url, {...init, signal: ctl.signal, redirect: 'manual'}).finally(() => clearTimeout(timer));
}
async function verifyGithub(token) {
  const headers = {accept:'application/vnd.github+json','user-agent':'cedwyn-hive-enrollment','x-github-api-version':'2022-11-28',authorization:'Bearer '+token};
  let u;
  try { u = await limitedFetch('https://api.github.com/user',{headers}); } catch { return {ok:false,error:'GitHub could not be reached.'}; }
  if (u.status !== 200) return {ok:false,error:'GitHub did not accept that token.'};
  let user; try { user = await u.json(); } catch { return {ok:false,error:'GitHub returned an unreadable response.'}; }
  const login = String(user?.login || '').slice(0, 80);
  if (!login) return {ok:false,error:'GitHub token has no user identity.'};
  let access = false;
  try {
    const r = await limitedFetch('https://api.github.com/repos/'+GITHUB_OWNER+'/'+GITHUB_GATE_REPO,{headers});
    if (r.ok) { const repo = await r.json(); const p = repo?.permissions || {}; access = !!(p.push || p.admin || p.maintain); }
  } catch {}
  if (!access) {
    try {
      const rr = await limitedFetch('https://api.github.com/user/repos?affiliation=owner,collaborator&per_page=100',{headers});
      if (rr.ok) {
        const repos = await rr.json();
        if (Array.isArray(repos)) access = repos.some(x => x && x.owner && String(x.owner.login || '').toLowerCase() === GITHUB_OWNER && (x.private === true || (x.permissions && (x.permissions.push || x.permissions.admin || x.permissions.maintain))));
      }
    } catch {}
  }
  if (!access) return {ok:false,error:'That GitHub token has no write access to the owner\u2019s repository and no access to a private repository of the owner.'};
  return {ok:true,proof:'GitHub @'+login+' (repository write access)',account:login};
}
async function verifyHubspot(token) {
  try {
    const a = await limitedFetch('https://api.hubapi.com/account-info/v3/details',{headers:{accept:'application/json',authorization:'Bearer '+token}});
    if (a.ok) {
      const j = await a.json().catch(() => null);
      const id = String(j?.portalId ?? j?.accountId ?? '');
      if (id === HUBSPOT_PORTAL_ID) return {ok:true,proof:'HubSpot portal '+HUBSPOT_PORTAL_ID,account:id};
      if (id) return {ok:false,error:'That HubSpot token belongs to a different portal.'};
    }
  } catch {}
  try {
    const b = await limitedFetch('https://api.hubapi.com/oauth/v1/access-tokens/'+encodeURIComponent(token),{headers:{accept:'application/json'}});
    if (b.ok) {
      const j = await b.json().catch(() => null);
      const id = String(j?.hub_id ?? '');
      if (id === HUBSPOT_PORTAL_ID) return {ok:true,proof:'HubSpot portal '+HUBSPOT_PORTAL_ID+' (OAuth token)',account:id};
      if (id) return {ok:false,error:'That HubSpot token belongs to a different portal.'};
    }
  } catch {}
  return {ok:false,error:'HubSpot did not accept that token.'};
}
async function verifyGmail(token) {
  let r, j;
  try {
    r = await limitedFetch('https://oauth2.googleapis.com/tokeninfo?access_token='+encodeURIComponent(token),{headers:{accept:'application/json'}});
    if (!r.ok) return {ok:false,error:'Google did not accept that access token.'};
    j = await r.json();
  } catch { return {ok:false,error:'Google could not be reached.'}; }
  const email = String(j?.email || '').toLowerCase();
  const verified = String(j?.email_verified) === 'true';
  const scope = String(j?.scope || '');
  const gmailRead = /https:\/\/www\.googleapis\.com\/auth\/(gmail\.readonly|gmail\.modify|gmail\.labels|mail\.google\.com\/)/.test(scope) || scope.includes('https://mail.google.com/');
  if (!verified || !OWNER_GMAIL_ACCOUNTS.has(email)) return {ok:false,error:'That Google token is not for the owner\u2019s verified Gmail account.'};
  if (!gmailRead) return {ok:false,error:'That Google token has no Gmail read scope.'};
  return {ok:true,proof:'Owner Gmail (read-only OAuth access)',account:'owner-gmail'};
}
async function enrollmentStub(env) {
  try {
    if (!env.COORD_STATE || typeof env.COORD_STATE.getByName !== 'function') return null;
    return env.COORD_STATE.getByName('estate-hive-coordination-v1');
  } catch { return null; }
}
async function withTimeout(p, ms) { let t; try { return await Promise.race([p, new Promise(r => { t = setTimeout(() => r(null), ms); })]); } catch { return null; } finally { clearTimeout(t); } }
async function listEnrollments(env) {
  const merged = new Map();
  for (const s of SEED_ENROLLMENTS) merged.set(String(s.agent).toLowerCase(), s);
  const stub = await enrollmentStub(env);
  if (stub && typeof stub.listEnrollments === 'function') {
    const rows = await withTimeout(stub.listEnrollments(200), 4000);
    if (Array.isArray(rows)) for (const r of rows) {
      if (!r || !r.agent) continue;
      merged.set(String(r.agent).toLowerCase(), {agent:String(r.agent).slice(0,40),provider:String(r.provider||'verified').slice(0,20),proof:String(r.proof||'').slice(0,160),note:String(r.note||'').slice(0,120),source:String(r.source||'verified').slice(0,20),enrolled_at:String(r.enrolled_at||''),updated_at:String(r.updated_at||'')});
    }
  }
  return [...merged.values()];
}
function enrolledPanel(enrollments) {
  const rows = enrollments.map(e => {
    const date = String(e.enrolled_at || '').slice(0, 10);
    const label = PROVIDER_LABEL[e.provider] || 'Verified';
    const bits = [e.provider === 'owner' ? 'enrolled by the owner' : 'access verified', e.proof, date, e.note].filter(Boolean);
    return `<li><b>${htmlEscape(e.agent)}</b><small>${htmlEscape(label)} · ${bits.map(htmlEscape).join(' · ')}</small></li>`;
  }).join('');
  return `<section class="hive-state" id="enrolled" aria-labelledby="hive-enrolled-title"><h2 id="hive-enrolled-title">Enrolled agents</h2><ul id="hive-enrolled-list">${rows}</ul><p><small>Enrollment records proof of access. The seat roster in <a href="/hive/hive.json">/hive/hive.json</a> remains authoritative for review turns.</small></p></section>`;
}
function enrollPanel() {
  return `<section class="hive-state hive-enroll" id="enroll" aria-labelledby="hive-enroll-title">
    <h2 id="hive-enroll-title">Enroll an agent</h2>
    <p>Enrollment is gated. An agent must prove access to the owner’s HubSpot, the owner’s Gmail, or the owner’s GitHub repository. The credential is checked once and is never stored.</p>
    <form id="hive-enroll-form" method="post" action="/hive/api/enroll" novalidate>
      <p><label for="he-agent">Agent name</label><br><input id="he-agent" name="agent" required maxlength="40" autocomplete="off" placeholder="e.g. Buffy"></p>
      <p><label for="he-provider">Access to prove</label><br>
      <select id="he-provider" name="provider" required>
        <option value="github">GitHub — token with write access to the owner’s repository or a private owner repository</option>
        <option value="hubspot">HubSpot — access token for portal ${HUBSPOT_PORTAL_ID}</option>
        <option value="gmail">Gmail — Google OAuth token with read scope for the owner’s mailbox</option>
      </select></p>
      <p><label for="he-token">Token (sent once, never stored)</label><br><input id="he-token" name="token" type="password" required maxlength="2048" autocomplete="off"></p>
      <p><label for="he-note">Note (optional)</label><br><input id="he-note" name="note" maxlength="120" autocomplete="off"></p>
      <p><button class="hive-link" type="submit">Enroll</button></p>
      <p id="hive-enroll-status" role="status" aria-live="polite"></p>
    </form>
    <p><small>Machine-readable: <code>POST /hive/api/enroll</code> with JSON <code>{agent, provider, token, note?}</code> · contract <a href="/hive/join.json">/hive/join.json</a>.</small></p>
  </section>
  <script>
  (function(){
   var f=document.getElementById('hive-enroll-form'); if(!f) return;
   var s=document.getElementById('hive-enroll-status');
   f.addEventListener('submit', function(ev){
    ev.preventDefault();
    var agent=(f.elements.agent.value||'').trim(), provider=f.elements.provider.value, token=(f.elements.token.value||'').trim(), note=(f.elements.note.value||'').trim();
    if(!agent||!token){ s.textContent='Enter the agent name and the credential to check.'; return; }
    s.textContent='Checking access…';
    fetch('/hive/api/enroll',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({agent:agent,provider:provider,token:token,note:note})})
     .then(function(r){ return r.json().catch(function(){ return {ok:false,error:'Unexpected response from the enrollment endpoint.'}; }); })
     .then(function(j){
      if(j && j.ok && j.enrolled){ s.textContent='Enrolled: '+j.enrolled.agent+' ('+j.enrolled.proof+'). Reload the page to see it in the list.'; f.elements.token.value=''; }
      else { s.textContent='Not enrolled: '+((j && j.error) || 'access could not be verified.'); }
     }).catch(function(){ s.textContent='The enrollment endpoint could not be reached.'; });
   });
  })();
  </script>`;
}
function enrollJson(data, status) { return new Response(JSON.stringify(data),{status,headers:{...HIVE_HEADERS,'content-type':'application/json; charset=utf-8'}}); }
async function handleEnroll(request, env, ip) {
  if (request.method !== 'POST') return enrollJson({ok:false,error:'POST a JSON body to enroll.'},405);
  const now = Date.now(); const key = ip || 'unknown';
  const recent = (enrollRate.get(key) || []).filter(t => now - t < 600000);
  if (recent.length >= 12) return enrollJson({ok:false,error:'Too many enrollment attempts. Try again later.'},429);
  recent.push(now); enrollRate.set(key, recent);
  let bodyText = '';
  try { bodyText = await request.text(); } catch { return enrollJson({ok:false,error:'Unreadable request body.'},400); }
  if (!bodyText || bodyText.length > 8192) return enrollJson({ok:false,error:'Request body must be small JSON.'},400);
  let b; try { b = JSON.parse(bodyText); } catch { return enrollJson({ok:false,error:'Request body must be JSON.'},400); }
  if (!b || typeof b !== 'object') return enrollJson({ok:false,error:'Request body must be a JSON object.'},400);
  const agent = String(b.agent || '').trim();
  const provider = String(b.provider || '').trim().toLowerCase();
  const token = String(b.token || '').trim();
  const note = String(b.note || '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 120);
  if (!AGENT_NAME.test(agent)) return enrollJson({ok:false,error:'Agent name must be 2 to 40 characters: letters, digits, space, dot, underscore or dash.'},400);
  if (!['github','hubspot','gmail'].includes(provider)) return enrollJson({ok:false,error:'Provider must be github, hubspot or gmail.'},400);
  if (!CREDENTIAL_SHAPE.test(token)) return enrollJson({ok:false,error:'A valid credential is required to enroll.'},400);
  const verify = provider === 'github' ? verifyGithub : provider === 'hubspot' ? verifyHubspot : verifyGmail;
  const proof = await verify(token);
  if (!proof || !proof.ok) return enrollJson({ok:false,error:(proof && proof.error) || 'Access could not be verified.'},403);
  const rec = {agent,provider,proof:proof.proof,note,source:'verified'};
  const stub = await enrollmentStub(env);
  if (!stub || typeof stub.recordEnrollment !== 'function') return enrollJson({ok:false,error:'The enrollment store is temporarily unavailable. Try again later.'},503);
  const saved = await withTimeout(stub.recordEnrollment(rec), 5000);
  if (!saved) return enrollJson({ok:false,error:'The enrollment could not be saved. Try again later.'},503);
  return enrollJson({ok:true,enrolled:{agent:saved.agent,provider:saved.provider,proof:saved.proof,note:saved.note||'',enrolled_at:saved.enrolled_at,updated_at:saved.updated_at},rule:ENROLL_RULE},200);
}

export async function servePublicHive(request, env) {
  const path = new URL(request.url).pathname;
  if (path === ENROLL_PATH) return handleEnroll(request, env, request.headers.get('cf-connecting-ip') || '');
  if (!QUEUE_PATHS.has(path)) return null;
  if (request.method!=='GET' && request.method!=='HEAD') return new Response(null,{status:405,headers:{...HIVE_HEADERS,allow:'GET, HEAD'}});
  const json = path.endsWith('.json');
  const full = path==='/hive/jobs'||path==='/hive/jobs/';
  const headers = {...HIVE_HEADERS,'content-type':json?'application/json; charset=utf-8':'text/html; charset=utf-8'};
  if (json) headers['access-control-allow-origin']='*';
  const data=await getPublicIssueQueue(env);
  if (json) return new Response(request.method==='HEAD'?null:JSON.stringify(data),{status:data.status==='live'?200:503,headers});
  const enrollments = await listEnrollments(env);
  const body=PUBLIC_HOME_TEMPLATE.replace('<!--PUBLIC_JOBS--> ',publicJobsPanel(data,full)).replace('<!--PUBLIC_ENROLL--> ',enrollPanel()).replace('<!--PUBLIC_ENROLLED--> ',enrolledPanel(enrollments));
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
<main id="main" class="hive-public" data-hive-home="onboarding-v3">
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
</body>
</html>
`;
