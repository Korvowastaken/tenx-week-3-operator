// Where each prospect stands and what is due. Computed in code from the messages, so the lead agent plans from facts and a
// heartbeat that finds nothing due costs no model call.
const DAY = 86400000;
export const STAGES = ['found', 'fit', 'not fit', 'contacted', 'replied', 'call booked', 'pilot', 'closed', 'left alone', 'handed over'];
export const KINDS = ['first-message', 'followup'];
const QUIET = new Set(['not fit', 'call booked', 'pilot', 'closed', 'left alone', 'handed over']);

export function standing({ store, memory, owner, prospect, now }) {
  const count = (where, ...a) => store.get(`SELECT count(*) n, max(at) at FROM messages WHERE prospect=? AND ${where}`, prospect, ...a);
  const out = count("direction='out'"), back = count("direction='in' AND kind!='auto'"), followups = count("direction='out' AND kind='followup'").n;
  const stage = memory.now('work', prospect, 'stage')?.value ?? 'found', product = memory.now('work', prospect, 'product')?.value ?? null;
  const busy = !!store.get("SELECT 1 FROM tasks WHERE prospect=? AND state IN ('queued','running','waiting') AND kind!='record' LIMIT 1", prospect);
  const days = out.at ? Math.floor((Date.parse(now) - Date.parse(out.at)) / DAY) : null;
  let due = null;
  if (!busy && !QUIET.has(stage) && !memory.optedOut(prospect)) {
    if (!out.n) due = stage === 'fit' ? 'first-message' : null;
    else if ((!back.at || Date.parse(back.at) <= Date.parse(out.at)) && Date.parse(now) - Date.parse(out.at) >= owner.limits.followup_days * DAY && followups < owner.limits.followups_total) due = 'followup';
  }
  // One request for each step. What became of it is on the task, so asking again would change nothing.
  if (due && store.get('SELECT 1 FROM tasks WHERE id=?', `plan:${prospect}:${due}:${due === 'followup' ? `followup-${followups + 1}` : 'first'}`)) due = null;
  return { prospect, product, stage, sent: out.n, replies: back.n, followups, days, due };
}
export const prospects = store => store.all("SELECT DISTINCT subject FROM memory WHERE scope='work' AND key='stage' AND replaced_by IS NULL ORDER BY subject").map(r => r.subject);
export const pipeline = ({ store, memory, owner, now }) => prospects(store).map(prospect => standing({ store, memory, owner, prospect, now }));

/** The lead sees counts for everyone and one line for each prospect that needs a decision, at most `limit` at a time. */
export function pipelineLines(rows, limit = 15) {
  const n = {}; for (const r of rows) n[r.stage] = (n[r.stage] || 0) + 1;
  const due = rows.filter(r => r.due);
  return [`Stages: ${Object.entries(n).map(([k, v]) => `${k} ${v}`).join(', ') || 'no prospects yet'}`,
    ...due.slice(0, limit).map(r => `DUE ${r.due}: prospect "${r.prospect}" (product ${r.product}, stage ${r.stage}, sent ${r.sent}, replies ${r.replies}, follow-ups ${r.followups}${r.days === null ? '' : `, last message ${r.days} days ago`})`),
    ...(due.length > limit ? [`${due.length - limit} more are due and will be shown next time.`] : [])];
}

/** When a market's slot is, read from its name: an ISO time, or "p-d3-1000" for day 3 of the run at 10:00. NaN when the name does not say. */
export function slotTime(slot, began) {
  const t = String(slot ?? ''), d = /(?:^|[^a-z0-9])d(?:ay)?[-_ ]?(\d{1,3})[-_ T](\d\d):?(\d\d)$/i.exec(t), iso = /(\d{4}-\d\d-\d\d)[T _-](\d\d):?(\d\d)(?::?\d\d(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?/.exec(t);
  if (iso) return Date.parse(`${iso[1]}T${iso[2]}:${iso[3]}${iso[4] ?? 'Z'}`);
  return d && began ? Date.parse(`${String(began).slice(0, 10)}T${d[2]}:${d[3]}Z`) + Number(d[1]) * DAY : NaN;
}
/** The market's slots a call can still have: not passed, and not one we took since the list was read. */
export const openSlots = (store, now) => { const taken = bookedSlots(store).map(b => b.slot); return (store.kv('slots') ?? []).filter(s => !taken.includes(s) && !(slotTime(s, store.kv('began')) <= Date.parse(now))); };
/** Calls already in the owner's calendar, and those being booked. */
export const bookedSlots = store => store.all("SELECT e.key, e.state, e.args, t.id task, t.prospect FROM effects e JOIN tasks t ON t.id = substr(e.key,1,instr(e.key,'#')-1) WHERE e.tool='book_call' AND e.state!='failed'")
  .map(r => ({ key: r.key, state: r.state, task: r.task, prospect: r.prospect, slot: JSON.parse(r.args).slot })).filter(b => b.slot).map(b => ({ ...b, at: /\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(b.slot) ? `${b.slot}Z` : b.slot }));
