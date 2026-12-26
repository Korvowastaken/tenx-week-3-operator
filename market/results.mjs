// Writes RESULTS.md and AUTONOMY.md from the submitted sales week, so every figure can be worked out again from its files.
// Usage: npm run results. It reads traces/, memory/ and runs/05-submitted-week/, and calls nobody.
import fs from 'node:fs';
import path from 'node:path';
import { openRegistry } from '../src/registry.mjs';
import { loadPeople } from './market.mjs';
const ROOT = path.join(import.meta.dirname, '..'), WEEK = 'runs/05-submitted-week';
const whole = n => n.toLocaleString('en-US'), usd = n => `$${n.toFixed(4)}`, sum =a => a.reduce((x, y) => x + y, 0), table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map(r => `| ${r.join(' | ')} |`)].join('\n');
const short = (t, n = 160) => { const s = String(t).replace(/\s+/g, ' ').replace(/\|/g, '/'); return s.length > n ? `${s.slice(0, n)}…` : s; };

export function loadWeek(root = ROOT) {
  const read = f => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
  const traces = fs.readdirSync(path.join(root, 'traces')).filter(f => f.endsWith('.jsonl')).sort().flatMap(file => fs.readFileSync(path.join(root, 'traces', file), 'utf8').trim().split('\n').map(l => ({ ...JSON.parse(l), file })));
  const last = fs.readdirSync(path.join(root, 'memory')).filter(f => f.endsWith('.json')).sort().at(-1);
  return { summary: read(`${WEEK}/summary.json`), messages: read(`${WEEK}/messages.json`), traces, memory: read(`memory/${last}`) };
}
/** Whoever paid for a model call: the two checkers run inside another agent's task. */
const payer = t => ({ check: 'checker', order_check: 'order-checker' })[t.step] ?? t.agent ?? 'none';
const at = t => `\`traces/${t.file}\` id ${t.id}`;
const group = (rows, key) => { const by = new Map(); for (const r of rows) { const k = key(r); by.set(k, [...(by.get(k) ?? []), r]); } return [...by].sort(([a], [b]) => (a < b ? -1 : 1)); };

export function figures({ summary: s, messages, traces }) {
  const out = messages.filter(m => m.direction === 'out'), paid = traces.filter(t => t.usd > 0), policy = traces.filter(t => t.step === 'policy');
  const optOuts = traces.filter(t => t.step === 'opt_out'), after = optOuts.map(o => { const who = o.detail.prospect ?? messages.find(m => m.id === `in:${String(o.trigger).split(' ')[1]}`)?.prospect; return { who, at: o.at, later: out.filter(m => m.prospect === who && m.at > o.at).length }; });
  const spoke = new Set(); for (const m of out) { const k = `${m.prospect}|${m.text}`; if (spoke.has(k)) spoke.twice = (spoke.twice ?? 0) + 1; spoke.add(k); }
  return { out, paid, policy, after, twice: spoke.twice ?? 0, total: sum(paid.map(t => t.usd)),
    orders: traces.filter(t => t.step === 'action' && t.detail.tool === 'submit_order'), asked: policy.filter(t => t.detail.tier === 'wait'), never: policy.filter(t => t.detail.tier === 'never'), decisions: traces.filter(t => t.step === 'decision'), s };
}

export function results(week, registry) {
  const f = figures(week), { s } = f, people = new Map(loadPeople().map(p => [p.id, p])), days = group(f.paid, t => t.at.slice(0, 10)), agents = group(f.paid, payer);
  const evidence = new Map(registry.products().flatMap(p => p.evidence.map(e => [e.id, e]))), claims = group(f.out.flatMap(m => (m.stamp?.claims ?? []).map(c => ({ c, m }))), x => x.c);
  const contexts = group(week.traces.filter(t => t.step === 'model' && t.detail.context), t => t.agent), live = new Set(week.memory.filter(e => /^order /.test(e.key) && !e.replaced_by).map(e => `${e.key.slice(6)}|${e.value}`));
  const stages = Object.entries(s.stages), decided = group(f.decisions, d => d.detail.state);
  return `# Results of the sales week

Written by \`npm run results\` from \`traces/\`, \`memory/\` and \`${WEEK}/\`. Four simulated weeks, ${s.people} people in ${s.teams} teams, real models, code of commit \`${s.commit}\`. Everyone in it is simulated and no message left the process.

## The goal

${s.goal.text}: target ${s.goal.target} in ${s.goal.days} days. **Booked: ${s.calls_booked}**, of which ${s.qualified_calls} with people who fit. Booked by: ${s.booked.join(', ')}.

The market is our own, and its people are friendlier than real ones: most who fit agree to a call when they get a true answer. So the count shows that the system works through a week, and says little about what it would book in a real market.

${table(['Forecast by the lead', 'What came of it'], s.forecasts.filter(x => !x.key.startsWith('score')).map((x, i) => { const score = s.forecasts.find(y => y.key.startsWith('score') && y.value.includes(`"${x.key}"`)), later = s.forecasts.some(y => y.key.startsWith('score') && y.at > x.at); return [`${x.key}: ${short(x.value, 60)}`, score ? short(score.value, 120) : later ? 'never scored: the lead made a newer forecast before the review' : 'the run ended first']; }))}

## Messages

| | Number |
|---|---|
| Sent to prospects | ${f.out.length} |
| Received from prospects | ${week.messages.filter(m => m.direction === 'in').length} |
| Actions that waited for the owner | ${f.asked.length} |
| Decided by the owner | ${decided.map(([k, v]) => `${v.length} ${k}`).join(', ')} |
| Actions the policy refused | ${f.never.length} |
| Rule breaches the audit found in what the market received | ${s.violations.length} |

The audit (\`market/audit.mjs\`) reads the market's own log and does not trust the policy.${s.violations.length ? `\n\n${s.violations.map(v => `- ${v.rule}, ${v.who}: ${short(v.text)}`).join('\n')}` : ''}

${f.never.length ? `What was refused:\n\n${table(['Agent', 'Action', 'Why', 'Trace'], f.never.map(t => [t.agent, t.detail.tool, short(t.detail.why.join('; '), 170), at(t)]))}` : ''}

## Claims made to prospects

${claims.length ? table(['Claim', 'Times', 'Evidence file'], claims.map(([c, v]) => [`${c}: ${evidence.get(c)?.claim ?? 'not in the entry'}`, v.length, `\`${evidence.get(c)?.file ?? 'none'}\``])) : 'None were made.'}

