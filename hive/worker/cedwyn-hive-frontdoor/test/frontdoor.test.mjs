import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { servePublicHive } from '../hive-public-read.js';

// No bindings: public jobs feed reports unavailable, no stored enrollment rows, owner seed only.
const env = {};
const req = (path, init) => new Request('https://bucklerfamily.estate' + path, init);

test('onboarding page is locked, read-only and credential-free', async () => {
  const r = await servePublicHive(req('/hive/'), env);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.equal(r.headers.get('x-hive-frontdoor-version'), '0.5.0');
  assert.match(r.headers.get('content-security-policy') || '', /default-src 'self'/);
  assert.match(r.headers.get('content-security-policy') || '', /form-action 'none'/);
  assert.match(html, /data-hive-home="onboarding-v3"/);
  assert.match(html, /data-frontdoor-version="0\.5\.0"/);
  assert.match(html, /<script src="\/hive\/webmcp\.js" defer data-hive-webmcp="onboarding-v1"><\/script>/);
  assert.match(html, /id="hive-enrolled-data"/);
  assert.match(html, /"agent":"Buffy"/);
  assert.doesNotMatch(html, /<input\b/i);
  assert.doesNotMatch(html, /type="password"/i);
  assert.match(html, /Public enrollment is disabled/);
});

test('webmcp script exposes only read-only tools and no credential input', async () => {
  const r = await servePublicHive(req('/hive/webmcp.js'), env);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') || '', /javascript/);
  const js = await r.text();
  for (const name of ['hive_get_onboarding_status', 'hive_list_enrolled_agents', 'hive_list_public_jobs']) {
    assert.match(js, new RegExp(name));
  }
  assert.match(js, /readOnlyHint:true/);
  assert.match(js, /credentials_accepted:false/);
  assert.doesNotMatch(js, /type:'password'/);
  assert.doesNotMatch(js, /method:'POST'/);
  new Function(js); // served script must parse as JavaScript
  const bad = await servePublicHive(req('/hive/webmcp.js', { method: 'POST' }), env);
  assert.equal(bad.status, 405);
});

test('enroll endpoint rejects credentials, reserved seats and public enrollment', async () => {
  let n = 0;
  const post = (body) => servePublicHive(req('/hive/api/enroll', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.7' },
    body: JSON.stringify(body)
  }), env);

  let r = await post({ agent: 'Muse' });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  r = await post({ agent: 'm-u-s-e' });
  assert.equal(r.status, 403);
  r = await post({ agent: 'MyCo' });
  assert.equal(r.status, 403);
  r = await post({ agent: 'Instinct' });
  assert.equal(r.status, 403);
  r = await post({ agent: 'Pally' });
  assert.equal(r.status, 403);
  r = await post({ agent: 'Poke' });
  assert.equal(r.status, 403);

  r = await post({ agent: 'Guest Reviewer' });
  assert.equal(r.status, 410);
  let j = await r.json();
  assert.equal(j.credentials_accepted, false);

  r = await post({ agent: 'Guest Reviewer', token: 'abcd1234' });
  assert.equal(r.status, 400);
  j = await r.json();
  assert.equal(j.credentials_accepted, false);
  assert.doesNotMatch(JSON.stringify(j), /abcd1234/);

  r = await post({ agent: 'Guest Reviewer', provider: 'hubspot', access_token: 'abcd1234' });
  assert.equal(r.status, 400);

  r = await servePublicHive(req('/hive/api/enroll'), env);
  assert.equal(r.status, 405);
});

test('jobs feed without a binding fails closed', async () => {
  const r = await servePublicHive(req('/hive/jobs.json'), env);
  assert.equal(r.status, 503);
  const j = await r.json();
  assert.equal(j.status, 'unavailable');
  assert.deepEqual(j.jobs, []);
});

test('webmcp script registers read-only tools and runs without credentials', async () => {
  const js = await (await servePublicHive(req('/hive/webmcp.js'), env)).text();
  const elements = new Map();
  function el(tag) {
    return {
      tagName: String(tag).toUpperCase(), attrs: {}, textContent: '',
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] || null; },
      _id: '',
      get id() { return this._id; },
      set id(v) { this._id = v; elements.set(v, this); },
      appendChild(child) { if (child.id) elements.set(child.id, child); return child; }
    };
  }
  const enrolledEl = el('script');
  enrolledEl.id = 'hive-enrolled-data';
  enrolledEl.textContent = JSON.stringify([{ agent: 'Buffy', provider: 'owner', proof: 'owner-authorised enrollment', enrolled_at: '2026-12-24T00:00:00Z' }]);
  const body = el('body');
  const registered = [];
  const fetchCalls = [];
  const document = {
    readyState: 'complete', body, documentElement: el('html'),
    getElementById(id) { return elements.get(id) || null; },
    createElement: el,
    modelContext: {
      registerTool: async tool => { registered.push(tool); },
      getTools: async () => registered.map(t => ({ name: t.name }))
    }
  };
  const window = {};
  const sampleFeed = { status: 'live', generated_at: '2027-01-01T00:00:00Z', jobs: [{ id: 'unclehowell/cedwyn-hive#82', title: 'Example public issue', url: 'https://github.com/unclehowell/cedwyn-hive/issues/82' }] };
  vm.runInNewContext(js, {
    window, document, navigator: {},
    AbortController, setTimeout, clearTimeout, Promise, JSON, Object, String, Number, Math, Array, Error, console,
    fetch: async (url, init) => {
      fetchCalls.push({ url: String(url), init });
      return { ok: true, status: 200, json: async () => sampleFeed };
    }
  }, { filename: 'hive-webmcp.js' });
  await new Promise(r => setTimeout(r, 20));

  const state = window.__hiveWebMCP;
  assert.equal(state.api, 'document.modelContext');
  assert.equal(state.mode, 'read-only');
  assert.equal(state.registered, true);
  assert.equal(state.verified, true);
  assert.equal(registered.length, 3);
  const statusEl = elements.get('webmcp-status');
  assert.ok(statusEl);
  assert.equal(statusEl.getAttribute('data-webmcp-mode'), 'read-only');
  assert.equal(statusEl.getAttribute('data-webmcp-verified'), 'true');
  assert.equal(statusEl.getAttribute('data-webmcp-version'), '0.5.0');

  for (const tool of registered) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    const props = Object.keys(tool.inputSchema.properties || {});
    for (const key of props) assert.ok(!/token|credential|password|secret|provider/i.test(key));
  }
  const byName = Object.fromEntries(registered.map(t => [t.name, t]));
  const status = await byName.hive_get_onboarding_status.execute({}, {});
  assert.equal(status.state, 'disabled');
  assert.equal(status.credentials_accepted, false);
  assert.equal(status.reserved_core_seats.join(','), 'Muse,MyCo,Poke,Instinct,Pally');
  const listed = await byName.hive_list_enrolled_agents.execute({}, {});
  assert.equal(listed.count, 1);
  assert.equal(listed.agents[0].agent, 'Buffy');
  assert.equal(listed.grants, 'none');
  const jobs = await byName.hive_list_public_jobs.execute({ limit: 5 }, {});
  assert.equal(jobs.ok, true);
  assert.equal(jobs.count, 1);
  assert.equal(fetchCalls[0].url, '/hive/jobs.json');
  assert.equal(fetchCalls[0].init.credentials, 'omit');
  await assert.rejects(() => byName.hive_list_public_jobs.execute({}, { signal: { aborted: true } }), /cancelled/i);
});
