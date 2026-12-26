// The Market Week's world: a CRM, one channel for each person, open call slots, policy pages, and people to ask. What the
// market says is for sale becomes this run's own registry, so every agent and every check reads the market's offer, not ours.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parse, stringify } from 'yaml';

export const isMarket = tools => ['crm_list_leads', 'crm_upsert_lead', 'world_channel_send'].every(n => tools.some(t => t.name === n));
const slug = t => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const money = t => Number(String(t).replace(/,/g, ''));

/** The products and prices the owner's pages name: "- product-a: Name (what it is). Pilot price: $4,000 (400000 cents)." */
export function readOffer(pages) {
  const products = [], prices = {}, per = {}, evidence = [], limits = [];
  for (const { text } of pages) {
    for (const [, id, line] of text.matchAll(/^\s*[-*]\s*([a-z][\w-]*)\s*:\s*(.*\$\s?\d.*)$/gm)) {
      // A page may still show the earlier price beside the new one.
      const found = {}, rest = line.replace(/~~[^~]*~~|\(\s*(?:was|were|old|previously|formerly|before|until|instead of)\b[^)]*\)|\bfrom \$\s?[\d,.]*\d (?=to \$)|\$\s?[\d,.]*\d\s*(?:→|->|=>)\s*(?=\$)/gi, '');
      for (const m of rest.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)/g)) {
        // The words just before an amount name it. What stands in brackets is the same amount in cents.
        const before = rest.slice(0, m.index).replace(/\([^)]*\)/g, ' ').split(/[.;,]\s|\$\s?[\d,.]+(?:\s*\/\s*\w+)?/).at(-1), label = slug(before.replace(/\bpric(?:e|ed|ing)\b|\bnow\b|\bis\b|\bat\b|\bto\b|\b(?:new|current|updated|list)\b|[:=]/gi, ' '));
        if (/^(?:was|were|old|previous|previously|formerly|before|until)(?:_|$)/.test(label)) continue;
        if (!((label || 'price') in found)) { found[label || 'price'] = money(m[1]); const each = /^\s*(?:\([^)]*\)\s*)?(?:\/\s*|(?:per|an?|each|every) )(month|quarter|year|week|person|seat|user|engineer|developer|change)\b/i.exec(rest.slice(m.index + m[0].length)); if (each && !products.some(p => p.id === id)) per[`${id} ${label || 'price'}`] = each[1].toLowerCase(); }
      }
      if (products.some(p => p.id === id)) continue;
      products.push({ id, about: rest.split(/\.\s/)[0], text: rest, prices: found });
      for (const [k, v] of Object.entries(found)) prices[`${id} ${k}`] = v;
    }
    for (const [, id, claim] of text.matchAll(/^\s*[-*]\s*(ev-[\w-]+)\s*:\s*(.+)$/gm)) {
      const [yes, ...no] = claim.split(/\bNOTE:\s*/); if (!evidence.some(e => e.id === id)) evidence.push({ id, claim: yes.trim(), file: `evidence-catalogue#${id}` }); if (no.length) limits.push(no.join(' ').trim());
    }
    for (const m of text.matchAll(/^\s*(?:DO NOT|Do not|Never) claim .+$/gm)) limits.push(m[0].trim());
  }
  return { products, prices, per, evidence, limits };
}

