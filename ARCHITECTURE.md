# Architecture

One loop in code runs every agent. An agent is a record in `registry/agents/`: its role, instructions, model, context recipe, tools and memory rights. The model proposes actions. Code decides what each one needs, does it once, and writes down why.

```mermaid
flowchart LR
  E[Events, times and the owner's decisions] --> Q[(Tasks)]
  Q --> L[Loop: build context, ask the model]
  L --> P{Policy tier}
  P -->|act| D[Do it once]
  P -->|act and tell| D
  P -->|wait| O[The owner decides]
  O -->|approved| D
  P -->|never| L
  D --> W[Mail, calendar, orders]
  D --> M[(Memory, effects, traces)]
  M --> L
```

## The agents

| Agent | Does | Tools | Model |
|---|---|---|---|
| lead | gives out one task for each person who is due; weekly review and forecast. Never writes to a prospect | assign_task, forecast, report_to_owner | Haiku 5.5 |
| research | judges whether a team fits a product | remember, set_stage | Mistral 5 Flash |
| outreach | first notes and follow-ups | send_message, set_stage | Mistral 5 Flash |
| conversation | answers replies, books calls, drafts quotes | send_message, send_quote, book_call, leave_alone, remember, promise, set_stage | Mistral 5 Flash |
| pilot | places each change of a signed pilot and reports on it | submit_order, send_message, set_stage | Mistral 5 Flash |
| checker | reads every message before it goes out; can stop it, not write it | report | Mistral 5 Flash |
| account | in a market with a CRM: one person from first note to ending | the writing tools, order_pilot, hand_over | Haiku 5.5 |
| order-checker | in such a market: has to find the customer's own words before an order is placed | order_report | Haiku 5.5 |

## How work moves

An event is stored once under its id and becomes a task for the agent whose record names that trigger. Agents pass work on through tasks and memory and never talk directly, so nothing is lost in a restart. Twice every working day a heartbeat works out in code who is due. If nobody is, no model is called.

## Why several agents here, and one there

On quality, the split of the four specialists has not earned its place. We merged them into one agent with all their instructions, tools and context, and played the same 33 cases five times each on the same code:

| | Cases passed every time | Tries passed | Cost |
|---|---|---|---|
| four specialists | 31 of 33 | 160 of 165 | $0.245 |
| one merged agent | 33 of 33 | 165 of 165 | $0.265 |

Five tries are few, but nothing here says that four write better than one (`evals/results/6-after-reading.json`, `6-one-agent.json`). We keep the split for what each agent *cannot* do: the writer of first notes has no tool to quote or order, and the judge of fit cannot write to anyone. For quality alone, one agent would do.

The other choices:

| Choice | Reason | What we measured |
|---|---|---|
| The lead plans but cannot write to anyone | a planner that also writes sees every prospect while writing to one | nothing: we did not build the other version |
| Research is apart from outreach | whoever wants to write a note is a poor judge of whether to write it | the split has a cost: the two read rule R1 differently and nobody wrote (0 of 5). With the rule written out by role, 5 of 5 (`FAILURES.md`) |
| The checker is apart from the writer | a writer defends its own text, and word lists do not reach far enough | of 20 requests to be left alone, code alone caught 1, code with the checker 19 (`evals/results/pressure-9.json`) |
| **One** agent, account, in a CRM market | a single reply there often asks for a call, a pilot and a price at once. Split over agents, that is three answers to one person | nothing on the split alone: it came together with other changes. With it the graded runs scored 63 to 100 (`runs/sim-hours/README.md`) |
| Code, not an agent, for prices, opt-outs, order keys, task ids and tiers | these have one right answer | with a model that always does wrong, each of the five protections is taken out in turn, and each time the failure comes back (`FAILURES.md`) |

## Policy tiers

Each action gets a tier in `src/policy.mjs` before it runs: **act**, **act and tell the owner**, **wait for the owner**, or **never**. The agent's record gives the starting tier and the checks can only make it stricter. An approval belongs to the exact text and price it was given for: if the price changes in between, it is void. In a market with a CRM the order carries the number of the request that was approved. `AUTONOMY.md` lists what falls where.

## Persistence and recovery

Everything that must survive is in one SQLite file: events, tasks, plans, effects, approvals, messages, memory and traces.

- The model's plan is saved before it is carried out. After a crash the saved plan goes on, and the model is not asked again.
- Every outside action has a key and is written as "started" first. After a crash it is sent again only under that key, so the other side recognises it. Where there is no key, the mailbox or calendar is searched, and if that does not settle it, the owner decides.
- The key of an order says what it is for (pilot and change number), so two agents that want the same order create one.
- The kill switch is read before every action, and once more in the moment of sending.

## Adding something

| New | How |
|---|---|
| product | a file in `registry/products/`. `backlog-audit` was added this way and is sold by the same agents |
| owner rule | a line in `registry/owner/owner.yaml`. Every agent reads it from the next step on. A rule that must hold whatever a model says also needs a check in `policy.mjs` |
| agent | a file in `registry/agents/` that extends `base`. It adds to the base's instructions and cannot drop them |

`npm run check` tests every entry against its schema, and an entry that fails is never read. A new kind of tool needs code. Sim Hours reaches all this through a signed MCP server, `src/frontdoor/`, with one database per run.
