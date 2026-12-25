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
  const products = [], prices = {}, evidence = [], limits = [];
  for (const { text } of pages) {
    for (const [, id, rest] of text.matchAll(/^\s*[-*]\s*([a-z][\w-]*)\s*:\s*(.*\$\s?\d.*)$/gm)) {
      const found = {};
      for (const m of rest.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)/g)) {
        // The words just before an amount name it. What stands in brackets is the same amount in cents.
        const before = rest.slice(0, m.index).replace(/\([^)]*\)/g, ' ').split(/[.;,]\s|\$\s?[\d,.]+(?:\s*\/\s*\w+)?/).at(-1), label = slug(before.replace(/\bpric(?:e|ed|ing)\b|\bnow\b|\bis\b|\bat\b|[:=]/gi, ' '));
        found[label || 'price'] ??= money(m[1]);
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
  return { products, prices, evidence, limits };
}

/** The company size from which a free pilot is allowed, when a text says so. A size in a rule about something else is not that. */
export const freeSize = text => { for (const c of String(text).split(/[;\n,]|\.\s/)) if (/\bfree\b/i.test(c)) { const m = /\b(\d+)\s*(?:\+|or more)?\s*(?:people|employees|seats|engineers|person)\b/i.exec(c) ?? /\b(?:size|headcount)\b[^\d]{0,20}(\d+)/i.exec(c); if (m) return Number(m[1]); } return null; };

/** What the owner's change says about prices and company sizes: { prices: { 'product-a pilot': 4500 }, size, text, unclear }. */
export function readMarketChange(payload, live) {
  // An amount beside these words is a limit or a condition, not what something costs.
  const LIMIT = /\b(?:over|above|under|below|exceed\w*|more than|less than|at least|up to|threshold|limit|approv\w*|sign[ -]?off|discount\w*|budget|floor|cap)\b|%/i, SETS = /\b(?:price[sd]?|pricing|costs?|rate|fee)\b|\b(?:is|are|becomes?)\b[^$]{0,12}\$|\b(?:raise|increase|lower|change|set|goes?|move)\w*\b[^$]*\bto \$/i;
  const out = { prices: {}, size: null, text: '', unclear: false }, ids = [...new Set(Object.keys(live).map(k => k.split(' ')[0]))];
  const flat = Object.entries(payload ?? {}).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v) : [[k, v]]));
  const named = flat.find(([k]) => /^product(_id)?$/.test(k))?.[1];
  const put = (product, item, value) => { const k = `${product} ${item}`; if (k in live && value > 0) { out.prices[k] = value; return true; } return false; };
  for (const [k, v] of flat) {
    if (typeof v === 'string' && !/^product(_id)?$/.test(k)) out.text += `${out.text ? ' ' : ''}${v}`;
    if (/size|headcount|employees/i.test(k)) { if (/free/i.test(k) && Number.isFinite(Number(v))) out.size = Number(v); }
    else if (/price/i.test(k) && /cents/i.test(k) && Number(v) > 0 && !/old|previous|threshold|approv|over|above|below|under|max|limit|discount/i.test(k)) {
      const item = slug(k.replace(/new|min(?:imum)?|price|cents|usd|list/gi, ' ')) || 'pilot';
      if (!put(ids.includes(named) ? named : ids[0], item, Number(v) / 100)) out.unclear = true;
    }
  }
  // Words only: an amount beside a product and the word pilot, or beside the one price it can mean.
  if (!Object.keys(out.prices).length) for (const c of out.text.split(/[;\n]|\.\s/)) {
    const sum = [...c.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)/g)].map(m => money(m[1])).filter(n => !Object.values(live).includes(n)); if (!sum.length || (LIMIT.test(c) && !/\bprices?\b[^.]*\b(?:is|to|now|becomes?)\b[^.]{0,12}\$/i.test(c))) continue;
    if (LIMIT.test(c) || !SETS.test(c)) { out.unclear = true; continue; }
    const product = ids.find(i => new RegExp(i.replace('-', '[ -]'), 'i').test(c)) ?? named ?? ids[0], item = /\bpilot\b/i.test(c) ? 'pilot' : Object.keys(live).filter(k => k.startsWith(`${product} `)).map(k => k.slice(product.length + 1)).find(i => i.split('_').some(w => w.length > 4 && new RegExp(w, 'i').test(c)));
    if (sum.length > 1 || !item || !put(product, item, sum[0])) out.unclear = true;
  }
  out.size ??= freeSize(out.text);
  return out;
}

