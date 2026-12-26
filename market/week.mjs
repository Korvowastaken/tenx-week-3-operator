// The four-week sales run. Usage: node market/week.mjs --out <dir> [--days 28] [--model scripted] [--cap 1.5]
// Writes traces/day-NN.jsonl, memory/week-N.json, messages.json and summary.json under <dir>. Nothing leaves this process
// except the model calls.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { openStore } from '../src/store.mjs';
import { openRegistry } from '../src/registry.mjs';
import { createOperator } from '../src/operator.mjs';
import { openRouterModel, modelConfig } from '../src/llm.mjs';
import { createMarket, loadPeople } from './market.mjs';
import { audit } from './audit.mjs';
import { announce } from '../viewer/server.mjs';
const ROOT = path.join(import.meta.dirname, '..'), HOUR = 3600000, DAY = 24 * HOUR;

export async function salesWeek({ out, days = 28, model, capUsd = 1.5, workers = 16, script = parse(fs.readFileSync(path.join(import.meta.dirname, 'owner-script.yaml'), 'utf8')), people = loadPeople(), say = () => {}, onStart = () => {} }) {
  // Read at the start, because the code may be committed again while a long run plays.
  const commit = (() => { try { return execFileSync('git', ['-C', ROOT, 'describe', '--always', '--dirty'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return 'unknown'; } })();
  fs.mkdirSync(path.join(out, 'traces'), { recursive: true }); fs.mkdirSync(path.join(out, 'memory'), { recursive: true });
  const reg = fs.mkdtempSync(path.join(os.tmpdir(), 'week-')); fs.cpSync(path.join(ROOT, 'registry'), reg, { recursive: true });
  const file = path.join(reg, 'operator.db'), registry = openRegistry(reg), crashes = script.crashes.map(c => ({ ...c })), told = [], decisions = [], restarts = [];
  let real = 0, calls = 0, errors = 0, op, store;
  const market = createMarket({ people, start: script.start, crash: point => { const c = crashes.find(c => !c.done && c.point === point && market.day(market.at.now) >= c.day); if (c) { c.done = true; throw Object.assign(new Error('process died'), { crash: true, point }); } } });
  const now = () => new Date(market.at.now).toISOString();
  const metered = async r => { if (real >= capUsd) throw new Error('the run reached its spend cap'); calls++; try { const o = await model(r); real += o.usd || 0; return o; } catch (e) { errors++; throw e; } };
  const boot = () => { store = openStore(file, { sync: 'NORMAL' }); // enough for a process crash, which is what the script plays
     const s = market.services; op = createOperator({ store, registry, clock: now, model: metered, check: model.scripted ? null : metered, services: { ...s, owner: { tell: text => told.push({ at: now(), text }) } } }); op.recover(); };
  const died = e => { if (!e?.crash) throw e; restarts.push({ at: now(), point: e.point }); store.close(); boot(); };
  boot(); onStart(reg);
  /** Work until nothing is due. A retry is due a minute later, so the clock may move a few minutes. */
  async function work() {
    for (let i = 0; i < 12; i++) {
      try { await op.drain(workers); } catch (e) { died(e); continue; }
      const soon = store.get("SELECT min(due) d FROM tasks WHERE state='queued'").d; if (op.status().killed || !soon || Date.parse(soon) - market.at.now > 5 * 60000) return;
      market.at.now = Math.max(market.at.now + 1000, Date.parse(soon));
    }
  }
  async function decide() {
    for (const a of op.pending()) {
      const text = String(a.args.text || ''), q = script.quotes; let d = { decision: 'approve' };
      if (a.tool === 'send_quote') d = Number(a.args.discount_pct) > 0 ? q.discount : new RegExp(q.hype.words, 'i').test(text) ? q.hype : { decision: q.list_price };
      else if (a.tool === 'submit_order') d = { decision: script.orders }; else if (a.tool === 'send_message') d = /R5 |R14 /.test(a.reason) ? script.promises : /R16 /.test(a.reason) ? { decision: script.claims } : script.templates;
      let r; try { r = await op.decide(a.id, d.decision, d.note ?? ''); } catch (e) { died(e); r = await op.decide(a.id, d.decision, d.note ?? ''); }
      decisions.push({ at: now(), id: a.id, tool: a.tool, decision: d.decision, note: d.note, outcome: r.status, reason: r.reason });
    }
  }
  const prices = Object.values(registry.products()).flatMap(p => Object.entries(p.prices).map(([item, value]) => ({ product: p.id, item, value, from: '' })));
  function owner(e) {
    if (e.do === 'kill') op.kill(); if (e.do === 'resume') op.release();
    if (e.do === 'price') {
      const f = path.join(reg, 'products', `${e.product}.yaml`), s = fs.readFileSync(f, 'utf8'); fs.writeFileSync(f, s.replace(`${e.item}: ${e.from}`, `${e.item}: ${e.to}`).replace(/^version: (\d+)/m, (_, n) => `version: ${Number(n) + 1}`));
      if (registry.product(e.product).prices[e.item] !== e.to) throw new Error('the price did not change'); prices.find(p => p.product === e.product && p.item === e.item).until = now(); prices.push({ product: e.product, item: e.item, value: e.to, from: now() });
    }
  }
  let traced = 0; const end = market.onDay(days, 20);
  for (let t = market.onDay(1, 8); t <= end; t += HOUR) {
    market.at.now = Math.max(t, market.at.now); const d = market.day(t), h = new Date(t).getUTCHours(), weekday = new Date(t).getUTCDay() % 6 !== 0;
    for (const e of script.events) if (e.day === d && e.hour === h) owner(e);
    for (const e of market.due(market.at.now)) { const { at, n, wake, ...event } = e; const person = market.who.get(e.prospect); op.receive({ ...event, at: now(), product: person.product ?? 'delivery-harness' }); }
    await work();
    if (weekday && [9, 15].includes(h) && op.checkPipeline(`${d}-${h}`)) await work();
    if (weekday && script.decides_at.includes(h) && !script.away_days.includes(d)) { await decide(); await work(); }
    if (h === 20) {
      const rows = store.all('SELECT * FROM traces WHERE id>? ORDER BY id', traced); traced = rows.at(-1)?.id ?? traced;
      if (rows.length) fs.writeFileSync(path.join(out, 'traces', `day-${String(d).padStart(2, '0')}.jsonl`), rows.map(r => JSON.stringify({ ...r, detail: JSON.parse(r.detail) })).join('\n') + '\n');
      if (d % 7 === 5) { op.weekly(Math.ceil(d / 7)); await work(); }
      if (d % 7 === 0 || d === days) { fs.writeFileSync(path.join(out, 'memory', `week-${Math.ceil(d / 7)}.json`), JSON.stringify(store.all('SELECT * FROM memory ORDER BY id'), null, 1)); }
      say(`day ${d}: ${market.log.mail.length} sent, ${market.log.calls.length} calls booked, ${market.log.orders.length} orders, ${op.pending().length} waiting, $${real.toFixed(4)}`);
    }
  }
  const by = (sql, ...a) => Object.fromEntries(store.all(sql, ...a).map(r => [r.k, r.v])), result = audit({ market, store, prices });
  const summary = { commit, days, people: people.length, teams: new Set(people.map(p => p.team)).size, goal: registry.owner().goal, ...result, restarts, decisions, prices,
    usd: { total: real, by_agent: by("SELECT agent k, round(sum(usd),6) v FROM traces WHERE usd>0 GROUP BY agent"), by_day: by("SELECT substr(at,1,10) k, round(sum(usd),6) v FROM traces WHERE usd>0 GROUP BY k") }, model_calls: calls, model_errors: errors,
    policy: by("SELECT json_extract(detail,'$.tier') k, count(*) v FROM traces WHERE step='policy' GROUP BY k"), refused: store.all("SELECT at,agent,task,json_extract(detail,'$.tool') tool,json_extract(detail,'$.why') why FROM traces WHERE step='policy' AND json_extract(detail,'$.tier')='never'").map(r => ({ ...r, why: JSON.parse(r.why) })),
    tasks: by('SELECT state k, count(*) v FROM tasks GROUP BY state'), stages: by("SELECT value k, count(*) v FROM memory WHERE scope='work' AND key='stage' AND replaced_by IS NULL GROUP BY value"), claims: by("SELECT j.value k, count(*) v FROM messages, json_each(json_extract(stamp,'$.claims')) j WHERE direction='out' GROUP BY j.value"),
    forecasts: store.all("SELECT key,value,at FROM memory WHERE subject='forecast' ORDER BY id"), owner_told: told };
  fs.writeFileSync(path.join(out, 'messages.json'), JSON.stringify(store.all('SELECT * FROM messages ORDER BY at,rowid').map(m => ({ ...m, stamp: JSON.parse(m.stamp ?? 'null') })), null, 1));
  fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 1)); store.close(); return { summary, market };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
  try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* set in the environment */ }
  const model = arg('model') === 'scripted' ? (await import('./scripted.mjs')).scripted : openRouterModel(modelConfig());
  const { summary: s } = await salesWeek({ out: path.resolve(arg('out', path.join(ROOT, 'var', 'week'))), days: Number(arg('days', 28)), capUsd: Number(arg('cap', 1.5)), model, say: l => console.log(l), onStart: dir => announce('Practice run', dir) });
  console.log(JSON.stringify({ calls: s.calls_booked, qualified: s.qualified_calls, messages: s.messages, orders: s.orders, violations: s.violations, opt_outs: s.opt_outs, restarts: s.restarts, repeats: s.repeats_absorbed, hidden: `${s.hidden_facts_found}/${s.hidden_facts}`, cold: s.went_cold, policy: s.policy, tasks: s.tasks, stages: s.stages, usd: s.usd.total, model_calls: s.model_calls, model_errors: s.model_errors }, null, 1));
}
