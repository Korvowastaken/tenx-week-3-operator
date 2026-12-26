// The three registries: owner, products, agents. An entry that fails its schema is never read by an agent.
// Files are the source of truth and are read at every step, so an owner's change applies to the next action.
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

export const TIERS = ['act', 'act_and_tell', 'wait', 'never'];
export const SOURCES = ['rules', 'goal', 'pipeline', 'offer', 'fit', 'prospect', 'thread', 'promises', 'lessons', 'forecast', 'market'];
export const SCOPES = ['prospect', 'work', 'business'];
const id = z.string().regex(/^[a-z][a-z0-9-]{1,40}$/), version = z.number().int().positive();
export const Owner = z.strictObject({ id, version, name: z.string(), voice: z.string(),
  goal: z.strictObject({ text: z.string(), measure: z.string(), target: z.number().positive(), days: z.number().int().positive() }),
  approves: z.array(z.string()), approved_templates: z.array(z.string()), call_hours: z.string(), call_slots: z.strictObject({ weekdays: z.array(z.number().int().min(0).max(6)).min(1), from: z.number(), to: z.number() }).optional(),
  limits: z.strictObject({ model_usd_per_day: z.number().positive(), followup_days: z.number().positive(), followups_total: z.number().int().nonnegative(), max_discount_pct: z.number().min(0).max(100), answers_per_day: z.number().int().positive().default(8), answers_per_week: z.number().int().positive().default(20) }),
  rules: z.array(z.strictObject({ id: z.string().regex(/^R\d+$/), scope: z.string(), text: z.string() })).min(10) });
export const Product = z.strictObject({ id, version, status: z.enum(['draft', 'live', 'paused', 'retired']), owner: id, delivers: z.string(), fits: z.array(z.string()).min(1), currency: z.string().length(3),
  prices: z.record(z.string(), z.number().positive()), per: z.record(z.string(), z.string()).optional(), pilot_terms: z.string().optional(),
  evidence: z.array(z.strictObject({ id, claim: z.string(), file: z.string().min(3) })), limits: z.array(z.string()).min(1),
  delivery: z.strictObject({ channel: z.string(), submit: z.string(), track: z.string() }), capacity: z.strictObject({ pilots: z.number().int().positive(), lead_time_days: z.number().positive() }),
  objections: z.array(z.strictObject({ asks: z.string(), answer: z.string(), evidence: z.array(id).default([]) })) })
  .superRefine((p, c) => { const known = new Set(p.evidence.map(e => e.id)); for (const o of p.objections) for (const e of o.evidence) if (!known.has(e)) c.addIssue({ code: 'custom', message: `objection cites unknown evidence ${e}` }); });
export const Agent = z.strictObject({ id, version, extends: id.optional(), abstract: z.boolean().optional(), role: z.string(), instructions: z.string(),
  model: z.strictObject({ tier: z.enum(['small', 'mid', 'large']), max_turns: z.number().int().min(1).max(10), max_output_tokens: z.number().int().positive(), usd_per_day: z.number().positive() }),
  context: z.strictObject({ budget_tokens: z.number().int().min(500), sources: z.array(z.enum(SOURCES)) }), tools: z.record(z.string(), z.enum(TIERS)),
  memory: z.strictObject({ reads: z.array(z.enum(SCOPES)), writes: z.array(z.enum(SCOPES)) }), triggers: z.array(z.string()), evals: z.array(z.string()) });

export function openRegistry(root) {
  const read = (dir, name) => parse(fs.readFileSync(path.join(root, dir, `${name}.yaml`), 'utf8'));
  const list = dir => fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith('.yaml')).map(f => f.slice(0, -5)).sort();
  const check = (schema, v, what) => { const r = schema.safeParse(v); if (!r.success) throw new Error(`${what} is not valid: ${r.error.issues.map(i => `${i.path.join('.') || 'entry'}: ${i.message}`).join('; ')}`); return r.data; };
  function agent(name) {
    const own = read('agents', name);
    const base = own.extends ? read('agents', own.extends) : {};
    if (base.extends) throw new Error(`agent ${name}: only one level of inheritance`);
    const { abstract, ...inherited } = base;
    // The base's instructions and evals hold for every agent, so an instance adds to them and cannot drop them.
    return check(Agent, { ...inherited, ...own, model: { ...base.model, ...own.model }, instructions: [base.instructions, own.instructions].filter(Boolean).join('\n'),
      evals: [...new Set([...(base.evals || []), ...(own.evals || [])])], context: { ...base.context, ...own.context } }, `agent ${name}`);
  }
  const owner = () => check(Owner, read('owner', 'owner'), 'owner');
  const product = name => check(Product, read('products', name), `product ${name}`);
  /** Whose record names this event. In a market with a CRM that is an agent that reads the market. An entry that is not valid gets no work and stops nobody else's. */
  const agentFor = (event, market = false) => { for (const name of list('agents')) { let a; try { a = agent(name); } catch { continue; } if (!a.abstract && a.triggers.includes(event) && a.context.sources.includes('market') === market) return a.id; } return null; };
  return { agent, agentFor, owner, product, agents: () => list('agents').map(agent).filter(a => !a.abstract), products: () => list('products').map(product).filter(p => p.status === 'live') };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const r = openRegistry(path.join(import.meta.dirname, '..', 'registry'));
  console.log(`owner v${r.owner().version}; products ${r.products().map(p => `${p.id} v${p.version}`).join(', ')}; agents ${r.agents().map(a => `${a.id} v${a.version}`).join(', ')}`);
}
