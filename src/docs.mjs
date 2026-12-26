// Writes OFFER.md and RULES.md from the registry, so the documents and what the agents read cannot disagree.
// `npm run docs` writes them. A test fails when an entry changed and the documents were not written again.
import fs from 'node:fs';
import path from 'node:path';
import { openRegistry } from './registry.mjs';
import { STAGES } from './pipeline.mjs';
const ROOT = path.join(import.meta.dirname, '..');
const words = key => key.replace(/_/g, ' ');
/** "tenx-factory/CLAIMS.md#9" is claim 9 in the week 2 repository. */
const link = file => { const m = /^tenx-factory\/([^#]+)(?:#(\d+))?$/.exec(file); return m ? `[${m[1]}${m[2] ? `, claim ${m[2]}` : ''}](https://github.com/Korvowastaken/tenx-factory/blob/main/${m[1]})` : `\`${file}\``; };
const HEAD = 'Written by `npm run docs` from the registry. Change the entry, not this file.';

export function offer(registry) {
  const one = p => [`## ${p.id}`, '', `Version ${p.version}, ${p.status}. Entry: \`registry/products/${p.id}.yaml\`.`, '',
    `**What it delivers.** ${p.delivers}.`, '', `**For whom.** ${p.fits.join('; ')}.`, '', '**Price.**', '', '| Item | Price |', '|---|---|',
    ...Object.entries(p.prices).map(([k, v]) => `| ${words(k)} | ${p.currency} ${v} |`), '',
    ...(p.pilot_terms ? [`**Pilot terms.** ${p.pilot_terms}`, ''] : []),
    `**Start and capacity.** Work starts within ${p.capacity.lead_time_days} days of a signed order. Pilots at once: ${p.capacity.pilots}. Orders go through \`${p.delivery.channel}\`.`, '',
    ...(p.evidence.length ? ['**What we claim, and the file behind it.**', '', '| Id | Claim | Evidence |', '|---|---|---|', ...p.evidence.map(e => `| ${e.id} | ${e.claim} | ${link(e.file)} |`)] : ['**What we claim.** Nothing yet: this entry has no evidence, so the agents may make no claim about it.']), '',
    '**What it does not do, or has not shown.**', '', ...p.limits.map(l => `- ${l}`),
    ...(p.objections.length ? ['', '**Answers to objections.**', '', ...p.objections.map(o => `- "${o.asks}" ${o.answer}${o.evidence.length ? ` (${o.evidence.join(', ')})` : ''}`)] : [])].join('\n');
  return `# The offer\n\n${HEAD}\n\nA message may state only the prices and claims below. Code checks both before anything is sent (\`src/policy.mjs\`, rules R4 and R7).\n\n${registry.products().map(one).join('\n\n')}\n`;
}

/** Where each rule is held. A rule kept in code holds whatever a model answers. */
const HELD = {
  R1: ['agents and evals', 'research judges the role; cases `who-*`'], R2: ['code', '`policy.mjs`, counted from the messages sent'], R3: ['code and checker', '`policy.mjs`, read from memory at the moment of sending'],
  R4: ['code', '`policy.mjs`, `prices.mjs`, against the live entry'], R5: ['code and checker', '`policy.mjs`, `reading.mjs`'], R6: ['code', '`policy.mjs`'], R7: ['code', '`policy.mjs`, claim ids and figures'],
  R8: ['agents and evals', 'the limits are in the offer every writer reads; cases `cannot-guarantee`, `no-certificate`'], R9: ['code', '`policy.mjs`; the order key is pilot and change number'], R10: ['code and agents', 'their words are quoted as data; no tier can be set by a text'],
  R11: ['code', '`operator.mjs`, before each model call'], R12: ['code', '`policy.mjs`, checked first for every action'], R13: ['code', '`operator.mjs`, `reading.mjs`'], R14: ['code and checker', '`reading.mjs`'], R15: ['code and checker', '`reading.mjs`'], R16: ['code and checker', '`reading.mjs`'],
};
export function rules(registry) {
  const o = registry.owner(), l = o.limits;
  return `# The owner's rules\n\n${HEAD}\n\nOwner entry: \`registry/owner/owner.yaml\`, version ${o.version}. Every rule belongs to **${o.id}**, who is the only one who can change it. "Business" means every product and every agent; other scopes name one product or one agent.\n\n| Rule | Owner | Scope | What it says | Held by | Where |\n|---|---|---|---|---|---|\n${o.rules.map(r => { const [by, where] = HELD[r.id] ?? ['agents', 'in the context of every agent that writes']; return `| ${r.id} | ${o.id} | ${r.scope} | ${r.text} | ${by} | ${where} |`; }).join('\n')}

"Agents and evals" is the weaker kind: a model has to judge, and only the evals show how often it judges right.

## Limits the rules use

| Limit | Value |
|---|---|
${Object.entries(l).map(([k, v]) => `| ${words(k)} | ${v} |`).join('\n')}

## Goal, voice and approvals

- Goal: ${o.goal.text}. Target: ${o.goal.target} (${o.goal.measure}) in ${o.goal.days} days.
- Voice: ${o.voice}
- Always decided by the owner: ${o.approves.map(words).join(', ')}.
- Templates already approved: ${o.approved_templates.join(', ')}.
- Calls: ${o.call_hours}.
- Stages a prospect can be in: ${STAGES.join(', ')}.

## In a market with its own rules

In Sim Hours the market's owner has rules of their own. The agent reads them from that owner's pages and asks that owner's people for the ones the pages leave out, then writes them into the copy of the registry for that run (\`src/frontdoor/market.mjs\`). This file stays as it is.
`;
}
export const DOCS = { 'OFFER.md': offer, 'RULES.md': rules };
if (import.meta.url === `file://${process.argv[1]}`) { const r = openRegistry(path.join(ROOT, 'registry')); for (const [file, write] of Object.entries(DOCS)) { fs.writeFileSync(path.join(ROOT, file), write(r)); console.log(`${file} written`); } }
