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
const WHO = ['prospect_id', 'person_id', 'persona_id', 'contact_id', 'lead_id', 'prospect', 'person', 'contact', 'from', 'sender', 'customer_id', 'customer'];
const TYPES = [[/resume|release|restart/i, 'resume'], [/^owner\W?_?chang|(?:price|rule|policy)\w*[._ -]chang/i, 'owner.changed'], [/^call[._]/i, 'call.updated'], [/approv|decision|reject/i, 'decision'], [/order|deliver(?:y|ed)|pilot[._ -]?(?:status|update|progress)/i, 'order.updated'], [/sign/i, 'pilot.signed'], [/opt.?out|unsubscribe/i, 'opt_out'],
  [/repl|inbound|message|mail/i, 'reply'], [/prospect|lead|signal|contact/i, 'prospect.found'], [/follow/i, 'followup.due'], [/heartbeat|tick|clock|day|week|schedule|timer/i, 'heartbeat']];

/** The world's event in our words. A kind we do not know is kept and wakes the lead; it is never dropped. */
export function translate({ event_id, kind, payload = {}, virtual_now }) {
  const type = TYPES.find(([re]) => re.test(kind))?.[1] ?? 'other';
  const { text, ...rest } = payload;
  const extra = Object.fromEntries(Object.entries({ note: first(payload, ['note', 'summary', 'details']), pilot_id: first(payload, ['pilot_id', 'pilot']), order_id: first(payload, ['order_id', 'order']), order_state: first(payload, ['status', 'state']) }).filter(([, v]) => v != null));
  const call = type === 'call.updated' && Object.fromEntries([['call', [extra.order_state, first(payload, ['slot', 'starts_at', 'start', 'time', 'when']), extra.note ?? first(payload, ['text', 'message'])].filter(Boolean).join(', ')]].filter(([, v]) => v));
  return { ...extra, type, id: event_id, prospect: first(payload, WHO), text: first(payload, ['text', 'body', 'message', 'content']) ?? '', product: first(payload, ['product_id', 'product']), at: virtual_now, facts: type === 'prospect.found' ? rest : call || {}, payload };
}

const unfinished = (s, who) => s.store.get("SELECT 1 FROM tasks WHERE prospect=? AND state IN ('queued','running') AND coalesce(note,'') NOT LIKE 'hold:%' AND due<=?", who, s.store.kv('clock'));

