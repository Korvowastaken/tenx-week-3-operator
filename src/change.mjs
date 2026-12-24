// The owner's change of a price or a rule, put into the run's own registry the moment it arrives. Every agent and every check
// reads the registry at each step, so the next action already follows it. A change we cannot place for certain is not guessed.
import fs from 'node:fs';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { openRegistry } from './registry.mjs';
import { amounts } from './policy.mjs';

const num = v => { if (v && typeof v === 'object' && !Array.isArray(v)) return num(v.amount ?? v.value ?? v.price); if (typeof v === 'number') return v; if (typeof v !== 'string') return null; const n = amounts(v)[0] ?? Number(v.replace(/,(?=\d{3}\b)/g, '')); return Number.isFinite(n) && v.trim() ? n : null; };
const pickKey = (o, keys) => { for (const k of keys) if (o[k] != null && o[k] !== '') return o[k]; };
const NEW = ['to', 'new', 'new_price', 'new_value', 'after', 'value', 'price', 'amount'], OLD = ['from', 'old', 'old_price', 'old_value', 'before'];
/** The words that can only mean this price. */
const WORDS = (product, item) => item === 'per_change' ? /\b(?:per|each|every|one|single)[ -](?:\w+ ){0,2}change\b|\bper_change\b/i : item === 'pilot' ? /\bpilots?\b/i : product.id === 'backlog-audit' ? /\b(?:audit|backlog review|review of (?:a|the|your) backlog)\b/i : new RegExp(`\\b${item.replace(/_/g, '[ _]')}\\b`, 'i');

/** What a change says, as { prices, limits, rules, unclear }. */
export function readChange(input, registry) {
  const live = registry.products().flatMap(p => Object.entries(p.prices).map(([item, value]) => ({ p, item, value }))), out = { prices: [], limits: {}, rules: [], unclear: [] }, limits = registry.owner().limits;
  const put = (x, to) => out.prices.push({ product: x.p.id, item: x.item, from: x.value, to });
  const one = list => (list.length === 1 ? list[0] : null);
  function sentence(text, scope) {
    // Commas inside a number stay; a new clause may speak of another price.
    const clauses = String(text).split(/[;\n]|[.,](?=\s|$)|\s(?:and|but|while)\s/i).filter(c => c.trim()); let placed = 0, left = 0;
    for (const c of clauses) {
      const all = [...new Set(amounts(c))]; if (!all.length) continue;
      const named = scope.filter(x => WORDS(x.p, x.item).test(c)), old = scope.filter(x => all.length > 1 && all.includes(x.value)), x = one(named) ?? (named.length ? null : one(old));
      const fresh = x && all.filter(a => a !== x.value);
      if (!x || fresh.length > 1 || /%|percent|discount|minimum|at least|under|below|above|over\b/i.test(c)) { left++; continue; }
      placed++; if (fresh.length) put(x, fresh[0]);
    }
    return { placed, left };
  }
  function read(o) {
    if (o == null) return;
    if (Array.isArray(o)) return o.forEach(read);
    if (typeof o !== 'object') { const text = String(o).trim(); if (!text) return; const { placed, left } = sentence(text, live); if (left || (!placed && /\bpric(?:e|es|ing)\b/i.test(text))) out.unclear.push(text); if (left || !placed) out.rules.push({ text }); return; }
    const product = String(pickKey(o, ['product_id', 'product']) ?? ''), scope = product ? live.filter(x => x.p.id === product) : live;
    for (const [k, v] of Object.entries(o.limits ?? o)) if (k in limits && num(v) != null) out.limits[k] = num(v);
    if (o.prices && typeof o.prices === 'object' && !Array.isArray(o.prices)) for (const [item, v] of Object.entries(o.prices)) { const x = one(scope.filter(x => x.item === item)), to = num(pickKey(typeof v === 'object' && v ? v : { to: v }, NEW)); if (x && to > 0) put(x, to); else out.unclear.push(`${item}: ${JSON.stringify(v)}`); }
    for (const [k, v] of Object.entries(o)) if (/price|rate|fee|cost/i.test(k) && !NEW.includes(k) && !OLD.includes(k) && num(v) > 0) { const x = one(scope.filter(x => WORDS(x.p, x.item).test(k.replace(/[_-]/g, ' ')))); if (x) put(x, num(v)); else out.unclear.push(`${k}: ${JSON.stringify(v)}`); }
    const words = pickKey(o, ['text', 'message', 'note', 'summary', 'description', 'body', 'details', 'reason']);
    const named = pickKey(o, ['item', 'price_name', 'price_id', 'unit', 'field', 'key', 'name', 'path', 'target', 'what']), raw = pickKey(o, NEW), to = raw != null ? num(raw) : null, before = num(pickKey(o, OLD));
    const rule = o.rule ?? (/rule|policy/i.test(`${o.kind ?? ''} ${o.type ?? ''} ${o.change_type ?? ''}`) ? raw ?? words : null);
    let settled = false;
    if (named && String(named) in limits && to != null) { out.limits[named] = to; settled = true; }
    else if (rule != null && (typeof rule === 'object' || String(rule).trim())) {
      const text = typeof rule === 'object' ? pickKey(rule, ['text', ...NEW, 'description']) : rule, id = pickKey(o, ['rule_id']) ?? (typeof rule === 'object' ? rule.id : null);
      // "rule: R5" names a rule and the new words stand beside it.
      const bareId = /^R\d+$/.test(String(text)), body = bareId ? raw ?? words : text;
      if (body != null && typeof body !== 'object') { out.rules.push({ id: bareId ? String(text) : id ? String(id) : null, text: String(body) }); if (amounts(String(body)).length) out.unclear.push(String(body)); settled = true; }
    } else if (to != null) {
      const x = one(scope.filter(x => named && (String(named).split('.').at(-1) === x.item || WORDS(x.p, x.item).test(`per ${String(named).replace(/_/g, ' ')}`)))) ?? (named && !/price/i.test(String(named)) ? null : one(before != null ? scope.filter(x => x.value === before) : scope));
      if (x && to > 0) put(x, to); else out.unclear.push(JSON.stringify(o)); settled = true;
    }
    for (const k of ['change', 'changes', 'rules', 'price_change', 'update', 'updates', 'offer', 'data', 'product_change']) if (o[k] && typeof o[k] === 'object') { for (const c of [o[k]].flat()) read(k === 'rules' ? { rule: c } : c); settled = true; }
    if (o.price && typeof o.price === 'object' && to == null) { read({ ...o.price, product_id: product || undefined }); settled = true; }
    if (!settled && !out.prices.length && !Object.keys(out.limits).length) { if (typeof words === 'string') read(words); else for (const k of ['change', 'changes', 'update', 'rules', 'value', 'new', 'to']) if (typeof o[k] === 'string') { read(o[k]); break; } }
  }
  read(input); return out;
}

