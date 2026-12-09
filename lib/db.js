// Postgres everywhere. With DATABASE_URL set (e.g. a free Neon database) it uses that server;
// without it, it runs an embedded Postgres (PGlite) that keeps its files in ./data, for local use.
'use strict';
const path = require('node:path');
const fs = require('node:fs');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  hash TEXT NOT NULL, created_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS staff (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '', archived BOOLEAN NOT NULL DEFAULT FALSE, sort INTEGER NOT NULL DEFAULT 0,
  token TEXT UNIQUE, created_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS rosters (
  week TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'draft', shifts TEXT NOT NULL DEFAULT '{}',
  published TEXT, published_at BIGINT, sent_count INTEGER, updated_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS requests (
  id SERIAL PRIMARY KEY, week TEXT NOT NULL, day INTEGER NOT NULL, staff_id TEXT NOT NULL,
  type TEXT NOT NULL, other_id TEXT, other_day INTEGER, note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending', reply TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL, decided_at BIGINT);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

async function open() {
  let query, close;
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    const url = process.env.DATABASE_URL;
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
    const pool = new Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false }, max: 5 });
    query = async (sql, params = []) => (await pool.query(sql, params)).rows;
    close = () => pool.end();
    await pool.query(SCHEMA);
  } else {
    const { PGlite } = require('@electric-sql/pglite');
    const dir = process.env.DB_DIR || path.join(__dirname, '..', 'data', 'pgdata');
    if (dir !== 'memory://') fs.mkdirSync(dir, { recursive: true });
    const pg = new PGlite(dir);
    query = async (sql, params = []) => (await pg.query(sql, params)).rows;
    close = () => pg.close();
    await pg.exec(SCHEMA);
  }
  const one = async (sql, params) => (await query(sql, params))[0];
  return { query, one, close };
}

module.exports = { open };
