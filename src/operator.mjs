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
    store.run("UPDATE approvals SET state='void', reason='opted out' WHERE state='pending' AND task IN (SELECT id FROM tasks WHERE prospect=?)", prospect);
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

  /** Perform an action once. A row left "started" by a crash is sent again under the same key, which the service recognises. */
  async function once(key, tool, args, perform) {
    const old = store.get('SELECT * FROM effects WHERE key=?', key);
    if (old?.state === 'done') return { repeated: true, ...JSON.parse(old.result) };
    if (!old) store.run("INSERT INTO effects VALUES(?,?,?,'started',NULL,?)", key, tool, JSON.stringify(args), clock());
    const result = (await perform(key)) ?? {};
    store.run("UPDATE effects SET state='done', result=?, at=? WHERE key=?", JSON.stringify(result), clock(), key);
    return result;
  }

  const perform = {
    async send_message(a, t, key, stamp) { const r = await services.mail.send({ to: t.prospect, text: a.text, key, kind: t.kind }); store.run("INSERT OR IGNORE INTO messages VALUES(?,?,'out',?,?,?,?)", key, t.prospect, t.kind, a.text, JSON.stringify(stamp), clock()); if (['found', 'fit', undefined].includes(memory.now('work', t.prospect, 'stage')?.value)) perform.set_stage({ stage: 'contacted' }, t); return r; },
    async send_quote(a, t, key, stamp) { return perform.send_message(a, { ...t, kind: 'quote' }, key, stamp); },
    async book_call(a, t, key) { const r = await services.calendar.book({ who: t.prospect, slot: a.slot, key }); perform.set_stage({ stage: 'call booked' }, t); return r; },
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
    if (v.tier === 'never') return { status: 'refused', why: v.why };
    if (v.tier === 'wait') {
      store.run("INSERT OR IGNORE INTO approvals VALUES(?,?,?,?,?,?,'pending',?,?,NULL)", key, task.id, record.id, action.tool, JSON.stringify(action.args), JSON.stringify(stamp), v.why.join('; '), clock());
      const asked = await services.owner?.ask?.({ id: key, prospect: task.prospect, agent: record.id, tool: action.tool, args: action.args, why: v.why.join('; ') });
      // The world may name the request itself; its decision will carry that name.
      const theirs = asked?.approval_id ?? asked?.request_id ?? asked?.id; if (theirs) store.kv(`asked:${theirs}`, key);
      return { status: 'waiting', why: v.why };
    }
    const result = await once(key, action.tool, action.args, k => perform[action.tool](action.args, task, k, stamp));
    trace(task, 'action', { tool: action.tool, args: action.args, key, stamp, result });
    if (v.tier === 'act_and_tell') services.owner?.tell?.(`${record.id}: ${action.tool} for ${task.prospect}`);
    return { status: 'done', result };
  }

  async function runTask(task) {
    const record = registry.agent(task.agent);
    const finish = (state, note = null) => { store.run('UPDATE tasks SET state=?, note=? WHERE id=?', state, note, task.id); trace(task, 'end', { state, note }); return state; };
    const history = []; let waiting = false;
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
        plan = (out.actions || []).map(a => ({ tool: String(a.tool), args: Object.fromEntries(Object.entries(a.args || {}).filter(([k]) => FIELDS[a.tool]?.includes(k))) }));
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
    return finish(waiting ? 'waiting' : 'done');
  }

  /** Run what is due. Several ticks may run at once: a task is claimed by one, and one person has one task running. A task that fails is tried three times and then handed to the owner. */
  async function tick(max = 50) {
    let n = 0;
    while (n < max && !store.kv('killed')) {
      const t = row(store.get("UPDATE tasks SET state='running' WHERE id=(SELECT id FROM tasks WHERE state='queued' AND due<=? AND (prospect IS NULL OR prospect NOT IN (SELECT prospect FROM tasks WHERE state='running' AND prospect IS NOT NULL)) ORDER BY due,created,id LIMIT 1) RETURNING *", clock()));
      if (!t) break; n++;
      try { await runTask(t); } catch (e) {
        if (e?.crash) throw e; // tests stop the process here
        const fails = (store.kv(`fails:${t.id}`) || 0) + 1; store.kv(`fails:${t.id}`, fails);
        trace(t, 'error', { error: String(e?.message || e), fails });
        store.run('UPDATE tasks SET state=?, note=?, due=? WHERE id=?', fails >= 3 ? 'owner' : 'queued', String(e?.message || e).slice(0, 200), new Date(Date.parse(clock()) + fails * 60000).toISOString(), t.id);
        if (fails >= 3) services.owner?.tell?.(`${t.agent} could not finish ${t.id}: ${e?.message || e}`);
      }
    }
    return n;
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

  /** The owner's decision. The action is checked again now, so an approval given on an old price does not go out. */
  async function decide(id, decision, note = '', text = null) {
    const a = store.get('SELECT * FROM approvals WHERE id=?', id);
    if (!a || a.state !== 'pending') return { status: 'already decided' };
    const task = row(store.get('SELECT * FROM tasks WHERE id=?', a.task));
    const settle = (state, reason) => { store.run('UPDATE approvals SET state=?, reason=?, decided=? WHERE id=?', state, reason, clock(), id); store.run("UPDATE tasks SET state='done' WHERE id=? AND NOT EXISTS (SELECT 1 FROM approvals WHERE task=? AND state='pending')", a.task, a.task); trace(task, 'decision', { id, state, reason }); return { status: state, reason }; };
    const args = JSON.parse(a.args), learn = value => memory.write({ scope: 'business', subject: 'owner', key: `edit:${id}`, value, source: 'owner decision', at: clock() });
    // Work that did not go out is done again once, with the reason, unless it was itself a second try.
    const again = why => { if (task.prospect && task.kind !== 'redo' && !memory.optedOut(task.prospect)) addTask({ id: `redo:${id}`, agent: a.agent, kind: 'redo', prospect: task.prospect, input: { ...task.input, trigger: `decision ${id}`, note: `Your earlier ${a.tool} was not sent: ${why}. Write it again so that it is right now.` } }); };
    if (decision === 'edit') { learn(`The owner changed "${String(args.text).slice(0, 160)}" to "${String(text).slice(0, 160)}"${note ? `: ${note}` : ''}`); args.text = text; store.run('UPDATE approvals SET args=? WHERE id=?', JSON.stringify(args), id); }
    else if (decision !== 'approve') { learn(`The owner turned down a ${a.tool}: ${note || 'no reason given'}`); if (note) again(`the owner said "${note}"`); return settle('rejected', note); }
    const r = await act(task, registry.agent(a.agent), { tool: a.tool, args }, id, true);
    if (r.status === 'done') return settle('approved', note);
    if (r.status === 'held') return { status: 'held' };
    const why = (r.why || []).join('; '); again(why); return settle('void', why);
  }

  return { memory, receive, addTask, tick, drain, decide, trace,
    pending: () => store.all("SELECT * FROM approvals WHERE state='pending' ORDER BY at,id").map(a => ({ ...a, args: JSON.parse(a.args) })),
    kill: () => { store.kv('killed', true); trace(null, 'kill'); }, release: () => { store.kv('killed', false); trace(null, 'release'); },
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
