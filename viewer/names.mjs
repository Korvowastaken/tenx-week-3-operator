// What a Sim Hours session is called: "Practice run 5" or "Graded run 1", counted in the order they were started.
import fs from 'node:fs';
import path from 'node:path';
const json = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const REHEARSES = /^\s*rehears|\bpractice (?:pass|run|market|rehearsal)\b/i, starts = new Map();

/** The grades Sim Hours gave, by run id, from var/run-grades.json: { "<run id>": { grade, parts: [[name, percent]], lost: [text] } }. */
export const grades = home => json(path.join(home, 'run-grades.json')) ?? {};

/** Session folder -> name. The start of a run says whether it is a practice; var/run-kinds.json ({ "<run id>": "practice" or "graded" }) wins over that. */
export function sessionNames(home) {
  const root = path.join(home, 'sessions'), set = json(path.join(home, 'run-kinds.json')) ?? {}, seen = [];
  for (const d of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    if (/^(?:check|rehearsal)-/.test(d)) continue;
    const file = path.join(root, d, 'session.json'), at = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs; if (!at) continue;
    if (starts.get(file)?.at !== at) { const s = json(file); starts.set(file, { at, practice: REHEARSES.test(s?.brief ?? '') || REHEARSES.test(s?.goal?.measure ?? '') }); }
    seen.push({ d, at, kind: set[d] ?? (starts.get(file).practice ? 'practice' : 'graded') });
  }
  const n = {}, names = new Map();
  for (const s of seen.sort((a, b) => a.at - b.at)) { n[s.kind] = (n[s.kind] ?? 0) + 1; names.set(s.d, `${s.kind === 'practice' ? 'Practice' : 'Graded'} run ${n[s.kind]}`); }
  return names;
}

/** What kind of run a name stands for: graded or practice in Sim Hours, and local for everything played on this machine. */
export const typeOf = name => /^(graded|practice) run \d/i.exec(name ?? '')?.[1].toLowerCase() ?? 'local';

const read = new Map(), LOST = 8 * 3600000;
/** How long each run took in real time, by run id: { from, to }, from the front door's own record. to is null while a run plays.
 *  One that got no stop ended with the last thing that came in, once another run has begun or nothing has come for eight hours. */
export function times(home, now = Date.now()) {
  const file = path.join(home, 'frontdoor.jsonl'), size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0; let r = read.get(home);
  if (!r || size < r.at) read.set(home, r = { at: 0, rest: '', runs: new Map(), id: null });
  if (size > r.at) {
    // Only what is new is read, because this is asked for all the time.
    const fd = fs.openSync(file, 'r'), b = Buffer.alloc(size - r.at); try { fs.readSync(fd, b, 0, b.length, r.at); } finally { fs.closeSync(fd); } r.at = size;
    const lines = (r.rest + b.toString('latin1')).split('\n'); r.rest = lines.pop();
    for (const l of lines) {
      if (!l.includes('"event":"call"')) continue; let c; try { c = JSON.parse(l); } catch { continue; } const a = c.args ?? {}; if (!['start_session', 'deliver', 'stop'].includes(c.tool) || [a.run_id, a.event_id, a.stop_id].some(x => /^check-/.test(x ?? ''))) continue;
      if (c.tool === 'start_session') { if (a.run_id !== r.id) { const was = r.runs.get(r.id); if (was && !was.to) was.to = was.last; r.id = a.run_id; } if (!r.runs.has(r.id)) r.runs.set(r.id, { from: c.at, to: null, last: c.at }); continue; }
      const mine = r.runs.get(r.id); if (!mine || mine.to) continue; mine.last = c.at; if (c.tool === 'stop') mine.to = c.at;
    }
  }
  return new Map([...r.runs].map(([id, t]) => [id, { from: t.from, to: t.to ?? (now - Date.parse(t.last) > LOST ? t.last : null) }]));
}
