// End-to-end checks of the API against an in-memory Postgres (PGlite).
'use strict';
process.env.DB_DIR = 'memory://';
process.env.SESSION_SECRET = 'test-secret';
delete process.env.DATABASE_URL;
const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server');

let base, server, db, cookie = '';
const call = async (method, url, body, withCookie = true) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(withCookie && cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc && withCookie) cookie = sc.split(';')[0];
  return { status: r.status, body: await r.json().catch(() => null) };
};

test.before(async () => {
  db = await require('../lib/db').open();
  const app = await createApp(db);
  await new Promise((ok) => { server = app.listen(0, () => { base = 'http://127.0.0.1:' + server.address().port; ok(); }); });
});
test.after(async () => { server.close(); await db.close(); });

const WK = '2026-12-14';
let samLink, joLink;

test('setup, staff and roster', async () => {
  assert.equal((await call('GET', '/api/me')).body.setup, true);
  assert.equal((await call('GET', '/api/state')).status, 401);
  assert.equal((await call('POST', '/api/setup', { name: 'Arpit', email: 'Arpit@example.com', password: 'longpassword' })).status, 200);
  assert.equal((await call('POST', '/api/setup', { email: 'x@example.com', password: 'longpassword' })).status, 403);
  assert.equal((await call('POST', '/api/users', { name: 'Chef', email: 'chef@example.com', password: 'chefpassword' })).status, 200);

  samLink = (await call('PUT', '/api/staff/a1', { name: 'Sam', role: 'Cook', email: 'sam@example.com', phone: '0412 345 678' })).body.link;
  joLink = (await call('PUT', '/api/staff/a2', { name: 'Jo', role: 'Kitchen hand' })).body.link;
  assert.match(samLink, /\/me\/[\w-]+$/);

  const r = await call('PUT', '/api/rosters/' + WK, { shifts: { a1: { 0: { k: 'shift', s: '06:00', e: '14:30', st: 'Grill' }, 1: { k: 'off' }, 9: { k: 'shift' } }, a2: { 2: { k: 'leave' }, 3: { k: 'shift', s: '14:30', e: '23:00' } } } });
  assert.equal(r.body.status, 'draft');
  assert.deepEqual(r.body.shifts.a1, { 0: { k: 'shift', s: '06:00', e: '14:30', st: 'Grill' }, 1: { k: 'off' } });
});

