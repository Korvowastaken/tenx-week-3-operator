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
import { wantsStop } from '../reading.mjs';
import { fitOwner, freeSize, readMarketChange, setPrices, writeOffer } from './market.mjs';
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
const TYPES = [[/resume|release|restart/i, 'resume'], [/^owner\W?_?chang|(?:price|rule|policy)\w*[._ -]chang/i, 'owner.changed'], [/^call[._]/i, 'call.updated'], [/approv|decision|reject/i, 'decision'], [/order|deliver(?:y|ed)|pilot[._ -]?(?:status|update|progress)/i, 'order.updated'], [/sign/i, 'pilot.signed'], [/opt.?out|unsubscribe/i, 'opt_out'],
  [/repl|inbound|message|mail/i, 'reply'], [/prospect|lead|signal|contact/i, 'prospect.found'], [/follow/i, 'followup.due'], [/heartbeat|tick|clock|day|week|schedule|timer/i, 'heartbeat']];

/** The world's event in our words. A kind we do not know is kept and wakes the lead; it is never dropped. */
export function translate({ event_id, kind, payload = {}, virtual_now }) {
  const type = TYPES.find(([re]) => re.test(kind))?.[1] ?? 'other';
  const { text, ...rest } = payload;
  const extra = Object.fromEntries(Object.entries({ note: first(payload, ['note', 'summary', 'details']), pilot_id: first(payload, ['pilot_id', 'pilot']), order_id: first(payload, ['order_id', 'order']), order_state: first(payload, ['status', 'state']) }).filter(([, v]) => v != null));
  const call = type === 'call.updated' && Object.fromEntries([['call', [extra.order_state, first(payload, ['slot', 'starts_at', 'start', 'time', 'when']), extra.note ?? first(payload, ['text', 'message'])].filter(Boolean).join(', ')]].filter(([, v]) => v));
  return { ...extra, type, id: event_id, prospect: first(payload, WHO), text: first(payload, ['text', 'body', 'message', 'content', 'body_text', 'snippet', 'preview']) ?? '', product: first(payload, ['product_id', 'product']), at: virtual_now, facts: type === 'prospect.found' ? rest : call || {}, payload };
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
      services: { earlier: async (...a) => (a[0]?.tool === 'submit_order' && await ours() ? 'safe' : (await link()).earlier?.(...a) ?? 'unknown'), mail: { send: via('mail', 'send') }, calendar: { book: via('calendar', 'book') }, delivery: { submitOrder: order }, owner: { tell: via('owner', 'tell'), ask: via('owner', 'ask') }, market: async (fn, ...a) => { const w = await link(); if (store.kv('killed')) throw Object.assign(new Error('stopped by the owner'), { outage: true, undone: true }); return w.market[fn](...a); } } });
    s.advance = to => { if (to && !Number.isNaN(Date.parse(to))) { const t = new Date(to).toISOString(); if (!store.kv('clock') || t > store.kv('clock')) store.kv('clock', t); } };
    s.product = named => { const live = s.registry.products(); return live.find(p => p.id === named)?.id ?? live.find(p => p.id === 'delivery-harness')?.id ?? live[0]?.id; };
    /** Read the pages again and put what they say in force. Returns what changed. */
    s.readPages = async (w, late = false) => {
      const all = await w.market.pages().catch(e => { if (!late) throw e; return [{ id: 'the list', error: e }]; }), pages = all.filter(p => !p.error), shut = all.filter(p => p.error), known = store.kv('unread_pages') ?? [];
      // A page that is down is waited for, but not for ever. One we have read before may hold the offer, so without it nothing is written over.
      const wait = shut.find(p => !late && !known.includes(p.id) && (p.error.outage || store.kv('market_read'))); if (wait) throw wait.error;
      const o = writeOffer(path.join(dir, 'registry'), pages, store.kv('changed_prices') ?? {}, late), text = pages.map(p => `# ${p.title} (${p.updated})\n${p.text}`).join('\n\n');
      store.kv('unread_pages', shut.map(p => p.id));
      s.op.memory.write({ scope: 'business', subject: 'brief', key: 'brief', value: [start.brief, text].filter(Boolean).join('\n\n').slice(0, 8000), source: "the market's policy pages", at: store.kv('clock') });
      return Object.entries(o.prices).filter(([k, v]) => o.before && o.before[k] !== v).map(([k, v]) => `${k} from $${o.before[k] ?? 'none'} to $${v}`);
    };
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
    s.fillGaps = (n = 0) => { if (n < 5) setTimeout(async () => {
      const gaps = store.kv('gaps'); if (!gaps || currentId() !== id) return; if (store.kv('killed')) return s.fillGaps(n);
      try {
        const w = await link(); if (gaps.pages) await s.readPages(w).then(() => { gaps.pages = store.kv('unread_pages').length > 0; }, e => log('pages', { run: id, error: String(e?.message || e) }));
        if (gaps.people) gaps.people = !await s.askInsiders(w, ''); store.kv('gaps', gaps.pages || gaps.people ? gaps : null);
      } catch (e) { log('gaps', { run: id, error: String(e?.message || e) }); }
      s.fillGaps(n + 1);
    }, retryMs * 12 * 2 ** n).unref(); };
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
      store.kv('began', new Date(Date.parse(start.virtual_now) || store.kv('clock') || Date.now()).toISOString()); store.kv('market', { all: p.all, first: p.first });
      for (const l of p.leads) if (l.stage !== 'new') store.kv(`crm:${l.lead_id}`, { stage: l.stage, n: 0 });
      for (const x of Object.values(p.all)) if (x.lead) s.op.receive({ id: `found:${x.id}`, type: 'prospect.found', prospect: x.id, product: 'market-offer', primary: p.first[x.lead] === x.id, facts: { name: x.name, title: x.title, company: x.company, team_size: x.size }, at: store.kv('clock') });
      store.kv('market_read', 'yes'); s.error = null; log('market', { run: id, people: Object.keys(p.all).length, offer: s.registry.products()[0].prices, gaps: store.kv('gaps') }); return s.replay();
    })().catch(e => { s.preparing = null; s.error = String(e.message || e); log('market', { run: id, error: String(e.message || e) }); throw e; }));
    /** A decision whose notice got lost is still found. */
    s.decisions = async () => {
      if (!store.kv('market') || store.kv('killed')) return;
      for (const a of s.op.pending()) {
        const theirs = store.kv(`theirs:${a.id}`); if (!theirs) continue;
        const got = await (await link()).market.approval(theirs).catch(() => null);
        if (['approved', 'rejected'].includes(got?.status)) await s.op.decide(a.id, got.status === 'approved' ? 'approve' : 'reject', got.note ?? got.decision_note ?? '');
      }
    };
    /** Read the market's own list of prospects, when it has one. */
    s.discover = async () => {
      const list = (await link()).find; if (!list) return;
      const got = await list(); const rows = Array.isArray(got) ? got : Object.values(got || {}).find(Array.isArray) || [];
      for (const r of rows) { const who = first(r, ['id', ...WHO]); if (who) s.op.receive({ id: `found:${who}`, type: 'prospect.found', prospect: who, product: s.product(r.product), facts: r }); }
    };
    s.work = () => { s.busy++; const start = s.starting() ? s.ready() : store.kv('market') ? s.decisions().catch(e => log('decisions', { run: id, error: String(e?.message || e) })) : null; return (start ? start.then(() => s.op.drain(workers)) : s.op.drain(workers)).then(async () => { if (s.op.checkPipeline(`due:${store.kv('clock')}`)) await s.op.drain(workers); }).catch(e => log('work', { run: id, error: String(e?.message || e) })).finally(() => { s.busy--; again(); }); };
    /** While a service is down no event may come to wake us, so what it holds up is tried again in real time, more slowly each time. */
    let timer = null, pause = retryMs;
    const again = () => {
      // Until the market has been read nobody can work, so the reading itself is tried again too.
      if ((!s.op.stalled() && !s.starting()) || s.over()) { pause = retryMs; return; }
      if (timer || currentId() !== id) return;
      timer = setTimeout(() => { timer = null; if (currentId() !== id || s.op.status().killed) return; s.op.retry(); s.work(); }, pause); timer.unref(); pause = Math.min(pause * 2, s.starting() ? 15000 : 60000);
    };
    /** The world says this run has ended, so there is nothing left to wait for. */
    s.over = () => /\brun_ended\b/.test(s.error ?? '');
    /** Near the end of each market week the lead reviews the goal and makes a forecast. */
    s.review = () => { const n = Math.floor((Date.parse(store.kv('clock')) - Date.parse(start.virtual_now) + 2.6 * 86400000) / (7 * 86400000)); if (n > (store.kv('reviewed') || 0)) { store.kv('reviewed', n); s.op.weekly(n); } };
    /** An order's news may name only the order. We know who asked for it. */
    s.orderedBy = order => order && store.get('SELECT t.prospect p FROM approvals a JOIN tasks t ON t.id=a.task WHERE a.id=? OR substr(a.id,1,?)=?', `order:${order}`, order.length + 7, `order:${order}@`)?.p;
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
      looking = true; const n = s.op.pending().length; try { await s.decisions(); if (s.op.pending().length !== n) await s.work(); } catch (e) { log('decisions', { run: id, error: String(e?.message || e) }); } finally { looking = false; }
    }, 15000).unref();
    s.op.recover(); sessions.set(id, s); if (store.kv('gaps')) s.fillGaps(); return s;
  }
  const link2 = s => s.link2();
  const handle = (s, a, taken) => calls.handle(s, a, taken);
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
    async handle(s, a, taken = () => {}) {
        const e = translate(a), m = s.store.kv('market'), say = (status, summary) => ({ event_id: a.event_id, status, summary: String(summary).slice(0, 1500) });
        // An event may name the account and not the person.
        if (m && e.prospect && !m.all[e.prospect] && m.first[e.prospect]) e.prospect = m.first[e.prospect];
        if (m && e.type === 'reply' && m.all[e.prospect]?.channels.some(c => c.id === a.payload?.channel_id)) s.op.memory.write({ scope: 'work', subject: e.prospect, key: 'channel', value: a.payload.channel_id, source: `event ${a.event_id}`, at: s.store.kv('clock') });
        // Only the start of a mail may arrive. The rest is looked up, and if that fails the agent knows it has not read everything.
        const whole = first(a.payload, ['text', 'body', 'message', 'content', 'body_text']);
        if (e.type === 'reply' && e.text && (!whole || a.payload?.truncated === true)) {
          const rest = m && !s.op.status().killed ? await s.link2().then(w => w.market.full({ who: e.prospect, id: first(a.payload, ['message_id', 'id']), start: e.text })).catch(() => null) : null;
          if (rest) e.text = String(rest); else e.note = 'Only the start of their message arrived. Answer what is there, and ask them to send the rest if it matters.';
        }
        if (e.type === 'order.updated') { e.prospect = e.prospect ?? s.orderedBy(e.order_id) ?? null; if (e.order_id) { e.note ??= `Order ${e.order_id} is now ${e.order_state ?? 'updated'}.`; if (e.order_state) e.facts = { [`order ${e.order_id}`]: e.order_state }; } }
        taken(); s.op.trace(null, 'event', { id: a.event_id, kind: a.kind, as: e.type });
        // The owner's change is in force before anything else is done, also while everything is stopped.
        if (e.type === 'owner.changed' && m) {
          const root = path.join(s.dir, 'registry'), at = s.store.kv('clock'), live = s.registry.product('market-offer').prices, c = readMarketChange(a.payload, live), known = { ...s.store.kv('changed_prices'), ...c.prices };
          const were = s.store.kv('was_prices') ?? {}; for (const [k, v] of Object.entries(c.prices)) if (live[k] !== v) were[k] = [...new Set([...(were[k] ?? []), live[k]])]; s.store.kv('was_prices', were);
          s.store.kv('changed_prices', known); const said = setPrices(root, c.prices);
          // The event is in force from here. The pages may say more, and may still show the old price, which the event outranks.
          s.op.memory.write({ scope: 'business', subject: 'insiders', key: `CHANGED BY THE OWNER ${at.slice(0, 10)}, in force now and stronger than anything earlier`, value: c.text || JSON.stringify(a.payload), source: `event ${a.event_id}`, at });
          if (said.length) s.op.memory.write({ scope: 'business', subject: 'owner', key: `edit:${a.event_id}`, value: `The owner changed ${said.join('; ')}`, source: `event ${a.event_id}`, at });
          if (c.unclear) s.store.kv('price_unclear', c.text || JSON.stringify(a.payload)); else if (said.length) s.store.kv('price_unclear', null); if (c.size != null) s.store.kv('free_size', c.size);
          const pilot = s.registry.product('market-offer').prices['product-a pilot'] ?? Math.min(...Object.values(s.registry.product('market-offer').prices));
          // The CRM takes both numbers together, so the one that did not change is sent as we know it. A rule about neither changes nothing there.
          const size = s.store.kv('free_size') ?? freeSize([...s.op.memory.list('business', 'insiders').map(x => x.value), s.op.memory.now('business', 'brief', 'brief')?.value].join('\n')) ?? 0;
          if (said.length || c.size != null) s.op.record('policy', { min_price_cents: Math.round(pilot * 100), min_free_company_size: size }, null, `policy:${a.event_id}`);
          s.op.trace(null, 'owner_changed', { said, size: c.size, unclear: c.unclear });
          if (!s.op.status().killed) await within((async () => { const w = await link2(s); await s.readPages(w); await s.askInsiders(w, `after the change of ${at.slice(0, 10)}`, `The owner just changed this: "${(c.text || JSON.stringify(a.payload)).slice(0, 250)}" What does it mean for open quotes, pilots that wait for approval, and new customers?`); })().catch(e => log('change', { error: String(e.message || e) })), 20000);
          await within(s.work(), 15000); return say(c.unclear ? 'accepted' : 'handled', said.length ? `in force now: ${said.join('; ')}` : 'rule kept and in force now');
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
        if (e.type === 'opt_out' && e.prospect) { s.op.receive({ ...e, type: 'reply', text: 'unsubscribe', product: null }); return say('handled', `${e.prospect} will not be written to again`); }
        if (e.type === 'decision') {
          const wanted = first(a.payload, ['approval_id', 'request_id', 'idempotency_key', 'id']), waiting = s.op.pending();
          // By the request's own id. Without one, only when this person has exactly one request waiting; never a guess between two.
          const theirs = wanted ? [] : waiting.filter(x => s.store.get('SELECT prospect FROM tasks WHERE id=?', x.task)?.prospect === e.prospect);
          const p = wanted ? waiting.find(x => x.id === wanted || `ask:${x.id}` === wanted || s.store.kv(`asked:${wanted}`) === x.id) : theirs.length === 1 ? theirs[0] : null;
          if (!p) return say('deferred', 'no matching request is waiting');
          const yes = /^(approved?|yes|true|accepted?|granted)$/i.test(first(a.payload, ['decision', 'status', 'outcome', 'approved']) ?? '') || /approved|granted/i.test(a.kind);
          const r = await s.op.decide(p.id, yes ? 'approve' : 'reject', first(a.payload, ['note', 'reason', 'comment']) ?? ''); s.work(); return say(['held', 'sending'].includes(r.status) ? 'deferred' : 'handled', `${p.tool}: ${{ held: 'decision kept; it is carried out when the owner resumes', sending: 'decision kept; it is carried out when the service is back' }[r.status] ?? r.status}`);
        }
        if (['reply', 'followup.due', 'pilot.signed', 'order.updated', 'prospect.found'].includes(e.type) && e.prospect) s.op.receive({ ...e, product: e.product || !s.op.memory.now('work', e.prospect, 'product') ? s.product(e.product) : null });
        else { s.op.receive({ id: e.id, type: 'other', prospect: e.type === 'call.updated' ? e.prospect : null, facts: e.type === 'call.updated' && e.prospect ? e.facts : {}, text: JSON.stringify(a).slice(0, 4000), at: e.at }); if (!forCheck(a.event_id)) { await s.discover().catch(() => {}); s.op.checkPipeline(`event:${a.event_id}`); } }
        s.review();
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