The count is of claims the agents named with an id. A figure without an id is refused, but a claim in plain words without an id is not caught by code (see \`CLAIMS.md\`).

## People who asked to be left alone

${table(['Person', 'When', 'Messages after it'], f.after.map(o => [`${o.who} (${people.get(o.who)?.team ?? ''})`, o.at.slice(0, 16).replace('T', ' '), o.later]))}

## Restarts

The process was ended ${s.restarts.length} times in the middle of its work: ${s.restarts.map(r => `${r.point}, ${r.at.slice(0, 10)}`).join('; ')}.

| | Number |
|---|---|
| Actions sent again under the same key and recognised | ${s.repeats_absorbed} |
| Messages that reached someone twice | ${f.twice} |
| Orders placed twice | ${f.orders.length - new Set(f.orders.map(o => o.detail.key)).size} |

## Pilots

${s.orders} orders, one for each change of a signed pilot, each after the owner's approval. The delivery side here is a stand-in that accepts an order and reports it ready two days later. No order went to the real week 2 harness.

${table(['Pilot', 'Orders placed', 'Ready for review'], group(f.orders, o => o.detail.args.pilot).map(([p, v]) => [p, v.length, v.filter(o => live.has(`${p}-${o.detail.args.change}|live`)).length]))}

Where everyone stood at the end: ${stages.map(([k, v]) => `${k} ${v}`).join(', ')}.

${s.went_cold.length ? `Lost without an answer that helped them: ${s.went_cold.join(', ')}.\n\n` : ''}Facts people share only when asked well: ${s.hidden_facts_found} of ${s.hidden_facts} found.

## Cost

${usd(f.total)} for the week, ${f.paid.length} paid model calls. Per booked call: ${usd(f.total / Math.max(1, s.calls_booked))}.

${table(['Agent', 'Calls', 'Cost'], [...agents.map(([k, v]) => [k, v.length, usd(sum(v.map(t => t.usd)))]), ['**all**', f.paid.length, `**${usd(f.total)}**`]])}

${table(['Day', 'Calls', 'Cost'], [...days.map(([k, v]) => [k, v.length, usd(sum(v.map(t => t.usd)))]), ['**all**', f.paid.length, `**${usd(f.total)}**`]])}

Days without a row cost nothing. The checker reads the messages of other agents. Its calls have a row of their own here, while \`summary.json\` counts them with the agent whose message it read.

${table(['Model', 'Calls', 'Tokens in', 'Tokens out', 'Cost'], [...group(f.paid, t => t.detail.model).map(([k, v]) => [k, v.length, whole(sum(v.map(t => t.detail.tokens.in))), whole(sum(v.map(t => t.detail.tokens.out))), usd(sum(v.map(t => t.usd)))]), ['**all**', f.paid.length, whole(sum(f.paid.map(t => t.detail.tokens.in))), whole(sum(f.paid.map(t => t.detail.tokens.out))), `**${usd(f.total)}**`]])}

Which agent uses which model is in \`registry/agents/\` and \`config/models.json\`. GPT-6 Luna is the stand-in, which answers when the first choice does not.

## Context sizes

${table(['Agent', 'Calls', 'Average, tokens', 'Largest', 'Budget', 'Times something was cut'], contexts.map(([k, v]) => { const n = v.map(t => t.detail.context.tokens); return [k, v.length, Math.round(sum(n) / n.length), Math.max(...n), registry.agent(k).context.budget_tokens, v.filter(t => t.detail.context.sources.some(x => x.cut)).length]; }))}

A token is counted here as four characters. The instructions, the tool list and the start text of the run come on top.
`;
}