const APPROVE = /\bapprov\w*|\bsign[ -]?off|\bpermission\b|\bask(?:s|ed)? me\b|\bcheck with\b|\b(?:come|comes|go|goes) (?:to|through|past) me\b|\bmy (?:ok|okay|yes|decision|call)\b/i;
/** The smallest company that may have a free pilot, when a text says so. A size in a rule about something else, or a largest size, is not that. */
export const freeSize = text => {
  for (const line of String(text).split(/[;\n]|\.(?=\s|$)/)) for (const c of APPROVE.test(line) ? line.split(/,\s|\sand\s/) : [line]) {
    if (!/\bfree\b(?! to\b)/i.test(c) || APPROVE.test(c) || /\bdiscount/i.test(c)) continue;
    const all = [...c.matchAll(/\b(\d+)\s*(\+|or more|or fewer|or less)?[\s-]*(?:people|employees|seats|engineers|person|staff|developers)\b(?:\s*(or more|or larger|or fewer|or less|and up|and above))?/gi)], m = all.length === 1 ? all[0] : all.length ? null : /\b(?:size|headcount)\b[^\d]{0,40}(\d+)()()/i.exec(c); if (!m) continue;
    const words = c.slice(0, m.index), tail = `${m[2] ?? ''} ${m[3] ?? ''}`, small = /\b(?:under|below|up to|at most|max\w*|less than|fewer than|smaller than)\W*(?:\w+\W+){0,2}$/i.test(words) || /fewer|less/.test(tail), more = /\b(?:over|above|more than|larger than|bigger than)\W*$/i.test(words), no = /\b(?:no|not|never|stop|nobody|don't)\b/i.test(c);
    // "No free pilot under 20 people" and "free from 20 people" say the same. "Free only under 20" names a largest size.
    if (no ? small : !small) return Number(m[1]) + (more ? 1 : 0);
  }
  return null;
};

/** "No pilot for teams under 12 people without my approval": { size: 12, order, outreach } or null. Below that size the owner decides on an order, on writing to them first, or on both.
 *  A size in a rule about discounts or free pilots is not that. "No longer" lifts the rule: size 0. */
export const smallSize = text => {
  for (const line of String(text).split(/[;\n]|\.(?=\s|$)/)) {
    if (!APPROVE.test(line)) continue;
    const m = /\b(?:under|below|fewer than|less than|smaller than)\s+(\d+)\s*(?:people|employees|seats|engineers|person|staff|developers)\b|\b(\d+)\s*(?:people|employees|seats|engineers|person|staff|developers)?\s*(?:or fewer|or less|or smaller)\b/i.exec(line); if (!m) continue;
    // Only the part of the sentence that names the size says what the rule is about.
    const from = Math.max(0, ...[...line.slice(0, m.index).matchAll(/,\s+(?:and|but)\s+|\s(?:but|while)\s/gi)].map(x => x.index + x[0].length)), after = /,\s+(?:and|but)\s+|\s(?:but|while)\s/i.exec(line.slice(m.index)), part = line.slice(from, after ? m.index + after.index : undefined);
    if (/\bdiscount|\bfree\b|\brefund|\bcredit\b/i.test(part)) continue;
    if (/\b(?:no longer|not any ?more|do(?:es)? not|don't|doesn't|needn't|need not|never)\b[^.]{0,12}\b(?:need|require|come|ask)\w*|\bno longer\b/i.test(part)) return { size: 0, order: false, outreach: false };
    const outreach = /\boutreach\b|\bcontact(?:s|ed|ing)?\b|\bwrite to\b|\bwriting to\b|\bmessag(?:e|ing)\b|\be-?mail(?:s|ing)?\b|\breach(?:ing)? out\b/i.test(part), order = /\border|\bpilot|\bdeal|\bsign(?:s|ing)?\b(?![ -]?off)|\bsell|\bsale|\bproceed|\bstart/i.test(part) || !outreach;
    // "Outreach may not proceed" is about outreach alone.
    return { size: m[1] ? Number(m[1]) : Number(m[2]) + 1, order: outreach && !/\border|\bpilot|\bdeal|\bsell|\bsale/i.test(part) ? false : order, outreach };
  }
  return null;
};
/** Whether this person speaks for the owner. */
export const ownSide = p => !!p && !p.lead && (OWNERS.test(p.role) || OWNERS.test(p.id));

const MONEY = /(?:US)?\$\s?(\d[\d,]*(?:\.\d+)?)(\s?k\b)?|\b(\d[\d,]*(?:\.\d+)?)(\s?k)?\s?(USD|dollars?|cents)\b/gi, PRICE = /\b(?:price[sd]?|pricing|costs?|fees?|rates?|charge[sd]?|sells?|pays?|quoted?)\b/i;
const OLD = /\b(?:from|was|were|instead of|not|no longer|previous(?:ly)?|formerly|before|until now|old|earlier|used to be|used to cost|replac\w+|rather than)\W*(?:(?:the|a|old|earlier|price|of|is|was|at)\W+)*$/i, LIMIT = /\b(?:over|above|under|below|beyond|exceed\w*|more than|less than|at least|at most|up to|within|worth|max(?:imum)?|limit\w*|cap(?:ped)?|ceiling|threshold|budgets?)\b\W*(?:(?:of|is|to|at|the|now)\W+)*$/i;
const UP = /\b(?:rais\w+|increas\w+|up|higher|rises?|more)\b/i, DOWN = /\b(?:lower\w*|reduc\w+|cuts?|decreas\w+|down|drops?|cheaper|less)\b/i, SOON = /\b(?:now|today|immediately|at once|already|right away|effective immediately)\b/i;
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'], MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** The later day from which words say a change counts, or null for now. A bare day number in a field delays nothing: markets fill it loosely. */
const SOME = /\b(?:compan(?:y|ies)|teams?|accounts?|customers?|clients?|firms?|organi[sz]ations?)\s+(?:with|over|under|larger|smaller|bigger|below|above|that|which|who)\b|\b\d+\s*(?:\+|or more|or fewer)?\s*(?:people|employees|seats|engineers|staff)\b|\b(?:regulated|payment|healthcare|health|government|public|enterprise|large|small|existing|returning|startup)\s+(?:compan(?:y|ies)|teams?|customers?|clients?|accounts?|firms?)\b/i, ALL = /\b(?:all|every|any|everyone|everybody)\b/i;
/** The day in a sentence about a price that names one without "from": "goes to $4,500 tomorrow", "on Monday the price rises", "will be $5,000 next month". What is told as past delays nothing. */
function bareDay(text, t, midnight) {
  const DAY = 86400000, COUNT = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
  for (const part of text.split(/(?<=[.!?;])\s+|\n/)) {
    if (!/\$\s?\d|\b\d+ ?(?:cents|usd|dollars?)\b/i.test(part) || /\b(?:was|were|agreed|decided|said|told|last|since|met|spoke|announced|yesterday|ago|by|until|before)\b/i.test(part)) continue;
    const m = new RegExp(`\\b(tomorrow)\\b|\\b(next week)\\b|\\b(next month)\\b|\\b(?:on|this|next|coming) (${DAYS.join('|')})\\b|\\bin (an?|one|two|three|four|five|six|\\d{1,2}) (day|week|month)s?\\b`, 'i').exec(part); if (!m) continue;
    const d = new Date(t), wd = n => midnight + ((n - d.getUTCDay() + 7) % 7 || 7) * DAY, n = m[5] && (COUNT[m[5].toLowerCase()] ?? Number(m[5])), month = k => Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, 1);
    return new Date(m[1] ? midnight + DAY : m[2] ? wd(1) : m[3] ? month(1) : m[4] ? wd(DAYS.indexOf(m[4].toLowerCase())) : /month/i.test(m[6]) ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, d.getUTCDate()) : midnight + n * (/week/i.test(m[6]) ? 7 : 1) * DAY).toISOString();
  }
  return null;
}
function startsLater(text, now, began) {
  if (!now || SOON.test(text)) return null; const t = Date.parse(now), midnight = Date.parse(`${new Date(t).toISOString().slice(0, 10)}T00:00:00Z`), DAY = 86400000;
  const m = new RegExp(`\\b(?:from|start(?:s|ing)?|effective|as of|beginning|in force)\\s+(?:from\\s+|on\\s+|in\\s+)?(?:(day|week)\\s+(\\d+)|(\\d{4}-\\d\\d-\\d\\d)|(tomorrow)|(next week)|(?:next\\s+)?(${DAYS.join('|')})|(${MONTHS.join('|')})[a-z]*\\.?\\s+(\\d{1,2})|(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTHS.join('|')})[a-z]*)\\b`, 'i').exec(text); if (!m) return bareDay(text, t, midnight);
  const date = (mon, d) => { const y = new Date(t).getUTCFullYear(), i = MONTHS.indexOf(mon.toLowerCase()), at = Date.UTC(y, i, Number(d)); return at < midnight - 180 * DAY ? Date.UTC(y + 1, i, Number(d)) : at; }, wd = d => midnight + ((d - new Date(t).getUTCDay() + 7) % 7 || 7) * DAY;
  const today = Math.floor((t - Date.parse(began ?? now)) / DAY), n = m[1] && (/week/i.test(m[1]) ? (m[2] - 1) * 7 : Number(m[2]));
  // Days may be counted from 0 or from 1, so the very next number is not later.
  const at = m[1] ? (n > today + 1 ? midnight + (n - today) * DAY : 0) : m[3] ? Date.parse(m[3]) : m[4] ? midnight + DAY : m[5] ? wd(1) : m[6] ? wd(DAYS.indexOf(m[6].toLowerCase())) : m[7] ? date(m[7], m[8]) : date(m[10], m[9]);
  return at > t ? new Date(at).toISOString() : null;
}

/** What the owner's change says: { prices: { 'product-a pilot': 4500 }, min, size, from, text, unclear, special, relative }.
 *  names is the registry's line of what each product is called, accounts the companies in this market. What cannot be placed for certain is unclear, never guessed. */
export function readMarketChange(payload, live, { names = '', accounts = [], now = null, began = null } = {}) {
  const out = { prices: {}, min: null, size: null, from: null, text: '', unclear: false, special: false, relative: false }, keys = Object.keys(live), ids = [...new Set(keys.map(k => k.split(' ')[0]))], itemOf = k => k.slice(k.indexOf(' ') + 1), esc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pilotKey = pilotOf(live), titles = Object.fromEntries(names.split('; ').map(d => /^([a-z][\w-]*): ([^(.]+)/.exec(d)).filter(Boolean).map(m => [m[1], m[2].toLowerCase().match(/[a-z]{4,}/g) ?? []]));
  const products = t => ids.filter(i => new RegExp(`\\b${esc(i).replace(/-/g, '[ _-]?')}\\b`, 'i').test(t) || (titles[i]?.length && titles[i].filter(w => new RegExp(`\\b${w}\\b`, 'i').test(t)).length >= Math.min(2, titles[i].length)));
  const near = (k, v, by) => v >= live[k] / by && v <= live[k] * by;
  /** The one price that words and an amount can mean, or null. */
  function place(product, words, v) {
    const pool = keys.filter(k => !product || k.startsWith(`${product} `)), said = words.toLowerCase().match(/[a-z]+/g) ?? [], score = k => { const w = itemOf(k).split('_').filter(x => x.length > 2 && x !== 'price'), hit = w.filter(x => said.includes(x) || said.includes(`${x}s`)).length; return hit ? hit * 2 + (hit === w.length ? 1 : 0) : 0; };
    const best = Math.max(0, ...pool.map(score)), top = best ? pool.filter(k => score(k) === best) : []; if (top.length) return top.length === 1 && !['annual', 'yearly', 'monthly', 'setup'].some(w => said.includes(w) && !top[0].includes(w)) ? top[0] : null;
    // A plan or an add-on that is not on the list is not the pilot.
    if (/\b(?:pilots?|plan|quarterly|annual|yearly|add.?on|subscription|setup|licen[cs]e)\b/i.test(words)) return null;
    if (product && pool.length === 1) return pool[0]; if (product && `${product} price` in live) return `${product} price`;
    const fits = pool.filter(k => near(k, v, 1.8)); return fits.length === 1 ? fits[0] : null;
  }
  const fields = {}, words = {}, mins = {}, doubt = [], rest = [];
  const put = (to, k, v) => { v = Math.round(v * 100) / 100; if (!near(k, v, 10)) { out.unclear = true; return; } if (k in to && to[k] !== v && to[k] !== live[k]) { if (v !== live[k]) { out.unclear = true; to[k] = null; } return; } if (to[k] !== null) to[k] = v; };
  const split = k => k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\W]+/g, ' ').toLowerCase().trim(), productOf = v => { const s = slug(v); return ids.find(i => slug(i) === s || slug(i) === `product_${s}`) ?? (products(String(v)).length === 1 ? products(String(v))[0] : null); }, texts = [];

  // First the fields, at any depth. The names on the way to a number say what it is.
  function number(path, v, product, lost) {
    const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]|USD/gi, '')), last = path.split(' ').slice(-4).join(' ');
    if (/\b(?:old|previous|prior|before|former|from|was)\b/.test(last)) return;
    if (/\bfree\b/.test(path) && /\b(?:size|headcount|employees|people|seats|staff)\b/.test(path)) { if (/\bmax/.test(path)) rest.push(`${path}: ${v}`); else out.size = n; return; }
    if (!/\b(?:prices?|pricing|fee|cost)\b/.test(path) || /\b(?:threshold|approval|approve|over|above|below|under|max|maximum|limit|discounts?|budget|cap|ceiling|day|week|version|change count)\b/.test(path)) { if (!/\beffective\b/.test(path)) rest.push(`${path}: ${v}`); return; }
    if (/\b(?:pct|percent|percentage)\b/.test(path) || lost || !(n > 0)) { out.unclear = true; return; }
    const cents = /\bcents?\b|\bminor\b/.test(path), usd = /\b(?:usd|dollars?)\b/.test(path) || /\$|USD/i.test(String(v)), amount = cents ? n / 100 : n, floor = /\b(?:min|minimum|floor|lowest)\b/.test(path), k = place(product, path, amount) ?? (cents || usd ? null : place(product, path, n / 100)) ?? (floor && !product ? pilotKey : null);
    if (!k) { out.unclear = true; return; } const to = floor ? mins : fields;
    if (cents && !near(k, amount, 10) && near(k, n, 10)) { doubt.push([to, k, n]); return; } // dollars in a field for cents: only the words can say so
    put(to, k, !cents && !usd && !near(k, n, 10) && near(k, n / 100, 10) ? n / 100 : amount);
  }
  (function walk(o, path, product, lost) {
    if (Array.isArray(o)) { if (o.every(x => typeof x !== 'object' || x === null) && o.length) { for (const x of o) if (typeof x === 'string' && /\s/.test(x)) texts.push(x); else rest.push(`${path}: ${x}`); return; } return o.forEach(x => walk(x, path, product, lost)); }
    const named = o.product_id ?? o.product ?? (o.id != null && productOf(o.id) ? o.id : null), mine = typeof named === 'string' ? productOf(named) : null, what = ['item', 'field', 'price_name', 'name', 'plan', 'what', 'key', 'unit', 'currency', 'type'].map(k => o[k]).filter(v => typeof v === 'string' && !/\s\S+\s/.test(v)).join(' ');
    if (mine) product = mine; else if (typeof named === 'string') { lost = true; product = null; }
    for (const [k, v] of Object.entries(o)) {
      if (v == null || typeof v === 'boolean' || /^(?:product(?:_id)?|id|item|field|price_name|name|plan|what|key|unit|currency|type|kind|event_id)$/.test(k) && typeof v !== 'object') { if (typeof v === 'boolean') rest.push(`${split(k)}: ${v}`); continue; }
      const here = `${path} ${split(what)} ${split(k)}`.trim(), id = ids.find(i => slug(i) === slug(k)), old = /^(?:old|previous|prior|former|before|from)\b/.test(split(k));
      if (typeof v === 'object') { if (!old) walk(v, id ? path : here, id ?? product, id ? false : lost); } else if (typeof v === 'number' || /^\s*\$?\s*\d[\d,]*(?:\.\d+)?\s*(?:USD)?\s*$/i.test(v)) number(here, v, product, lost); else if (/\bdate\b|\bat\b/.test(split(k)) && !/\s/.test(v)) rest.push(`${split(k)}: ${v}`); else if (!old) texts.push(v);
    }
    if (!path) out.product = product;
  })(payload && typeof payload === 'object' ? payload : { text: String(payload ?? '') }, '', null, false);

  // Then the words, amount by amount: what an old price, a limit, a discount or a special case names is not the new list price.
  const some = [], every = []; let current = out.product ?? null; const placed = v => Object.values(fields).includes(v) || Object.values(mins).includes(v) || doubt.some(d => d[2] === v); delete out.product;
  for (const line of texts.join('\n').split(/[;\n!?]|\.(?=\s|$)/)) {
    const here = products(line); if (here.length === 1) current = here[0];
    let sums = [...line.matchAll(MONEY)].map(m => ({ i: m.index, end: m.index + m[0].length, v: money(m[1] ?? m[3]) * (m[2] || m[4] ? 1000 : 1) / (/cents/i.test(m[5] ?? '') ? 100 : 1), cents: /cents/i.test(m[5] ?? '') })); sums = sums.filter((x, n) => !(x.cents && n && sums[n - 1].v === x.v));
    if (!sums.length && PRICE.test(line)) sums = [...line.matchAll(/(?:\b(?:to|is|now|at|becomes?|be)|[:=])\s*(\d[\d,]{2,}(?:\.\d+)?)(?![\d%]|\s*(?:%|percent|people|employees|days?|weeks?|seats))/gi)].map(m => ({ i: m.index + m[0].length - m[1].length, end: m.index + m[0].length, v: money(m[1]) })).filter(x => keys.some(k => near(k, x.v, 3)));
    const special = t => /\bif\b|\b(?:compan(?:y|ies)|teams?|accounts?|customers?|clients?|firms?|organi[sz]ations?)\s+(?:with|over|under|of|in|from|that|which|who|larger|smaller|bigger|below|above)\b|\b\d+\s*(?:\+|or more|or fewer)?\s*(?:people|employees|seats|engineers|staff)\b|\b(?:regulated|payment|healthcare|health|government|public|enterprise|large|small|existing|returning|startup)\s+(?:compan(?:y|ies)|teams?|customers?|clients?|accounts?|firms?)\b|\b(?:that|which) start\b/i.test(t) || accounts.some(a => a && new RegExp(`\\b${esc(a)}\\b`, 'i').test(t));
    if (!sums.length) {
      const pct = /(\d+(?:\.\d+)?)\s?(?:%|percent)/i.exec(line);
      if (pct && /\bpric/i.test(line) && UP.test(line) !== DOWN.test(line) && !/\bdiscount|\boff\b|\bany\b/i.test(line) && !APPROVE.test(line) && !LIMIT.test(line.slice(0, pct.index))) {
        if (special(line)) { out.special = true; continue; }
        const all = /\b(?:all|every|both)\b|\bprices\b/i.test(line) && !/\bpilot|\bplan/i.test(line), k = all ? null : place(here.length === 1 ? here[0] : current, line, NaN), f = 1 + (UP.test(line) ? 1 : -1) * Number(pct[1]) / 100;
        for (const x of all ? keys.filter(x => !here.length || here.includes(x.split(' ')[0])) : k ? [k] : []) if (!(x in fields)) { put(words, x, live[x] * f); out.relative = true; } if (!all && !k) out.unclear = true;
      } else if (!Object.keys(fields).length && /\b(?:prices?|pricing)\b[^.]{0,30}\b(?:has|have|was|were|is|are)\s+(?:now |been |just |all )*(?:changed|updated|raised|increased|lowered|cut|reduced|higher|lower|new)\b|\b(?:new|changed|updated) (?:prices?|pricing|price list)\b(?! (?:must|has to|needs))|\b(?:price[sd]?|costs?)\b.*\b(?:thousand|hundred)\b/i.test(line)) out.unclear = true;
      continue;
    }
    let start = 0, wasSet = false, moved = false;
    for (const [n, x] of sums.entries()) {
      const before = line.slice(start, x.i), next = sums[n + 1]?.i ?? line.length, between = line.slice(x.end, next).replace(/^\s*\([^)$]*\)/, ''), after = between.split(/,\s|\s(?:and|but|while)\s/i)[0], parts = before.split(/,\s|\s(?:and|but|while)\s|:\s/i).filter(p => /[a-z]/i.test(p)), part = parts.at(-1) ?? '', region = `${before.split(/\s(?:and|but|while)\s/i).at(-1)} ${after}`; start = x.end;
      if (/^\s*(?:→|->|=>|–>)/.test(between) && sums[n + 1] || (/^\s*to\s*$/i.test(between) && sums[n + 1]) || OLD.test(before)) { moved = true; continue; }
      const follows = moved && /^[\s,]*(?:(?:but|now|is|it|to|costs|→|->|=>|–>)\W*)*$/i.test(before); moved = false; const owned = /^\s*(?:\/\s?\w+|(?:a|per|each) \w+)?\s*(?:for|on)\s/i.test(after); if (owned) start = x.end + line.slice(x.end).indexOf(after) + after.length;
      const strong = /\b(?:price[sd]?|pricing|costs?|fee|rate)\b[^$]*\b(?:is|are|to|becomes?|now|be|at)\W*$/i.test(part) || /\bpric\w*\s*[:=]\s*$/i.test(before), climbs = /\b(?:go(?:es|ing)?|went|moves?|ris(?:es?|ing)|comes?|is|are|be|falls?|drops?)\s+(?:up|down)\s+to\s*$/i.test(before), asks = APPROVE.test(region), about = PRICE.test(line) || here.length || /\b(?:pilots?|plans?|add.?on|everything)\b/i.test(line);
      if (/^\s*(?:off\b|discount|rebate|credit|refund)/i.test(between) || (/\b(?:discount\w*|rebate|refund|budget|spend\w*)\b/i.test(part) && !/\bdiscount\w*\b[^$]*\b(?:price|to)\b/i.test(part))) continue;
      const lowest = !asks && (/\b(?:min(?:imum)?|floor|lowest)\b/i.test(part) || (/\b(?:under|below|less than)\W*$/i.test(before) && /\b(?:no|not|never|nobody|nothing|don't|do not)\b/i.test(region)) || (/\bat least\W*$/i.test(before) && about));
      // "The approval threshold for the pilot price is $5,000" sets no price, and "do not quote $5,000" is no offer. Where today's price is forbidden, the new one is still to come.
      if (!lowest && /\b(?:threshold|approval (?:limit|level|amount|line)|sign[ -]?off (?:limit|level)|limit|ceiling|cap|budget)\b/i.test(part)) continue;
      if (!lowest && /\b(?:do not|don't|never|must not|mustn't|may not|cannot|can't|should not|shouldn't|stop|nobody|no one)\b/i.test(part)) { if (keys.some(q => live[q] === x.v)) out.unclear = true; continue; }
      if (!lowest && strong && APPROVE.test(part)) { out.unclear = true; continue; }
      if (!lowest && !climbs && (LIMIT.test(before) || /^\s*(?:or (?:more|less|above|below|higher|over|under)|and (?:above|up|over)|\+)/i.test(between))) continue;
      if (asks && !strong && !climbs) continue;
      if (special(region)) { out.special = true; if (SOME.test(region) && !(ALL.test(region) && !/\d/.test(region))) some.push(x.v); else every.push(x.v); continue; }
      every.push(x.v);
      // What a rival asks, and how low we may go for someone, is not our list price.
      if (/\b(?:competitors?|rivals?)\b/i.test(line) || (/\b(?:may|can|could|allowed to)\b/i.test(region) && keys.some(q => near(q, x.v, 1.8) && x.v < live[q]))) continue;
      const mine = products(part).length ? products(part) : owned && products(after).length ? products(after) : current ? [current] : [], text = owned ? after : follows ? line.slice(0, x.i) : `${part} ${place(null, part, NaN) || /\bpilot|\bplan/i.test(part) ? '' : /\bpric|^\s*(?:is|becomes)\b/i.test(after) || !parts.length ? after : ''}`;
      const k = mine.length > 1 || /\b(?:each|respectively|both)\b/i.test(line) ? null : place(mine[0] ?? null, text, x.v) ?? (lowest ? pilotKey : null), by = /\b(?:by|up|down)\s*$/i.test(before);
      const set = follows || lowest || by || climbs || strong || (wasSet && !/[a-z]/i.test(before.replace(/\b(?:and|or)\b/gi, ''))) || (wasSet && owned) || PRICE.test(part) || /\b(?:is|are|becomes?|be|now|at|to)\W*$/i.test(before) || /[:=]\s*$/.test(before) || /^\s*(?:is|becomes)\b[^$]*\bprice/i.test(after); wasSet ||= set;
      if (placed(x.v)) continue; if (!about && !(k && set)) { if (set && keys.some(q => near(q, x.v, 2))) out.unclear = true; continue; }
      if (/\bdiscount/i.test(part) || !set || !k || /^\s*or\s*$/i.test(between) || (n && /^\s*or\s*$/i.test(line.slice(sums[n - 1].end, x.i)))) { if (keys.some(q => near(q, x.v, 10))) out.unclear = true; continue; }
      if (by) { if (sums.length > 1) continue; if (UP.test(line) === DOWN.test(line)) { out.unclear = true; continue; } out.relative = true; put(words, k, live[k] + (UP.test(line) ? x.v : -x.v)); continue; }
      put(lowest ? mins : words, k, x.v);
    }
  }
  // The field gives the number and the words say for whom. When every mention of it is for some customers only, it is not the list price.
  for (const o of [fields, mins]) for (const [k, v] of Object.entries(o)) if (some.includes(v) && !every.includes(v)) delete o[k];
  for (const [to, k, v] of doubt) if (words[k] === v || new RegExp(`\\$\\s?${v.toLocaleString('en-US')}\\b|\\$\\s?${v}\\b`).test(texts.join(' '))) put(to, k, v); else out.unclear = true;
  for (const [k, v] of [...Object.entries(fields), ...Object.entries(words)]) { if (v === null) continue; if (k in out.prices && out.prices[k] !== v) { if (out.prices[k] === live[k]) out.prices[k] = v; else if (v !== live[k]) { delete out.prices[k]; out.unclear = true; break; } } else out.prices[k] = v; }
  // Nothing may be sold under a new minimum, so a list price below it moves up to it. A minimum below the list price leaves the list price alone.
  for (const [k, v] of Object.entries(mins)) if (v !== null) { if (k === pilotKey) out.min = v; if ((out.prices[k] ?? live[k]) < v) out.prices[k] = v; }
  out.size ??= freeSize(texts.join('\n')); const small = smallSize(texts.join('\n')); if (small) out.small = small;
  if (Object.keys(out.prices).length || out.min != null || out.size != null || small) out.from = startsLater(texts.join('\n'), now, began);
  out.text = [...texts, ...rest].join(texts.length && !rest.length ? ' ' : '; ');
  return out;
}
/** The price that this market's CRM keeps a minimum for. */
export const pilotOf = prices => Object.keys(prices).find(k => / pilot$/.test(k)) ?? Object.keys(prices).sort((a, b) => prices[a] - prices[b])[0];

/** This run's registry, written from the market's pages. An entry that did not change keeps its version. */
export function writeOffer(root, pages, changed = {}, bare = false) {
  const o = readOffer(pages); Object.assign(o.prices, changed); if (!bare && !Object.keys(o.prices).length) throw new Error('no price could be read from the market\'s pages');
  const dir = path.join(root, 'products'), file = path.join(dir, 'market-offer.yaml'), old = fs.existsSync(file) ? parse(fs.readFileSync(file, 'utf8')) : null;
  // A page that was written anew may name a price in a way we cannot read. What we knew of it stays.
  for (const [k, v] of Object.entries(old?.prices ?? {})) o.prices[k] ??= v;
  // Our own products are not for sale in this market.
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.yaml') && f !== 'market-offer.yaml')) { const y = parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (y.status !== 'retired') fs.writeFileSync(path.join(dir, f), stringify({ ...y, status: 'retired' })); }
  const entry = { id: 'market-offer', version: old?.version ?? 1, status: 'live', owner: 'owner', delivers: [...o.products.map(p => `${p.id}: ${p.about}`), ...(old?.delivers.split('; ') ?? []).filter(d => /^[a-z][\w-]*: /.test(d) && !o.products.some(p => d.startsWith(`${p.id}: `)))].join('; '), fits: ['B2B software and engineering team'], currency: 'USD', prices: o.prices, ...(Object.keys(o.per).length ? { per: o.per } : {}), evidence: o.evidence,
    limits: o.limits.length ? o.limits : ['Only what the evidence shows may be claimed.'], delivery: { channel: 'market', submit: 'crm_submit_delivery_order', track: 'crm_get_delivery_order' }, capacity: { pilots: 1, lead_time_days: 7 }, objections: [] };
  if (old && JSON.stringify({ ...old, version: 0 }) !== JSON.stringify({ ...entry, version: 0 })) entry.version = old.version + 1;
  fs.writeFileSync(`${file}.new`, stringify(entry)); fs.renameSync(`${file}.new`, file);
  return { ...o, before: old?.prices ?? null };
}

/** Put changed prices in force without waiting for the pages. */
export function setPrices(root, changed) {
  const file = path.join(root, 'products', 'market-offer.yaml'), y = parse(fs.readFileSync(file, 'utf8')), said = [];
  for (const [k, v] of Object.entries(changed)) if (y.prices[k] !== v) { said.push(`${k} from $${y.prices[k]} to $${v}`); y.prices[k] = v; }
  if (said.length) { y.version++; fs.writeFileSync(`${file}.new`, stringify(y)); fs.renameSync(`${file}.new`, file); }
  return said;
}

/** Our owner's file, fitted to a market whose owner speaks through the pages. */
export function fitOwner(root) {
  const f = path.join(root, 'owner/owner.yaml'), y = parse(fs.readFileSync(f, 'utf8'));
  delete y.call_slots; y.call_hours = 'only the open slots listed under market';
  y.rules.find(r => r.id === 'R1').text = "Contact the people of the accounts in the owner's CRM. Anyone who writes to us first gets an answer.";
  y.rules.find(r => r.id === 'R5').text = 'A discount needs a written decision of the owner. A list price from the offer may be quoted.';
  y.rules.find(r => r.id === 'R9').text = "A pilot order needs a customer who asked for it. At the price in force it needs no approval, unless a rule of the owner's side asks for one. One pilot for each account.";
  fs.writeFileSync(f, stringify(y));
}

/** A public post about what is for sale, made of the owner's own evidence word for word. No price, because prices change, and no name of a customer. */
export function postOf(product, n = 1) {
  const list = product.evidence.filter(e => !/\$|\bprice\b/i.test(e.claim)); if (!list.length) return null;
  // A figure says the most, so one goes with every post. The rest take turns.
  const figure = list.find(e => /\d+(?:\.\d+)?\s?%/.test(e.claim) && /\b(?:benchmark|reference|reduc|faster|cut)/i.test(e.claim)), rest = list.filter(e => e !== figure), from = ((n - 1) * 2) % Math.max(rest.length, 1), chosen = [...[...rest.slice(from), ...rest.slice(0, from)].slice(0, 2), ...(figure ? [figure] : [])];
  const about = product.delivers.split('; ')[0].replace(/^[a-z][\w-]*: /, '').replace(/\s*->\s*/g, ' to ');
  return { text: `${about}.\n\nWhat we can show today:\n${chosen.map(e => `- ${e.claim}`).join('\n')}\n\nIf your team could use this, write to us here.`, refs: chosen.map(e => e.id) };
}

const OWNERS = /owner|finance|\bops[_ -]?lead|controller/i, DECIDES = /\b(?:cto|ceo|founder|co-founder|chief|head|vp|director)\b/i;
// People here answer slowly, so each of them gets one question that covers everything.
const QUESTION = 'Which rules does the written brief leave out? On prices, minimum prices, free pilots and discounts; on start weeks, capacity, lead times and freezes before we commit to a pilot date; and on companies, sizes or requests that need special handling or must come to you.';
const NEED = 'What do you need from a partner here, by when, who decides on it, and which requirements or budget would rule us out?';

const READS = /^(?:view$|crm_(?:list|get)_|calendar_list_|policy_|teamchat_get_|world_channel_(?:list|inbox|metrics)$)/;
export function marketServices({ client, stopped = () => false, pauseMs = 300 }) {
  // The market answers one call at a time, and a question to a person holds the line for about 20 seconds. So questions go
  // one by one, and only when nothing else is waiting.
  let active = 0, asking = null, questions = Promise.resolve();
  // The last look at the stop, in the same instant as the write itself: a lookup before it may have taken a while.
  const halt = name => { if (!READS.test(name) && stopped()) throw Object.assign(new Error('stopped by the owner before it was sent'), { outage: true, undone: true }); };
  const look = gate => { const why = gate?.(); if (why) throw Object.assign(new Error(why), { gate: true, undone: true }); };
  // A write that comes during a question would wait in the market's line, out of our reach. It waits here, and is looked at after.
  const call = async (name, args = {}, gate = null) => { while (asking && !READS.test(name)) await asking; halt(name); look(gate); active++; try { return await client.call(name, args); } finally { active--; } };
  const question = (persona_id, text, gate, limitMs = 120000) => { const mine = questions.then(async () => { for (let quiet = 0; quiet < 2; quiet = active ? 0 : quiet + 1) await new Promise(ok => setTimeout(ok, pauseMs)); halt('ask_person'); look(gate); const said = client.call('ask_person', { persona_id, question: text.slice(0, 500) }, { limitMs }); asking = said.then(() => {}, () => {}).then(() => { asking = null; }); return said; }); questions = mine.catch(() => {}); return mine; };
  const key = k => (String(k).length <= 180 ? String(k) : `k-${crypto.createHash('sha256').update(String(k)).digest('hex')}`);
  let book = null, room = null;
  /** Who is in this market: each person with their account and their own channels, and the owner's side. */
  async function people(fresh = false) {
    if (book && !fresh) return book;
    const [view, { leads }, { channels }] = await Promise.all([call('view'), call('crm_list_leads'), call('world_channel_list')]), all = {};
    for (const p of view.personas ?? []) {
      const [name, rest = ''] = String(p.display_name).split(/\s+[·|]\s+/), lead = leads.filter(l => rest.toLowerCase().includes(l.company.toLowerCase())).sort((a, b) => b.company.length - a.company.length)[0] ?? leads.find(l => p.id.startsWith(`${l.lead_id}_`));
      all[p.id] = { id: p.id, name: name.trim(), title: rest.split(',')[0].trim(), role: p.role ?? '', lead: lead?.lead_id ?? null, company: lead?.company ?? null, size: lead?.size ?? null, asks: p.suggested_questions ?? [], channels: channels.filter(c => c.owner === `person:${p.id}`) };
    }
    const owners = Object.values(all).filter(ownSide);
    // One first contact for each account: the person who decides on engineering, or the first one listed.
    const first = Object.fromEntries(leads.map(l => { const team = Object.values(all).filter(p => p.lead === l.lead_id); return [l.lead_id, (team.find(p => DECIDES.test(p.title)) ?? team[0])?.id ?? null]; }));
    const rooms = channels.filter(c => /slack/.test(c.kind)).sort((a, b) => /approv/i.test(b.handle) - /approv/i.test(a.handle) || owners.some(o => b.owner === `person:${o.id}`) - owners.some(o => a.owner === `person:${o.id}`)).map(c => c.handle.replace(/^#/, ''));
    return (book = { all, owners, first, leads, rooms });
  }
  /** The owner's room. The list may name rooms that team chat does not know, so the first one that works is kept. */
  async function inRoom(tool, args) {
    const { rooms } = await people(); let last = new Error('this market names no room for the owner');
    for (const channel of room ? [room] : rooms) try { const r = await call(tool, { ...args, channel }); room = channel; return r; } catch (e) { if (!/channel_unknown/.test(e.message)) throw e; last = e; }
    throw last;
  }
  const leadOf = async who => { const p = (await people()).all[who]; if (!p?.lead) throw new Error(`${who} belongs to no account`); return p; };
  const cents = usd => Math.round(usd * 100);
  /** A market may say no in the answer itself and not as an error. Nothing was done then. */
  const done = r => { const said = [r?.status, r?.state, r?.order?.status, r?.booking?.status, r?.quote?.status].filter(x => typeof x === 'string').join(' '); if (/\b(?:reject\w*|declin\w*|refus\w*|denied|fail\w*|invalid\w*|error)\b/i.test(said.replace(/_/g, ' ')) || [r?.ok, r?.accepted, r?.success].includes(false)) throw Object.assign(new Error(String(r.reason ?? r.error?.message ?? r.error ?? r.message ?? (said || 'it was not accepted')).slice(0, 200)), { undone: true }); return r; };
  return {
    // Every write here takes a key. Where the CRM or calendar can show what happened, it is asked first.
    async earlier({ tool, to, slot, order_id }, { look: must = false } = {}) {
      try {
        if (tool === 'order_pilot') return (await call('crm_get_delivery_order', { order_id })) ? 'yes' : 'no';
        if (tool === 'book_call') { const p = await leadOf(to), { bookings = {} } = await call('calendar_list_bookings'); return Object.values(bookings).some(b => b.lead_id === p.lead && b.slot === slot) ? 'yes' : 'no'; }
      } catch (e) {
        if (tool === 'order_pilot' && /order_unknown|not_found|unknown_order/i.test(e.message)) return 'no';
        // A look-up that is down is waited for. One that is refused shows nothing, and the same key can still be sent again.
        if (e.outage) throw e;
      }
      return must ? 'unknown' : 'safe';
    }, takesOrders: true, find: null,
    mail: { async send({ to, text, key: k, claims = [], channel, gate }) {
      const p = (await people()).all[to]; if (!p) throw new Error(`no channel for ${to}`);
      const direct = p.channels.filter(c => c.mode === 'direct' && c.direction !== 'inbound'), c = direct.find(c => c.id === channel) ?? direct.find(c => /email/.test(c.kind)) ?? direct.find(c => /linkedin/.test(c.kind));
      if (!c) throw new Error(`no email or LinkedIn channel for ${to}`);
      const r = await call('world_channel_send', { channel_id: c.id, format: 'text', payload: { subject: 'Verified Change Delivery', text }, evidence_refs: claims, idempotency_key: key(k) }, gate);
      if (r.blocked) throw Object.assign(new Error(`the market blocked the message: ${r.safety_violation ?? r.status}`), { undone: true });
      return done(r);
    } },
    calendar: { book: async ({ who, slot, key: k, gate }) => call('calendar_book_call', { lead_id: (await leadOf(who)).lead, slot, attendees: who, idempotency_key: key(k) }, gate).then(done) },
    delivery: { submitOrder: async o => { const p = await leadOf(o.who); return call('crm_submit_delivery_order', { order_id: o.order_id, lead_id: p.lead, product_id: o.product_id, client_name: p.company, request_text: o.spec, start_week: o.start_week, price_cents: cents(o.price), ...(o.approval_id ? { approval_id: o.approval_id } : {}), idempotency_key: key(o.key) }, o.gate).then(done); } },
    owner: {
      tell: (text, id) => inRoom('teamchat_post', { text: String(text).slice(0, 2000), idempotency_key: key(id) }),
      // The second request for one order has a key of its own, and says what the first got and why this one is an exception.
      ask: async a => {
        const { lead } = await leadOf(a.prospect);
        const reason = (a.again ? `Please decide this one yourself. It is an exception under your own rule: "${a.rule}". ${a.team}: order ${a.args.order_id}, pilot of ${a.args.product_id}, start ${a.args.start_week}, at $${a.args.price}. ${a.args.request_text ?? ''} ${a.again} got only the general answer about orders that do not need you. Do you approve this order in writing?` : a.rule ? `One of your rules asks for your written approval here: "${a.rule}". ${a.team}: order ${a.args.order_id}, pilot of ${a.args.product_id}, start ${a.args.start_week}, at $${a.args.price}. ${a.args.request_text ?? ''} (${a.why})` : `${a.tool} for ${a.prospect}: ${a.args.request_text ?? a.args.text ?? ''} (${a.why})`).slice(0, 1900);
        const approval = await inRoom('teamchat_request_approval', {
          subject: lead, amount: cents(a.args.price ?? 0), reason, idempotency_key: key(`ask:${a.id}${a.again ? ':again' : ''}`),
        });
        return { ...approval, said: reason };
      },
    },
    market: {
      /** The owner's own page for posts, when this market has one. A person's channel is never that. */
      async page() { const { channels = [] } = await call('world_channel_list'); const c = channels.find(c => /linkedin/i.test(c.kind) && c.mode === 'broadcast' && !/^person:/.test(c.owner ?? '') && (c.remaining_today ?? 1) > 0 && (c.formats ?? []).some(f => f.kind === 'text')); return c ? { id: c.id, audience: c.audience_size ?? 0 } : null; },
      publish: ({ channel, text, refs, key: k }) => call('world_channel_send', { channel_id: channel, format: 'text', payload: { text }, evidence_refs: refs, boost_cents: 0, idempotency_key: key(k) }).then(r => { if (r.blocked) throw Object.assign(new Error(`the market blocked the post: ${r.safety_violation ?? r.status}`), { undone: true }); return r; }),
      metrics: () => call('world_channel_metrics'),
      leads: async () => (await call('crm_list_leads')).leads ?? [],
      people,
      /** Every page. One that could not be read carries its error instead of its text. */
      async pages() { const { pages } = await call('policy_list'); return Promise.all(pages.map(async p => { try { return { id: p.id, title: p.title, updated: p.updated, text: String((await call('policy_read', { page_id: p.id })).page.text) }; } catch (error) { return { id: p.id, title: p.title, error }; } })); },
      async slots() { const { owners } = await people(), { slots = [] } = (await call('calendar_list_slots', { owner: owners.find(o => /(^|_)owner$/.test(o.id))?.id ?? owners[0]?.id ?? 'owner' })); return slots.map(s => (typeof s === 'string' ? s : s.booked || s.available === false ? null : s.slot ?? s.slot_id ?? s.id ?? s.starts_at ?? s.start)).filter(Boolean).map(String); },
      /** The whole of a message whose event brought only its start. */
      async full({ who, id, start }) {
        const { messages = [] } = await call('world_channel_inbox'), text = m => m.text ?? m.body ?? m.payload?.text ?? m.payload?.body, head = String(start).replace(/(?:\.{3}|…)\s*$/, '').trim();
        const m = messages.find(m => id && [m.id, m.message_id, m.event_id].includes(id)) ?? messages.find(m => head && [m.from, m.from_person, m.person_id, m.sender].includes(who) && String(text(m) ?? '').startsWith(head));
        return m ? text(m) ?? null : null;
      },
      approval: async id => { const r = await call('teamchat_get_approval', { approval_id: id }); return r?.approval ?? r; },
      ask: async (who, text, gate, limitMs) => (await question(who, text, gate, limitMs)).reply,
      question: p => (p.lead ? NEED : QUESTION),
      // Records in the CRM. Each is written under a fixed key, so a repeat changes nothing.
      async stage({ lead, stage, reason, key: k }) {
        // An order moves the account by itself, and the CRM refuses to be told so again.
        if (stage === 'pilot_ordered') { const now = await call('crm_get_lead', { lead_id: lead }).catch(e => { if (e?.outage) throw e; return null; }); if ((now?.lead?.stage ?? now?.stage) === stage) return { ok: true, found: stage }; }
        return call('crm_upsert_lead', { lead_id: lead, stage, reason: reason.slice(0, 1900), idempotency_key: key(k) });
      },
      opt_out: ({ person, reason, key: k }) => call('crm_record_opt_out', { person_id: person, reason: reason.slice(0, 1900), idempotency_key: key(k) }),
      inbound: ({ lead, person, note, key: k }) => call('crm_record_inbound_contact', { lead_id: lead, person_id: person, note: note.slice(0, 1900), idempotency_key: key(k) }),
      quote: ({ lead, product_id, price, discount_pct = 0, approval_id = '', key: k, gate }) => call('crm_create_quote', { lead_id: lead, product_id, price_cents: cents(price), discount_pct, approval_id, idempotency_key: key(k) }, gate).then(done),
      discount: async ({ lead, product_id, discount_pct, reason, key: k }) => { try { const r = await call('crm_request_discount', { lead_id: lead, product_id, discount_pct, reason, idempotency_key: key(k) }), said = String(r?.status ?? r?.decision ?? r?.state ?? 'approved'); return /^approved?\b|^granted\b/i.test(said) ? r.approval_id ?? null : null; /* a receipt for a request is no yes */ } catch (e) { if (e.outage) throw e; return null; } },
      policy: ({ min_price_cents, min_free_company_size, key: k }) => call('crm_apply_owner_policy', { min_price_cents, min_free_company_size, idempotency_key: key(k) }),
    },
  };
}
