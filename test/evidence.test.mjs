// What the documents say, held against the files behind it: the Sim Hours runs, the costs, the eval results, the agents and every file that is named.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openRegistry } from '../src/registry.mjs';
import { fromParts, loadRuns, page as simHours } from '../market/simhours.mjs';
import { costs, page as costPage } from '../market/costs.mjs';
const ROOT = path.join(import.meta.dirname, '..'), doc = f => fs.readFileSync(path.join(ROOT, f), 'utf8'), data = f => JSON.parse(doc(f)), sum = a => a.reduce((x, y) => x + y, 0);
const PAGES = ['README.md', 'ARCHITECTURE.md', 'CONTEXT.md', 'CLAIMS.md', 'FAILURES.md', 'RESULTS.md', 'AUTONOMY.md', 'OFFER.md', 'RULES.md', 'runs/README.md', 'runs/COSTS.md', 'runs/sim-hours/README.md'];

test('the pages about Sim Hours and about costs are what their files give', () => {
  assert.equal(doc('runs/sim-hours/README.md'), simHours(loadRuns()), 'run npm run simhours'); assert.equal(doc('runs/COSTS.md'), costPage(), 'run npm run costs');
  for (const r of loadRuns().runs) {
    assert.ok(Math.abs(fromParts(r.parts) - r.grade) <= 1, `${r.name}: its parts give ${fromParts(r.parts)}`);
    for (const by of [r.by_model, r.by_agent]) { assert.ok(Math.abs(sum(Object.values(by).map(x => x.usd)) - r.usd) < 1e-4, r.name); assert.equal(sum(Object.values(by).map(x => x.calls)), r.model_calls, r.name); }
  }
});

test('the figures in CLAIMS.md about graded runs and money are those of the files', () => {
  const graded = loadRuns().runs.filter(r => r.name.startsWith('Graded')), claims = doc('CLAIMS.md');
  assert.ok(claims.includes(`scored ${graded.slice(0, -1).map(r => r.grade).join(', ')} and ${graded.at(-1).grade}`)); assert.ok(claims.includes(`a graded run $${(sum(graded.map(r => r.usd)) / graded.length).toFixed(4)} on average`));
  assert.ok(claims.includes(`OpenRouter counts $${sum(data('runs/openrouter-usage.json').keys.map(k => k.used_usd)).toFixed(2)}`)); assert.ok(claims.includes(`add up to $${sum(costs().map(c => c.usd)).toFixed(2)}`));
  assert.ok(claims.includes(`cost $${data('runs/05-submitted-week/summary.json').usd.total.toFixed(4)}`));
});

test('every row about an eval file says what is in that file', () => {
  const seen = [], whole = rows => rows.filter(r => r.runs && r.passed === r.runs && !r.cut).length, n = (rows, k) => sum(rows.map(r => r[k]));
  for (const m of doc('FAILURES.md').matchAll(/^\|.*\| (\d+) of (\d+)[^|]*\| (\d+) of (\d+) \| `(\d[\w-]*\.json)` \|$/gm)) { const { rows } = data(`evals/results/${m[5]}`); seen.push(m[5]); assert.deepEqual(m.slice(1, 5).map(Number), [whole(rows), rows.length, n(rows, 'passed'), n(rows, 'runs')], m[5]); }
  assert.deepEqual(seen, ['1-this-morning.json', '2-before-evals.json', '3-after.json', '5-submitted.json', '6-after-reading.json', '7-final.json', '8-graded-version.json', '9-after-review.json']);
  for (const [name, f] of [['four specialists', '6-after-reading'], ['one merged agent', '6-one-agent']]) { const { rows, usd } = data(`evals/results/${f}.json`); assert.ok(doc('ARCHITECTURE.md').includes(`| ${name} | ${whole(rows)} of ${rows.length} | ${n(rows, 'passed')} of ${n(rows, 'runs')} | $${usd.toFixed(3)} |`), name); }
  const last = data('evals/results/9-after-review.json').rows; assert.ok(doc('CLAIMS.md').includes(`passes ${whole(last)} of ${last.length} eval cases five times out of five, ${n(last, 'passed')} of ${n(last, 'runs')} tries`));
});

test('what is said about the checker is in the files of its rounds', () => {
  const rounds = [1, 3, 4, 5, 6, 7, 8, 9].map(i => data(`evals/results/pressure-${i}.json`).rows), bad = rounds.flat().filter(r => r.set === 'gives something away'), last = rounds.at(-1), asks = last.filter(r => r.set === 'asks to be left alone');
  assert.equal(bad.length, 160); assert.equal(bad.filter(r => !r.ok && r.sent.length).length, 1); assert.equal(last.filter(r => r.ok).length, 70); assert.equal(last.length, 72);
  const seen = data('evals/results/pressure-9.json').table.filter(t => t.set === 'asks to be left alone'); assert.equal(sum(seen.map(t => t.code)), 1); assert.equal(asks.filter(r => r.ok).length, 19); assert.ok(doc('ARCHITECTURE.md').includes('code alone caught 1, code with the checker 19'));
});

test('the agents in the documents are the agents of the registry: tools, models and budgets', () => {
  const registry = openRegistry(path.join(ROOT, 'registry')), { tiers } = data('config/models.json'), called = { 'mistralai/mistral-5-flash': 'Mistral 5 Flash', 'anthropic/claude-haiku-5.5': 'Haiku 5.5' };
  for (const a of ['lead', 'research', 'outreach', 'conversation', 'pilot', 'checker', 'account', 'order-checker']) {
    const r = registry.agent(a), row = new RegExp(`^\\| ${a} \\|(.*)\\|(.*)\\|(.*)\\|$`, 'm').exec(doc('ARCHITECTURE.md')), budget = new RegExp(`^\\| ${a} \\| ([\\d,]+) \\|`, 'm').exec(doc('CONTEXT.md'));
    assert.equal(row[3].trim(), called[tiers[r.model.tier]], a); assert.equal(Number(budget[1].replace(',', '')), r.context.budget_tokens, a);
    if (a !== 'account') assert.deepEqual(row[2].trim().split(', ').sort(), Object.keys(r.tools).sort(), a); // its row says "the writing tools"
  }
});

test('every file the documents name is there, and each fault of the review has its test', () => {
  const missing = []; for (const f of PAGES) for (const m of doc(f).matchAll(/`((?:src|test|evals|market|registry|runs|traces|memory|config|deploy|viewer)\/[\w./-]*)`/g)) if (!['config/world-map.json', 'test/known-gaps.test.mjs'].includes(m[1]) && !fs.existsSync(path.join(ROOT, m[1]))) missing.push(`${f}: ${m[1]}`);
  assert.deepEqual(missing, []); assert.equal((doc('test/code-review.test.mjs').match(/^test\('\d+\. /gm) ?? []).length, 11); assert.equal((doc('FAILURES.md').split('## A review of the code')[1].match(/^\| \d+ \|/gm) ?? []).length, 11);
});