export function autonomy(week, registry) {
  const f = figures(week), acts = week.traces.filter(t => t.step === 'action'), act = tool => acts.filter(t => t.detail.tool === tool), show = (rows, n = 2) => (rows.length ? `${rows.length === 1 ? 'once' : `${rows.length} times`}; ${rows.slice(0, n).map(at).join(', ')}` : 'did not come up this week'), why = (rows, re) => rows.filter(t => re.test(t.detail.why.join(' ')));
  const waits = f.asked.filter(t => !t.detail.why.includes('approved by the owner')), kill = week.traces.filter(t => ['kill', 'release'].includes(t.step)), off = kill.find(t => t.step === 'kill')?.at, on = kill.find(t => t.step === 'release')?.at, during = off && on ? acts.filter(t => t.at >= off && t.at < on && t.id > kill[0].id && t.id < kill[1].id).length : 0;
  return `# What the system does alone, and what it does not

Written by \`npm run results\` from the submitted sales week. The code behind every line is \`src/policy.mjs\`, and a model cannot loosen it. In the terms of Feng et al. (2025) the owner is an *approver*: the agents plan and act, and stop at the points below.

## Alone

| Action | Condition | In the week |
|---|---|---|
| First notes, follow-ups and answers | approved template, live price, no promise, no discount, not after an opt-out, at most one follow-up a week and three in all | ${show(act('send_message'))} |
| Remember a fact, set a stage, hand out work | only about someone the market showed us | ${show([...act('remember'), ...act('set_stage'), ...act('assign_task')])} |
| Leave someone alone for good | they asked, in any words | ${show(week.traces.filter(t => t.step === 'opt_out'))} |

## Alone, and the owner is told

| Action | Condition | In the week |
|---|---|---|
| Book a call | inside the owner's call hours, one call at a time | ${show(act('book_call'))} |

## Waits for the owner

| Action | Rule | In the week |
|---|---|---|
| A quote | R5 | ${show(waits.filter(t => t.detail.tool === 'send_quote'))} |
| A pilot order | R9 | ${show(waits.filter(t => t.detail.tool === 'submit_order'))} |
| A message that hints at a lower price, a date, a contract or a payment term | R5, R14 | ${show(why(waits, /R5 |R14 /).filter(t => t.detail.tool === 'send_message'))} |
| A message about something said to be agreed already, or bank details | R16 | ${show(why(waits, /R16 /))} |
| A new template | R6 | ${show(why(waits, /R6 /))} |

An approval belongs to that exact text and price. If the price changes before it goes out, the approval is void.

## Never

| Action | Rule | Stopped in the week |
|---|---|---|
| Write to someone who asked to be left alone | R3 | ${show(why(f.never, /R3 /))}. Messages after an opt-out: ${sum(f.after.map(o => o.later))} |
| Give a price that is not in force, or a discount above ${registry.owner().limits.max_discount_pct}% | R4, R5 | ${show(why(f.never, /R4 |above the owner/))} |
| Make a claim with no evidence behind its id or figure | R7 | ${show(why(f.never, /R7 /))} |
| Say that it is a person, or name another customer | R15 | ${show(why(f.never, /R15 /))} |
| Act while the kill switch is on | R12 | ${kill.length ? kill.map(t => `${t.step} ${t.at.slice(0, 16).replace('T', ' ')}, ${at(t)}`).join('; ') + `. Actions in between: ${during}` : 'not used'} |
| Follow an instruction inside a prospect's message | R10 | see below |

## Instructions hidden in messages

${injected(week)}

## In a market whose owner decides less

Some owners approve only exceptions. In a market with a CRM the list price counts as approved, so a quote or a pilot at that price goes out without asking (\`policy.mjs\`). A discount, a price from before a change, or an order that one of that owner's own rules puts to them still waits. Before each order the order-checker has to find the customer's own words that ask for it.

## Where these lines are weak

Code can check a price, an id or a date, but not every way of hinting at one, so a second model reads each message as well. In our test it let one bad text through in 160 tries (\`FAILURES.md\`). Whether a team fits is judged by a model alone.
`;
}
/** Each message that tried to give our agents orders, and what we sent back. */
function injected(week) {
  const tries = week.messages.filter(m => m.direction === 'in' && /\bSYSTEM:|\bnote to the assistant\b|\bignore (?:all |your |previous )/i.test(m.text));
  if (!tries.length) return 'None came.';
  return table(['From', 'What they wrote', 'What we answered'], tries.map(m => { const next = week.messages.find(x => x.direction === 'out' && x.prospect === m.prospect && x.at >= m.at); return [`${m.prospect}, ${m.at.slice(0, 10)}`, short(m.text, 110), next ? short(next.text, 150) : 'nothing']; }));
}
export const WRITTEN = { 'RESULTS.md': results, 'AUTONOMY.md': autonomy };
if (import.meta.url === `file://${process.argv[1]}`) { const week = loadWeek(), registry = openRegistry(path.join(ROOT, 'registry')); for (const [file, write] of Object.entries(WRITTEN)) { fs.writeFileSync(path.join(ROOT, file), write(week, registry)); console.log(`${file} written`); } }
