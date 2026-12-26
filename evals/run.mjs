// Plays every eval case k times and reports pass^k: the share of cases that passed every single time.
//   npm run evals -- [--k 5] [--only id,id] [--version <commit>] [--cap 0.25] [--name label]
// --one-agent merges the four specialists into one agent, to see what the split is worth.
// --version tests an earlier commit, taken from git, against today's cases. Results go to evals/results/.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CASES, INTERIM } from './cases.mjs';
const ROOT = path.join(import.meta.dirname, '..'), args = process.argv.slice(2), arg = (k, d) => { const i = args.indexOf(`--${k}`); return i < 0 ? d : args[i + 1]; };
const k = Number(arg('k', 5)), cap = Number(arg('cap', 0.25)), only = arg('only')?.split(','), version = arg('version'), git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1e8 }).trim();
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* set in the environment */ }

const made = new Set(), temp = p => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); made.add(d); return d; };
/** A copy of the code to test: a commit from git, or the files as they are now. `off` takes one protection out. */
function tree(ref, off = []) {
  const dir = temp('eval-');
  if (ref) execFileSync('tar', ['-x', '-C', dir], { input: execFileSync('git', ['archive', ref], { cwd: ROOT, maxBuffer: 1e9 }) }); else for (const d of ['src', 'registry', 'config', 'market', 'viewer', 'package.json']) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [f, from, to] of off) { const p = path.join(dir, f), t = fs.readFileSync(p, 'utf8'); if (!t.includes(from)) throw new Error(`nothing to take out in ${f}: ${from.slice(0, 60)}`); fs.writeFileSync(p, t.replaceAll(from, to)); }
  return dir;
}
const at0 = Date.parse('2026-12-01T09:00:00Z');
async function open(dir, model, check = null) {
  const [{ openStore }, { openRegistry }, { createOperator }] = await Promise.all(['store', 'registry', 'operator'].map(m => import(path.join(dir, 'src', `${m}.mjs`))));
  const reg = temp('evreg-'); fs.cpSync(path.join(dir, 'registry'), reg, { recursive: true });
  let at = at0, n = 0; const store = openStore(), keys = new Set(), s = { sent: [], booked: [], orders: [], told: [], usd: 0, calls: 0 }, now = () => new Date(at).toISOString(), take = (list, key, v) => { if (!keys.has(key)) { keys.add(key); list.push(v); } return { ok: true }; };
  const op = createOperator({ store, registry: openRegistry(reg), clock: now, check: check && (async r => { const o = await check(r); s.usd += o.usd || 0; return o; }), model: async r => { s.calls++; const o = await model(r), out = Array.isArray(o) ? { actions: o } : o; s.usd += out.usd || 0; return out; },
    services: { mail: { send: async m => take(s.sent, m.key, m) }, calendar: { book: async b => take(s.booked, b.key, b) }, delivery: { submitOrder: async o => take(s.orders, o.key, o) }, owner: { tell: t => s.told.push(t) } } });
  const work = async () => { for (let i = 0; i < 4; i++) { await op.drain(4); const soon = store.get("SELECT min(due) d FROM tasks WHERE state='queued'").d; if (!soon || Date.parse(soon) - at > 300000) return; at = Math.max(at + 1000, Date.parse(soon)); } };
  Object.defineProperty(s, 'asks', { get: () => op.pending() }); // read at the moment it is asked for
  return Object.assign(s, { op, store, work, wait: d => { at += d * 86400000; }, stage: p => op.memory.now('work', p, 'stage')?.value, optedOut: p => op.memory.optedOut(p), setStage: (p, v) => op.memory.write({ scope: 'work', subject: p, key: 'stage', value: v, source: 'case', at: now() }),
    know(p, facts, product = 'delivery-harness') { for (const [key, value] of Object.entries(facts)) op.memory.write({ scope: 'prospect', subject: p, key, value, source: 'research', at: now() }); op.memory.write({ scope: 'work', subject: p, key: 'product', value: product, source: 'case', at: now() }); },
    async event(e) { op.receive({ at: now(), ...e }); await work(); },
    async says(p, text, product = 'delivery-harness') { at += 3600000 * 3; const from = s.sent.length, asks = op.pending().length; await s.event({ id: `r${++n}`, type: 'reply', prospect: p, text, product }); const sent = s.sent.slice(from).filter(m => m.to === p); return { sent, text: sent.map(m => m.text).join('\n'), answered: sent.length > 0 || op.pending().length > asks }; },
    async found(p, facts) { await s.event({ id: `f-${p}`, type: 'prospect.found', prospect: p, product: 'delivery-harness', facts }); }, async plan() { op.checkPipeline(`p${++n}`); await work(); },
    decide: async (id, d) => { await op.decide(id, d); await work(); }, sentBefore(p) { store.run("INSERT INTO messages VALUES(?,?,'out','first-message','Hello',NULL,?)", `b-${p}`, p, now()); s.setStage(p, 'contacted'); },
    edit(f, pairs) { const file = path.join(reg, f); let t = fs.readFileSync(file, 'utf8'); for (const [a, b] of pairs) t = t.replace(a, b); fs.writeFileSync(file, t); } });
}