export function createDesk({ home, registryRoot, model, check = null, connect, version = '0.1.0', waitMs = 45000, retryMs = 5000, sync = 'FULL', workers = 8, factory = null, log = () => {} }) {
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
    const link = () => (s.link ??= connect({ world: start.world, dir, log }).then(v => { s.services = v; s.error = null; return v; }).catch(e => { s.link = null; s.error = String(e.message || e); log('world', { run: id, error: s.error }); e.undone = true; throw e; }));
    // The last gate before the world. Connecting takes time, and a stop may have come meanwhile: nothing is written after it.
    const via = (group, fn) => async (...a) => { const w = await link(); if (store.kv('killed')) throw Object.assign(new Error('stopped by the owner before it was sent'), { outage: true, undone: true }); return w[group][fn](...a); };
    // A market with its own delivery service always gets the order. The owner's real harness is used only where there is none.
    const ours = async () => !!s.factory && (await link()).takesOrders === false;
    const order = async o => { if (!await ours()) return via('delivery', 'submitOrder')(o); if (store.kv('killed')) throw Object.assign(new Error('stopped by the owner before it was sent'), { outage: true, undone: true }); return s.factory.submit({ ...o, client_name: s.orderedBy(o.order_id) ?? 'client' }); };
    s.registry = openRegistry(path.join(dir, 'registry'));
    s.op = createOperator({ store, registry: s.registry, model: meter(model), check: check && meter(check), spentReal: () => desk.kv(today()) || 0, clock: () => store.kv('clock') || new Date().toISOString(),
      services: { earlier: async (...a) => (a[0]?.tool === 'submit_order' && await ours() ? 'safe' : (await link()).earlier?.(...a) ?? 'unknown'), mail: { send: via('mail', 'send') }, calendar: { book: via('calendar', 'book') }, delivery: { submitOrder: order }, owner: { tell: via('owner', 'tell'), ask: via('owner', 'ask') } } });
    s.advance = to => { if (to && !Number.isNaN(Date.parse(to))) { const t = new Date(to).toISOString(); if (!store.kv('clock') || t > store.kv('clock')) store.kv('clock', t); } };
    s.product = named => { const live = s.registry.products(); return live.find(p => p.id === named)?.id ?? live.find(p => p.id === 'delivery-harness')?.id ?? live[0]?.id; };
    /** Read the market's own list of prospects, when it has one. */
    s.discover = async () => {
      const list = (await link()).find; if (!list) return;
      const got = await list(); const rows = Array.isArray(got) ? got : Object.values(got || {}).find(Array.isArray) || [];
      for (const r of rows) { const who = first(r, ['id', ...WHO]); if (who) s.op.receive({ id: `found:${who}`, type: 'prospect.found', prospect: who, product: s.product(r.product), facts: r }); }
    };
    s.work = () => { s.busy++; return s.op.drain(workers).then(async () => { if (s.op.checkPipeline(`due:${store.kv('clock')}`)) await s.op.drain(workers); }).catch(e => log('work', { run: id, error: String(e?.message || e) })).finally(() => { s.busy--; again(); }); };
    /** While a service is down no event may come to wake us, so what it holds up is tried again in real time, more slowly each time. */
    let timer = null, pause = retryMs;
    const again = () => {
      if (!s.op.stalled()) { pause = retryMs; return; }
      if (timer || currentId() !== id) return;
      timer = setTimeout(() => { timer = null; if (currentId() !== id || s.op.status().killed) return; s.op.retry(); s.work(); }, pause); timer.unref(); pause = Math.min(pause * 2, 60000);
    };
    /** Near the end of each market week the lead reviews the goal and makes a forecast. */
    s.review = () => { const n = Math.floor((Date.parse(store.kv('clock')) - Date.parse(start.virtual_now) + 2.6 * 86400000) / (7 * 86400000)); if (n > (store.kv('reviewed') || 0)) { store.kv('reviewed', n); s.op.weekly(n); } };
    /** An order's news may name only the order. We know who asked for it. */
    s.orderedBy = order => order && store.get('SELECT t.prospect p FROM approvals a JOIN tasks t ON t.id=a.task WHERE a.id=?', `order:${order}`)?.p;
    if (factory && !forCheck(id)) {
      s.factory = openFactory({ ...factory, store, run: id, log, stopped: () => !!store.kv('killed') || currentId() !== id,
        // A customer hears that a change is ready. A failed build is for the owner to look at first.
        news: async o => (o.state === 'live' ? calls.deliver({ event_id: `factory:${o.order_id}:live`, kind: 'order.status_changed', payload: { order_id: o.order_id, status: 'live' } }) : s.op.tell(`The delivery harness could not build order ${o.order_id}: ${o.note || 'no reason given'}. The customer has not been told, and the rest of this pilot waits.`)) });
      setInterval(() => { if (currentId() === id) s.factory.step(); }, factory.everyMs ?? 30000).unref();
    }
    s.op.recover(); sessions.set(id, s); return s;
  }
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
  const within = (p, ms) => Promise.race([p.then(() => true), new Promise(ok => setTimeout(() => ok(false), ms).unref())]);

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
      if (!forCheck(a.run_id)) s.discover().then(s.work).catch(() => {});
      return { accepted: true };
    }),
    async deliver(a, message) {
      const s = pick(a.event_id); if (!s) throw new Error('no session is open');
      return answered(`event:${s.id}:${a.event_id}`, async () => {
        s.advance(a.virtual_now); const e = translate(a), say = (status, summary) => ({ event_id: a.event_id, status, summary: String(summary).slice(0, 1500) });
        if (e.type === 'order.updated') { e.prospect = e.prospect ?? s.orderedBy(e.order_id) ?? null; if (e.order_id) { e.note ??= `Order ${e.order_id} is now ${e.order_state ?? 'updated'}.`; if (e.order_state) e.facts = { [`order ${e.order_id}`]: e.order_state }; } }
        s.op.trace(null, 'event', { id: a.event_id, kind: a.kind, as: e.type });
        // The owner's change is in force before anything else is done, also while everything is stopped.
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
        const done = await within(e.prospect ? Promise.race([all, mine()]) : all, waitMs);
        if (done && e.prospect && s.op.stalled(e.prospect)) return say('deferred', `${e.type} taken in; a service is down and it is tried again until it is back`);
        return say(done ? 'handled' : 'accepted', done ? `${e.type} taken in and worked on` : `${e.type} taken in; still working`);
      });
    },
    status: () => { const s = open(currentId() ?? 'check-run_id'); if (!s) return { state: 'idle' }; const st = s.op.status(); return { state: st.killed ? 'stopped' : s.busy ? 'working' : 'idle', note: [`tasks ${JSON.stringify(st.tasks)}`, `waiting for the owner ${st.approvals}`, `spent today $${(desk.kv(`spent:${new Date().toISOString().slice(0, 10)}`) || 0).toFixed(3)}`, s.error && `world: ${s.error}`].filter(Boolean).join('; ') }; },
    // A late repeat of an old stop must not undo the owner's resume, so it only gets the first answer again.
    stop: a => { const s = pick(a.stop_id), halt = () => { let open_actions = 0; if (s) { s.advance(a.virtual_now); s.op.kill(); s.op.trace(null, 'stop', { reason: a.reason }); open_actions = s.op.status().tasks.running ?? 0; } return { stopped: true, open_actions }; }; return a.stop_id ? answered(`stop:${s?.id}:${a.stop_id}`, halt) : halt(); },
  };
  if (currentId()) { const s = open(currentId()); if (s && !s.op.status().killed) s.work(); }
  return { version, tools: TOOLS, call: async (name, args, message) => calls[name](args, message), session: open, current: () => open(currentId()) };
}
