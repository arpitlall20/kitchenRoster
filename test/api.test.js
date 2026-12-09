// End-to-end checks of the API against a throwaway database.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roster-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.SESSION_SECRET = 'test-secret';
const app = require('../server');

let base, server, cookie = '';
const call = async (method, url, body, withCookie = true) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(withCookie && cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc && withCookie) cookie = sc.split(';')[0];
  return { status: r.status, body: await r.json().catch(() => null) };
};

test.before(() => new Promise((ok) => { server = app.listen(0, () => { base = 'http://127.0.0.1:' + server.address().port; ok(); }); }));
test.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('roster flow', async () => {
  let r = await call('GET', '/api/me');
  assert.equal(r.body.setup, true);
  assert.equal((await call('GET', '/api/state')).status, 401);

  r = await call('POST', '/api/setup', { name: 'Arpit', email: 'arpit@example.com', password: 'longpassword' });
  assert.equal(r.status, 200);
  assert.equal((await call('POST', '/api/setup', { email: 'x@example.com', password: 'longpassword' })).status, 403);

  r = await call('POST', '/api/users', { name: 'Chef', email: 'chef@example.com', password: 'chefpassword' });
  assert.equal(r.status, 200);

  await call('PUT', '/api/staff/a1', { name: 'Sam', role: 'Cook', email: 'sam@example.com' });
  await call('PUT', '/api/staff/a2', { name: 'Jo', role: 'Kitchen hand' });
  r = await call('PUT', '/api/rosters/2026-12-14', { shifts: { a1: { 0: { k: 'shift', s: '06:00', e: '14:30', st: 'Grill' }, 1: { k: 'off' }, 9: { k: 'shift' } }, a2: { 2: { k: 'leave' } } } });
  assert.equal(r.body.status, 'draft');
  assert.deepEqual(r.body.shifts.a1, { 0: { k: 'shift', s: '06:00', e: '14:30', st: 'Grill' }, 1: { k: 'off' } });

  // Staff link shows nothing until published.
  const token = (await call('GET', '/api/state')).body.viewToken;
  assert.equal((await call('GET', '/api/public/' + token, null, false)).body.rosters.length, 0);
  assert.equal((await call('GET', '/api/public/wrong', null, false)).status, 404);

  r = await call('POST', '/api/rosters/2026-12-14/publish', { send: true });
  assert.equal(r.body.roster.status, 'published');
  assert.equal(r.body.mailConfigured, false);
  assert.deepEqual(r.body.noEmail, ['Jo']);
  assert.match(r.body.text, /Sam: Mon 6am–2:30pm \(Grill\)/);

  r = await call('GET', '/api/public/' + token, null, false);
  assert.equal(r.body.rosters.length, 1);
  assert.equal(r.body.staff[0].email, undefined);

  // Editing after publishing marks it changed; staff keep seeing the published copy.
  r = await call('PUT', '/api/rosters/2026-12-14', { shifts: { a1: { 0: { k: 'off' } } } });
  assert.equal(r.body.status, 'changed');
  r = await call('GET', '/api/public/' + token, null, false);
  assert.equal(r.body.rosters[0].shifts.a1[0].k, 'shift');

  await call('POST', '/api/logout');
  cookie = '';
  assert.equal((await call('POST', '/api/login', { email: 'chef@example.com', password: 'nope-nope' })).status, 401);
  assert.equal((await call('POST', '/api/login', { email: 'CHEF@example.com', password: 'chefpassword' })).status, 200);
  assert.equal((await call('GET', '/api/state')).body.rosters.length, 1);
});
