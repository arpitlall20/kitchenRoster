// Raymont Kitchen roster app: an Express server on Postgres.
// Managers sign in to build, publish and send weekly rosters. Staff get their shifts by email,
// SMS or WhatsApp, and use a personal link to see the roster and ask to swap or drop a shift.
'use strict';
try { process.loadEnvFile(); } catch { /* no .env file: use the real environment */ }
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const mail = require('./lib/mail');
const { rosterText, rosterHtml, personText, smsText, dayLabel, cell } = require('./lib/format');

const SECRET = process.env.SESSION_SECRET || '';
const APP_URL = (process.env.APP_URL || '').replace(/\/$/, '');
const KITCHEN = process.env.KITCHEN_NAME || 'Raymont Kitchen';
const PROD = process.env.NODE_ENV === 'production';
if (!SECRET) {
  if (PROD) { console.error('SESSION_SECRET must be set in production.'); process.exit(1); }
  console.warn('SESSION_SECRET is not set: using a temporary one, so sign-ins reset on restart.');
}
const secret = SECRET || crypto.randomBytes(32).toString('hex');
const rand = (n = 12) => crypto.randomBytes(n).toString('base64url');

async function createApp(db) {
  const getSetting = async (k) => (await db.one('SELECT value FROM settings WHERE key=$1', [k]))?.value;
  const setSetting = (k, v) => db.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [k, v]);
  if (!(await getSetting('view_token'))) await setSetting('view_token', rand());
  // Every staff member gets a personal link.
  for (const s of await db.query('SELECT id FROM staff WHERE token IS NULL')) await db.query('UPDATE staff SET token=$1 WHERE id=$2', [rand(), s.id]);

  // ---------- auth ----------
  const hashPw = (pw) => { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 64).toString('hex'); };
  const checkPw = (pw, stored) => {
    const [s, h] = String(stored).split(':');
    const a = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64), b = Buffer.from(h, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const sign = (v) => crypto.createHmac('sha256', secret).update(v).digest('base64url');
  const COOKIE = 'kr_session', MAX_AGE = 30 * 24 * 3600;
  const makeCookie = (uid) => { const v = uid + '.' + (Date.now() + MAX_AGE * 1000); return `${COOKIE}=${v}.${sign(v)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${MAX_AGE}${PROD ? '; Secure' : ''}`; };
  async function currentUser(req) {
    const m = (req.headers.cookie || '').match(new RegExp(COOKIE + '=([^;]+)'));
    if (!m) return null;
    const parts = m[1].split('.'); if (parts.length !== 3) return null;
    const v = parts[0] + '.' + parts[1];
    const sig = Buffer.from(parts[2]), want = Buffer.from(sign(v));
    if (sig.length !== want.length || !crypto.timingSafeEqual(sig, want) || Number(parts[1]) < Date.now()) return null;
    return (await db.one('SELECT id,email,name FROM users WHERE id=$1', [Number(parts[0])])) || null;
  }
  const needUser = async (req, res, next) => { try { const u = await currentUser(req); if (!u) return res.status(401).json({ error: 'Please sign in' }); req.user = u; next(); } catch (e) { next(e); } };
  const tries = new Map();
  const limited = (k, max = 20) => { const now = Date.now(), t = (tries.get(k) || []).filter((x) => now - x < 15 * 60e3); t.push(now); tries.set(k, t); return t.length > max; };

  // ---------- helpers ----------
  const WEEK = /^\d{4}-\d{2}-\d{2}$/;
  const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
  const staffRow = (r) => ({ id: r.id, name: r.name, role: r.role, email: r.email, phone: r.phone, archived: !!r.archived, order: r.sort, token: r.token });
  const rosterRow = (r) => ({ week: r.week, status: r.status, shifts: JSON.parse(r.shifts), published: r.published ? JSON.parse(r.published) : null, publishedAt: r.published_at && Number(r.published_at), sentCount: r.sent_count, updatedAt: Number(r.updated_at) });
  const reqRow = (r) => ({ id: r.id, week: r.week, day: r.day, staffId: r.staff_id, type: r.type, otherId: r.other_id, otherDay: r.other_day, note: r.note, status: r.status, reply: r.reply, createdAt: Number(r.created_at), decidedAt: r.decided_at && Number(r.decided_at) });
  function cleanShifts(input) {
    const out = {};
    for (const [sid, row] of Object.entries(input || {})) {
      if (typeof row !== 'object' || !row) continue;
      const r = {};
      for (const [d, c] of Object.entries(row)) {
        if (!/^[0-6]$/.test(d) || !c || !['shift', 'off', 'leave'].includes(c.k)) continue;
        const x = { k: c.k };
        if (c.k === 'shift') { if (!/^\d{2}:\d{2}$/.test(c.s) || !/^\d{2}:\d{2}$/.test(c.e)) continue; x.s = c.s; x.e = c.e; if (/^\d{2}:\d{2}$/.test(c.s2) && /^\d{2}:\d{2}$/.test(c.e2)) { x.s2 = c.s2; x.e2 = c.e2; } if (c.st) x.st = str(c.st, 40); }
        if (c.n) x.n = str(c.n, 120);
        r[d] = x;
      }
      if (Object.keys(r).length) out[str(sid, 40)] = r;
    }
    return out;
  }
  const origin = (req) => APP_URL || `${req.protocol}://${req.get('host')}`;
  const teamLink = async (req) => `${origin(req)}/view/${await getSetting('view_token')}`;
  const personLink = (req, s) => `${origin(req)}/me/${s.token}`;
  const allStaff = async () => (await db.query('SELECT * FROM staff ORDER BY archived, sort, name')).map(staffRow);
  const getRoster = async (week) => { const r = await db.one('SELECT * FROM rosters WHERE week=$1', [week]); return r ? rosterRow(r) : null; };
  const managers = () => db.query('SELECT email,name FROM users ORDER BY id');
  const safeTeam = (list) => list.map(({ id, name, role, order, archived }) => ({ id, name, role, order, archived }));
  async function notify(to, subject, text) {
    if (!mail.configured() || !to) return false;
    try { await mail.send({ to, subject, text }); return true; } catch (e) { console.error('Mail to', to, 'failed:', e.message); return false; }
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); res.set('Referrer-Policy', 'same-origin'); next(); });
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // ---------- sign in ----------
  app.get('/api/me', wrap(async (req, res) => {
    const u = await currentUser(req);
    const setup = !(await db.one('SELECT 1 AS x FROM users LIMIT 1'));
    res.json({ user: u, setup, kitchen: KITCHEN, mail: mail.configured() });
  }));
  const newUser = async (b) => {
    const email = str(b.email).toLowerCase(), name = str(b.name) || email, pw = String(b.password || '');
    if (!email.includes('@') || pw.length < 8) return 'Enter an email and a password of at least 8 characters';
    try { return (await db.one('INSERT INTO users(email,name,hash,created_at) VALUES($1,$2,$3,$4) RETURNING id', [email, name, hashPw(pw), Date.now()])).id; }
    catch { return 'That email already has an account'; }
  };
  app.post('/api/setup', wrap(async (req, res) => {
    if (await db.one('SELECT 1 AS x FROM users LIMIT 1')) return res.status(403).json({ error: 'Already set up' });
    const id = await newUser(req.body);
    if (typeof id === 'string') return res.status(400).json({ error: id });
    res.set('Set-Cookie', makeCookie(id)).json({ ok: true });
  }));
  app.post('/api/login', wrap(async (req, res) => {
    if (limited('login:' + req.ip)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
    const u = await db.one('SELECT * FROM users WHERE email=$1', [str(req.body.email).toLowerCase()]);
    if (!u || !checkPw(String(req.body.password || ''), u.hash)) return res.status(401).json({ error: 'Wrong email or password' });
    res.set('Set-Cookie', makeCookie(u.id)).json({ ok: true });
  }));
  app.post('/api/logout', (req, res) => res.set('Set-Cookie', `${COOKIE}=; Path=/; Max-Age=0`).json({ ok: true }));

  app.get('/api/users', needUser, wrap(async (req, res) => res.json(await db.query('SELECT id,email,name FROM users ORDER BY id'))));
  app.post('/api/users', needUser, wrap(async (req, res) => {
    const id = await newUser(req.body);
    if (typeof id === 'string') return res.status(400).json({ error: id });
    res.json({ ok: true });
  }));
  app.post('/api/password', needUser, wrap(async (req, res) => {
    const pw = String(req.body.password || '');
    if (pw.length < 8) return res.status(400).json({ error: 'Use at least 8 characters' });
    await db.query('UPDATE users SET hash=$1 WHERE id=$2', [hashPw(pw), req.user.id]);
    res.json({ ok: true });
  }));
  app.delete('/api/users/:id', needUser, wrap(async (req, res) => {
    if (Number(req.params.id) === req.user.id) return res.status(400).json({ error: 'You cannot remove your own account' });
    await db.query('DELETE FROM users WHERE id=$1', [Number(req.params.id)]);
    res.json({ ok: true });
  }));

  // ---------- manager data ----------
  app.get('/api/state', needUser, wrap(async (req, res) => {
    const staff = await allStaff();
    res.json({
      staff: staff.map((s) => ({ ...s, link: personLink(req, s) })),
      rosters: (await db.query('SELECT * FROM rosters')).map(rosterRow),
      requests: (await db.query('SELECT * FROM requests ORDER BY created_at DESC LIMIT 300')).map(reqRow),
      viewLink: await teamLink(req),
    });
  }));

  app.put('/api/staff/:id', needUser, wrap(async (req, res) => {
    const id = str(req.params.id, 40), b = req.body, name = str(b.name, 80);
    if (!name) return res.status(400).json({ error: 'Name is required' });
    await db.query(`INSERT INTO staff(id,name,role,email,phone,archived,sort,token,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, role=excluded.role, email=excluded.email, phone=excluded.phone, archived=excluded.archived, sort=excluded.sort`,
    [id, name, str(b.role, 60), str(b.email, 120), str(b.phone, 40), !!b.archived, Number(b.order) || 0, rand(), Date.now()]);
    const s = staffRow(await db.one('SELECT * FROM staff WHERE id=$1', [id]));
    res.json({ ...s, link: personLink(req, s) });
  }));
  app.delete('/api/staff/:id', needUser, wrap(async (req, res) => { await db.query('DELETE FROM staff WHERE id=$1', [str(req.params.id, 40)]); res.json({ ok: true }); }));
  app.post('/api/staff/:id/new-link', needUser, wrap(async (req, res) => {
    await db.query('UPDATE staff SET token=$1 WHERE id=$2', [rand(), str(req.params.id, 40)]);
    const s = staffRow(await db.one('SELECT * FROM staff WHERE id=$1', [str(req.params.id, 40)]));
    res.json({ ...s, link: personLink(req, s) });
  }));

  // Saves the working copy of a week. `published` replaces the copy staff see (used when a
  // swap or drop is approved); otherwise the published copy is left alone.
  async function saveShifts(week, shiftsObj, published) {
    const shifts = JSON.stringify(cleanShifts(shiftsObj));
    const cur = await db.one('SELECT * FROM rosters WHERE week=$1', [week]);
    let pub = cur?.published ?? null;
    if (published && pub) pub = JSON.stringify(cleanShifts(published));
    const status = !cur || cur.status === 'draft' ? 'draft' : pub === shifts ? 'published' : 'changed';
    await db.query(`INSERT INTO rosters(week,status,shifts,published,updated_at) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(week) DO UPDATE SET status=excluded.status, shifts=excluded.shifts, published=excluded.published, updated_at=excluded.updated_at`,
    [week, status, shifts, pub, Date.now()]);
    return getRoster(week);
  }
  app.put('/api/rosters/:week', needUser, wrap(async (req, res) => {
    if (!WEEK.test(req.params.week)) return res.status(400).json({ error: 'Bad week' });
    res.json(await saveShifts(req.params.week, req.body.shifts));
  }));
  app.delete('/api/rosters/:week', needUser, wrap(async (req, res) => { await db.query('DELETE FROM rosters WHERE week=$1', [req.params.week]); res.json({ ok: true }); }));

  // Publish a week. Emails each rostered person their own shifts plus the full roster, sends the
  // managers a copy, and returns ready-made texts for SMS and WhatsApp.
  app.post('/api/rosters/:week/publish', needUser, wrap(async (req, res) => {
    const week = req.params.week;
    const r = await db.one('SELECT * FROM rosters WHERE week=$1', [week]);
    if (!r) return res.status(404).json({ error: 'No roster for that week' });
    const shifts = JSON.parse(r.shifts);
    const people = (await allStaff()).filter((s) => !s.archived || shifts[s.id]);
    const link = await teamLink(req);
    const out = { sent: [], failed: [], noEmail: [], mailConfigured: mail.configured(), managerCopy: false };
    const subject = `${KITCHEN} roster: week of ${week}`;
    if (req.body.send !== false && mail.configured()) {
      for (const s of people) {
        if (!s.email) { out.noEmail.push(s.name); continue; }
        try {
          const pl = personLink(req, s);
          await mail.send({ to: s.email, subject, text: personText(s, shifts, week, people, KITCHEN, pl), html: rosterHtml(s, shifts, week, people, KITCHEN, pl) });
          out.sent.push(s.name);
        } catch (e) { console.error('Mail to', s.email, 'failed:', e.message); out.failed.push(s.name); }
      }
      const copy = { id: '_manager', name: 'Manager' };
      for (const m of await managers()) {
        try { await mail.send({ to: m.email, subject: 'Copy: ' + subject, text: rosterText(shifts, week, people, KITCHEN, link), html: rosterHtml(copy, shifts, week, people, KITCHEN, link) }); out.managerCopy = true; } catch (e) { console.error('Manager copy failed:', e.message); }
      }
    } else {
      out.noEmail = people.filter((s) => !s.email).map((s) => s.name);
    }
    await db.query('UPDATE rosters SET status=$1, published=$2, published_at=$3, sent_count=$4, updated_at=$5 WHERE week=$6', ['published', r.shifts, Date.now(), out.sent.length, Date.now(), week]);
    out.roster = await getRoster(week);
    out.text = rosterText(shifts, week, people, KITCHEN, link);
    out.emails = people.map((s) => s.email).filter(Boolean);
    out.texts = people.map((s) => ({ id: s.id, name: s.name, phone: s.phone, text: smsText(s, shifts, week, KITCHEN, personLink(req, s)) }));
    res.json(out);
  }));

  app.post('/api/view-token', needUser, wrap(async (req, res) => { await setSetting('view_token', rand()); res.json({ viewLink: await teamLink(req) }); }));

  // ---------- shift change requests ----------
  function swapIn(shifts, q) {
    const sh = structuredClone(shifts || {});
    const mine = (sh[q.staff_id] ||= {});
    if (q.type === 'drop') { delete mine[q.day]; return sh; }
    const theirs = (sh[q.other_id] ||= {}), od = q.other_day ?? q.day;
    // They take my shift on my day; I take theirs (if any) on their day.
    const a = mine[q.day], b = theirs[od];
    delete mine[q.day]; delete theirs[od];
    if (a) theirs[q.day] = a;
    if (b) mine[od] = b;
    return sh;
  }
  // Applies an approved request to the working roster and to the copy staff see.
  async function applyRequest(q) {
    const r = await getRoster(q.week); if (!r) throw new Error('That roster no longer exists');
    return saveShifts(q.week, swapIn(r.shifts, q), r.published ? swapIn(r.published, q) : null);
  }
  function describe(q, staffById, shifts) {
    const me = staffById[q.staff_id]?.name || 'Someone', other = staffById[q.other_id]?.name || 'a colleague';
    const mine = shifts?.[q.staff_id]?.[q.day];
    const what = `${dayLabel(q.week, q.day)}${mine ? ' (' + cell(mine) + ')' : ''}`;
    if (q.type === 'drop') return `${me} asked to drop their shift on ${what}.`;
    const od = q.other_day ?? q.day, theirs = shifts?.[q.other_id]?.[od];
    if (!theirs || theirs.k !== 'shift') return `${me} asked ${other} to take their shift on ${what}` + (od !== q.day ? `, in exchange for ${dayLabel(q.week, od)}` : '') + '.';
    return `${me} asked to swap their shift on ${what} with ${other}'s shift on ${dayLabel(q.week, od)} (${cell(theirs)}).`;
  }

  app.post('/api/requests/:id/decide', needUser, wrap(async (req, res) => {
    const q = await db.one('SELECT * FROM requests WHERE id=$1', [Number(req.params.id)]);
    if (!q || q.status !== 'pending') return res.status(400).json({ error: 'That request has already been answered' });
    const approve = !!req.body.approve, reply = str(req.body.reply, 300);
    const before = await getRoster(q.week);
    let roster = null;
    if (approve) roster = await applyRequest(q);
    await db.query('UPDATE requests SET status=$1, reply=$2, decided_at=$3 WHERE id=$4', [approve ? 'approved' : 'declined', reply, Date.now(), q.id]);
    const byId = Object.fromEntries((await allStaff()).map((s) => [s.id, s]));
    const msg = describe(q, byId, before?.shifts) + `\n\nYour manager ${approve ? 'approved' : 'declined'} it.` + (reply ? `\n\n"${reply}"` : '') + (approve ? '\n\nThe roster has been updated.' : '');
    const notified = [];
    for (const id of [q.staff_id, approve && q.type === 'swap' ? q.other_id : null]) {
      const s = byId[id]; if (!s) continue;
      if (await notify(s.email, `${KITCHEN}: shift request ${approve ? 'approved' : 'declined'}`, msg + `\n\nYour roster: ${personLink(req, s)}`)) notified.push(s.name);
    }
    res.json({ request: reqRow(await db.one('SELECT * FROM requests WHERE id=$1', [q.id])), roster, notified });
  }));

  // ---------- staff pages (no account: the link is the key) ----------
  const tokenEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const publishedRosters = async () => (await db.query('SELECT week, published, published_at FROM rosters WHERE published IS NOT NULL'))
    .map((r) => ({ week: r.week, status: 'published', shifts: JSON.parse(r.published), publishedAt: Number(r.published_at) }));

  app.get('/api/public/:token', wrap(async (req, res) => {
    if (!tokenEq(req.params.token, await getSetting('view_token'))) return res.status(404).json({ error: 'This link is no longer valid. Ask your manager for the new one.' });
    const rosters = await publishedRosters(), ids = new Set(rosters.flatMap((r) => Object.keys(r.shifts)));
    res.json({ staff: safeTeam((await allStaff()).filter((s) => !s.archived || ids.has(s.id))), rosters, kitchen: KITCHEN });
  }));

  const staffByToken = async (t) => { const r = await db.one('SELECT * FROM staff WHERE token=$1', [String(t)]); return r ? staffRow(r) : null; };
  app.get('/api/my/:token', wrap(async (req, res) => {
    const me = await staffByToken(req.params.token);
    if (!me) return res.status(404).json({ error: 'This link is no longer valid. Ask your manager for a new one.' });
    const rosters = await publishedRosters(), ids = new Set(rosters.flatMap((r) => Object.keys(r.shifts)));
    const requests = (await db.query("SELECT * FROM requests WHERE staff_id=$1 OR (other_id=$1 AND status<>'cancelled') ORDER BY created_at DESC LIMIT 50", [me.id])).map(reqRow);
    res.json({ me: { id: me.id, name: me.name }, staff: safeTeam((await allStaff()).filter((s) => !s.archived || ids.has(s.id))), rosters, requests, kitchen: KITCHEN });
  }));

  app.post('/api/my/:token/requests', wrap(async (req, res) => {
    const me = await staffByToken(req.params.token);
    if (!me) return res.status(404).json({ error: 'This link is no longer valid' });
    if (limited('req:' + me.id, 30)) return res.status(429).json({ error: 'Too many requests. Try again later.' });
    const b = req.body, week = String(b.week), day = Number(b.day), type = b.type === 'swap' ? 'swap' : 'drop';
    if (!WEEK.test(week) || !(day >= 0 && day <= 6)) return res.status(400).json({ error: 'Pick a shift' });
    const r = (await publishedRosters()).find((x) => x.week === week);
    if (!r || r.shifts[me.id]?.[day]?.k !== 'shift') return res.status(400).json({ error: 'You can only ask to change a shift you are rostered on' });
    let otherId = null, otherDay = null;
    if (type === 'swap') {
      otherId = str(b.otherId, 40); otherDay = b.otherDay === undefined || b.otherDay === '' || b.otherDay === null ? day : Number(b.otherDay);
      const other = await db.one('SELECT id FROM staff WHERE id=$1 AND archived=FALSE', [otherId]);
      if (!other || otherId === me.id || !(otherDay >= 0 && otherDay <= 6)) return res.status(400).json({ error: 'Pick who you want to swap with' });
    }
    if (await db.one("SELECT 1 AS x FROM requests WHERE staff_id=$1 AND week=$2 AND day=$3 AND status='pending'", [me.id, week, day])) return res.status(409).json({ error: 'You already have a request waiting for this shift' });
    const q = await db.one('INSERT INTO requests(week,day,staff_id,type,other_id,other_day,note,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *', [week, day, me.id, type, otherId, otherDay, str(b.note, 300), Date.now()]);
    const byId = Object.fromEntries((await allStaff()).map((s) => [s.id, s]));
    const text = describe(q, byId, r.shifts) + (q.note ? `\n\nTheir note: "${q.note}"` : '') + `\n\nApprove or decline it in the roster app: ${origin(req)}/#requests`;
    let told = 0;
    for (const m of await managers()) if (await notify(m.email, `${KITCHEN}: ${me.name} asked to ${type} a shift`, text)) told++;
    res.json({ request: reqRow(q), managersEmailed: told });
  }));

  app.post('/api/my/:token/requests/:id/cancel', wrap(async (req, res) => {
    const me = await staffByToken(req.params.token);
    if (!me) return res.status(404).json({ error: 'This link is no longer valid' });
    await db.query("UPDATE requests SET status='cancelled', decided_at=$1 WHERE id=$2 AND staff_id=$3 AND status='pending'", [Date.now(), Number(req.params.id), me.id]);
    res.json({ ok: true });
  }));

  app.get('/healthz', (req, res) => res.send('ok'));
  app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html' }));
  app.get(['/view/:token', '/me/:token'], (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
  app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Something went wrong on the server' }); });
  return app;
}

module.exports = { createApp };

if (require.main === module) {
  (async () => {
    const db = await require('./lib/db').open();
    const app = await createApp(db);
    const port = Number(process.env.PORT) || 3000;
    app.listen(port, () => console.log(`Roster app on http://localhost:${port}` + (mail.configured() ? ` (email via ${mail.mode()})` : ' (email sending is off: see README)')));
  })().catch((e) => { console.error(e); process.exit(1); });
}