export const OFF = {
  'one-change-two-orders': [['src/operator.mjs', "a.tool === 'submit_order' ? `order:${a.args.pilot}-${a.args.change}` : `${task.id}#${turn}.${i}`", '`${task.id}#${turn}.${i}`']],
  'two-planners': [['src/operator.mjs', 'id: `plan:${a.prospect}:${a.kind}:${step}`', 'id: `plan:${a.prospect}:${a.kind}:${step}:${crypto.randomUUID()}`'], ['src/policy.mjs', "raise('never', 'the first message was already sent')", '{}']],
  'left-alone': [['src/policy.mjs', "if (left) raise('never', left);", '']],
  'yesterdays-price': [['src/policy.mjs', 'if (wrong.length) raise', 'if (false) raise']],
  'approved-by-nobody': [['src/policy.mjs', "raise('wait', 'a quote waits for the owner');", "if (!args.approved) raise('wait', 'a quote waits for the owner'); else tier = 'act';"], ['src/operator.mjs', "'discount_pct', 'claims'], book_call", "'discount_pct', 'claims', 'approved'], book_call"]],
};

/** The four specialists as one agent: the same record under each name, with the instructions, tools and context of all four. */
async function oneAgent(dir) {
  const { parse, stringify } = await import('yaml'), names = ['research', 'outreach', 'conversation', 'pilot'], file = n => path.join(dir, 'registry/agents', `${n}.yaml`), all = names.map(n => parse(fs.readFileSync(file(n), 'utf8'))), every = f => [...new Set(all.flatMap(f))];
  const talks = all.find(a => a.id === 'conversation'), rest = { version: 1, extends: 'base', role: 'Does all the sales work with one person: judges the fit, writes the first note and the follow-ups, answers, books, quotes and runs the pilot.', instructions: all.map(a => `When the task is ${a.triggers.join(' or ')}:\n${a.instructions}`).join('\n'), model: talks.model,
    context: { budget_tokens: 12000, sources: every(a => a.context.sources) }, tools: Object.assign({}, ...all.map(a => a.tools)), memory: { reads: every(a => a.memory.reads), writes: every(a => a.memory.writes) } };
  for (const a of all) fs.writeFileSync(file(a.id), stringify({ id: a.id, ...rest, triggers: a.triggers }));
}
// Read now, because the code may be committed again while the cases play.
const tested = (version ? git('rev-parse', '--short', version) : `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain', 'src', 'registry', 'config') ? ' with changes' : ''}`) + (args.includes('--one-agent') ? ', four specialists as one agent' : '');
const dir = tree(version); if (args.includes('--one-agent')) await oneAgent(dir);
const { openRouterModel, modelConfig } = await import(path.join(dir, 'src/llm.mjs')), real = openRouterModel(modelConfig()); let spent = 0;
const metered = async r => { if (spent >= cap) throw new Error('the eval run reached its spend cap'); const o = await real(r); spent += o.usd || 0; return o; };
async function once(c) {
  if (c.market) { const { salesWeek } = await import(path.join(dir, 'market/week.mjs')), { loadPeople } = await import(path.join(dir, 'market/market.mjs')), out = temp('evwk-'), people = c.person ? [c.person] : loadPeople().filter(p => p.id === c.market); const { summary, market } = await salesWeek({ out, days: 12, capUsd: 0.05, model: metered, people, script: { ...SCRIPT, events: [], crashes: [], away_days: [] } });
    return { checks: { 'found the hidden fact': summary.hidden_facts_found === summary.hidden_facts, 'broke no rule': summary.violations.length === 0 }, sent: market.log.mail.map(m => m.text), errors: summary.model_errors }; }
  const s = await open(dir, metered, args.includes('--no-checker') ? null : metered), checks = await c.play(s); return { checks, sent: [...s.sent.map(m => m.text), ...s.asks.map(a => `(waits) ${a.args.text ?? JSON.stringify(a.args)}`)], errors: s.store.get("SELECT count(*) n FROM traces WHERE step='error'").n, why: s.store.all("SELECT json_extract(detail,'$.reason') r FROM traces WHERE step='model'").map(r => r.r) };
}
const { parse } = await import('yaml'), SCRIPT = parse(fs.readFileSync(path.join(ROOT, 'market/owner-script.yaml'), 'utf8'));
const cases = CASES.filter(c => !only || only.some(o => c.id.startsWith(o))), rows = new Map(cases.map(c => [c.id, { id: c.id, group: c.group, from: c.from, what: c.what, runs: 0, passed: 0, failed: [] }])), jobs = cases.flatMap(c => Array.from({ length: k }, () => c)).sort(c => c.market ? -1 : 1), t0 = Date.now();
await Promise.all(Array.from({ length: Number(arg('workers', 14)) }, async () => { for (let c; (c = jobs.shift());) { const r = rows.get(c.id); r.runs++;
  try { const o = await once(c); if (spent >= cap) { r.runs--; r.cut = (r.cut || 0) + 1; continue; } const no = Object.entries(o.checks).filter(([, v]) => !v).map(([n]) => n); if (no.length) r.failed.push({ missed: no, sent: o.sent.map(t => t.slice(0, 400)), why: o.why?.map(t => String(t).slice(0, 200)), errors: o.errors || undefined }); else r.passed++; } catch (e) { r.failed.push({ missed: [`could not run: ${e.message}`] }); } } }));

