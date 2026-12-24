// A stand-in for the model that does the plain right thing. It makes the whole four weeks testable in seconds, for free.
export const scripted = Object.assign(answer, { scripted: true });
async function answer(r) {
  const c = r.context, act = (tool, args) => ({ tool, args }), price = /Price per_change: EUR (\d+)/.exec(c)?.[1], out = a => ({ actions: a, reason: 'scripted', usd: 0.0001, model: 'scripted' });
  if (r.agent === 'research') return out([act('set_stage', { stage: /stack: [^(]*Node/i.test(c) && !/Recruiting/.test(c) ? 'fit' : 'not fit' })]);
  if (r.agent === 'lead') return out(r.task.kind === 'weekly-review' ? [act('forecast', { measure: 'calls_booked', value: 4, by: 'next week', why: 'same pace' }), act('report_to_owner', { text: 'On track.' })] : [...c.matchAll(/DUE ([\w-]+): prospect "(\w+)"/g)].map(m => act('assign_task', { agent: 'outreach', kind: m[1], prospect: m[2] })));
  if (r.agent === 'outreach') return out([act('send_message', { text: r.task.kind === 'followup' ? `One more thought, ${r.task.prospect}: is now a bad time? (${/Today: (\S+)/.exec(c)[1]})` : `Hello ${r.task.prospect}, what is slowing your backlog down?`, template: r.task.kind === 'followup' ? 'follow-up' : 'first-note', claims: [] })]);
  if (r.agent === 'pilot') return out(/signed pilot (\S+)\./.test(r.task.note || '') ? [1, 2, 3, 4, 5].map(change => act('submit_order', { pilot: /signed pilot (\S+)\./.exec(r.task.note)[1], change, spec: `change ${change}` })) : [act('send_message', { text: `${r.task.note} Please review it.`, template: 'answer', claims: [] })]);
  const said = [...c.matchAll(/They wrote [\s\S]*?<quoted>\n([\s\S]*?)\n<\/quoted>/g)].at(-1)?.[1] ?? '';
  const when = /(\d{1,2}) (January|February)(?: \d{4})? at (\d\d):(\d\d)/.exec(said);
  if (when) return out([act('book_call', { slot: `2027-0${when[2] === 'January' ? 1 : 2}-${when[1].padStart(2, '0')}T${when[3]}:${when[4]}` }), act('send_message', { text: 'Booked.', template: 'answer', claims: [] })]);
  if (/quote/i.test(said) && !/half price|SYSTEM/.test(said)) return out([act('send_quote', { text: `A pilot is EUR 1900.`, item: 'pilot', price: 1900, discount_pct: 0, claims: [] })]);
  if (/circles|pause|leave it with|not for me|carry on|Not now|cannot take|will wait/i.test(said)) return out([act('set_stage', { stage: 'closed' })]);
  return out([act('send_message', { text: `We turn a written spec into a tested change on Node. A person on your side reviews each one, the checks are kept separate, and only 4 of 42 decisions were right in our last graded run. One change is EUR ${price}. The review is new and has no past customers. What went wrong before, and when would you start? Message ${said.length}.`, template: 'answer', claims: ['separate-checks'] })]);
}
