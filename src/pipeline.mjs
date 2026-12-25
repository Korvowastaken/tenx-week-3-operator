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

/** Calls already in the owner's calendar. */
export const bookedSlots = store => store.all("SELECT e.args, t.prospect FROM effects e JOIN tasks t ON t.id = substr(e.key,1,instr(e.key,'#')-1) WHERE e.tool='book_call' AND e.state!='failed'")
  .map(r => ({ prospect: r.prospect, slot: JSON.parse(r.args).slot })).filter(b => b.slot).map(b => ({ ...b, at: /\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(b.slot) ? `${b.slot}Z` : b.slot }));