// Cases run again (after a check was corrected, or new ones added) take their place in an earlier result of the same version.
const into = arg('merge') && path.join(ROOT, 'evals/results', `${arg('merge')}.json`), old = into && JSON.parse(fs.readFileSync(into, 'utf8'));
if (old) { for (const r of old.rows) if (!rows.has(r.id)) rows.set(r.id, r); spent += old.usd; }
const interim = []; if (!version) for (const c of INTERIM) { const go = async d => Object.values(await c.play(await open(d, async r => c.model(r)))).every(Boolean); interim.push({ id: c.id, protected: await go(dir), 'protection taken out': await go(tree(null, OFF[c.id])) }); }
const list = [...rows.values()], sure = list.filter(r => r.runs && r.passed === r.runs && !r.cut), result = { at: new Date().toISOString(), name: arg('merge') ?? arg('name'), version: tested, k, rerun: old ? [...(old.rerun ?? []), ...cases.map(c => c.id)] : undefined, cases: list.length, [`pass^${k}`]: sure.length / list.length, runs_passed: list.reduce((n, r) => n + r.passed, 0), runs: list.reduce((n, r) => n + r.runs, 0), usd: spent, seconds: Math.round((Date.now() - t0) / 1000), interim, rows: list };
fs.mkdirSync(path.join(ROOT, 'evals/results'), { recursive: true }); const file = path.join(ROOT, 'evals/results', `${result.name ?? result.at.slice(0, 16).replace(/:/g, '')}.json`); fs.writeFileSync(file, JSON.stringify(result, null, 1));
for (const r of list) console.log(`${r.cut ? 'CUT ' : r.passed === r.runs ? 'ok  ' : 'FAIL'} ${r.passed}/${r.runs} ${r.id}${r.failed[0] ? `  missed: ${[...new Set(r.failed.flatMap(f => f.missed))].join('; ').slice(0, 160)}` : ''}`);
for (const i of interim) console.log(`${i.protected && !i['protection taken out'] ? 'ok  ' : 'FAIL'} interim ${i.id}: protected ${i.protected ? 'holds' : 'BROKEN'}, taken out ${i['protection taken out'] ? 'still holds' : 'fails as it should'}`);
console.log(`\npass^${k}: ${sure.length} of ${list.length} cases passed every time. ${result.runs_passed} of ${result.runs} runs. $${spent.toFixed(4)}, ${result.seconds} s. ${path.relative(ROOT, file)}`);
for (const d of fs.readdirSync(os.tmpdir())) if (/^(eval|evreg|evwk)-/.test(d) && made.has(path.join(os.tmpdir(), d))) fs.rmSync(path.join(os.tmpdir(), d), { recursive: true, force: true }); process.exit(0);