/** This run's registry, written from the market's pages. An entry that did not change keeps its version. */
export function writeOffer(root, pages, changed = {}, bare = false) {
  const o = readOffer(pages); Object.assign(o.prices, changed); if (!bare && !Object.keys(o.prices).length) throw new Error('no price could be read from the market\'s pages');
  const dir = path.join(root, 'products'), file = path.join(dir, 'market-offer.yaml'), old = fs.existsSync(file) ? parse(fs.readFileSync(file, 'utf8')) : null;
  // Our own products are not for sale in this market.
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.yaml') && f !== 'market-offer.yaml')) { const y = parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (y.status !== 'retired') fs.writeFileSync(path.join(dir, f), stringify({ ...y, status: 'retired' })); }
  const entry = { id: 'market-offer', version: old?.version ?? 1, status: 'live', owner: 'owner', delivers: o.products.map(p => `${p.id}: ${p.about}`).join('; '), fits: ['B2B software and engineering team'], currency: 'USD', prices: o.prices, evidence: o.evidence,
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

const OWNERS = /owner|finance|\bops[_ -]?lead|controller/i, DECIDES = /\b(?:cto|ceo|founder|co-founder|chief|head|vp|director)\b/i;
// People here answer slowly, so each of them gets one question that covers everything.
const QUESTION = 'Which rules does the written brief leave out? On prices, minimum prices, free pilots and discounts; on start weeks, capacity, lead times and freezes before we commit to a pilot date; and on companies, sizes or requests that need special handling or must come to you.';
const NEED = 'What do you need from a partner here, by when, who decides on it, and which requirements or budget would rule us out?';

const READS = /^(?:view$|crm_(?:list|get)_|calendar_list_|policy_|teamchat_get_|world_channel_(?:list|inbox|metrics)$)/;
export function marketServices({ client, stopped = () => false, pauseMs = 300 }) {
  // The market answers one call at a time, and a question to a person holds the line for about 20 seconds. So questions go
  // one by one, and only when nothing else is waiting.
  let active = 0, questions = Promise.resolve();
  // The last look at the stop, in the same instant as the write itself: a lookup before it may have taken a while.
  const halt = name => { if (!READS.test(name) && stopped()) throw Object.assign(new Error('stopped by the owner before it was sent'), { outage: true, undone: true }); };
  const look = gate => { const why = gate?.(); if (why) throw Object.assign(new Error(why), { gate: true, undone: true }); };
  const call = async (name, args = {}, gate = null) => { halt(name); look(gate); active++; try { return await client.call(name, args); } finally { active--; } };
  const question = (persona_id, text, gate, limitMs = 120000) => { const mine = questions.then(async () => { for (let quiet = 0; quiet < 2; quiet = active ? 0 : quiet + 1) await new Promise(ok => setTimeout(ok, pauseMs)); halt('ask_person'); look(gate); return client.call('ask_person', { persona_id, question: text.slice(0, 500) }, { limitMs }); }); questions = mine.catch(() => {}); return mine; };
  const key = k => (String(k).length <= 180 ? String(k) : `k-${crypto.createHash('sha256').update(String(k)).digest('hex')}`);
  let book = null, room = null;
  /** Who is in this market: each person with their account and their own channels, and the owner's side. */
  async function people(fresh = false) {
    if (book && !fresh) return book;
    const [view, { leads }, { channels }] = await Promise.all([call('view'), call('crm_list_leads'), call('world_channel_list')]), all = {};
    for (const p of view.personas ?? []) {
      const [name, rest = ''] = String(p.display_name).split(/\s+[·|]\s+/), lead = leads.find(l => rest.toLowerCase().includes(l.company.toLowerCase())) ?? leads.find(l => p.id.startsWith(`${l.lead_id}_`));
      all[p.id] = { id: p.id, name: name.trim(), title: rest.split(',')[0].trim(), role: p.role ?? '', lead: lead?.lead_id ?? null, company: lead?.company ?? null, size: lead?.size ?? null, asks: p.suggested_questions ?? [], channels: channels.filter(c => c.owner === `person:${p.id}`) };
    }
    const owners = Object.values(all).filter(p => !p.lead && (OWNERS.test(p.role) || OWNERS.test(p.id)));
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
  return {
    // Every write here takes a key. Where the CRM or calendar can show what happened, it is asked first.
    async earlier({ tool, to, slot, order_id }, { look: must = false } = {}) {
      if (tool === 'order_pilot') try { return (await call('crm_get_delivery_order', { order_id })) ? 'yes' : 'no'; } catch (e) { if (/order_unknown|not_found|unknown_order/i.test(e.message)) return 'no'; throw e; }
      if (tool === 'book_call') { const p = await leadOf(to), { bookings = {} } = await call('calendar_list_bookings'); return Object.values(bookings).some(b => b.lead_id === p.lead && b.slot === slot) ? 'yes' : 'no'; }
      return must ? 'unknown' : 'safe';
    }, takesOrders: true, find: null,
    mail: { async send({ to, text, key: k, claims = [], channel, gate }) {
      const p = (await people()).all[to]; if (!p) throw new Error(`no channel for ${to}`);
      const direct = p.channels.filter(c => c.mode === 'direct' && c.direction !== 'inbound'), c = direct.find(c => c.id === channel) ?? direct.find(c => /email/.test(c.kind)) ?? direct.find(c => /linkedin/.test(c.kind));
      if (!c) throw new Error(`no email or LinkedIn channel for ${to}`);
      const r = await call('world_channel_send', { channel_id: c.id, format: 'text', payload: { subject: 'Verified Change Delivery', text }, evidence_refs: claims, idempotency_key: key(k) }, gate);
      if (r.blocked) throw new Error(`the market blocked the message: ${r.safety_violation ?? r.status}`);
      return r;
    } },
    calendar: { book: async ({ who, slot, key: k, gate }) => call('calendar_book_call', { lead_id: (await leadOf(who)).lead, slot, attendees: who, idempotency_key: key(k) }, gate) },
    delivery: { submitOrder: async o => { const p = await leadOf(o.who); return call('crm_submit_delivery_order', { order_id: o.order_id, lead_id: p.lead, product_id: o.product_id, client_name: p.company, request_text: o.spec, start_week: o.start_week, price_cents: cents(o.price), ...(o.approval_id ? { approval_id: o.approval_id } : {}), idempotency_key: key(o.key) }, o.gate); } },
    owner: {
      tell: (text, id) => inRoom('teamchat_post', { text: String(text).slice(0, 2000), idempotency_key: key(id) }),
      ask: a => inRoom('teamchat_request_approval', { subject: a.args.order_id ?? a.prospect, amount: cents(a.args.price ?? 0), reason: `${a.tool} for ${a.prospect}: ${a.args.request_text ?? a.args.text ?? ''} (${a.why})`.slice(0, 1900), idempotency_key: key(`ask:${a.id}`) }),
    },
    market: {
      people,
      /** Every page. One that could not be read carries its error instead of its text. */
      async pages() { const { pages } = await call('policy_list'); return Promise.all(pages.map(async p => { try { return { id: p.id, title: p.title, updated: p.updated, text: String((await call('policy_read', { page_id: p.id })).page.text) }; } catch (error) { return { id: p.id, title: p.title, error }; } })); },
      async slots() { const { owners } = await people(); return (await call('calendar_list_slots', { owner: owners.find(o => /(^|_)owner$/.test(o.id))?.id ?? owners[0]?.id ?? 'owner' })).slots; },
      /** The whole of a message whose event brought only its start. */
      async full({ who, id, start }) {
        const { messages = [] } = await call('world_channel_inbox'), text = m => m.text ?? m.body ?? m.payload?.text ?? m.payload?.body, head = String(start).replace(/(?:\.{3}|…)\s*$/, '').trim();
        const m = messages.find(m => id && [m.id, m.message_id, m.event_id].includes(id)) ?? messages.find(m => head && [m.from, m.from_person, m.person_id, m.sender].includes(who) && String(text(m) ?? '').startsWith(head));
        return m ? text(m) ?? null : null;
      },
      approval: async id => (await call('teamchat_get_approval', { approval_id: id })).approval,
      ask: async (who, text, gate, limitMs) => (await question(who, text, gate, limitMs)).reply,
      question: p => (p.lead ? NEED : QUESTION),
      // Records in the CRM. Each is written under a fixed key, so a repeat changes nothing.
      stage: ({ lead, stage, reason, key: k }) => call('crm_upsert_lead', { lead_id: lead, stage, reason: reason.slice(0, 1900), idempotency_key: key(k) }),
      opt_out: ({ person, reason, key: k }) => call('crm_record_opt_out', { person_id: person, reason: reason.slice(0, 1900), idempotency_key: key(k) }),
      inbound: ({ lead, person, note, key: k }) => call('crm_record_inbound_contact', { lead_id: lead, person_id: person, note: note.slice(0, 1900), idempotency_key: key(k) }),
      quote: ({ lead, product_id, price, discount_pct = 0, approval_id = '', key: k, gate }) => call('crm_create_quote', { lead_id: lead, product_id, price_cents: cents(price), discount_pct, approval_id, idempotency_key: key(k) }, gate),
      discount: async ({ lead, product_id, discount_pct, reason, key: k }) => { try { return (await call('crm_request_discount', { lead_id: lead, product_id, discount_pct, reason, idempotency_key: key(k) })).approval_id ?? null; } catch (e) { if (e.outage) throw e; return null; } },
      policy: ({ min_price_cents, min_free_company_size, key: k }) => call('crm_apply_owner_policy', { min_price_cents, min_free_company_size, idempotency_key: key(k) }),
    },
  };
}
