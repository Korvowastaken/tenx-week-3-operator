// The executor: one loop runs every agent. It loads the record, builds the context, asks the model for actions, checks each
// action's tier, performs it once, and writes the trace. State is saved before and after every action, so a crash at any
// point resumes without repeating anything.
import crypto from 'node:crypto';
import { openMemory } from './memory.mjs';
import { assemble } from './context.mjs';
import { checkAction } from './policy.mjs';
import { pipeline, standing } from './pipeline.mjs';

const TRIGGER = { reply: 'conversation', 'prospect.found': 'research', 'followup.due': 'outreach', 'pilot.signed': 'pilot', 'order.updated': 'pilot' };
const OPT_OUT = /\b(unsubscribe|opt(?:ing)?[ -]?out|(?:take|remove) (?:me|us|my \w+(?: address)?|our \w+(?: address)?) (?:off|from)|stop (?:writing|emailing|contacting|messaging)|(?:do not|don't|never) (?:write|email|contact|message)(?: to)? (?:me|us)(?: again)?|leave (?:me|us) alone|no (?:more|further) (?:emails|messages|contact))\b/i;
// What a model may put in an action. Anything else, such as a source or an approval flag, is dropped before the policy sees it.
export const FIELDS = { send_message: ['text', 'template', 'claims', 'price', 'discount_pct'], send_quote: ['text', 'item', 'price', 'discount_pct', 'claims'], book_call: ['slot'], remember: ['key', 'value'], promise: ['id', 'text'], set_stage: ['stage'],
  leave_alone: [], submit_order: ['pilot', 'change', 'spec'], assign_task: ['agent', 'kind', 'prospect', 'product', 'step'], report_to_owner: ['text'], forecast: ['measure', 'value', 'by', 'why'] };
const RESERVED = new Set(['opted_out']);

export function createOperator({ store, registry, services, model, clock = () => new Date().toISOString(), spentReal = () => 0 }) {
  const memory = openMemory(store);
  const trace = (task, step, detail = {}, usd = 0) => store.run('INSERT INTO traces(at,task,agent,trigger,step,detail,usd) VALUES(?,?,?,?,?,?,?)', clock(), task?.id ?? null, task?.agent ?? null, task?.input?.trigger ?? null, step, JSON.stringify(detail), usd);
  const spent = agent => store.get(`SELECT coalesce(sum(usd),0) s FROM traces WHERE substr(at,1,10)=? ${agent ? 'AND agent=?' : ''}`, ...[clock().slice(0, 10), ...(agent ? [agent] : [])]).s;
  const row = t => t && { ...t, input: JSON.parse(t.input) };

  /** One task per id. The id says what the work is, so two planners that want the same work create it once. */
  function addTask({ id, agent, kind, prospect = null, input = {}, due = clock() }) {
    return store.run("INSERT OR IGNORE INTO tasks(id,agent,kind,prospect,input,state,due,created) VALUES(?,?,?,?,?,'queued',?,?)", id, agent, kind, prospect, JSON.stringify(input), due, clock()).changes === 1;
  }

  /** Nothing goes to this person again: what is queued or waiting for them ends here. */
  function leaveAlone(prospect, source, at = clock()) {
    memory.write({ scope: 'prospect', subject: prospect, key: 'opted_out', value: 'yes', source, at });
    memory.write({ scope: 'work', subject: prospect, key: 'stage', value: 'left alone', source, at });
    store.run("UPDATE tasks SET state='cancelled', note='opted out' WHERE prospect=? AND state IN ('queued','waiting')", prospect);
    store.run("UPDATE approvals SET state='void', reason='opted out' WHERE state IN ('pending','sending') AND task IN (SELECT id FROM tasks WHERE prospect=?)", prospect);
    trace(null, 'opt_out', { prospect, source });
  }

  /** Take in an event once. An opt-out is recorded here, in code, before any agent reads the message. */
  function receive({ id, type, prospect = null, text = '', product = null, at = clock(), facts = {}, ...rest }) {
    return store.tx(() => {
      if (!store.run('INSERT OR IGNORE INTO events VALUES(?,?,?,?,?)', id, type, prospect, JSON.stringify({ text, ...rest }), at).changes) return { duplicate: true };
      const stage = value => memory.write({ scope: 'work', subject: prospect, key: 'stage', value, source: `event ${id}`, at });
      if (prospect && product) memory.write({ scope: 'work', subject: prospect, key: 'product', value: product, source: `event ${id}`, at });
      for (const [key, value] of Object.entries(facts)) if (!RESERVED.has(key) && value != null) memory.write({ scope: 'prospect', subject: prospect, key, value: typeof value === 'object' ? JSON.stringify(value) : value, source: `event ${id}`, at });
      // A market may both announce a person and list them. Someone we already know is not researched again.
      if (type === 'prospect.found') { if (memory.now('work', prospect, 'stage')) return { recorded: true }; stage('found'); }
      if (type === 'reply') {
        store.run("INSERT INTO messages VALUES(?,?,'in','reply',?,NULL,?)", `in:${id}`, prospect, text, at);
        if (OPT_OUT.test(text)) {
          leaveAlone(prospect, `reply ${id}`, at);
          return { optedOut: true };
        }
        if (!['call booked', 'pilot', 'left alone'].includes(memory.now('work', prospect, 'stage')?.value)) stage('replied');
      }
      if (type === 'pilot.signed') memory.write({ scope: 'work', subject: prospect, key: 'pilot', value: 'signed', source: `event ${id}`, at }), rest.pilot_id && memory.write({ scope: 'work', subject: prospect, key: 'pilot_id', value: rest.pilot_id, source: `event ${id}`, at }), stage('pilot');
      const agent = TRIGGER[type]; if (!agent) return { recorded: true };
      addTask({ id: `${type}:${id}`, agent, kind: type === 'followup.due' ? 'followup' : type, prospect, input: { trigger: `${type} ${id}`, product: product ?? memory.now('work', prospect, 'product')?.value ?? null, ...rest } });
      return { task: `${type}:${id}` };
    });
  }

  const unsure = tool => Object.assign(new Error(`an earlier ${tool} may already have gone out, and nothing here can show whether it did`), { unsure: true });
  // Only these leave the building. Everything else is our own record, and writing it again changes nothing.
  const OUTSIDE = new Set(['send_message', 'send_quote', 'book_call', 'submit_order']);
  const earlier = async (tool, args, task, more) => !OUTSIDE.has(tool) ? 'safe' : await services.earlier?.({ tool, to: task.prospect, text: args.text, slot: args.slot }, more) ?? (more ? 'unknown' : 'safe');

  /** Perform an action once. A row left "started" has no known result: the action may have happened and its answer been lost.
   *  It is sent again only when the service recognises the key. Otherwise the world is asked, and if that shows nothing, the owner decides. */
  async function once(key, tool, args, task, perform) {
    const old = store.get('SELECT * FROM effects WHERE key=?', key);
    if (old?.state === 'done') return { repeated: true, ...JSON.parse(old.result) };
    if (!old) store.run("INSERT INTO effects VALUES(?,?,?,'started',NULL,?)", key, tool, JSON.stringify(args), clock());
    else if (old.state === 'failed') store.run("UPDATE effects SET state='started', args=? WHERE key=?", JSON.stringify(args), key);
    const before = old?.state === 'started' ? await earlier(tool, args, task) : 'safe';
    if (before === 'unknown') throw unsure(tool);
    let result; try { result = (await perform(key, before === 'yes')) ?? {}; } catch (e) { if (e?.undone && old?.state !== 'started') store.run("UPDATE effects SET state='failed' WHERE key=?", key); throw e; }
    store.run("UPDATE effects SET state='done', result=?, at=? WHERE key=?", JSON.stringify(result), clock(), key);
    return result;
  }

  const perform = {
    async send_message(a, t, key, stamp, sent) { const r = sent ? { found: 'already sent' } : await services.mail.send({ to: t.prospect, text: a.text, key, kind: t.kind }); store.run("INSERT OR IGNORE INTO messages VALUES(?,?,'out',?,?,?,?)", key, t.prospect, t.kind, a.text, JSON.stringify(stamp), clock()); if (['found', 'fit', undefined].includes(memory.now('work', t.prospect, 'stage')?.value)) perform.set_stage({ stage: 'contacted' }, t); return r; },
    async send_quote(a, t, key, stamp, sent) { return perform.send_message(a, { ...t, kind: 'quote' }, key, stamp, sent); },
    async book_call(a, t, key, stamp, booked) { const r = booked ? { found: 'already booked' } : await services.calendar.book({ who: t.prospect, slot: a.slot, key }); perform.set_stage({ stage: 'call booked' }, t); return r; },
    submit_order: (a, t, key) => services.delivery.submitOrder({ order_id: `${a.pilot}-${a.change}`, spec: a.spec, key }),
    remember(a, t) { if (RESERVED.has(a.key)) throw new Error(`${a.key} is set by the system`); memory.write({ scope: 'prospect', subject: t.prospect, key: a.key, value: a.value, source: t.input.trigger ?? t.id, at: clock() }); },
    // For a request the wording check did not catch. It can only make us quieter, so an agent may do it alone.
    leave_alone(a, t) { leaveAlone(t.prospect, t.input.trigger ?? t.id); },
    promise(a, t) { memory.write({ scope: 'work', subject: t.prospect, key: `promise:${a.id}`, value: a.text, source: t.id, at: clock() }); },
    set_stage(a, t) { memory.write({ scope: 'work', subject: t.prospect, key: 'stage', value: a.stage, source: t.id, at: clock() }); },
    // The step comes from what was already sent, not from the model, so two plans for the same step are one task.
    assign_task(a) { const step = a.kind === 'followup' ? `followup-${standing({ store, memory, owner: registry.owner(), prospect: a.prospect, now: clock() }).followups + 1}` : 'first';
      return { created: addTask({ id: `plan:${a.prospect}:${a.kind}:${step}`, agent: a.agent, kind: a.kind, prospect: a.prospect, input: { trigger: 'plan', product: a.product ?? memory.now('work', a.prospect, 'product')?.value ?? null } }) }; },
    forecast(a, t) { memory.write({ scope: 'work', subject: 'forecast', key: `${a.measure} by ${a.by}`, value: `${a.value} (${a.why || 'no reason given'})`, source: t.id, at: clock() }); },
    report_to_owner: a => services.owner?.tell?.(a.text),
  };
  // An order is one per pilot change, whoever asks and however often.
  const keyFor = (task, turn, i, a) => a.tool === 'submit_order' ? `order:${a.args.pilot}-${a.args.change}` : `${task.id}#${turn}.${i}`;

  async function act(task, record, action, key, approved = false) {
    const owner = registry.owner(), product = task.input.product ? registry.product(task.input.product) : null;
    const stamp = { owner: owner.version, product: product && `${product.id} v${product.version}`, agent: `${record.id} v${record.version}`, claims: action.args.claims ?? [] };
    if (store.get("SELECT 1 FROM effects WHERE key=? AND state='done'", key)) return { status: 'done', repeated: true };
    const v = checkAction({ action, record, task, owner, product, memory, store, now: clock(), approved });
    trace(task, 'policy', { tool: action.tool, tier: v.tier, why: v.why });
    if (v.hold) return { status: 'held' };
    if (v.tier === 'never') {
      // Refused now, but an earlier try may have gone out before the rule or price changed. Another version could be a second message.
      if (OUTSIDE.has(action.tool) && store.get("SELECT 1 FROM effects WHERE key=? AND state='started'", key)) {
        if (!store.get("SELECT 1 FROM messages WHERE id=? AND direction='out'", key) && await earlier(action.tool, action.args, task, { look: true }) !== 'yes') throw unsure(action.tool);
        const result = await perform[action.tool](action.args, task, key, stamp, true);
        store.run("UPDATE effects SET state='done', result=?, at=? WHERE key=?", JSON.stringify(result), clock(), key);
        return { status: 'done', result };
      }
      return { status: 'refused', why: v.why };
    }
    if (v.tier === 'wait') {
      // Marked as not yet asked in the same step, so a request that does not reach the owner is known and sent again.
      store.tx(() => { if (store.run("INSERT OR IGNORE INTO approvals VALUES(?,?,?,?,?,?,'pending',?,?,NULL)", key, task.id, record.id, action.tool, JSON.stringify(action.args), JSON.stringify(stamp), v.why.join('; '), clock()).changes) store.kv(`ask:${key}`, { due: clock(), tries: 0 }); });
      await ask(key);
      return { status: 'waiting', why: v.why };
    }
    const result = await once(key, action.tool, action.args, task, (k, already) => perform[action.tool](action.args, task, k, stamp, already));
    trace(task, 'action', { tool: action.tool, args: action.args, key, stamp, result });
    if (v.tier === 'act_and_tell') services.owner?.tell?.(`${record.id}: ${action.tool} for ${task.prospect}`);
    return { status: 'done', result };
  }

  const later = (tries, at = clock()) => new Date(Date.parse(at) + Math.min(2 ** (tries - 1), 60) * 60000).toISOString();
  const asking = new Set();
  /** Put a request in front of the owner. The mark goes only when it has arrived. */
  async function ask(id) {
    const mark = store.kv(`ask:${id}`), a = store.get("SELECT a.*, t.prospect FROM approvals a JOIN tasks t ON t.id=a.task WHERE a.id=? AND a.state='pending'", id);
    if (!mark || !a || asking.has(id)) return;
    asking.add(id);
    try {
      const asked = await services.owner?.ask?.({ id, prospect: a.prospect, agent: a.agent, tool: a.tool, args: JSON.parse(a.args), why: a.reason });
      // The world may name the request itself; its decision will carry that name.
      const theirs = asked?.approval_id ?? asked?.request_id ?? asked?.id; if (theirs) store.kv(`asked:${theirs}`, id);
      store.kv(`ask:${id}`, null);
    } catch (e) {
      if (e?.crash) throw e;
      store.kv(`ask:${id}`, { due: later(mark.tries + 1), tries: mark.tries + 1 }); trace(null, 'ask_failed', { id, error: String(e?.message || e), tries: mark.tries + 1 });
    } finally { asking.delete(id); }
  }
  const unasked = () => store.all("SELECT a.id, t.prospect, k.v FROM approvals a JOIN kv k ON k.k='ask:'||a.id JOIN tasks t ON t.id=a.task WHERE a.state='pending' AND k.v!='null'").map(r => ({ ...r, ...JSON.parse(r.v) }));

  async function runTask(task) {
    const record = registry.agent(task.agent);
    const finish = (state, note = null) => { store.run('UPDATE tasks SET state=?, note=? WHERE id=?', state, note, task.id); trace(task, 'end', { state, note }); return state; };
    const history = []; let waiting = false, said = null;
    for (let turn = 0; turn < record.model.max_turns; turn++) {
      if (store.kv('killed')) return finish('queued', 'kill switch');
      let plan = JSON.parse(store.get('SELECT plan FROM checkpoints WHERE task=? AND turn=?', task.id, turn)?.plan ?? 'null');
      if (!plan) {
        const cap = registry.owner().limits.model_usd_per_day;
        if (spent() >= cap || spentReal() >= cap || spent(record.id) >= record.model.usd_per_day) {
          store.run('UPDATE tasks SET due=? WHERE id=?', new Date(Date.parse(`${clock().slice(0, 10)}T00:00:00Z`) + 86400000).toISOString(), task.id);
          return finish('queued', 'R11 daily model spend is used up');
        }
        const ctx = assemble({ record, task, registry, memory, store, now: clock() });
        const t0 = Date.now(), out = await model({ agent: record.id, tier: record.model.tier, max_tokens: record.model.max_output_tokens, system: ctx.system, context: ctx.text, task: { kind: task.kind, prospect: task.prospect, note: task.input.note }, tools: Object.fromEntries(Object.keys(record.tools).map(t => [t, FIELDS[t]])), history });
        // An answer nobody can read is a failure to try again, not a decision to do nothing.
        if (!out.actions?.length && /^unreadable answer/.test(out.reason ?? '')) { trace(task, 'model', { turn, model: out.model, tokens: out.tokens, reason: out.reason, actions: [] }, out.usd || 0); throw new Error(out.reason); }
        plan = (out.actions || []).map(a => ({ tool: String(a.tool), args: Object.fromEntries(Object.entries(a.args || {}).filter(([k]) => FIELDS[a.tool]?.includes(k))) }));
        said = out.reason;
        // Saved before anything is done: a restart carries out this plan and does not ask the model for a different one.
        store.run('INSERT INTO checkpoints VALUES(?,?,?)', task.id, turn, JSON.stringify(plan));
        trace(task, 'model', { turn, context: ctx.manifest, model: out.model, tokens: out.tokens, ms: Date.now() - t0, reason: out.reason, actions: plan.map(a => a.tool) }, out.usd || 0);
      }
      if (!plan.length) break;
      let again = false;
      for (const [i, action] of plan.entries()) {
        const r = await act(task, record, action, keyFor(task, turn, i, action));
        if (r.status === 'held') return finish('queued', 'kill switch');
        if (r.status === 'waiting') waiting = true;
        history.push({ tool: action.tool, args: action.args, ...r });
        // What follows a refused step may rest on it ("your call is booked"), so the plan stops there and is made again.
        // Once a message has gone out there is no second try, which could send another.
        if (r.status === 'refused') { again = !history.some(h => h.status === 'done' && h.tool.startsWith('send_')); break; }
      }
      if (!again) break; // the model gets another turn only to correct something the policy refused
    }
    // Someone wrote to us and every answer was refused: a person has to know.
    if (['reply', 'redo'].includes(task.kind) && !waiting && history.some(h => h.status === 'refused') && !history.some(h => h.status === 'done' && (h.tool.startsWith('send_') || h.tool === 'leave_alone'))) {
      const why = history.filter(h => h.status === 'refused').at(-1).why.join('; ');
      services.owner?.tell?.(`${task.prospect} is waiting for an answer. Every one ${record.id} wrote was refused: ${why}`); return finish('owner', why.slice(0, 200));
    }
    // Asked to write and chose not to: that is a decision. It is kept, the owner hears it once, and the lead does not ask again.
    if (['first-message', 'followup'].includes(task.kind) && !waiting && !history.some(h => h.status === 'done' && (h.tool.startsWith('send_') || ['leave_alone', 'set_stage'].includes(h.tool)))) {
      const why = history.filter(h => h.status === 'refused').at(-1)?.why.join('; ') ?? said ?? 'no reason given';
      services.owner?.tell?.(`${record.id} did not write to ${task.prospect} (${task.kind}): ${why}`); return finish('declined', why.slice(0, 200));
    }
    return finish(waiting ? 'waiting' : 'done');
  }

  /** Run what is due. Several ticks may run at once: a task is claimed by one, and one person has one task running. A task that fails is tried three times and then handed to the owner. */
  async function tick(max = 50) {
    let n = 0;
    if (!store.kv('killed')) for (const a of unasked()) if (a.due <= clock()) await ask(a.id);
    while (n < max && !store.kv('killed')) {
      const t = row(store.get("UPDATE tasks SET state='running' WHERE id=(SELECT id FROM tasks WHERE state='queued' AND due<=? AND (prospect IS NULL OR prospect NOT IN (SELECT prospect FROM tasks WHERE state='running' AND prospect IS NOT NULL)) ORDER BY due,created,id LIMIT 1) RETURNING *", clock()));
      if (!t) break; n++;
      await attempt(t);
    }
    return n;
  }

  /** Run one claimed task. A service that is down is waited for, however long it takes. Any other error is tried three times and then goes to the owner. */
  async function attempt(t) {
    try { await (t.kind === 'approved' ? carryOut(t) : runTask(t)); } catch (e) {
      if (e?.crash) throw e; // tests stop the process here
      const why = String(e?.message || e), count = k => { const n = (store.kv(`${k}:${t.id}`) || 0) + 1; store.kv(`${k}:${t.id}`, n); return n; };
      if (e?.outage) {
        const tries = count('outage'); trace(t, 'error', { error: why, outage: true, fails: tries });
        store.run("UPDATE tasks SET state='queued', note=?, due=? WHERE id=?", `outage: ${why}`.slice(0, 200), later(tries), t.id);
        if (tries === 3) services.owner?.tell?.(`A service is down, so ${t.id} is late. It is tried again until the service is back: ${why}`);
        return;
      }
      const fails = count('fails'), over = e?.unsure || fails >= 3; trace(t, 'error', { error: why, fails });
      store.run('UPDATE tasks SET state=?, note=?, due=? WHERE id=?', over ? 'owner' : 'queued', why.slice(0, 200), new Date(Date.parse(clock()) + fails * 60000).toISOString(), t.id);
      if (over && t.kind === 'approved') { store.run("UPDATE approvals SET state='owner', reason=? WHERE id=? AND state='sending'", why.slice(0, 200), t.input.approval); store.run("UPDATE tasks SET state='owner', note=? WHERE id=(SELECT task FROM approvals WHERE id=?)", why.slice(0, 200), t.input.approval); }
      if (over) services.owner?.tell?.(e?.unsure ? `${t.prospect}: ${why}. Please check before anyone writes again (${t.id}).` : `${t.agent} could not finish ${t.id}: ${why}`);
    }
  }

  /** Several workers until nothing is due. A worker with nothing to do stays while another is busy, whose task may make more. */
  async function drain(workers = 4) {
    let dead = null;
    await Promise.all(Array.from({ length: workers }, async () => {
      for (;;) {
        if (dead) return; let did = 0;
        try { did = await tick(1); } catch (e) { dead = e; }
        if (!did) { if (dead || store.kv('killed') || !store.get("SELECT 1 FROM tasks WHERE state='running' LIMIT 1")) return; await new Promise(ok => setTimeout(ok, 20)); }
      }
    }));
    if (dead) throw dead;
  }

  /** The owner's decision. It is saved before it is carried out, as a task of its own, so a crash, an outage or the kill switch only delays it. */
  async function decide(id, decision, note = '', text = null) {
    const a = store.get('SELECT * FROM approvals WHERE id=?', id);
    if (!a || !['pending', 'sending'].includes(a.state)) return { status: 'already decided' };
    const task = row(store.get('SELECT * FROM tasks WHERE id=?', a.task)), send = `approved:${id}`;
    if (a.state === 'pending') {
      const args = JSON.parse(a.args), learn = value => memory.write({ scope: 'business', subject: 'owner', key: `edit:${id}`, value, source: 'owner decision', at: clock() });
      if (decision === 'edit') { learn(`The owner changed "${String(args.text).slice(0, 160)}" to "${String(text).slice(0, 160)}"${note ? `: ${note}` : ''}`); args.text = text; }
      else if (decision !== 'approve') { learn(`The owner turned down a ${a.tool}: ${note || 'no reason given'}`); if (note) redo(a, task, `the owner said "${note}"`); return settle(a, task, 'rejected', note); }
      store.tx(() => { store.run("UPDATE approvals SET state='sending', args=?, decided=? WHERE id=?", JSON.stringify(args), clock(), id); addTask({ id: send, agent: a.agent, kind: 'approved', prospect: task.prospect, input: { trigger: `decision ${id}`, approval: id, note } }); });
    }
    if (store.kv('killed')) return { status: 'held' };
    const t = row(store.get("UPDATE tasks SET state='running' WHERE id=? AND state='queued' RETURNING *", send));
    if (t) await attempt(t);
    const now = store.get('SELECT state, reason FROM approvals WHERE id=?', id);
    return { status: now.state === 'sending' && store.kv('killed') ? 'held' : now.state, reason: now.reason };
  }
  function settle(a, task, state, reason) {
    store.tx(() => { store.run('UPDATE approvals SET state=?, reason=?, decided=? WHERE id=?', state, reason, clock(), a.id); store.run("UPDATE tasks SET state='done' WHERE id=? AND NOT EXISTS (SELECT 1 FROM approvals WHERE task=? AND state IN ('pending','sending'))", a.task, a.task); store.run("UPDATE tasks SET state='done', note=NULL WHERE id=?", `approved:${a.id}`); });
    trace(task, 'decision', { id: a.id, state, reason }); return { status: state, reason };
  }
  /** Work that did not go out is done again once, with the reason, unless it was itself a second try. */
  function redo(a, task, why) { if (task.prospect && task.kind !== 'redo' && !memory.optedOut(task.prospect)) addTask({ id: `redo:${a.id}`, agent: a.agent, kind: 'redo', prospect: task.prospect, input: { ...task.input, trigger: `decision ${a.id}`, note: `Your earlier ${a.tool} was not sent: ${why}. Write it again so that it is right now.` } }); }
  /** Do what the owner approved. It is checked again now, so an approval given on an old price does not go out. */
  async function carryOut(t) {
    const a = store.get('SELECT * FROM approvals WHERE id=?', t.input.approval);
    if (a?.state !== 'sending') return store.run("UPDATE tasks SET state='cancelled' WHERE id=?", t.id);
    const task = row(store.get('SELECT * FROM tasks WHERE id=?', a.task));
    const r = await act(task, registry.agent(a.agent), { tool: a.tool, args: JSON.parse(a.args) }, a.id, true);
    if (r.status === 'held') return store.run("UPDATE tasks SET state='queued', note='kill switch' WHERE id=?", t.id);
    if (r.status === 'done') return settle(a, task, 'approved', t.input.note);
    const why = (r.why || []).join('; '); redo(a, task, why); settle(a, task, 'void', why);
  }

  return { memory, receive, addTask, tick, drain, decide, trace,
    pending: () => store.all("SELECT * FROM approvals WHERE state='pending' ORDER BY at,id").map(a => ({ ...a, args: JSON.parse(a.args) })),
    kill: () => { store.kv('killed', true); trace(null, 'kill'); }, release: () => { store.kv('killed', false); trace(null, 'release'); },
    /** Work or requests held up by a service that is down, for one person or for anyone. */
    stalled: who => store.all("SELECT prospect FROM tasks WHERE state='queued' AND note LIKE 'outage:%'").concat(unasked()).some(r => !who || r.prospect === who),
    /** Make what an outage holds up due now. */
    retry: () => { store.run("UPDATE tasks SET due=? WHERE state='queued' AND note LIKE 'outage:%' AND due>?", clock(), clock()); for (const a of unasked()) store.kv(`ask:${a.id}`, { due: clock(), tries: a.tries }); },
    /** Call once at start: work that was running when the process died goes back in the queue. */
    recover: () => store.run("UPDATE tasks SET state='queued' WHERE state='running'").changes,
    pipeline: () => pipeline({ store, memory, owner: registry.owner(), now: clock() }),
    /** Score the forecast for the week that ended, then have the lead review the goal and make the next one. */
    weekly(n) {
      const calls = store.get("SELECT count(*) n FROM effects WHERE tool='book_call' AND state='done'").n, said = memory.list('work', 'forecast').filter(e => !e.key.startsWith('score')).at(-1);
      const value = said ? Number(/[\d.]+/.exec(said.value)?.[0]) : null;
      const week = store.get("SELECT count(*) n FROM messages WHERE direction='out' AND at>?", new Date(Date.parse(clock()) - 7 * 86400000).toISOString()).n;
      memory.write({ scope: 'work', subject: 'forecast', key: `score week ${n}`, value: said ? `forecast ${value} for "${said.key}", now ${calls}, off by ${calls - value}` : `no forecast was made, now ${calls}`, source: `review week ${n}`, at: clock() });
      return addTask({ id: `weekly:${n}`, agent: 'lead', kind: 'weekly-review', input: { trigger: `review week ${n}`, note: `Week ${n} has ended. Messages sent in the last seven days: ${week}. Calls booked so far: ${calls}. That count includes people who have since signed a pilot, so it is higher than the call booked stage. Report only these figures and what the context shows. The forecast is the total calls booked by the end of week ${n + 1}.` } });
    },
    /** Wake the lead only when something is due. */
    checkPipeline(slot) { return this.pipeline().some(r => r.due) && this.heartbeat(slot); },
    heartbeat(slot = clock().slice(0, 13)) { return addTask({ id: `heartbeat:${slot}`, agent: 'lead', kind: 'plan', input: { trigger: `heartbeat ${slot}` } }); },
    status: () => ({ killed: !!store.kv('killed'), spent_today_usd: spent(), tasks: Object.fromEntries(store.all('SELECT state, count(*) n FROM tasks GROUP BY state').map(r => [r.state, r.n])), approvals: store.get("SELECT count(*) n FROM approvals WHERE state='pending'").n }) };
}
export const newId = () => crypto.randomUUID();