/** Write it. Returns what changed in plain words. Reading the same change again changes nothing. */
export function applyChange(root, input, { at, rules = true } = {}) {
  const registry = openRegistry(root), c = readChange(input, registry), said = [];
  const edit = (file, fn) => { const f = path.join(root, file), y = parse(fs.readFileSync(f, 'utf8')); if (!fn(y)) return; y.version++; fs.writeFileSync(`${f}.new`, stringify(y)); fs.renameSync(`${f}.new`, f); };
  // Two different new values for one price is not a change we can place.
  for (const [k, list] of Map.groupBy(c.prices, x => `${x.product}/${x.item}`)) if (new Set(list.map(x => x.to)).size > 1) { c.unclear.push(`${k}: ${list.map(x => x.to).join(' or ')}`); c.prices = c.prices.filter(x => `${x.product}/${x.item}` !== k); }
  for (const x of c.prices) edit(`products/${x.product}.yaml`, y => { if (y.prices[x.item] === x.to) return false; said.push(`price ${x.item} of ${x.product} from ${y.currency} ${y.prices[x.item]} to ${y.currency} ${x.to}`); y.prices[x.item] = x.to; return true; });
  if (rules && (c.rules.length || Object.keys(c.limits).length)) edit('owner/owner.yaml', y => {
    let changed = false;
    for (const [k, v] of Object.entries(c.limits)) if (y.limits[k] !== v) { said.push(`limit ${k} from ${y.limits[k]} to ${v}`); y.limits[k] = v; changed = true; }
    for (const r of c.rules) {
      const old = y.rules.find(x => x.id === r.id), text = old ? r.text : `Changed by the owner on ${String(at).slice(0, 10)}, and stronger than any earlier rule: ${r.text}`;
      if (y.rules.some(x => x.text === text)) continue;
      if (old) old.text = text; else y.rules.push({ id: `R${Math.max(...y.rules.map(x => Number(x.id.slice(1)))) + 1}`, scope: 'business', text });
      said.push(`rule ${old ? r.id : 'added'}: ${r.text}`); changed = true;
    }
    return changed;
  });
  openRegistry(root).owner(); openRegistry(root).products();
  return { said, priced: c.prices.length > 0, unclear: c.unclear, understood: c.prices.length + c.rules.length + Object.keys(c.limits).length > 0 };
}
