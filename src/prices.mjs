// What a text of ours says about prices, in a market priced in dollars. Three steps: every way to write an amount becomes
// "$4000"; amounts that are named but not given as our price are taken out; the rest must be the price of what it is said of.
import { plain } from './reading.mjs';

const ONES = Object.fromEntries('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ').map((w, i) => [w, i + 1]).concat('twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').map((w, i) => [w, (i + 2) * 10])));
const ONE = Object.keys(ONES).join('|'), WORDS = new RegExp(`\\b(?:${ONE})(?:(?: and |[ -])(?:${ONE}|hundred|thousand|grand)\\b)*`, 'gi');
const spelled = m => { let sum = 0, part = 0; for (const w of m.toLowerCase().split(/[ -]/)) { if (ONES[w]) part += ONES[w]; else if (w === 'hundred') part = (part || 1) * 100; else if (w !== 'and') { sum += (part || 1) * 1000; part = 0; } } return sum + part; };
const N = String.raw`\d{1,3}(?:[ ,.]\d{3})+(?:\.\d\d)?(?!\d)|\d+(?:[.,]\d{1,2})?(?!\d)`, value = t => Number(t.replace(/[ ,.](?=\d{3}(?:\D|$))/g, '').replace(',', '.'));
const PER = String.raw`(?:\s*\/\s*|[ -](?:per|an?|each|every|for each|for every)[ -])(month|mo|quarter|year|week|day|hour|person|people|seat|user|head|engineer|developer|change)\b`, LY = String.raw`\s(month|quarter|year|week)ly\b`;
const CUE = String.raw`\b(?:pric(?:e[sd]?|ing)|costs?|costing|fees?|rate|pays?|paying|charg(?:e[sd]?|ing)|quoted?|quote[sd]?|total|amount|budget|pilot|plan|add-on|order(?:ed)?|set you back)\b[^.!?;$\d]{0,40}`, JOIN = String.raw`(?:(?<![\w-])(?:is|be|are|was|at|of|for|to|from|now|cost|costs|costing|pay|charge|only|just|about|around|exactly|not|than|quote|back)|=|:|\()`;
// What may follow a price that is written without a currency. Any other word makes the number a count: "100 changes".
const AFTER = String.raw`(?=\s*(?:$|[).,!?;:*/–—]|\s-\s|\s(?:for|per|an?|and|or|if|now|today|as|in|to|until|from|with|but|flat|total|each|every|all|at|on|this|once|monthly|not|instead|rather|which|that|starting|plus|when|because|is|was|pilot|price|the|we|you|it)\b))`;
const count = n => n.toLocaleString('en-US');
/** Every amount as "$4000" (or €, £): words, 4k, "4.000 USD", "4000$", cents, and a number that only the words around it make a price. */
export function canonical(raw) {
  let t = plain(raw).replace(/[*_`]+/g, '').replace(new RegExp(`\\b(\\d+|${ONE})[ -]and[ -]a[ -]half[ -](?=thousand|grand|k\\b)`, 'gi'), (m, n) => `${Number(ONES[n.toLowerCase()] ?? n) + 0.5} `).replace(WORDS, m => (/hundred|thousand|grand/i.test(m) ? `${/grand/i.test(m) ? '$' : ''}${count(spelled(m))}` : m));
  t = t.replace(/(\d+(?:[.,]\d+)?)\s?(k|thousand|grand)\b/gi, (m, n, k) => `${/grand/i.test(k) ? '$' : ''}${count(Math.round(Number(n.replace(',', '.')) * 1000))}`).replace(/\$\s?\$/g, '$');
  const sign = c => (/€|eur/i.test(c) ? '€' : /£|gbp|pound/i.test(c) ? '£' : '$');
  t = t.replace(new RegExp(String.raw`(?:\bUS\s?)?(\$|€|£|\bUSD|\bEUR|\bGBP)\s?(${N})(?:\s?(?:USD|EUR|GBP|dollars?)\b)?`, 'gi'), (m, c, n) => `${sign(c)}${value(n)}`);
  t = t.replace(new RegExp(String.raw`(?<![\d$€£.,])(${N})(?:\s?(\$|€|£)(?!\s?\d)|[\s-]?(USD|EUR|GBP|(?:US )?dollars?|bucks|euros?|pounds?)\b)`, 'gi'), (m, n, a, b) => `${sign(a ?? b)}${value(n)}`);
  t = t.replace(new RegExp(String.raw`(?<![\d$€£.,])(\d[\d,]*)\s?(?:US )?cents?\b`, 'gi'), (m, n) => `$${Number(n.replace(/,/g, '')) / 100}`);
  const bare = (m, before, n) => { const v = value(n); return v < 100 || (/^20[2-4]\d$/.test(n) && !/\b(?:costs?|pays?|charge|pric\w+ (?:is|of)|=|:)\s*$/i.test(before)) ? m : `${before}$${v}`; };
  t = t.replace(new RegExp(String.raw`(\$[\d.]+\s?(?:to|or|and|-|–|/)\s?)(${N})${AFTER}`, 'gi'), bare).replace(new RegExp(String.raw`(${CUE}${JOIN}\s*)(${N})${AFTER}`, 'gi'), bare);
  // With a comma for the thousands it is a price wherever no word behind it says what it counts.
  t = t.replace(new RegExp(String.raw`(?<![\d$€£.,\w-])(\d{1,3}(?:,\d{3})+)${AFTER}`, 'g'), (m, n) => `$${value(n)}`);
  return t.replace(new RegExp(String.raw`(^|[^\d$€£.,\w:-])(${N})(?=(?:${PER}|\s(?:a|per|each|for (?:the|a|your|our|one|each|every)) (?:[\w-]+ ){0,3}(?:pilot|plan|add-on)\b))`, 'gi'), (m, before, n, ...rest) => (/(?:\bweek|\bday|\bversion|\bteam of) ?$/i.test(rest.at(-1).slice(0, rest.at(-2) + before.length)) ? m : bare(m, before, n)));
}
const parts = t => t.split(/(?<=[.!?;])\s+|\n+/), MONEY = /[$€£](\d+(?:\.\d+)?)/g;
const found = c => [...c.matchAll(MONEY)].map(m => ({ n: Number(m[1]), at: m.index, end: m.index + m[0].length }));

const NEG = String.raw`(?:not|no longer|never|cannot|\w+n't|unable to|whether|if)`, ours = /\b(?:pilot|plan|price|order|quote|costs?|fee|invoice|total|product)\b/i;
const KEPT = /\b(?:still|holds?|appl(?:y|ies)|honou?r\w*|keep\w*|stands?|valid|lock\w*|remains?|stays?|good for you|(?:what )?you(?:'ll| will)? pay)\b/i, AGREED = /\b(?:works?|fits?|fine|okay|ok|right|correct|deal|agree\w*|accept\w*|covers?|enough|confirm\w*|happy|possible|do that|meets?|match\w*|gets? you|buys)\b/i;
/** The text without the amounts it names but does not give as our price: what a thing cost before, what they told us of their
 *  own money, what we say no to, and what the evidence says. was: { item: [earlier prices] }; theirs: what they wrote. Without those, the wording alone decides. */
export function given(raw, { was = null, theirs = null, prices = {}, facts = '' } = {}) {
  const t = canonical(raw), said = theirs == null ? null : new Set([...canonical(theirs).matchAll(/\d[\d,.]*/g)].map(m => value(m[0].replace(/[.,]+$/, '')))), all = found(t).map(x => x.n), live = Object.values(prices);
  const today = n => !was || Object.entries(was).some(([k, v]) => v.includes(n) && all.includes(prices[k])), pilots = Object.entries(prices).filter(([k]) => / pilot$/.test(k)).map(([, v]) => v);
  return parts(t).map(c => {
    const sums = found(c), calm = c.replace(/\bno(?:t a)? (?:problem|worries|doubt)\b/gi, ''), kept = KEPT.test(calm.replace(new RegExp(String.raw`\b${NEG}\b[^,;]{0,60}`, 'gi'), '')), nods = AGREED.test(calm) && !new RegExp(String.raw`\b(?:not|no|cannot|never|\w+n't)\b`, 'i').test(calm);
    const out = sums.filter(({ n, at, end }, i) => {
      const b = c.slice(i ? sums[i - 1].end : 0, at), a = c.slice(end, sums[i + 1]?.at ?? c.length), before = c.slice(0, at), past = !was || Object.values(was).some(v => v.includes(n)), known = !said || said.has(n), next = sums[i + 1];
      if (/(?<!\bwhy )\b(?:not|no longer|instead of|rather than)\s$/i.test(b) && (past || known || live.includes(n))) return true;
      if (past && /\bfrom\s$/i.test(b) && next && /^\s(?:[\w-]+\s){0,3}to\s$/i.test(a) && (!live.length || live.includes(next.n))) return true;
      if (past && !kept) {
        if (/^[^$]{0,40}\b(?:no longer|(?:does not|doesn't) (?:hold|apply)|has (?:changed|ended|expired)|is (?:gone|over|out of date))\b/i.test(a)) return true;
        const old = /\b(?:was|were|used to (?:be|cost)|(?:up|down) from|previously|formerly|originally)\s(?:(?:at|just|previously|originally)\s)?$|\b(?:earlier|old|older|previous|former|original)\s(?:\w+\s){0,3}\(?$|\b(?:gave|quoted|told|sent|mentioned|going by|named)\b[^,;$]{0,20}$/i.test(b) || /^\s(?:price |quote |figure )?(?:that |which )?(?:I|we|you) (?:\w+ )?(?:gave|quoted|mentioned|told|sent|named|saw|had|were given)\b|^\s(?:was|were)\b|^\s(?:earlier|before (?:that|this|the change|today|then))\b/i.test(a);
        if (old && today(n)) return true;
      }
      // A sum the owner's evidence states, in a sentence that is not about what we charge.
      if (!ours.test(c) && found(canonical(facts)).some(x => x.n === n)) return true;
      if (!known) return false;
      const no = new RegExp(String.raw`\b(?:cannot|can not|unable to|not able to|will not|do not|does not|could not|\w+n't)\s(?:\w+\s){0,3}(?:do|offer|go|match|meet|accept|sell|give|lower|reduce|agree|approve|drop|come|work|confirm|set|make|get|start|order|place|run|deliver)\b(?!.*\b(?:but|only|less|lower|below|under|except|until|cheaper)\b)[^$;]{0,40}$`, 'i').test(b);
      if (no || /^\s(?:is|are|was|would be)\s(?:not(?! (?:an? )?(?:problem|issue))|below|under|less than|lower than|too low)\b/i.test(a)) return true;
      // Passed on for the owner to decide, and not said to be the price or to be agreed.
      if (/\bowner\b/i.test(c) && /\b(?:decid\w*|decision|ask\w*|look|passed|check\w*|request|question|proposal)\b/i.test(c) && !/\b(?:agreed|approved|accepted|confirmed|said|says|happy|fine|okay|ok)\b/i.test(c) && !/\b(?:is|are|be|costs?|at|have it for)\s$|:\s$/i.test(b)) return true;
      const yours = /\byour\b([^$;,]{0,60})$/i.exec(b)?.[1], budget = /\b(?:budget|limit|ceiling|maximum|max|target|range|cap|spend)\b/i;
      const mine = (yours != null && (budget.test(yours) || !ours.test(yours))) || /\byou(?:'d|'ve|'re| had| have| were| are)?\s(?:\w+ )?(?:mentioned|said|say|asked|ask|named|wrote|offered|offer|proposed|suggested|have|had|set|lose|spend|going by|hoped|wanted|want|need)\b[^$;,]{0,40}$/i.test(b) || /\bbudget\b[^$;,]{0,20}$/i.test(b)
        || /^\s(?:is |was )?(?:your |the )?(?:budget|limit|ceiling|maximum|cap)\b|^\s(?:that |which )?you(?:'ve| have| had)? (?:\w+ )?(?:mentioned|said|asked|have|named|wrote|offered|proposed|suggested|gave|set)\b/i.test(a);
      // "The pilot fits your $2,000 budget" agrees to $2,000, unless the pilot costs no more than that.
      return mine && (!(nods || /\b(?:within|inside|under|for) (?:your|the)\s(?:\w+\s){0,3}$/i.test(before) && !/\b(?:not|cannot|\w+n't)\b/i.test(c)) || (pilots.length && Math.max(...pilots) <= n) || all.some(x => x < n && live.includes(x)));
    });
    for (const { at, end } of out.reverse()) c = `${c.slice(0, at)}(…)${c.slice(end)}`;
    return c;
  }).join('\n');
}

const esc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), loose = t => esc(t.trim()).replace(/[_\s-]+/g, '[ -]');
/** The names in a sentence: products by id or name, and what of them has a price of its own. The longest reading wins. */
function names(product) {
  const goods = product.delivers.split('; ').map(d => /^([a-z][\w-]*): (.+)/.exec(d)).filter(Boolean).map(m => ({ p: m[1], about: m[2], name: m[2].split(/\s[-–—]\s|[(.,:]/)[0].trim() })), items = [...new Set(Object.keys(product.prices).map(k => k.split(' ').slice(1).join(' ')))].filter(i => i && i !== 'price');
  const hard = [...goods.map(g => ({ p: g.p, re: `(?:${[g.p, g.name].filter(Boolean).map(loose).join('|')})s?` })), ...items.map(i => { const w = i.split('_'), last = w.pop(); return { i, re: w.length ? `(?:(?:${w.map(esc).join('|')})[ -])+(?:${w.map(esc).join('|')}|${esc(last)})s?(?:[ -]${esc(last)})?|the ${esc(last)}(?=(?:\\s(?:is|costs|at|comes to))?\\s*[$])` : `${esc(last)}s?` }; })];
  // A word that only one product's description uses names it loosely: it allows that price beside the others, and rules out none.
  const own = goods.map(g => ({ p: g.p, words: new Set((g.about.toLowerCase().match(/[a-z]{5,}/g) ?? []).map(w => w.replace(/s$/, ''))) }));
  const soft = own.map(g => ({ p: g.p, re: new RegExp(`\\b(?:${[...g.words].filter(w => !/^(?:price|pilot|product|change|month|every)$/.test(w) && !own.some(o => o !== g && o.words.has(w))).map(esc).join('|') || '(?!)'})s?\\b`, 'i') })), softItem = items.filter(i => i.includes('_')).map(i => ({ i, re: new RegExp(`\\b(?:${i.split('_').filter(w => w.length > 3 && w !== 'pilot').map(esc).join('|') || '(?!)'})\\b`, 'i') }));
  return { soft: [...soft, ...softItem], in(c) {
    const at = hard.flatMap(h => [...c.matchAll(new RegExp(`\\b(?:${h.re})(?![\\w])`, 'gi'))].map(m => ({ p: h.p, i: h.i, at: m.index, end: m.index + m[0].length }))).sort((x, y) => x.at - y.at || y.end - x.end), out = [];
    for (const l of at) if (!out.length || l.at >= out.at(-1).end) { if (!/\b(?:no|without|not|before|after)(?: an?| the| any)?\s$/i.test(c.slice(0, l.at))) out.push(l); } else if (l.end - l.at > out.at(-1).end - out.at(-1).at) out[out.length - 1] = l;
    // "the pilot of Product A" is one thing, "the pilot and the plan" are two.
    const units = []; for (const l of out) { const u = units.at(-1), gap = u && c.slice(u.end, l.at); if (u?.i && (u.closed ? /^\s*$/ : u.i !== 'pilot' ? /^\s(?:to|with|on top of)(?: the| an?| your| any)?\s$/ : /(?!)/).test(gap)) { u.end = l.end; u.closed = true; } else if (u && !(l.p ? u.p : u.i) && /^(?:'s)?(?:[\s:,(]+(?:of|for|on|with|the|our|your|an?|team|in|under|to|using|paid|first|one))*[\s:(]*$/i.test(gap)) { Object.assign(u, l.p ? { p: l.p } : { i: l.i }); u.end = l.end; } else units.push({ ...l, joined: !!u && /^\W*(?:and|or|nor|plus|&|\+)(?:\s(?:the|our|an?|for))*\s*$/i.test(gap) }); }
    return units;
  } };
}

/** Amounts that are not the price of what they are said of: "Product A is $600" when 600 is what Product B costs. item: what a
 *  quote is for; quoted: its own price, which the check of the quote ties to the live one; talk: the latest messages, newest first. */
export function misplaced(text, product, item = null, { quoted = null, talk = [] } = {}) {
  const all = Object.keys(product.prices), book = names(product), bad = [], id = k => k.split(' ')[0], what = k => k.split(' ').slice(1).join(' ');
  const among = (keys, i) => { const same = keys.filter(k => what(k) === i); return same.length ? same : keys.filter(k => what(k).includes(i)); };
  const keysOf = (u, near) => { const mine = all.filter(k => id(k) === (u.p ?? near)); if (!u.i) return mine; if (u.p) return among(mine, u.i); const here = mine.filter(k => what(k) === u.i); return here.length ? here : among(all, u.i); };
  const spoken = (us, near) => ({ p: us.at(-1).p ?? near, keys: [...new Set(us.flatMap(u => keysOf(u, near)))] });
  let carry = null; const own = item && all.filter(k => k === item || what(k) === item);
  if (own?.length) carry = { p: id(own[0]), keys: own }; else for (const m of talk) { const us = parts(canonical(m)).flatMap(c => book.in(c)); if (us.length) { carry = spoken(us, null); if (us.length > 1) carry.p = null; break; } }
  for (const c of parts(canonical(text))) {
    const units = book.in(c), sums = found(c); let used = 0;
    for (const [j, { n, at, end }] of sums.entries()) {
      const next = sums[j + 1]?.at ?? c.length, near = units.filter(u => u.p && u.at < at).at(-1)?.p ?? carry?.p, group = i => { const g = [units[i]]; while (g[0].joined && units.indexOf(g[0]) > 0 && units[units.indexOf(g[0]) - 1].at >= used) g.unshift(units[units.indexOf(g[0]) - 1]); return g; };
      const behind = units.findIndex(u => u.at >= end && u.at < next), prior = units.findLastIndex(u => u.at >= used && u.at < at), link = behind < 0 ? '' : c.slice(end, units[behind].at);
      // "$600 for Product B" and "the $4,000 pilot" are named by what follows; otherwise the nearest name before the amount counts.
      const bound = behind >= 0 && (new RegExp(String.raw`^\s*(?:\(?\$[\d.]+\)?)?(?:${PER}|${LY})?\s*,?\s*(?:for|covers|buys|gets you|is (?:for|the price (?:of|for)|what))\s*(?:the|an?|your|our|one|each|full|first|whole)?\s*$`, 'i').test(link) || (/^\s*$/.test(link) && (prior < 0 || /\b(?:the|an?|our|your|this|one)\s*$/i.test(c.slice(0, at)))));
      const span = c.slice(used, at), hints = book.soft.filter(s => s.re.test(span) || s.re.test(c.slice(end, next))).flatMap(s => keysOf(s, near));
      let keys;
      if (bound) { let k = behind; while (units[k + 1]?.joined && units[k + 1].at < next) k++; carry = spoken(units.slice(behind, k + 1), near); keys = carry.keys; }
      else if (prior >= 0) { carry = spoken(group(prior), near); keys = carry.keys; const late = span.slice(units[prior].end - used); if (/,|\b(?:and|while|then)\b/i.test(late)) keys = [...keys, ...book.soft.filter(s => s.re.test(late.replace(/^.*?(?:,|\band\b|\bwhile\b|\bthen\b)(?!\s*(?:with|incl))/i, ' ')) && /,|\b(?:and|while|then)\b(?!\s*(?:with|incl))/i.test(late)).flatMap(s => keysOf(s, near))]; }
      else if (carry?.p && /\b(?:on its own|by itself|alone|separately|standalone)\b/i.test(span)) keys = all.filter(k => id(k) === carry.p);
      else if (hints.length) keys = [...(carry?.keys ?? []), ...hints];
      else keys = [...(carry?.keys ?? (behind < 0 ? all : [])), ...(behind >= 0 ? keysOf(units[behind], near) : [])];
      const per = new RegExp(`^(?:${PER}|${LY})`, 'i').exec(c.slice(end))?.slice(1).find(Boolean)?.toLowerCase().replace(/^mo$/, 'month') ?? /\b(month|quarter|year)ly (?:price|fee|cost|rate|charge)\b[^$]{0,20}$/i.exec(c.slice(0, at))?.[1].toLowerCase();
      // A pilot is paid once, unless the owner's page gives its price for each month.
      const fits = keys.filter(k => (n === product.prices[k] || (quoted != null && own?.includes(k) && n === quoted)) && (!per || (product.per?.[k] ? product.per[k] === per : /month|quarter|year|week/.test(what(k)) ? what(k).includes(per) : what(k) !== 'pilot')));
      if (!fits.length) bad.push(n);
      used = bound ? units[behind].end : end;
    }
    if (units.length) { const last = units.length - 1; let k = last; while (units[k].joined && k > 0) k--; carry = spoken(units.slice(k), units.slice(0, k + 1).filter(u => u.p).at(-1)?.p ?? carry?.p); }
  }
  return bad;
}
