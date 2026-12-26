// Builds the run viewer: one HTML file that opens with a double click. Usage:
//   npm run view                      the recorded runs in runs/
//   npm run view -- --live            the session the service is running now
//   npm run view -- <folder> ...      any run or session folder
// To watch a run as it happens, use npm run dev.
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from '../src/store.mjs';
import { load, story } from './story.mjs';
import { grades, sessionNames, times, typeOf } from './names.mjs';
const ROOT = path.join(import.meta.dirname, '..'), args = process.argv.slice(2), live = args.includes('--live'), given = args.filter(a => !a.startsWith('--'));
let dirs = given.map(d => path.resolve(d)), home = path.resolve(process.env.OPERATOR_HOME || path.join(ROOT, 'var'));
if (live) { const id = openStore(path.join(home, 'desk.db')).kv('current'); if (!id) { console.log('No session is open. Without --live you get the recorded runs.'); process.exit(1); } dirs = [path.join(home, 'sessions', id.replace(/[^\w.-]/g, '_'))]; }
if (!dirs.length) dirs = fs.readdirSync(path.join(ROOT, 'runs')).filter(d => fs.existsSync(path.join(ROOT, 'runs', d, 'summary.json'))).sort().reverse().map(d => path.join(ROOT, 'runs', d));
const names = sessionNames(home), runs = dirs.map(d => { const s = story(load(d)); return { ...s, name: names.get(path.basename(d)) ?? s.name, type: typeOf(names.get(path.basename(d))), grade: grades(home)[path.basename(d)], took: times(home).get(path.basename(d)) }; }), json = JSON.stringify(runs), out = path.join(home, 'viewer'), page = fs.readFileSync(path.join(import.meta.dirname, 'page.html'), 'utf8');
fs.mkdirSync(out, { recursive: true });
const file = path.join(out, 'viewer.html');
fs.writeFileSync(file, page.replace('/*DATA*/', () => `const DATA = ${json.replace(/</g, '\\u003c')};`));
console.log(`${file}\n${runs.map(r => `${r.name}: ${r.customers.length} customers, ${r.events.length} events`).join('\n')}`);
