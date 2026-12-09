// Raymont Kitchen roster app: a small Express server with a SQLite database.
// Managers sign in to build and publish weekly rosters; staff get them by email
// and through a read-only link. See README.md for setup.
'use strict';
try { process.loadEnvFile(); } catch { /* no .env file: use the real environment */ }
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const { DatabaseSync } = require('node:sqlite');
const mail = require('./lib/mail');
const { rosterText, rosterHtml, personText } = require('./lib/format');

const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'roster.db');
const SECRET = process.env.SESSION_SECRET || '';
const APP_URL = (process.env.APP_URL || '').replace(/\/$/, '');
const KITCHEN = process.env.KITCHEN_NAME || 'Raymont Kitchen';
const PROD = process.env.NODE_ENV === 'production';

if (!SECRET) {
  if (PROD) { console.error('SESSION_SECRET must be set in production.'); process.exit(1); }
  console.warn('SESSION_SECRET is not set: using a temporary one, so sign-ins reset on restart.');
}
const secret = SECRET || crypto.randomBytes(32).toString('hex');

// ---------- database ----------
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL COLLATE NOCASE, name TEXT NOT NULL,
  hash TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS staff (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT DEFAULT '', email TEXT DEFAULT '', phone TEXT DEFAULT '',
  archived INTEGER DEFAULT 0, sort INTEGER DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rosters (
  week TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'draft', shifts TEXT NOT NULL DEFAULT '{}',
  published TEXT, published_at INTEGER, sent_count INTEGER, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);
const getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
const setSetting = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);
if (!getSetting('view_token')) setSetting('view_token', crypto.randomBytes(12).toString('base64url'));

// ---------- auth ----------
const hashPw = (pw) => { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 64).toString('hex'); };
const checkPw = (pw, stored) => {
  const [s, h] = String(stored).split(':');
  const a = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64), b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const sign = (v) => crypto.createHmac('sha256', secret).update(v).digest('base64url');
const COOKIE = 'kr_session', MAX_AGE = 30 * 24 * 3600;
function makeCookie(uid) {
  const v = uid + '.' + (Date.now() + MAX_AGE * 1000);
  return `${COOKIE}=${v}.${sign(v)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${MAX_AGE}${PROD ? '; Secure' : ''}`;
}
function currentUser(req) {
  const m = (req.headers.cookie || '').match(new RegExp(COOKIE + '=([^;]+)'));
  if (!m) return null;
  const parts = m[1].split('.'); if (parts.length !== 3) return null;
  const v = parts[0] + '.' + parts[1];
  const sig = Buffer.from(parts[2]), want = Buffer.from(sign(v));
  if (sig.length !== want.length || !crypto.timingSafeEqual(sig, want)) return null;
  if (Number(parts[1]) < Date.now()) return null;
  return db.prepare('SELECT id,email,name FROM users WHERE id=?').get(Number(parts[0])) || null;
}
const needUser = (req, res, next) => { const u = currentUser(req); if (!u) return res.status(401).json({ error: 'Please sign in' }); req.user = u; next(); };

// Simple per-IP limit on sign-in attempts.
const tries = new Map();
function limited(ip) {
  const now = Date.now(), t = (tries.get(ip) || []).filter((x) => now - x < 15 * 60e3);
  t.push(now); tries.set(ip, t); return t.length > 20;
}

// ---------- helpers ----------
const WEEK = /^\d{4}-\d{2}-\d{2}$/;
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const staffRow = (r) => ({ id: r.id, name: r.name, role: r.role, email: r.email, phone: r.phone, archived: !!r.archived, order: r.sort });
const rosterRow = (r) => ({ week: r.week, status: r.status, shifts: JSON.parse(r.shifts), published: r.published ? JSON.parse(r.published) : null, publishedAt: r.published_at, sentCount: r.sent_count, updatedAt: r.updated_at });
function cleanShifts(input) {
  const out = {};
  for (const [sid, row] of Object.entries(input || {})) {
    if (typeof row !== 'object' || !row) continue;
    const r = {};
    for (const [d, c] of Object.entries(row)) {
      if (!/^[0-6]$/.test(d) || !c || !['shift', 'off', 'leave'].includes(c.k)) continue;
      const x = { k: c.k };
      if (c.k === 'shift') {
        if (!/^\d{2}:\d{2}$/.test(c.s) || !/^\d{2}:\d{2}$/.test(c.e)) continue;
        x.s = c.s; x.e = c.e; if (c.st) x.st = str(c.st, 40);
      }
      if (c.n) x.n = str(c.n, 120);
      r[d] = x;
    }
    if (Object.keys(r).length) out[str(sid, 40)] = r;
  }
  return out;
}
const viewLink = (req) => `${APP_URL || (req ? `${req.protocol}://${req.get('host')}` : '')}/view/${getSetting('view_token')}`;
const allStaff = () => db.prepare('SELECT * FROM staff ORDER BY archived, sort, name').all().map(staffRow);

