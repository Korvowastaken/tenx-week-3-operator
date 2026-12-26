// Which texts does the code read differently than an earlier version, as a wish to be left alone? No model, no cost. Usage:
//   node evals/reading-check.mjs --version dc2cb77      writes evals/results/reading-check.json
// It reads the texts of the recorded weeks, the checker's rounds and the tests, and on the machine that has them those of the Sim Hours runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { wantsStop } from '../src/reading.mjs';
const ROOT = path.join(import.meta.dirname, '..'), at = process.argv.indexOf('--version'), version = at > 0 ? process.argv[at + 1] : 'dc2cb77', git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1e8 });
const old = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reading-')), 'reading.mjs'); fs.writeFileSync(old, git('show', `${version}:src/reading.mjs`));
const before = (await import(pathToFileURL(old))).wantsStop, texts = new Set(), from = {}, take = (where, list) => { from[where] = (from[where] ?? 0) + list.length; for (const t of list) if (t) texts.add(t); }, json = f => JSON.parse(fs.readFileSync(f, 'utf8'));
for (const d of fs.readdirSync(path.join(ROOT, 'runs')).filter(d => /^\d\d-/.test(d))) take('recorded weeks', json(path.join(ROOT, 'runs', d, 'messages.json')).map(m => m.text));
for (const f of fs.readdirSync(path.join(ROOT, 'evals/results')).filter(f => /^pressure-/.test(f))) take('rounds of the checker', json(path.join(ROOT, 'evals/results', f)).rows.map(r => r.text));
for (const f of fs.readdirSync(path.join(ROOT, 'test'))) take('strings in the tests', [...fs.readFileSync(path.join(ROOT, 'test', f), 'utf8').matchAll(/'((?:[^'\\\n]|\\.){12,240})'/g)].map(m => m[1].replace(/\\'/g, "'")));
const sessions = path.join(ROOT, 'var/sessions'); if (fs.existsSync(sessions)) { const { DatabaseSync } = await import('node:sqlite'); for (const d of fs.readdirSync(sessions)) { const f = path.join(sessions, d, 'operator.db'); if (fs.existsSync(f)) take('Sim Hours runs', new DatabaseSync(f, { readOnly: true }).prepare('SELECT text FROM messages').all().map(m => m.text)); } }
const different = [...texts].filter(t => before(t) !== wantsStop(t)).map(text => ({ text, before: before(text), now: wantsStop(text) }));
const result = { at: new Date().toISOString(), before: version, now: git('log', '-1', '--format=%h', '--', 'src/reading.mjs').trim(), texts_read: from, different_texts: texts.size, read_differently: different.length, which: different };
fs.writeFileSync(path.join(ROOT, 'evals/results/reading-check.json'), `${JSON.stringify(result, null, 1)}\n`); console.log(`${texts.size} different texts, ${different.length} read differently`); for (const d of different) console.log(`${d.before} -> ${d.now}  ${d.text}`);
