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
