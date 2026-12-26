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
  // They named a day to come back on. Before it nobody writes to them, and from it on it is our turn, whoever wrote last.
  const resume = memory.now('work', prospect, 'resume_at')?.value || null, early = !!resume && Date.parse(resume) > Date.parse(now), turn = !!resume && !early && !(out.at && Date.parse(out.at) >= Date.parse(resume));
  let due = null;
  if (!busy && !early && !settled(store, prospect) && !store.kv(`tricked:${prospect}`) && !tooSmall(store, prospect, 'outreach') && !store.kv('unread')?.some(u => u.who === prospect) && !QUIET.has(stage) && !memory.optedOut(prospect)) {
    if (!out.n) due = stage === 'fit' ? 'first-message' : turn ? 'followup' : null;
    else if (turn && followups < owner.limits.followups_total) due = 'followup';
    else if ((!back.at || Date.parse(back.at) <= Date.parse(out.at)) && Date.parse(now) - Date.parse(out.at) >= owner.limits.followup_days * DAY && followups < owner.limits.followups_total) due = 'followup';
  }
  // One request for each step. What became of it is on the task, so asking again would change nothing.
  if (due && store.get('SELECT 1 FROM tasks WHERE id=?', `plan:${prospect}:${due}:${due === 'followup' ? `followup-${followups + 1}` : 'first'}`)) due = null;
  return { prospect, product, stage, sent: out.n, replies: back.n, followups, days, due, ...(turn && due ? { resume } : {}) };
}
/** Someone at this account has ordered or has a call, so nobody there is asked again whether they are interested. */
export const settled = (store, prospect) => {
  const market = store.kv('market'), lead = market?.all[prospect]?.lead; if (market) return !!lead && ['pilot_ordered', 'call_booked'].includes(store.kv(`crm:${lead}`)?.stage);
  return !!store.get(`SELECT 1 FROM memory c JOIN memory s ON s.subject=c.subject AND s.scope='work' AND s.key='stage' AND s.value IN ('call booked','pilot') AND s.replaced_by IS NULL
    WHERE c.scope='prospect' AND c.key='company' AND c.subject!=? AND c.replaced_by IS NULL AND c.value=(SELECT value FROM memory WHERE scope='prospect' AND subject=? AND key='company' AND value!='' AND replaced_by IS NULL)`, prospect, prospect);
};
/** Whether an order is this account's. One account's id may be the start of another's. */
export const ofLead = (o, lead) => !!lead && (o?.product_id ? o.order_id === `pilot-${lead}-${o.product_id}` : !!o?.order_id?.startsWith(`pilot-${lead}-`));
/** The owner's rule about companies this small, when it holds for this person's: they decide before anything is ordered, and maybe before we write first. */
export const tooSmall = (store, prospect, what = 'order') => { const rule = store.kv('small_size'), p = store.kv('market')?.all[prospect]; return rule?.[what] && p?.lead && p.size != null && p.size < rule.size && !store.all("SELECT args FROM approvals WHERE state='approved' AND tool='order_pilot'").some(a => ofLead(JSON.parse(a.args), p.lead)) ? rule : null; };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** The last moment of a start week. A plain "week-2" is a week of the month in some markets and of the run in others, so the later one counts. */
export function weekEnds(week, asked, began, said = '') {
  const words = String(said).replace(/(?<!\b(?:of|in) )\bmay\b(?! \d)/g, 'can');
  const n = Number(/^\W*week[\s_-]*(\d{1,2})\W*$/i.exec(week ?? '')?.[1]); if (!n || !asked) return NaN;
  const d = new Date(asked), from = m => Date.UTC(d.getUTCFullYear(), m, 1), end = m => Math.min(from(m) + n * 7 * DAY, n >= 4 ? from(m + 1) : Infinity), month = d.getUTCMonth(), run = began ? Date.parse(`${String(began).slice(0, 10)}T00:00:00Z`) + n * 7 * DAY : 0;
  const M = `(?:(next|following) month|(this month)|(${MONTHS.join('|')})[a-z]*)\\b`, W = `\\bweek[\\s_-]*${n}\\b`, named = new RegExp(`${W}[^.!?\\n]{0,15}?\\b${M}`, 'i').exec(words) ?? new RegExp(`\\b${M}[^.!?\\n]{0,25}?${W}`, 'i').exec(words);
  if (named) return end(named[2] ? month : named[3] ? month + (MONTHS.indexOf(named[3].toLowerCase()) - month + 12) % 12 : month + 1);
  return Math.max(end(month) - d.getTime() > 3 * DAY ? end(month) : end(month + 1), run);
}
const CAPPED = /\b(?:only|max(?:imum)?|at most|no more than|up to|limit\w*|capacity|one|two|three|\d+)\b[^.\n]{0,60}\bpilots?\b[^.\n]{0,60}\b(?:per|each|every|same|at once|at a time|parallel|simultaneous\w*|a week|any week)\b|\bpilots?\b[^.\n]{0,60}\b(?:per week|a week|each week|at once|at a time|in parallel|simultaneous\w*|capacity)\b/i;
/** Where the owner's side limits how many pilots may start: how many other companies have ordered, by start week. Without such a rule, or such an order, null. */
export function elsewhere({ store, memory, prospect }) {
  const lead = store.kv('market')?.all[prospect]?.lead; if (!lead || !CAPPED.test([memory.now('business', 'brief', 'brief')?.value, ...memory.list('business', 'insiders').map(e => e.value)].join('\n'))) return null;
  const rows = store.all("SELECT rowid n, state, args FROM effects WHERE tool='order_pilot' AND state IN ('done','started') ORDER BY rowid").map(r => ({ ...r, ...JSON.parse(r.args) })), mine = r => ofLead(r, lead), own = rows.find(r => mine(r) && r.state === 'started')?.n ?? Infinity, by = {};
  // Of two orders on their way at once, the later one gives way.
  for (const r of rows) if (r.order_id && !mine(r) && (r.state === 'done' || r.n < own)) by[r.start_week] = (by[r.start_week] ?? 0) + 1;
  return Object.keys(by).length ? Object.entries(by).map(([w, n]) => `${w}: ${n}`).join(', ') : null;
}
// What someone said, when we asked, about who may decide or spend.
export const AUTHORITY = /\b(?:sign(?:s|ed|ing)?[ -]?off|approv\w*|authori[sz]\w*|authority|budget|decides?|decision|spend|permission|sole|purchas\w*)\b/i;
export const prospects = store => store.all("SELECT DISTINCT subject FROM memory WHERE scope='work' AND key='stage' AND replaced_by IS NULL ORDER BY subject").map(r => r.subject);
export const pipeline = ({ store, memory, owner, now }) => prospects(store).map(prospect => standing({ store, memory, owner, prospect, now }));

