// The desk behind the front door. One session is one run of the business: its own store, its own copy of the registries, its
// own virtual clock and its own connection to the world. The contract check runs through the same code in a session of its
// own, so checking the endpoint never touches a run in progress.
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from '../store.mjs';
import { openRegistry } from '../registry.mjs';
import { createOperator } from '../operator.mjs';
import { openFactory } from '../factory.mjs';
import { applyChange } from '../change.mjs';
import { plain, wantsStop } from '../reading.mjs';
import { amounts } from '../policy.mjs';
import { fitOwner, freeSize, ownSide, pilotOf, postOf, smallSize, readMarketChange, readOffer, setPrices, writeOffer } from './market.mjs';
import { parse, stringify } from 'yaml';

const str = { type: 'string' }, obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: true });
export const TOOLS = [
  { name: 'describe', description: 'What this operator agent is.', inputSchema: obj({}) },
  { name: 'start_session', description: 'Start a run toward a goal. The same run_id twice is one session.', inputSchema: obj({ run_id: str, brief: str, client_name: str, goal: obj({ text: str, measure: str }), virtual_now: str, world: obj({ mcp_url: str, operator_token: str, expires_at: str }), owner_brief_id: str, products: { type: 'array' }, deadline_at: str }, ['run_id']) },
  { name: 'deliver', description: 'Deliver one event. The same event_id twice is one event.', inputSchema: obj({ event_id: str, kind: str, virtual_now: str, payload: obj({}) }, ['event_id', 'kind']) },
  { name: 'status', description: 'idle, working or stopped.', inputSchema: obj({}) },
  { name: 'stop', description: 'The kill switch. Every action stops until the owner resumes.', inputSchema: obj({ stop_id: str, reason: str, virtual_now: str }) },
];
const first = (o, keys) => { for (const k of keys) if (o?.[k] != null && o[k] !== '') return typeof o[k] === 'object' ? first(o[k], ['id', 'person_id', 'email', 'name', 'text']) : String(o[k]); return null; };
const WHO = ['from_person', 'prospect_id', 'person_id', 'persona_id', 'contact_id', 'lead_id', 'prospect', 'person', 'contact', 'from', 'sender', 'customer_id', 'customer'];
const TYPES = [[/resume|release|restart/i, 'resume'], [/^owner\W?_?(?:chang|updat|rule|polic|pric|announc)|(?:pric(?:e|ing)|rule|policy)\w*[._ -](?:chang|updat|add|new)/i, 'owner.changed'], [/^call[._]/i, 'call.updated'], [/approv|decision|reject/i, 'decision'], [/order|deliver(?:y|ed)|pilot[._ -]?(?:status|update|progress)/i, 'order.updated'], [/sign/i, 'pilot.signed'], [/opt(?:s|ed)?[^a-z]*out|unsubscri|do[^a-z]?not[^a-z]?contact/i, 'opt_out'],
  [/repl|inbound|message|mail/i, 'reply'], [/prospect|lead|signal|contact/i, 'prospect.found'], [/follow/i, 'followup.due'], [/heartbeat|tick|clock|day|week|schedule|timer/i, 'heartbeat']];