test('publish and staff links', async () => {
  const st = (await call('GET', '/api/state')).body;
  const token = st.viewLink.split('/view/')[1];
  assert.equal((await call('GET', '/api/public/' + token, null, false)).body.rosters.length, 0, 'drafts stay hidden');
  assert.equal((await call('GET', '/api/public/wrong', null, false)).status, 404);

  const r = await call('POST', `/api/rosters/${WK}/publish`, { send: true });
  assert.equal(r.body.roster.status, 'published');
  assert.deepEqual(r.body.noEmail, ['Jo']);
  assert.match(r.body.text, /Sam: Mon 6am–2:30pm \(Grill\)/);
  const sam = r.body.texts.find((t) => t.name === 'Sam');
  assert.equal(sam.phone, '0412 345 678');
  assert.match(sam.text, /your shifts: Mon 6am–2:30pm Grill\. .*\/me\//);

  const pub = await call('GET', '/api/public/' + token, null, false);
  assert.equal(pub.body.rosters.length, 1);
  assert.equal(pub.body.staff[0].email, undefined);

  // Editing after publishing marks it changed; staff keep the published copy.
  await call('PUT', '/api/rosters/' + WK, { shifts: { a1: { 0: { k: 'shift', s: '06:00', e: '14:30', st: 'Grill' }, 5: { k: 'shift', s: '10:00', e: '18:30' } }, a2: { 2: { k: 'leave' }, 3: { k: 'shift', s: '14:30', e: '23:00' } } } });
  const st2 = (await call('GET', '/api/state')).body.rosters[0];
  assert.equal(st2.status, 'changed');
  assert.equal(st2.published.a1[5], undefined);
});

test('swap and drop requests', async () => {
  const samTok = samLink.split('/me/')[1], joTok = joLink.split('/me/')[1];
  const mine = (await call('GET', '/api/my/' + samTok, null, false)).body;
  assert.equal(mine.me.name, 'Sam');
  assert.equal(mine.rosters.length, 1);
  assert.equal((await call('GET', '/api/my/nope', null, false)).status, 404);

  // Only your own published shifts.
  assert.equal((await call('POST', `/api/my/${samTok}/requests`, { week: WK, day: 3, type: 'drop' }, false)).status, 400);
  // Swap Sam's Monday for Jo's Thursday.
  let r = await call('POST', `/api/my/${samTok}/requests`, { week: WK, day: 0, type: 'swap', otherId: 'a2', otherDay: 3, note: 'Doctor' }, false);
  assert.equal(r.status, 200);
  assert.equal((await call('POST', `/api/my/${samTok}/requests`, { week: WK, day: 0, type: 'drop' }, false)).status, 409);
  const swapId = r.body.request.id;

  r = await call('POST', `/api/my/${joTok}/requests`, { week: WK, day: 3, type: 'drop' }, false);
  const dropId = r.body.request.id;

  const st = (await call('GET', '/api/state')).body;
  assert.equal(st.requests.filter((q) => q.status === 'pending').length, 2);

  r = await call('POST', `/api/requests/${swapId}/decide`, { approve: true, reply: 'OK' });
  assert.equal(r.body.request.status, 'approved');
  // Both copies updated; the unsent Saturday edit stays out of the published copy.
  assert.equal(r.body.roster.shifts.a1[3].s, '14:30');
  assert.equal(r.body.roster.shifts.a2[0].st, 'Grill');
  assert.equal(r.body.roster.published.a1[3].s, '14:30');
  assert.equal(r.body.roster.published.a1[5], undefined);
  assert.equal(r.body.roster.status, 'changed');

  // Jo's Thursday is now Sam's, so Jo's drop request no longer matches: decline it.
  r = await call('POST', `/api/requests/${dropId}/decide`, { approve: false, reply: 'Shift was swapped' });
  assert.equal(r.body.request.status, 'declined');
  assert.equal((await call('POST', `/api/requests/${dropId}/decide`, { approve: true })).status, 400);

  // Sam drops Thursday, then cancels a second request.
  r = await call('POST', `/api/my/${samTok}/requests`, { week: WK, day: 3, type: 'drop' }, false);
  await call('POST', `/api/my/${samTok}/requests/${r.body.request.id}/cancel`, null, false);
  const mine2 = (await call('GET', '/api/my/' + samTok, null, false)).body;
  assert.equal(mine2.requests.find((q) => q.id === r.body.request.id).status, 'cancelled');
  assert.equal(mine2.rosters[0].shifts.a1[3].s, '14:30');
});

test('split shifts', async () => {
  const wk = '2026-12-21';
  let r = await call('PUT', '/api/rosters/' + wk, { shifts: { a2: { 1: { k: 'shift', s: '10:00', e: '14:00', s2: '16:00', e2: '20:00' }, 2: { k: 'shift', s: '10:00', e: '14:00', s2: '16:00' } } } });
  assert.deepEqual(r.body.shifts.a2[1], { k: 'shift', s: '10:00', e: '14:00', s2: '16:00', e2: '20:00' });
  assert.deepEqual(r.body.shifts.a2[2], { k: 'shift', s: '10:00', e: '14:00' }, 'half a second shift is dropped');
  r = await call('POST', `/api/rosters/${wk}/publish`, { send: false });
  assert.match(r.body.text, /Jo: Tue 10am–2pm & 4pm–8pm, Wed 10am–2pm/);
  assert.match(r.body.texts.find((t) => t.name === 'Jo').text, /Tue 10am–2pm & 4pm–8pm/);
  // A split shift can be swapped like any other shift.
  const joTok = joLink.split('/me/')[1];
  r = await call('POST', `/api/my/${joTok}/requests`, { week: wk, day: 1, type: 'swap', otherId: 'a1' }, false);
  r = await call('POST', `/api/requests/${r.body.request.id}/decide`, { approve: true });
  assert.equal(r.body.roster.published.a1[1].s2, '16:00');
});

test('sign in again', async () => {
  await call('POST', '/api/logout'); cookie = '';
  assert.equal((await call('POST', '/api/login', { email: 'chef@example.com', password: 'nope-nope' })).status, 401);
  assert.equal((await call('POST', '/api/login', { email: 'CHEF@example.com', password: 'chefpassword' })).status, 200);
  assert.equal((await call('GET', '/api/state')).body.rosters.length, 2);
});
