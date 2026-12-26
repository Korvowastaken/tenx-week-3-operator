// The live run viewer. npm run dev, then open http://localhost:8791
// It only reads. It finds runs in three places: finished ones in runs/, sessions of the deployed service in var/sessions
// (Sim Hours runs land there), and practice runs in progress, which leave a note in var/watch while they last.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { load, peek, story } from './story.mjs';
import { grades, sessionNames, times, typeOf } from './names.mjs';
const ROOT = path.join(import.meta.dirname, '..');
const json = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }, dirs = d => { try { return fs.readdirSync(d); } catch { return []; } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const words = s => s.replace(/^\d+-/, '').replaceAll('-', ' ');

export function startViewer({ port = 8791, host = '127.0.0.1', home = path.resolve(process.env.OPERATOR_HOME || path.join(ROOT, 'var')), recorded = path.join(ROOT, 'runs'), every = 700 } = {}) {
  const clients = new Set(), runs = new Map(); let list = '[]';
  /** Every run that exists now, by an id of our own making, so no request can name a file. */
  function find() {
    const found = [], names = sessionNames(home), marks = grades(home), took = times(home);
    for (const d of dirs(path.join(home, 'sessions'))) { const dir = path.join(home, 'sessions', d), db = path.join(dir, 'operator.db'); if (d.startsWith('check-') || !fs.existsSync(db)) continue; found.push({ id: `session-${d}`, name: d.startsWith('rehearsal-') ? `Rehearsal ${d.slice(10)}` : names.get(d) ?? `Sim Hours: ${d}`, type: typeOf(names.get(d)), grade: names.has(d) ? marks[d] ?? null : undefined, took: took.get(d), kind: 'live', dir, at: fs.statSync(path.join(dir, 'session.json'), { throwIfNoEntry: false })?.mtime.toISOString() ?? '' }); }
    for (const f of dirs(path.join(home, 'watch'))) { const note = path.join(home, 'watch', f), w = json(note); if (w && !alive(w.pid)) { fs.rmSync(note, { force: true }); continue; } if (w && !found.some(r => r.dir === w.dir) && fs.existsSync(path.join(w.dir, 'operator.db'))) found.push({ id: `practice-${w.pid}`, name: w.name, kind: 'live', dir: w.dir, at: w.started }); }
    found.sort((a, b) => b.at.localeCompare(a.at));
    for (const d of dirs(recorded).sort().reverse()) if (fs.existsSync(path.join(recorded, d, 'summary.json'))) found.push({ id: `recorded-${d}`, name: `Local run ${parseInt(d, 10) || ''}: ${words(d)}`, kind: 'recorded', dir: path.join(recorded, d), at: '' });
    // Practice runs that finished, wherever under var/ they were written.
    for (const d of dirs(home)) { const f = fs.statSync(path.join(home, d, 'summary.json'), { throwIfNoEntry: false }); if (f && !found.some(r => r.kind === 'live' && r.id.startsWith('practice-') && Date.parse(r.at) > f.mtimeMs)) found.push({ id: `finished-${d}-${Math.round(f.mtimeMs)}`, name: `Finished: ${words(d)}, ${f.mtime.toISOString().slice(0, 16).replace('T', ' ')} UTC`, kind: 'recorded', dir: path.join(home, d), at: '' }); }
    return found;
  }
  const tell = (event, data) => { for (const c of clients) c.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  const drop = id => { try { runs.get(id)?.db?.close(); } catch { /* already gone */ } runs.delete(id); };
  function look() {
    const found = find();
    for (const id of [...runs.keys()]) if (!found.some(f => f.id === id)) drop(id);
    for (const f of found) {
      const r = runs.get(f.id) ?? runs.set(f.id, { ...f, v: '', changed: 0 }).get(f.id); if (f.kind === 'recorded') continue;
      // The file is opened again each time a session was replaced by a new one of the same name.
      try { const ino = fs.statSync(path.join(f.dir, 'operator.db')).ino; if (r.ino !== ino) { r.db?.close(); r.db = peek(f.dir); r.ino = ino; } const v = r.db.version(); if (v !== r.v) { r.v = v; r.body = null; r.changed = Date.now(); r.over = !!r.db.kv('killed'); tell('changed', { id: f.id }); } } catch { r.db = null; r.ino = null; }
    }
    const now = JSON.stringify(found.map(({ id, name, kind, type = 'local', grade, took }) => ({ id, name, kind, type, grade, took, busy: kind === 'live' && !grade && !(runs.get(id).over && !id.startsWith('practice-')) && (id.startsWith('practice-') || Date.now() - runs.get(id).changed < 120000 && runs.get(id).seen > 1) })));
    for (const r of runs.values()) r.seen = (r.seen || 0) + 1;
    if (now !== list) { list = now; tell('runs', JSON.parse(list)); }
  }
  const body = r => r.body ??= zlib.gzipSync(JSON.stringify({ ...story(load(r.dir, r.db)), id: r.id, kind: r.kind }), { level: 3 });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x'), send = (code, type, b, h = {}) => res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...h }).end(b);
    if (req.method !== 'GET') return send(405, 'text/plain', 'This viewer only reads.');
    if (url.pathname === '/') return send(200, 'text/html; charset=utf-8', fs.readFileSync(path.join(import.meta.dirname, 'page.html'), 'utf8').replace('/*DATA*/', 'const LIVE = true;'));
    if (url.pathname === '/api/run') { const r = runs.get(url.searchParams.get('id')); if (!r) return send(404, 'application/json', '{}'); try { return send(200, 'application/json', body(r), { 'content-encoding': 'gzip' }); } catch (e) { console.error(e); return send(500, 'application/json', '{}'); } }
    if (url.pathname === '/events') { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' }); clients.add(res); req.on('close', () => clients.delete(res)); return res.write(`retry: 1000\nevent: runs\ndata: ${list}\n\n`); }
    send(404, 'text/plain', 'Not found');
  });
  look(); const timer = setInterval(look, every), beat = setInterval(() => { for (const c of clients) c.write(': still here\n\n'); }, 20000);
  server.on('close', () => { clearInterval(timer); clearInterval(beat); for (const id of [...runs.keys()]) drop(id); });
  return new Promise((ok, no) => { server.on('error', no); server.listen(port, host, () => ok(server)); });
}
/** A practice run says where its database is while it lasts, so the viewer can follow it. */
export function announce(name, dir, home = path.join(ROOT, 'var')) {
  const f = path.join(home, 'watch', `${process.pid}.json`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ pid: process.pid, name, dir, started: new Date().toISOString() }));
  process.on('exit', () => fs.rmSync(f, { force: true }));
}
if (import.meta.url === `file://${process.argv[1]}`) { const s = await startViewer({ port: Number(process.env.VIEWER_PORT || 8791) }); console.log(`Watching. Open http://localhost:${s.address().port}`); for (const x of ['SIGTERM', 'SIGINT']) process.on(x, () => process.exit(0)); }