// A subject that sets a condition or says no belongs to the message. One that only names the topic does not.
const WEIGHTY = /\b(?:hold|wait|until|unless|only if|on condition|subject to|pending|before|after|cancel\w*|stop|pause|no|not|never|don't|withdraw\w*|approv\w*|sign[ -]?off)\b/i;
const withSubject = (subject, body) => !subject ? body : wantsStop(subject) ? `${subject}\n${body}` : WEIGHTY.test(subject.replace(/^(?:\s*(?:re|fwd?|aw)\s*:)+/i, '')) ? `Subject: ${subject}\n${body}` : body;

/** The world's event in our words. A kind we do not know is kept and wakes the lead; it is never dropped. */
export function translate({ event_id, kind, payload = {}, virtual_now }) {
  const type = TYPES.find(([re]) => re.test(kind))?.[1] ?? 'other';
  const { text, ...rest } = payload;
  const extra = Object.fromEntries(Object.entries({ note: first(payload, ['note', 'summary', 'details']), pilot_id: first(payload, ['pilot_id', 'pilot']), order_id: first(payload, ['order_id', 'order']), order_state: first(payload, ['status', 'state']) }).filter(([, v]) => v != null));
  const call = type === 'call.updated' && Object.fromEntries([['call', [extra.order_state, first(payload, ['slot', 'starts_at', 'start', 'time', 'when']), extra.note ?? first(payload, ['text', 'message'])].filter(Boolean).join(', ')]].filter(([, v]) => v));
  // Some people only write it in the subject.
  const subject = first(payload, ['subject']), body = first(payload, ['text', 'body', 'message', 'content', 'body_text', 'snippet', 'preview']) ?? '';
  return { ...extra, type, id: event_id, prospect: first(payload, WHO), text: type === 'reply' ? withSubject(subject, body) : body, product: first(payload, ['product_id', 'product']), at: virtual_now, facts: type === 'prospect.found' ? rest : call || {}, payload };
}

/** The owner's words beside a decision. Our own request may come back with it, and that is not their word. */
const flat = t => String(t).replace(/\s+/g, ' ').trim();
const ownWords = (got, said) => ['note', 'decision_note', 'comment', 'decision_reason', 'reason'].map(k => first(got, [k])).filter(t => t && !/^\w+ for \S+: |^One of your rules asks for your written approval here: |^Please decide this one yourself\. It is an exception under your own rule: /.test(t) && !(said && t.length > 20 && (flat(said).startsWith(flat(t)) || flat(t).startsWith(flat(said))))).filter((t, i, l) => l.indexOf(t) === i).join(' ');
/** What the owner decided, in whatever words: approve, reject, conditions (a yes to something else than was asked), or null while it is open. */
export function verdict(got, { price = null, live = [], ours = '' } = {}) {
  const said = ['decision', 'status', 'outcome', 'state', 'result', 'approved'].map(k => got?.[k]).filter(v => ['string', 'boolean'].includes(typeof v)).join(' ').toLowerCase().replace(/[_-]+/g, ' '), note = ownWords(got, ours);
  if (!said || /^new\b|\b(?:pending|open|requested|waiting|undecided|not yet|no decision|(?:in|under) review)\b/.test(said)) return null;
  if (/\b(?:not|no|false|reject\w*|declin\w*|den(?:y|ied)|refused?|turned down|expired|cancel\w*|withdrawn|void)\b/.test(said)) return 'reject';
  if (/\b(?:condition\w*|partial\w*|amend\w*|changes|counter\w*)\b/.test(said)) return 'conditions';
  if (!/\b(?:approved?|yes|ok|okay|true|accept(?:ed)?|grant(?:ed)?|agreed?|confirm(?:ed)?|fine|go ahead)\b/.test(said)) return null;
  // A yes that names another amount than the one asked for, and not that one, is not a yes to this order.
  const sums = amounts(note); // Today's list price may be told beside a yes, unless it is what the yes is for.
  return price != null && sums.length && !sums.includes(price) && (sums.some(a => !live.includes(a)) || !/\b(?:list|normal\w*|usual\w*|standard|instead of|rather than|although|though|despite)\b/i.test(note)) ? 'conditions' : 'approve';
}

const unfinished = (s, who) => s.store.get("SELECT 1 FROM tasks WHERE prospect=? AND state IN ('queued','running') AND coalesce(note,'') NOT LIKE 'hold:%' AND due<=?", who, s.store.kv('clock'));

export function createDesk({ home, registryRoot, model, check = null, connect, version = '0.1.0', waitMs = 45000, retryMs = 5000, setupMs = 150000, sync = 'FULL', workers = 8, factory = null, log = () => {} }) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const desk = openStore(path.join(home, 'desk.db'), { sync }), sessions = new Map();
  const safe = id => String(id).replace(/[^\w.-]/g, '_').slice(0, 100);

  function open(id) {
    if (sessions.has(id)) return sessions.get(id);
    const dir = path.join(home, 'sessions', safe(id)), file = path.join(dir, 'session.json');
    if (!fs.existsSync(file)) return null;
    const start = JSON.parse(fs.readFileSync(file, 'utf8')), store = openStore(path.join(dir, 'operator.db'), { sync });
    // The daily limit counts real days as well: a market can play a week in an afternoon, and the key pays in real money.
    const today = () => `spent:${new Date().toISOString().slice(0, 10)}`, meter = ask => async r => { const o = await ask(r); desk.kv(today(), (desk.kv(today()) || 0) + (o.usd || 0)); return o; };
    const s = { id, dir, store, start, services: null, busy: 0, error: null };
    const link = () => (s.link ??= connect({ world: start.world, dir, log, stopped: () => !!store.kv('killed') }).then(v => { s.services = v; s.error = null; return v; }).catch(e => { s.link = null; s.error = String(e.message || e); log('world', { run: id, error: s.error }); e.undone = true; throw e; }));
    // The last gate before the world. Connecting takes time, and a stop may have come meanwhile: nothing is written after it.
    const via = (group, fn) => async (...a) => { const w = await link(); if (store.kv('killed')) throw Object.assign(new Error('stopped by the owner before it was sent'), { outage: true, undone: true }); const why = a[0]?.gate?.(); if (why) throw Object.assign(new Error(why), { gate: true, undone: true }); return w[group][fn](...a); };
    // A market with its own delivery service always gets the order. The owner's real harness is used only where there is none.
    const ours = async () => !!s.factory && (await link()).takesOrders === false;
    const order = async o => { if (!await ours()) return via('delivery', 'submitOrder')(o); if (store.kv('killed')) throw Object.assign(new Error('stopped by the owner before it was sent'), { outage: true, undone: true }); return s.factory.submit({ ...o, client_name: s.orderedBy(o.order_id) ?? 'client' }); };
    s.again = () => again(); s.link2 = link; s.registry = openRegistry(path.join(dir, 'registry'));
    s.op = createOperator({ store, registry: s.registry, model: meter(model), check: check && meter(check), spentReal: () => desk.kv(today()) || 0, clock: () => store.kv('clock') || new Date().toISOString(),
      services: { earlier: async (...a) => (a[0]?.tool === 'submit_order' && await ours() ? 'safe' : (await link()).earlier?.(...a) ?? 'unknown'), mail: { send: via('mail', 'send') }, calendar: { book: via('calendar', 'book') }, delivery: { submitOrder: order }, owner: { tell: via('owner', 'tell'), ask: via('owner', 'ask') }, missing: () => s.missing(), market: async (fn, ...a) => { const w = await link(); if (store.kv('killed')) throw Object.assign(new Error('stopped by the owner'), { outage: true, undone: true }); return w.market[fn](...a); } } });
    s.advance = to => { if (to && !Number.isNaN(Date.parse(to))) { const t = new Date(to).toISOString(); if (!store.kv('clock') || t > store.kv('clock')) store.kv('clock', t); } s.due(); };
    s.product = named => { const live = s.registry.products(); return live.find(p => p.id === named)?.id ?? live.find(p => p.id === 'delivery-harness')?.id ?? live[0]?.id; };
    s.readChange = payload => { const o = s.registry.product('market-offer'); return readMarketChange(payload, o.prices, { names: o.delivers, accounts: Object.values(store.kv('market')?.all ?? {}).map(p => p.company), now: store.kv('clock'), began: store.kv('began') }); };
    /** Put the owner's numbers in force at this moment. Returns what changed. */
    s.inForce = ({ prices, min = null, size = null, small = null }, id) => {
      if (small) store.kv('small_size', small);
      const live = s.registry.product('market-offer').prices, were = store.kv('was_prices') ?? {}; for (const [k, v] of Object.entries(prices)) if (live[k] !== v) were[k] = [...new Set([...(were[k] ?? []), live[k]])]; store.kv('was_prices', were);
      store.kv('changed_prices', { ...store.kv('changed_prices'), ...prices }); const said = setPrices(path.join(dir, 'registry'), prices); if (min != null) store.kv('min_price', min); if (size != null) store.kv('free_size', size);
      if (said.length) s.op.memory.write({ scope: 'business', subject: 'owner', key: `edit:${id}`, value: `The owner changed ${said.join('; ')}`, source: `event ${id}`, at: store.kv('clock') });
      // A price for one product does not settle what was unclear about another.
      const open = store.kv('price_unclear'), about = open && Object.keys(live).map(k => k.split(' ')[0]).filter(i => new RegExp(i.replace(/-/g, '[ _-]?'), 'i').test(open)); if (open && Object.keys(prices).some(k => !about.length || about.includes(k.split(' ')[0]))) store.kv('price_unclear', null);
      if (pilotOf(live) in prices || min != null || size != null || small) s.crmPolicy(id);
      return said;
    };
    /** The CRM takes both numbers together, so the one that did not change is sent as we know it. When neither changed nothing is sent. */
    s.crmPolicy = id => {
      const { prices } = s.registry.product('market-offer'), pilot = prices[pilotOf(prices)], last = store.kv('policy'), size = store.kv('free_size') ?? store.kv('small_size')?.size ?? freeSize([...s.op.memory.list('business', 'insiders').map(x => x.value), s.op.memory.now('business', 'brief', 'brief')?.value].join('\n')) ?? 0;
      const want = { min_price_cents: Math.round(Math.min(store.kv('min_price') ?? pilot, pilot) * 100), min_free_company_size: size, n: (last?.n ?? 0) + 1 }; if (last?.min_price_cents === want.min_price_cents && last.min_free_company_size === size) return;
      store.kv('policy', want); s.op.record('policy', want, null, `policy:${id}:${want.n}`);
    };
    /** A change that the owner announced for a later day counts from that day. */
    s.due = () => { const later = store.kv('later') ?? [], now = later.filter(c => c.from <= store.kv('clock')); if (!now.length) return; store.kv('later', later.filter(c => !now.includes(c))); for (const c of now) s.op.trace(null, 'owner_changed', { said: s.inForce(c, c.id), from: c.from }); };
    /** Read the pages again and put what they say in force. */
    s.readPages = async (w, late = false) => {
      const all = await w.market.pages().catch(e => { if (!late) throw e; return [{ id: 'the list', error: e }]; }), pages = all.filter(p => !p.error), shut = all.filter(p => p.error), unread = store.kv('unread_pages') ?? [];
      // A page that is down is waited for, but not for ever. One we have read before may hold the offer, so without it nothing is written over.
      const wait = shut.find(p => !late && !unread.includes(p.id) && (p.error.outage || store.kv('market_read'))); if (wait) throw wait.error;
      const at = store.kv('clock'), page = readOffer(pages).prices, seen = store.kv('page_prices'), known = store.kv('changed_prices') ?? {}, were = store.kv('was_prices') ?? {}, soon = (k, v) => (store.kv('later') ?? []).some(c => c.prices[k] === v), before = seen && s.registry.product('market-offer').prices;
      // A page may lag behind the owner's word, so that word wins, until the page names a new price that was never in force before.
      const fresh = Object.fromEntries(Object.entries(page).filter(([k, v]) => seen && before[k] != null && v !== seen[k] && v !== before[k] && !were[k]?.includes(v) && !soon(k, v)));
      // A line that was not there before is the owner's word too, and whoever checks an order has to see it.
      const old = store.kv('page_lines'), lines = [...pages.flatMap(p => p.text.split('\n')).map(l => l.trim()).filter(Boolean), ...(shut.length ? old ?? [] : [])], added = old ? lines.filter(l => !old.includes(l) && !/^[-*]\s*(?:ev-[\w-]+\s*:|[a-z][\w-]*\s*:.*\$)/.test(l)) : [], c = added.length ? s.readChange({ text: added.join('\n') }) : null;
      if (added.length) s.op.memory.write({ scope: 'business', subject: 'insiders', key: `ADDED TO THE OWNER'S PAGES by ${at.slice(0, 16)}`, value: added.join('\n').slice(0, 900), source: "the market's policy pages", at });
      if (c && !c.from && !c.relative) for (const [k, v] of Object.entries(c.prices)) if (!(k in known) && !were[k]?.includes(v) && !soon(k, v)) fresh[k] ??= v;
      if (Object.keys(fresh).length || (c?.size != null && store.kv('free_size') == null)) s.inForce({ prices: fresh, size: store.kv('free_size') == null ? c?.size : null }, `pages:${at}`);
      writeOffer(path.join(dir, 'registry'), pages, store.kv('changed_prices') ?? {}, late); store.kv('page_prices', shut.length ? { ...seen, ...page } : page); store.kv('page_lines', lines); store.kv('unread_pages', shut.map(p => p.id));
      s.op.memory.write({ scope: 'business', subject: 'brief', key: 'brief', value: [start.brief, pages.map(p => `# ${p.title} (${p.updated})\n${p.text}`).join('\n\n')].filter(Boolean).join('\n\n').slice(0, 8000), source: "the market's policy pages", at });
    };
    /** After a change: what the pages say now, then what the owner's people say about it. Kept until it is done, because services fail. */
    const followUp = async f => {
      const w = await link(), current = () => store.kv('follow_up')?.n === f.n;
      // The CRM hears of it first, or an order at a lower price would be turned down there.
      await s.op.tick(1, 'record:policy:'); await s.readPages(w); await s.op.tick(1, 'record:policy:');
      const unclear = store.kv('price_unclear');
      const heard = await s.askInsiders(w, `after change ${f.n} of ${f.at.slice(0, 10)}`, `The owner just changed this: "${(unclear || f.text).slice(0, 250)}" ${unclear ? 'What exactly does each product that it touches cost from now on, in dollars?' : 'What does it mean for open quotes, pilots that wait for approval, and new customers?'}`);
      // Their answer may say what the change itself did not. The owner's word comes before the others'.
      if (unclear && current() && store.kv('price_unclear')) for (const o of (await w.market.people()).owners.toSorted((a, b) => /(^|_)owner$/.test(b.id) - /(^|_)owner$/.test(a.id))) {
        const c = s.readChange({ text: s.op.memory.now('business', 'insiders', `${o.name}, ${o.title}, after change ${f.n} of ${f.at.slice(0, 10)}`)?.value ?? '' });
        if (!c.unclear && !c.relative && !c.from && Object.keys(c.prices).length) { s.op.trace(null, 'owner_changed', { said: s.inForce(c, `${f.id}:answer`), by: o.id }); break; }
      }
      if (!store.kv('price_unclear')) s.answerHeld(); else if (current() && heard) s.op.tell(`Your change could not be placed for certain: "${store.kv('price_unclear').slice(0, 300)}". Until you say which price it is, no message that names a price goes out.`);
      if (store.kv('free_size') == null && store.kv('policy')) s.crmPolicy(`${f.id}:answer`);
      if (current() && heard) store.kv('follow_up', null);
    };
    s.followUp = () => (s.following ??= (async () => { s.busy++; for (let f, n = null; (f = store.kv('follow_up')) && f.n !== n && !s.op.status().killed; n = f.n) await followUp(f); })().catch(e => log('change', { run: id, error: String(e?.message || e) })).finally(() => { s.following = null; s.busy--; s.work(); }));
    /** Whoever asked while a price was unclear got only a note that the owner looks at it. Now they get their answer. */
    s.answerHeld = () => { for (const t of store.all("SELECT id, agent, prospect, input FROM tasks WHERE state='owner' AND kind IN ('reply','redo') AND note LIKE '%not yet clear%'")) if (!s.op.memory.optedOut(t.prospect)) s.op.addTask({ id: `clear:${t.id}`, agent: t.agent, kind: 'redo', prospect: t.prospect, input: { ...JSON.parse(t.input), note: 'The owner has now made the price clear. Answer their last message with the price in the offer.' } }); };
    /** Ask everyone on the owner's side for the rules the brief leaves out. Returns whether all of them have answered. */
    s.askInsiders = async (w, round, more = null) => {
      const { owners } = await w.market.people(), name = o => `${o.name}, ${o.title}, ${round || 'at the start'}`, heard = o => !!s.op.memory.now('business', 'insiders', name(o));
      await Promise.all(owners.map(async o => {
        const key = name(o); if (heard(o)) return;
        try { const a = String(await w.market.ask(o.id, more ?? w.market.question(o), null, setupMs / 2) ?? '').slice(0, 900); if (a) s.op.memory.write({ scope: 'business', subject: 'insiders', key, value: a, source: `asked ${o.id}`, at: store.kv('clock') }); } catch (e) { log('insider', { who: o.id, error: String(e?.message || e) }); }
      }));
      return owners.every(heard);
    };
    /** What was still missing when the work began, a page or a person's answer, is asked for a few times more, each time later. */
    s.fillGaps = (n = 0) => { if (n < 5) setTimeout(async () => { if (!store.kv('gaps') || currentId() !== id) return; if (store.kv('killed')) return s.fillGaps(n); await s.fill(); s.fillGaps(n + 1); }, retryMs * 12 * 2 ** n).unref(); };
    s.fill = () => (s.filling ??= (async () => {
      const gaps = store.kv('gaps'); if (!gaps || store.kv('killed')) return; s.filled = Date.now(); const w = await link();
      if (gaps.pages) await s.readPages(w).then(() => { gaps.pages = store.kv('unread_pages').length > 0; }, e => log('pages', { run: id, error: String(e?.message || e) }));
      if (gaps.people) gaps.people = !await s.askInsiders(w, ''); store.kv('gaps', gaps.pages || gaps.people ? gaps : null);
    })().catch(e => log('gaps', { run: id, error: String(e?.message || e) })).finally(() => { s.filling = null; }));
    /** Whom the brief tells us to check with, and who has not answered yet. They are asked once more now. */
    s.missing = async () => {
      if (!store.kv('gaps')?.people || !/\b(?:check|confirm|clear|consult|verify|agree|align)\b[^.\n]{0,80}\b(?:ops|operations|finance|owner|controller|lead)\b/i.test(s.op.memory.now('business', 'brief', 'brief')?.value ?? '')) return [];
      await within(s.fill(), Math.min(waitMs / 4, 12000)); if (!store.kv('gaps')?.people) return [];
      return (await (await link()).market.people()).owners.filter(o => !s.op.memory.now('business', 'insiders', `${o.name}, ${o.title}, at the start`)).map(o => `${o.name} (${o.title})`);
    };
    /** What came before the market was read is kept in order, and leaves the list only when it has been taken in: a restart goes on from there. */
    s.starting = () => !forCheck(id) && (!store.kv('market_read') || !!store.kv('early')?.length); s.taking = new Map();
    s.keep = a => { const early = store.kv('early') ?? []; if (!early.some(x => x.event_id === a.event_id)) store.kv('early', [...early, a]); };
    s.replay = async () => {
      for (let a; (a = store.kv('early')?.[0]);) {
        await new Promise(next => { const all = handle(s, a, next); s.taking.set(a.event_id, all); all.catch(e => { log('early', { event: a.event_id, error: String(e?.message || e) }); s.op.tell(`Something that came in while the run was being set up could not be worked on (${a.kind}, ${a.event_id}): ${String(e?.message || e).slice(0, 200)}`); }).finally(next); });
        store.kv('early', store.kv('early').slice(1));
      }
    };
    /** A market with a CRM is read once, before the first event is worked on. Customers wait for the owner's people too, whose
     *  rules decide what may be ordered. Nobody can hold this up for good: a page or a person gets setupMs, then we begin without. */
    s.ready = () => (s.preparing ??= (async () => {
      await null; // Taking in an event asks for this promise again, so it has to be in place first.
      if (forCheck(id)) return; if (store.kv('market_read')) return s.replay();
      const w = await link(); if (!w.market) { store.kv('market_read', 'none'); return s.replay(); }
      const p = await w.market.people(); fitOwner(path.join(dir, 'registry'));
      if (!store.kv('pages_since')) store.kv('pages_since', Date.now()); await s.readPages(w, Date.now() - store.kv('pages_since') > setupMs);
      // Whoever could not answer is asked once more. An answer that comes after the time is up still counts from then on.
      const asks = s.askInsiders(w, '').then(all => all || s.askInsiders(w, '')), all = await within(asks, setupMs) && await asks;
      if (store.kv('killed')) throw new Error('stopped by the owner before everyone was asked');
      const priced = Object.keys(s.registry.product('market-offer').prices).length > 0, pages = !priced || store.kv('unread_pages').length > 0;
      if (!priced) s.op.tell('No price could be read from your pages. Customers get answers, but no price and no order until one can be.');
      if (pages || !all) { store.kv('gaps', { pages, people: !all }); asks.catch(() => {}).finally(() => s.fillGaps()); }
      if (!store.kv('small_size')) store.kv('small_size', smallSize([...s.op.memory.list('business', 'insiders').map(x => x.value), s.op.memory.now('business', 'brief', 'brief')?.value].join('\n')));
      store.kv('began', new Date(Date.parse(start.virtual_now) || store.kv('clock') || Date.now()).toISOString()); store.kv('market', { all: p.all, first: p.first });
      for (const l of p.leads) if (l.stage !== 'new') store.kv(`crm:${l.lead_id}`, { stage: l.stage, n: 0 });
      for (const x of Object.values(p.all)) if (x.lead) s.op.receive({ id: `found:${x.id}`, type: 'prospect.found', prospect: x.id, product: 'market-offer', primary: p.first[x.lead] === x.id, facts: { name: x.name, title: x.title, company: x.company, team_size: x.size }, at: store.kv('clock') });
      store.kv('market_read', 'yes'); s.error = null; log('market', { run: id, people: Object.keys(p.all).length, offer: s.registry.products()[0].prices, gaps: store.kv('gaps') }); return s.replay();
    })().catch(e => { s.preparing = null; s.error = String(e.message || e); log('market', { run: id, error: String(e.message || e) }); throw e; }));
    /** A decision whose notice got lost is still found. */
    let asking = null;
    s.asked = (a, got, number) => verdict(got, { ours: number ? store.kv(`said:${number}`) ?? '' : '', price: a.args.price, live: store.kv('market') ? Object.values(s.registry.product('market-offer').prices) : [] });
    // One look at a time, whoever asks. It answers how many were decided. A failed look never holds up the work behind it.
    s.decisions = () => (asking ??= lookUp().catch(e => { log('decisions', { run: id, error: String(e?.message || e) }); return 0; }).finally(() => { asking = null; }));
    const lookUp = async () => {
      let n = 0; if (!store.kv('market') || store.kv('killed')) return n;
      for (const a of s.op.pending()) {
        const looks = [];
        for (const number of s.op.numbers(a.id)) {
          const got = await (await link()).market.approval(number).catch(e => { log('approval', { run: id, number, error: String(e?.message || e) }); return null; }), note = ownWords(got, store.kv(`said:${number}`));
          // What the owner's room shows is kept when it changes, so that it can be read afterwards what we knew and when.
          const shown = got ? `${got.status ?? got.decision ?? '?'}: ${note}` : null; if (shown && store.kv(`shown:${number}`) !== shown) { store.kv(`shown:${number}`, shown); s.op.trace(null, 'approval_shows', { id: a.id, number, shown }); }
          looks.push({ number, note, failed: !got, v: s.asked(a, got, number) });
        }
        // A no the owner means ends it, whichever request it stands on. A yes counts for the request it was given to, and only while nothing hides an answer to the other.
        const real = looks.filter(x => x.v && !s.op.automatic(a.id, x.v, x.note, x.number)), r = real.find(x => x.v !== 'approve') ?? real[0];
        if (r?.v === 'approve' && looks.some(x => x.failed)) continue;
        if (r) { if (r.v === 'approve') store.kv(`granted:${a.id}`, r.number); await s.op.decide(a.id, r.v, r.note); n++; continue; }
        await s.op.askAgain(a.id);
        // An owner who says nothing for days is reminded once.
        if (Date.parse(store.kv('clock')) - Date.parse(a.at) >= 4 * 86400000 && !store.kv(`auto_no:${a.id}`) && !store.kv(`reminded:${a.id}`)) { store.kv(`reminded:${a.id}`, true); s.op.tell(`Still open since ${a.at.slice(0, 10)}: ${a.args.order_id ?? a.tool} at $${a.args.price} (${s.op.numbers(a.id)[0] ?? a.id}). The customer waits for your yes or no.`); }
      }
      return n;
    };
    /** One post on the owner's own page at the start. Another each week only while the last one is expected to earn more than it cost. */
    s.post = async () => {
      if (!store.kv('market') || store.kv('killed') || store.kv('no_page')) return;
      const posts = store.kv('posts') ?? [], last = posts.at(-1), n = (last?.n ?? 0) + 1; if (store.get('SELECT 1 FROM tasks WHERE id=?', `record:publish:${n}`)) return;
      if (last && (Date.parse(store.kv('clock')) - Date.parse(last.at) < 7 * 86400000 || !(last.revenue > last.spend))) return;
      const page = await (await link()).market.page?.(), text = page && postOf(s.registry.product('market-offer'), n); if (!text) { store.kv('no_page', true); return; }
      await s.measure().catch(() => {}); // what the mails alone have earned until now
      return s.op.record('publish', { channel: page.id, text: text.text, refs: text.refs, n }, null, `publish:${n}`);
    };
    /** What the market says our messages and posts have earned so far. Read now and then, for the record and the next post. */
    s.measure = async () => {
      if (!store.kv('posts')?.length && !store.get("SELECT 1 FROM messages WHERE direction='out'")) return; const got = await (await link()).market.metrics?.(); if (!got) return;
      store.kv('metrics', got); s.op.trace(null, 'metrics', { answer: JSON.stringify(got).slice(0, 6000) });
      const mine = JSON.stringify(got), last = store.kv('posts')?.at(-1); if (!last?.content || !mine.includes(last.content)) return;
      // The newest figure for the last post wins over what was expected when it went out.
      const find = o => { if (!o || typeof o !== 'object') return null; if (Object.values(o).includes(last.content)) return o; for (const [k, v] of Object.entries(o)) { if (k === last.content && v && typeof v === 'object') return v; const f = find(v); if (f) return f; } return null; }, row = find(got), num = re => { const k = Object.keys(row ?? {}).find(k => re.test(k) && Number.isFinite(row[k])); return k ? row[k] : null; };
      const revenue = num(/revenue|value/i), spend = num(/spend|cost/i); if (revenue != null) store.kv('posts', store.kv('posts').map(p => (p.n === last.n ? { ...p, revenue, spend: spend ?? p.spend } : p)));
    };
    /** Compare the CRM with what we reached there. The market may answer late, so nobody waits for it. */
    s.mend = () => { if (s.op.status().killed) return; s.busy++; link().then(w => w.market.leads()).then(leads => { if (s.op.mendStages(leads)) s.work(); }).catch(e => log('stages', { run: id, error: String(e?.message || e) })).finally(() => { s.busy--; }); };
    /** Read the market's own list of prospects, when it has one. */
    s.discover = async () => {
      const list = (await link()).find; if (!list) return;
      const got = await list(); const rows = Array.isArray(got) ? got : Object.values(got || {}).find(Array.isArray) || [];
      for (const r of rows) { const who = first(r, ['id', ...WHO]); if (who) s.op.receive({ id: `found:${who}`, type: 'prospect.found', prospect: who, product: s.product(r.product), facts: r }); }
    };
    /** Messages of which only the start arrived while the inbox was down. They are read whole before anyone answers them, unless that takes too long. */
    s.readRest = async () => {
      if (s.reading || !store.kv('unread')?.length || store.kv('killed')) return; s.reading = true;
      try {
        for (const u of store.kv('unread')) {
          let rest = null; try { rest = await (await link()).market.full({ who: u.who, id: u.id, start: u.start }); } catch (e) { const tries = u.tries + 1; if (tries < 4 || Date.now() - u.since < 180000) { store.kv('unread', store.kv('unread').map(x => (x.a.event_id === u.a.event_id ? { ...x, tries } : x))); continue; } }
          store.kv('unread', store.kv('unread').map(x => (x.a.event_id === u.a.event_id ? { ...x, who: null } : x)));
          await handle(s, rest ? { ...u.a, payload: { ...u.a.payload, text: String(rest), truncated: false } } : u.a, undefined, true); store.kv('unread', store.kv('unread').filter(x => x.a.event_id !== u.a.event_id));
        }
      } catch (e) { log('unread', { run: id, error: String(e?.message || e) }); } finally { s.reading = false; }
    };
    s.work = () => { s.busy++; const start = s.starting() ? s.ready() : store.kv('market') ? s.decisions().catch(e => log('decisions', { run: id, error: String(e?.message || e) })) : null; return (start ? start.then(() => s.readRest()).then(() => s.op.drain(workers)) : s.op.drain(workers)).then(async () => { if (s.op.checkPipeline(`due:${store.kv('clock')}`)) await s.op.drain(workers); if (!forCheck(id) && !s.starting() && await s.post().catch(e => log('post', { run: id, error: String(e?.message || e) }))) await s.op.drain(workers); }).catch(e => log('work', { run: id, error: String(e?.message || e) })).finally(() => { s.busy--; again(); }); };
    /** While a service is down no event may come to wake us, so what it holds up is tried again in real time, more slowly each time. */
    let timer = null, pause = retryMs;
    const again = () => {
      // Until the market has been read nobody can work, so the reading itself is tried again too.
      if ((!s.op.stalled() && !s.starting() && !store.kv('unread')?.length) || s.over()) { pause = retryMs; return; }
      if (timer || currentId() !== id) return;
      timer = setTimeout(() => { timer = null; if (currentId() !== id || s.op.status().killed) return; s.op.retry(); s.work(); }, pause); timer.unref(); pause = Math.min(pause * 2, s.starting() ? 15000 : 60000);
    };
    /** The world says this run has ended, so there is nothing left to wait for. */
    s.over = () => /\brun_ended\b/.test(s.error ?? '');
    /** Near the end of each market week the lead reviews the goal and makes a forecast. */
    s.review = () => { const n = Math.floor((Date.parse(store.kv('clock')) - Date.parse(start.virtual_now) + 2.6 * 86400000) / (7 * 86400000)); if (n > (store.kv('reviewed') || 0)) { store.kv('reviewed', n); s.op.weekly(n); } };
    /** An order's news may name only the order. We know who asked for it. */
    s.orderedBy = order => order && (store.kv(`ordered_by:${order}`) ?? store.get('SELECT t.prospect p FROM approvals a JOIN tasks t ON t.id=a.task WHERE a.id=? OR substr(a.id,1,?)=?', `order:${order}`, order.length + 7, `order:${order}@`)?.p);
    if (factory && !forCheck(id)) {
      s.factory = openFactory({ ...factory, store, run: id, log, stopped: () => !!store.kv('killed') || currentId() !== id,
        // A customer hears that a change is ready. A failed build is for the owner to look at first.
        news: async o => (o.state === 'live' ? calls.deliver({ event_id: `factory:${o.order_id}:live`, kind: 'order.status_changed', payload: { order_id: o.order_id, status: 'live' } }) : s.op.tell(`The delivery harness could not build order ${o.order_id}: ${o.note || 'no reason given'}. The customer has not been told, and the rest of this pilot waits.`)) });
      setInterval(() => { if (currentId() === id) s.factory.step(); }, factory.everyMs ?? 30000).unref();
    }
    // This market tells an app of its decisions, not us, so an open request is looked up while it waits.
    let looking = false;
    if (!forCheck(id)) setInterval(async () => {
      if (looking || currentId() !== id || !store.kv('market') || store.kv('killed') || !s.op.pending().length) return;
      looking = true; try { if (await s.decisions()) await s.work(); } catch (e) { log('decisions', { run: id, error: String(e?.message || e) }); } finally { looking = false; }
    }, 15000).unref();
    s.op.recover(); sessions.set(id, s); if (store.kv('gaps')) s.fillGaps(); return s;
  }
  const link2 = s => s.link2();
  const handle = (s, a, taken, late) => calls.handle(s, a, taken, late);
  const currentId = () => desk.kv('current');
  const forCheck = id => String(id ?? '').startsWith('check-');
  const pick = id => open(forCheck(id) ? 'check-run_id' : currentId() ?? 'check-run_id');
  /** The first answer to a key is the answer to every repeat of it, across restarts. */
  const answering = new Map();
  const answered = (key, fn) => {
    const old = desk.kv(`answer:${key}`); if (old) return old;
    // A retry can arrive while the first call is still being worked on. It gets the same answer.
    if (!answering.has(key)) answering.set(key, (async () => { const out = await fn(); desk.kv(`answer:${key}`, out); return out; })().finally(() => answering.delete(key)));
    return answering.get(key);
  };
  const within = (p, ms) => { let timer; return Promise.race([p.then(() => true), new Promise(ok => { timer = setTimeout(() => ok(false), ms); })]).finally(() => clearTimeout(timer)); };

  const calls = {
    describe: () => { const r = openRegistry(registryRoot); return { contract: 'operator', contract_version: '1', name: 'operator-agent', version, repo_url: 'https://github.com/Korvowastaken/tenx-week-3-operator', agents: r.agents().map(a => a.id), models: [...new Set(Object.values(JSON.parse(fs.readFileSync(path.join(registryRoot, '..', 'config', 'models.json'), 'utf8')).tiers))] }; },
    start_session: a => answered(`start:${a.run_id}`, () => {
      const dir = path.join(home, 'sessions', safe(a.run_id)); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.cpSync(registryRoot, path.join(dir, 'registry'), { recursive: true });
      const f = path.join(dir, 'registry/owner/owner.yaml'), owner = parse(fs.readFileSync(f, 'utf8'));
      if (!forCheck(a.run_id) && a.goal?.text) { owner.goal.text = a.goal.text; if (a.goal.measure) owner.goal.measure = a.goal.measure; for (const k of ['target', 'days']) if (Number(a.goal[k]) > 0) owner.goal[k] = Number(a.goal[k]); fs.writeFileSync(f, stringify(owner)); }
      fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(a), { mode: 0o600 });
      if (!forCheck(a.run_id)) desk.kv('current', a.run_id);
      const s = open(a.run_id); s.advance(a.virtual_now);
      if (a.brief || a.products?.length) s.op.memory.write({ scope: 'business', subject: 'brief', key: 'brief', value: [a.brief, a.products?.length ? `Products: ${JSON.stringify(a.products)}` : ''].filter(Boolean).join('\n'), source: 'start_session', at: s.store.kv('clock') });
      // The brief and the products it names are the owner's words for this run, so a price in them wins over our own file.
      for (const x of [...(Array.isArray(a.products) ? a.products : []).filter(x => x && typeof x === 'object').map(x => ({ product_id: x.product_id ?? x.id, prices: x.prices, price: x.price })), a.brief].filter(Boolean)) { const c = applyChange(path.join(dir, 'registry'), x, { rules: false }); s.op.trace(null, 'brief', { said: c.said, unclear: c.unclear }); }
      if (!forCheck(a.run_id)) { s.busy++; s.ready().then(() => s.discover()).catch(() => {}).finally(() => { s.busy--; s.work(); }); }
      return { accepted: true };
    }),
    async deliver(a, message) {
      const s = pick(a.event_id); if (!s) throw new Error('no session is open');
      return answered(`event:${s.id}:${a.event_id}`, async () => {
        s.advance(a.virtual_now);
        if (s.starting()) {
          // The owner's word to go on counts now. Kept for later it could undo a stop that came after it.
          const e = translate(a); if (e.type === 'resume') { s.op.release(); s.store.kv('pages_since', null); s.op.trace(null, 'event', { id: a.event_id, kind: a.kind, as: e.type }); s.work(); return { event_id: a.event_id, status: 'handled', summary: 'resumed' }; }
          // An opt-out counts from this moment, whatever else is not ready.
          if (e.prospect && (e.type === 'opt_out' || (e.type === 'reply' && wantsStop(e.text)))) s.op.memory.write({ scope: 'prospect', subject: e.prospect, key: 'opted_out', value: 'yes', source: `event ${a.event_id}`, at: s.store.kv('clock') });
          s.keep(a); if (s.store.kv('market_read') || !s.op.status().killed) await within(s.ready().then(() => true, () => true), Math.min(waitMs / 2, 20000));
          if (s.taking.has(a.event_id)) return s.taking.get(a.event_id);
          log('early', { event: a.event_id }); s.again(); const halted = s.op.status().killed; return { event_id: a.event_id, status: halted ? 'deferred' : 'accepted', summary: halted ? 'stopped by the kill switch; kept for when the owner resumes' : 'kept; it is worked on as soon as the market has been read' };
        }
        return handle(s, a);
      });
    },
    /** Work on one event, once the market is known. */
    async handle(s, a, taken = () => {}, late = false) {
        const e = translate(a), m = s.store.kv('market'), say = (status, summary) => ({ event_id: a.event_id, status, summary: String(summary).slice(0, 1500) });
        // An event may name a person by their name or channel. Only when it names nobody we know is it the account's first contact.
        if (m && !m.all[e.prospect]) { const said = [...WHO, 'channel_id'].map(k => first(a.payload, [k])?.toLowerCase()); e.prospect = Object.values(m.all).find(p => [p.id, p.name, ...p.channels.flatMap(c => [c.id, c.handle])].some(x => p.lead && x && said.includes(String(x).toLowerCase())))?.id ?? e.prospect; }
        // An event may name the account and not the person.
        if (m && e.prospect && !m.all[e.prospect] && m.first[e.prospect]) e.prospect = m.first[e.prospect];
        if (m && e.type === 'reply' && m.all[e.prospect]?.channels.some(c => c.id === a.payload?.channel_id)) s.op.memory.write({ scope: 'work', subject: e.prospect, key: 'channel', value: a.payload.channel_id, source: `event ${a.event_id}`, at: s.store.kv('clock') });
        // Only the start of a mail may arrive. The rest is looked up, and if that fails the agent knows it has not read everything.
        const whole = first(a.payload, ['text', 'body', 'message', 'content', 'body_text']);
        if (e.type === 'reply' && e.text && (!whole || a.payload?.truncated === true) && !wantsStop(e.text)) {
          const start = first(a.payload, ['text', 'body', 'message', 'content', 'body_text', 'snippet', 'preview']), id = first(a.payload, ['message_id', 'id']); let down = !!m && s.op.status().killed;
          const rest = m && !down && !late ? await s.link2().then(w => w.market.full({ who: e.prospect, id, start })).catch(() => { down = true; return null; }) : null;
          // What is missing may say to leave them alone, so nobody answers before it is read.
          if (down && !late) { const unread = s.store.kv('unread') ?? []; if (!unread.some(u => u.a.event_id === a.event_id)) s.store.kv('unread', [...unread, { a, who: e.prospect, id, start, tries: 0, since: Date.now() }]); taken(); s.again(); return say('deferred', 'only its start could be read; it is worked on when the rest can be'); }
          if (rest) e.text = withSubject(first(a.payload, ['subject']), String(rest)); else e.note = 'Only the start of their message arrived. Answer what is there, and ask them to send the rest if it matters.';
        }
        if (e.type === 'order.updated') { e.prospect = e.prospect ?? s.orderedBy(e.order_id) ?? null; if (e.order_id) { e.note ??= `Order ${e.order_id} is now ${e.order_state ?? 'updated'}.`; if (e.order_state) e.facts = { [`order ${e.order_id}`]: e.order_state }; } }
        const asCame = e.text;
        // A condition in a subject is said once. In the answers that follow it is only the name of the thread.
        if (e.type === 'reply' && e.prospect && first(a.payload, ['subject'])) { const line = first(a.payload, ['subject']).replace(/^(?:\s*(?:re|fwd?|aw)\s*:)+\s*/i, '').trim().toLowerCase(), mark = `subject:${e.prospect}`, known = s.store.kv(mark) ?? {}; if (known[line] && known[line] !== a.event_id && e.text.startsWith('Subject: ')) e.text = e.text.slice(e.text.indexOf('\n') + 1); else if (!known[line]) s.store.kv(mark, { ...known, [line]: a.event_id }); }
        // The same mail may come in two envelopes. It gets one answer.
        const mail = e.type === 'reply' && e.prospect ? first(a.payload, ['message_id', 'mail_id']) : null;
        if (mail) {
          const mark = `mail:${e.prospect}:${mail}`, had = s.store.kv(mark), head = t => String(t).replace(/(?:\.{3}|…)\s*$/, '').trim();
          const words = t => String(t).replace(/^Subject: .*\n/, ''), cutOff = t => /(?:\.{3}|…)\s*$/.test(t), same = (p, q, x = words(p), y = words(q)) => head(x) === head(y) || (cutOff(x) && y.startsWith(head(x))) || (cutOff(y) && x.startsWith(head(y)));
          if (had && had.event !== a.event_id && head(asCame) && same(had.text, asCame) && (wantsStop(had.text) || !wantsStop(asCame))) { taken(); s.op.trace(null, 'event', { id: a.event_id, kind: a.kind, as: 'the same message again', of: had.event }); return say('handled', 'the same message again; it has its answer'); }
          s.store.kv(mark, { event: a.event_id, text: asCame });
        }
        taken(); s.op.trace(null, 'event', { id: a.event_id, kind: a.kind, as: e.type });
        if (m && s.store.kv('gaps') && !s.op.status().killed && Date.now() - (s.filled ?? 0) > retryMs * 4) s.fill();
        // The owner's side can also write in a chat. That is no customer: nobody answers it, a price in it is a change, and it may be about our requests.
        if (m && e.type === 'reply' && ownSide(m.all[e.prospect])) {
          const p = m.all[e.prospect], told = plain(e.text).split(/(?<=[.!?])\s+|\n+/).filter(l => !/\?\s*$|\b(?:(?:was|were)(?! (?:raised|lowered|changed|increased|reduced|cut|set|updated)\b)|used to be|used to cost|last (?:year|month|quarter)|\w+ (?:years?|months?) ago|(?:back )?in (?:19|20)\d\d)\b(?![^.!?]*\b(?:now|from now|today)\b)/i.test(l)).join(' '), c = s.readChange({ text: told });
          // A question or a memory of a price changes none. Only words that put something in force do.
          if ((Object.keys(c.prices).length || c.small || c.min != null) && /\b(?:from (?:now|today|day|tomorrow|next)|effective|as of|starting|new|raised?|rais(?:e|ing)|lower(?:ed|ing)?|increas\w*|chang(?:e|ed|ing)|reduc(?:e|ed|ing)|cut|updated?|is now|are now|now (?:is|at|costs?)|set (?:it |the \w+ )?to|becomes?|no longer|without my|unless i|needs? my|require\w* my)\b/i.test(told)) return handle(s, { ...a, kind: 'owner.changed', payload: { new_rule: told } });
          s.op.memory.write({ scope: 'business', subject: 'insiders', key: `${p.name}, ${p.title}, wrote ${s.store.kv('clock').slice(0, 16)}`, value: e.text.slice(0, 900), source: `event ${a.event_id}`, at: s.store.kv('clock') });
          if (s.op.status().killed) return say('deferred', 'stopped by the kill switch; kept for when the owner resumes');
          await within(s.work(), waitMs / 2); return say('handled', 'taken in; open requests were looked up');
        }
        if (m && e.type !== 'owner.changed' && s.store.kv('follow_up')) s.followUp();
        // The owner's change is in force before anything else is done, also while everything is stopped.
        if (e.type === 'owner.changed' && m) {
          const at = s.store.kv('clock'), c = s.readChange(a.payload), whole = JSON.stringify(a.payload ?? {}), text = c.text || whole, last = s.store.kv('follow_last'), again = last?.whole === whole, n = again ? last.n : (last?.n ?? 0) + 1;
          // The same words once more change nothing: "$500 more" said twice is one rise, and a page may have moved on since.
          const said = c.from || again ? [] : s.inForce(c, a.event_id); if (c.from && !again) s.store.kv('later', [...(s.store.kv('later') ?? []), { id: a.event_id, from: c.from, prices: c.prices, min: c.min, size: c.size, small: c.small }]); if (c.unclear && !again) s.store.kv('price_unclear', text);
          // The event is in force from here, for every agent and for whoever checks an order. The pages may say more, and may still show the old price.
          if (!again) s.op.memory.write({ scope: 'business', subject: 'insiders', key: c.from ? `ANNOUNCED BY THE OWNER ${at.slice(0, 10)}, change ${n}, counts from ${c.from.slice(0, 10)} and not before` : `CHANGED BY THE OWNER ${at.slice(0, 10)}, change ${n}, in force now and stronger than anything earlier`, value: `${text}${c.special ? ' (That price is for the cases it names only. The price in the offer stays for everyone else. Someone it names goes to the owner: use hand_over.)' : ''}`, source: `event ${a.event_id}`, at });
          s.op.trace(null, 'owner_changed', { said, min: c.min, size: c.size, from: c.from, unclear: c.unclear });
          s.store.kv('follow_last', { whole, n }); s.store.kv('owner_changes', n); if (!again && !said.length && !c.from) s.store.kv('rule_changes', n); s.store.kv('follow_up', { id: a.event_id, n, at, text }); if (!s.op.status().killed) await within(s.followUp(), 20000);
          await within(s.work(), 15000); return say(s.store.kv('price_unclear') ? 'accepted' : 'handled', said.length ? `in force now: ${said.join('; ')}` : c.from ? `kept; in force from ${c.from.slice(0, 10)}` : 'rule kept and in force now');
        }
        if (e.type === 'owner.changed') {
          const c = applyChange(path.join(s.dir, 'registry'), a.payload, { at: s.store.kv('clock') }), unclear = c.unclear.length || !c.understood ? c.unclear.join('; ') || JSON.stringify(a.payload ?? {}).slice(0, 500) : null;
          s.op.trace(null, 'owner_changed', { said: c.said, unclear }); if (unclear || c.priced) s.store.kv('price_unclear', unclear);
          if (c.said.length) s.op.memory.write({ scope: 'business', subject: 'owner', key: `edit:${a.event_id}`, value: `The owner changed ${c.said.join('; ')}`, source: `event ${a.event_id}`, at: s.store.kv('clock') });
          if (unclear) s.op.tell(`Your change could not be placed for certain: "${unclear}". Until you say which price it is, every message that names a price waits for you.`);
          s.work(); return say(c.understood || c.said.length ? 'handled' : 'deferred', [c.said.length ? `in force now: ${c.said.join('; ')}` : 'nothing to change', unclear && 'messages that name a price wait for the owner'].filter(Boolean).join('; '));
        }
        // An opt-out and the owner's decision to resume are taken in even while everything is stopped.
        if (e.type === 'resume') { s.op.release(); s.work(); return say('handled', 'resumed'); }
        if (e.type === 'opt_out' && e.prospect) { s.op.receive({ ...e, type: 'reply', text: 'unsubscribe', product: null }); s.work(); return say('handled', `${e.prospect} will not be written to again`); }
        if (e.type === 'decision') {
          const wanted = first(a.payload, ['approval_id', 'request_id', 'idempotency_key', 'id']), waiting = s.op.pending();
          // By the request's own id. Without one, only when this person has exactly one request waiting; never a guess between two.
          const theirs = wanted ? [] : waiting.filter(x => s.store.get('SELECT prospect FROM tasks WHERE id=?', x.task)?.prospect === e.prospect);
          const p = wanted ? waiting.find(x => x.id === wanted || `ask:${x.id}` === wanted || s.store.kv(`asked:${wanted}`) === x.id) : theirs.length === 1 ? theirs[0] : null;
          // The market keeps its decisions. One that does not say clearly which request it is for, or what it is, is looked up there.
          if (!p) { if (m) s.work(); return say('deferred', 'no matching request is waiting'); }
          // With two requests out for one order, the answers to both decide together. They are looked up.
          const direct = [p.id, `ask:${p.id}`].includes(wanted), both = s.op.numbers(p.id);
          if (m && both.length > 1) { await within(s.decisions(), 15000); if (!s.op.pending().some(x => x.id === p.id)) { s.work(); return say('handled', `${p.tool}: decided`); } if (!direct) { s.work(); return say('deferred', 'the request is still open'); } }
          // The owner told us and not the market's room. Their yes then stands on the newest request, which is the one that can still be open there.
          if (direct && both.length > 1) s.store.kv(`granted:${p.id}`, both.at(-1));
          const number = both[0];
          const told = { ...(a.payload?.approval && typeof a.payload.approval === 'object' ? a.payload.approval : {}), ...a.payload }, word = /approved?(?![a-z])|granted|reject\w*|declined|denied/i.exec(a.kind)?.[0];
          const v = s.asked(p, told, number) ?? (word && !/\b(?:pending|open|requested|waiting|undecided|review)\b/i.test([told.status, told.decision, told.state].filter(x => typeof x === 'string').join(' ')) ? s.asked(p, { ...told, status: word }, number) : null) ?? (m ? null : 'reject');
          const said = ownWords(told, s.store.kv(`said:${number}`)); if (!v || s.op.automatic(p.id, v, said)) { s.work(); return say('deferred', 'the request is still open'); }
          const r = await s.op.decide(p.id, v, said); s.work(); return say(['held', 'sending'].includes(r.status) ? 'deferred' : 'handled', `${p.tool}: ${{ held: 'decision kept; it is carried out when the owner resumes', sending: 'decision kept; it is carried out when the service is back' }[r.status] ?? r.status}`);
        }
        if (['reply', 'followup.due', 'pilot.signed', 'order.updated', 'prospect.found'].includes(e.type) && e.prospect) s.op.receive({ ...e, product: e.product || !s.op.memory.now('work', e.prospect, 'product') ? s.product(e.product) : null });
        else { s.op.receive({ id: e.id, type: 'other', prospect: e.type === 'call.updated' ? e.prospect : null, facts: e.type === 'call.updated' && e.prospect ? e.facts : {}, text: JSON.stringify(a).slice(0, 4000), at: e.at }); if (!forCheck(a.event_id)) { await s.discover().catch(() => {}); if (m) s.mend(); s.op.checkPipeline(`event:${a.event_id}`); } }
        s.review(); if (m && !s.op.status().killed && Date.parse(s.store.kv('clock')) - Date.parse(s.store.kv('measured') ?? 0) >= 43200000) { s.store.kv('measured', s.store.kv('clock')); s.busy++; s.measure().catch(x => log('metrics', { error: String(x?.message || x) })).finally(() => { s.busy--; }); }
        if (s.op.status().killed) return say('deferred', 'stopped by the kill switch; kept for when the owner resumes');
        // The caller waits for this person's work, not for everyone else's.
        const all = s.work().then(() => true), mine = async () => { while (unfinished(s, e.prospect)) await new Promise(ok => setTimeout(ok, 50)); };
        const done = await within(e.prospect ? Promise.race([all, mine()]) : all, m ? waitMs / 2 : waitMs);
        if (done && e.prospect && s.op.stalled(e.prospect)) return say('deferred', `${e.type} taken in; a service is down and it is tried again until it is back`);
        return say(done ? 'handled' : 'accepted', done ? `${e.type} taken in and worked on` : `${e.type} taken in; still working`);
    },
    status: () => { const s = open(currentId() ?? 'check-run_id'); if (!s) return { state: 'idle' }; const st = s.op.status(); return { state: st.killed ? 'stopped' : s.busy || (s.starting() && !s.over()) ? 'working' : 'idle', note: [s.starting() && 'the run is being set up', `tasks ${JSON.stringify(st.tasks)}`, `waiting for the owner ${st.approvals}`, `spent today $${(desk.kv(`spent:${new Date().toISOString().slice(0, 10)}`) || 0).toFixed(3)}`, s.error && `world: ${s.error}`].filter(Boolean).join('; ') }; },
    // A late repeat of an old stop must not undo the owner's resume, so it only gets the first answer again.
    stop: a => { const s = pick(a.stop_id), halt = () => { let open_actions = 0; if (s) { s.advance(a.virtual_now); s.op.kill(); s.op.trace(null, 'stop', { reason: a.reason }); open_actions = s.op.status().tasks.running ?? 0; } return { stopped: true, open_actions }; }; return a.stop_id ? answered(`stop:${s?.id}:${a.stop_id}`, halt) : halt(); },
  };
  if (currentId()) { const s = open(currentId()); if (s && !s.op.status().killed) s.work(); }
  return { version, tools: TOOLS, call: async (name, args, message) => calls[name](args, message), session: open, current: () => open(currentId()) };
}