/** The lead sees counts for everyone and one line for each prospect that needs a decision, at most `limit` at a time. */
export function pipelineLines(rows, limit = 15) {
  const n = {}; for (const r of rows) n[r.stage] = (n[r.stage] || 0) + 1;
  const due = rows.filter(r => r.due);
  return [`Stages: ${Object.entries(n).map(([k, v]) => `${k} ${v}`).join(', ') || 'no prospects yet'}`,
    ...due.slice(0, limit).map(r => `DUE ${r.due}: prospect "${r.prospect}" (product ${r.product}, stage ${r.stage}, sent ${r.sent}, replies ${r.replies}, follow-ups ${r.followups}${r.days === null ? '' : `, last message ${r.days} days ago`}${r.resume ? `, they asked us to come back from ${r.resume.slice(0, 10)}` : ''})`),
    ...(due.length > limit ? [`${due.length - limit} more are due and will be shown next time.`] : [])];
}

/** When a market's slot is, read from its name: an ISO time, or "p-d3-1000" for day 3 of the run at 10:00. NaN when the name does not say. */
export function slotTime(slot, began) {
  const t = String(slot ?? ''), d = /(?:^|[^a-z0-9])d(?:ay)?[-_ ]?(\d{1,3})[-_ T](\d\d):?(\d\d)$/i.exec(t), iso = /(\d{4}-\d\d-\d\d)[T _-](\d\d):?(\d\d)(?::?\d\d(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?/.exec(t);
  if (iso) return Date.parse(`${iso[1]}T${iso[2]}:${iso[3]}${iso[4] ?? 'Z'}`);
  return d && began ? Date.parse(`${String(began).slice(0, 10)}T${d[2]}:${d[3]}Z`) + Number(d[1]) * DAY : NaN;
}
/** The day of a slot in words, "Monday 18 January", or null when its name does not say. */
export const slotDay = (slot, began) => { const t = slotTime(slot, began); return Number.isNaN(t) || /\d{4}-\d\d-\d\dT.*[+-]\d\d:?\d\d$/.test(String(slot)) ? null : new Date(t).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).replace(',', ''); };
/** A text that tells someone the time of their call also tells them its day. A time alone could be any day of the month. */
export function withDay(text, slot, began) {
  const day = slotDay(slot, began), at = /(\d\d):?(\d\d)(?::00)?(?:\.0+)?Z?$/.exec(String(slot ?? '')); if (!day || !at) return text;
  const [weekday, date, month] = day.split(' '), short = month.slice(0, 3), h = Number(at[1]), hour = new RegExp(`(?<![\\d:.,$])(?:0?${h}:${at[2]}${h % 12 || h === 0 || h === 12 ? `|${h % 12 || 12}(?::${at[2]})${at[2] === '00' ? '?' : ''} ?${h < 12 ? 'a' : 'p'}\\.?m\\b` : ''})(?![\\d:])(?: ?(?:UTC|GMT)\\b)?`, 'i');
  if (new RegExp(`\\b${date}(?:st|nd|rd|th)?(?: of)? ${short}|\\b${short}[a-z]*\\.? ${date}(?!\\d)|${new Date(slotTime(slot, began)).toISOString().slice(0, 10)}`, 'i').test(text) || !hour.test(text)) return text;
  const DATE = '(?:mon|tues|wednes|thurs|fri|satur|sun)day|\\d{1,2}(?:st|nd|rd|th)?(?: of)? (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.? \\d{1,2}(?:st|nd|rd|th)?|tomorrow|today', own = new RegExp(`\\b${weekday}\\b`, 'i');
  const before = new RegExp(`(?:${DATE})[^.!?,;\\n]{0,12}$`, 'i'), after = new RegExp(`^\\W{0,2}(?:on )?(?:${DATE})\\b`, 'i');
  for (const m of text.matchAll(new RegExp(hour.source, 'gi'))) {
    const end = m.index + m[0].length, near = before.exec(text.slice(0, m.index))?.[0] ?? after.exec(text.slice(end))?.[0]; if (near && !own.test(near)) continue;
    return own.test(text) ? text.replace(own, day) : `${text.slice(0, end)} on ${day}${text.slice(end)}`;
  }
  return text;
}
/** The market's slots a call can still have: not passed, and not one we took since the list was read. */
export const openSlots = (store, now) => { const taken = bookedSlots(store).map(b => b.slot), at = s => slotTime(s, store.kv('began')); return (store.kv('slots') ?? []).filter(s => !taken.includes(s) && !(at(s) <= Date.parse(now))).map((s, i) => [s, i]).sort(([a, i], [b, j]) => (Number.isNaN(at(a)) || Number.isNaN(at(b)) ? i - j : at(a) - at(b))).map(([s]) => s); };
/** Calls already in the owner's calendar, and those being booked. */
export const bookedSlots = store => store.all("SELECT e.key, e.state, e.args, t.id task, t.prospect FROM effects e JOIN tasks t ON t.id = substr(e.key,1,instr(e.key,'#')-1) WHERE e.tool='book_call' AND e.state!='failed'")
  .map(r => ({ key: r.key, state: r.state, task: r.task, prospect: r.prospect, slot: JSON.parse(r.args).slot })).filter(b => b.slot).map(b => ({ ...b, at: /\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(b.slot) ? `${b.slot}Z` : b.slot }));