// ---------- app ----------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); res.set('Referrer-Policy', 'same-origin'); next(); });

app.get('/api/me', (req, res) => {
  const u = currentUser(req);
  const setup = !db.prepare('SELECT 1 FROM users LIMIT 1').get();
  res.json({ user: u, setup, kitchen: KITCHEN, mail: mail.configured() });
});

// First run: the first manager account can be created without signing in.
app.post('/api/setup', (req, res) => {
  if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) return res.status(403).json({ error: 'Already set up' });
  const email = str(req.body.email), name = str(req.body.name) || email, pw = String(req.body.password || '');
  if (!email.includes('@') || pw.length < 8) return res.status(400).json({ error: 'Enter an email and a password of at least 8 characters' });
  const r = db.prepare('INSERT INTO users(email,name,hash,created_at) VALUES(?,?,?,?)').run(email, name, hashPw(pw), Date.now());
  res.set('Set-Cookie', makeCookie(r.lastInsertRowid)).json({ ok: true });
});

app.post('/api/login', (req, res) => {
  if (limited(req.ip)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(str(req.body.email));
  if (!u || !checkPw(String(req.body.password || ''), u.hash)) return res.status(401).json({ error: 'Wrong email or password' });
  res.set('Set-Cookie', makeCookie(u.id)).json({ ok: true });
});
app.post('/api/logout', (req, res) => res.set('Set-Cookie', `${COOKIE}=; Path=/; Max-Age=0`).json({ ok: true }));

// Manager accounts
app.get('/api/users', needUser, (req, res) => res.json(db.prepare('SELECT id,email,name FROM users ORDER BY id').all()));
app.post('/api/users', needUser, (req, res) => {
  const email = str(req.body.email), name = str(req.body.name) || email, pw = String(req.body.password || '');
  if (!email.includes('@') || pw.length < 8) return res.status(400).json({ error: 'Enter an email and a password of at least 8 characters' });
  try { db.prepare('INSERT INTO users(email,name,hash,created_at) VALUES(?,?,?,?)').run(email, name, hashPw(pw), Date.now()); }
  catch { return res.status(409).json({ error: 'That email already has an account' }); }
  res.json({ ok: true });
});
app.post('/api/password', needUser, (req, res) => {
  const pw = String(req.body.password || '');
  if (pw.length < 8) return res.status(400).json({ error: 'Use at least 8 characters' });
  db.prepare('UPDATE users SET hash=? WHERE id=?').run(hashPw(pw), req.user.id);
  res.json({ ok: true });
});
app.delete('/api/users/:id', needUser, (req, res) => {
  if (Number(req.params.id) === req.user.id) return res.status(400).json({ error: 'You cannot remove your own account' });
  db.prepare('DELETE FROM users WHERE id=?').run(Number(req.params.id));
  res.json({ ok: true });
});

// Everything the manager screens need, in one call.
app.get('/api/state', needUser, (req, res) => {
  res.json({
    staff: allStaff(),
    rosters: db.prepare('SELECT * FROM rosters').all().map(rosterRow),
    viewLink: viewLink(req), viewToken: getSetting('view_token'),
  });
});

app.put('/api/staff/:id', needUser, (req, res) => {
  const id = str(req.params.id, 40), b = req.body;
  const name = str(b.name, 80);
  if (!name) return res.status(400).json({ error: 'Name is required' });
  db.prepare(`INSERT INTO staff(id,name,role,email,phone,archived,sort,created_at) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, role=excluded.role, email=excluded.email, phone=excluded.phone, archived=excluded.archived, sort=excluded.sort`)
    .run(id, name, str(b.role, 60), str(b.email, 120), str(b.phone, 40), b.archived ? 1 : 0, Number(b.order) || 0, Date.now());
  res.json(staffRow(db.prepare('SELECT * FROM staff WHERE id=?').get(id)));
});
app.delete('/api/staff/:id', needUser, (req, res) => { db.prepare('DELETE FROM staff WHERE id=?').run(str(req.params.id, 40)); res.json({ ok: true }); });

app.put('/api/rosters/:week', needUser, (req, res) => {
  const week = req.params.week; if (!WEEK.test(week)) return res.status(400).json({ error: 'Bad week' });
  const shifts = JSON.stringify(cleanShifts(req.body.shifts));
  const cur = db.prepare('SELECT * FROM rosters WHERE week=?').get(week);
  const status = cur && cur.status !== 'draft' ? (cur.published === shifts ? 'published' : 'changed') : 'draft';
  db.prepare(`INSERT INTO rosters(week,status,shifts,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(week) DO UPDATE SET status=excluded.status, shifts=excluded.shifts, updated_at=excluded.updated_at`).run(week, status, shifts, Date.now());
  res.json(rosterRow(db.prepare('SELECT * FROM rosters WHERE week=?').get(week)));
});
app.delete('/api/rosters/:week', needUser, (req, res) => { db.prepare('DELETE FROM rosters WHERE week=?').run(req.params.week); res.json({ ok: true }); });

// Publish a week, and email every rostered staff member their own shifts plus the full roster.
app.post('/api/rosters/:week/publish', needUser, async (req, res) => {
  const week = req.params.week;
  const r = db.prepare('SELECT * FROM rosters WHERE week=?').get(week);
  if (!r) return res.status(404).json({ error: 'No roster for that week' });
  const shifts = JSON.parse(r.shifts);
  const people = allStaff().filter((s) => !s.archived || shifts[s.id]);
  const link = viewLink(req);
  const result = { sent: [], failed: [], noEmail: [], mailConfigured: mail.configured() };
  if (req.body.send !== false && mail.configured()) {
    const subject = `${KITCHEN} roster: week of ${week}`;
    for (const s of people) {
      if (!s.email) { result.noEmail.push(s.name); continue; }
      try {
        await mail.send({ to: s.email, subject, text: personText(s, shifts, week, people, KITCHEN, link), html: rosterHtml(s, shifts, week, people, KITCHEN, link) });
        result.sent.push(s.name);
      } catch (e) { console.error('Mail to', s.email, 'failed:', e.message); result.failed.push(s.name); }
    }
  } else {
    result.noEmail = people.filter((s) => !s.email).map((s) => s.name);
  }
  db.prepare('UPDATE rosters SET status=?, published=?, published_at=?, sent_count=?, updated_at=? WHERE week=?')
    .run('published', r.shifts, Date.now(), result.sent.length, Date.now(), week);
  result.roster = rosterRow(db.prepare('SELECT * FROM rosters WHERE week=?').get(week));
  result.text = rosterText(shifts, week, people, KITCHEN, link);
  result.emails = people.map((s) => s.email).filter(Boolean);
  res.json(result);
});

app.post('/api/view-token', needUser, (req, res) => { setSetting('view_token', crypto.randomBytes(12).toString('base64url')); res.json({ viewLink: viewLink(req), viewToken: getSetting('view_token') }); });

// Read-only data for the staff link: published weeks only, no contact details.
app.get('/api/public/:token', (req, res) => {
  const t = getSetting('view_token');
  const a = Buffer.from(String(req.params.token)), b = Buffer.from(t);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(404).json({ error: 'This link is no longer valid' });
  const rosters = db.prepare("SELECT week, published, published_at FROM rosters WHERE published IS NOT NULL").all()
    .map((r) => ({ week: r.week, status: 'published', shifts: JSON.parse(r.published), publishedAt: r.published_at }));
  const ids = new Set(rosters.flatMap((r) => Object.keys(r.shifts)));
  const staff = allStaff().filter((s) => !s.archived || ids.has(s.id)).map(({ id, name, role, order, archived }) => ({ id, name, role, order, archived }));
  res.json({ staff, rosters, kitchen: KITCHEN });
});

app.get('/healthz', (req, res) => res.send('ok'));
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html' }));
app.get('/view/:token', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

if (require.main === module) {
  app.listen(PORT, () => console.log(`Roster app on http://localhost:${PORT}${mail.configured() ? '' : ' (email sending is off: set SMTP_* to turn it on)'}`));
}
module.exports = app;
