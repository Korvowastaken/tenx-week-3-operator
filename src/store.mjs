// One SQLite file holds everything that has to survive a restart.
import { DatabaseSync } from 'node:sqlite';
export function openStore(file = ':memory:', { sync = 'FULL' } = {}) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=${sync};
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, type TEXT, prospect TEXT, body TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, agent TEXT, kind TEXT, prospect TEXT, input TEXT, state TEXT, due TEXT, created TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS checkpoints(task TEXT, turn INTEGER, plan TEXT, PRIMARY KEY(task,turn));
CREATE TABLE IF NOT EXISTS effects(key TEXT PRIMARY KEY, tool TEXT, args TEXT, state TEXT, result TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY, task TEXT, agent TEXT, tool TEXT, args TEXT, stamp TEXT, state TEXT, reason TEXT, at TEXT, decided TEXT);
CREATE TABLE IF NOT EXISTS memory(id INTEGER PRIMARY KEY, scope TEXT, subject TEXT, key TEXT, value TEXT, source TEXT, at TEXT, replaced_by INTEGER, forgotten TEXT);
CREATE INDEX IF NOT EXISTS memory_now ON memory(scope,subject,key) WHERE replaced_by IS NULL;
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, prospect TEXT, direction TEXT, kind TEXT, text TEXT, stamp TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS traces(id INTEGER PRIMARY KEY, at TEXT, task TEXT, agent TEXT, trigger TEXT, step TEXT, detail TEXT, usd REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);`);
  const cache = new Map();
  const q = sql => { let s = cache.get(sql); if (!s) cache.set(sql, s = db.prepare(sql)); return s; };
  return { db, get: (sql, ...a) => q(sql).get(...a), all: (sql, ...a) => q(sql).all(...a), run: (sql, ...a) => q(sql).run(...a),
    tx(fn) { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
    kv: (k, v) => v === undefined ? JSON.parse(q('SELECT v FROM kv WHERE k=?').get(k)?.v ?? 'null') : void q('INSERT INTO kv VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v)), close: () => db.close() };
}
