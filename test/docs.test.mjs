import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openRegistry } from '../src/registry.mjs';
import { DOCS } from '../src/docs.mjs';
import { WRITTEN, figures, loadWeek } from '../market/results.mjs';
const ROOT = path.join(import.meta.dirname, '..');

test('OFFER.md and RULES.md say what the registry says', () => {
  const registry = openRegistry(path.join(ROOT, 'registry'));
  for (const [file, write] of Object.entries(DOCS)) assert.equal(fs.readFileSync(path.join(ROOT, file), 'utf8'), write(registry), `${file} is out of date: run npm run docs`);
});
test('every rule, price and claim of the registry is in the documents', () => {
  const registry = openRegistry(path.join(ROOT, 'registry')), offer = DOCS['OFFER.md'](registry), rules = DOCS['RULES.md'](registry);
  for (const r of registry.owner().rules) assert.ok(rules.includes(r.text), r.id);
  for (const p of registry.products()) { for (const v of Object.values(p.prices)) assert.ok(offer.includes(`${p.currency} ${v} |`)); for (const e of p.evidence) assert.ok(offer.includes(e.claim), e.id); for (const l of p.limits) assert.ok(offer.includes(l)); }
});
test('RESULTS.md and AUTONOMY.md are what the files of the submitted week give', () => {
  const week = loadWeek(ROOT), registry = openRegistry(path.join(ROOT, 'registry'));
  for (const [file, write] of Object.entries(WRITTEN)) assert.equal(fs.readFileSync(path.join(ROOT, file), 'utf8'), write(week, registry), `${file} is out of date: run npm run results`);
});
test('the submitted week adds up: its own totals are the sums of its traces', () => {
  const week = loadWeek(ROOT), f = figures(week), s = week.summary;
  assert.ok(Math.abs(f.total - s.usd.total) < 1e-6); assert.equal(f.out.length, s.messages); assert.equal(f.orders.length, s.orders); assert.equal(f.twice, 0); assert.equal(f.after.reduce((n, o) => n + o.later, 0), 0);
});
