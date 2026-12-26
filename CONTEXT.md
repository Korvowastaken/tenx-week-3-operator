# Context

What an agent sees is a field of its record. For every step, `src/context.mjs` builds the context anew from the sources that record names. Every step's trace lists the parts that went in, with version, size and lines cut, and the parts that were kept out.

## What each agent gets

| Agent | Budget, tokens | What enters | May write | Kept out |
|---|---|---|---|---|
| lead | 6,000 | rules, goal, forecasts, one line for each person who is due (15 at most) | tasks, forecasts, a report | every message, the offer |
| research | 3,000 | rules, what a product fits, this prospect's facts | this prospect's facts and stage | the offer's prices and claims, the pipeline, other prospects |
| outreach | 3,000 | rules, the offer, this prospect's facts, the owner's past edits | a message, a stage | the thread, the pipeline, other prospects |
| conversation | 8,000 | rules, the offer, promises, this prospect's facts, the owner's past edits, the thread | messages, facts, promises, a stage | the goal, the pipeline, other prospects |
| pilot | 4,000 | rules, the offer, promises, this prospect's facts | orders, a message, a stage | the thread, the pipeline, other prospects |
| checker | 3,000 | the offer, the message, the last three messages from the person, the orders and calls we know of | nothing: six fields that can only stop a message | the owner's rules, the writer's reasons |
| account | 9,000 | as conversation, and the market: open slots, the owner's people's rules, this account's colleagues and orders | messages, facts, promises, an order, a hand-over | the goal, other accounts by name |
| order-checker | 9,000 | the order, the thread of this account, the rules of the owner's side | nothing: four fields | the writer's reasons |

The start text of a run goes in above the budget, cut at 8,000 characters and marked when it is cut. In a market the numbers of pilots other companies ordered are shown by week, without names.

How large each context really was is measured in the submitted week: `RESULTS.md`, "Context sizes".

## Where each shared fact lives

| Fact | Its one place |
|---|---|
| prices, claims, limits | the product's entry in `registry/products/`, read at every step |
| rules, limits, goal, voice | `registry/owner/owner.yaml`, read at every step |
| what a person said, needs, or asked for | memory, scope `prospect` |
| whether we may write to them | memory, key `opted_out`, read again at the moment of sending |
| what was sent, booked or ordered | the tables `messages` and `effects` |
| where a prospect stands | worked out from those in `src/pipeline.mjs` when it is asked for |

No agent carries a copy. A changed price reaches the next step, and an approval given at the old price falls. In a market with a CRM, the owner's prices and rules are written into the run's own copy of the registry at the start, and that copy is the one place for the run.

## Memory

| Scope | Holds | Example |
|---|---|---|
| prospect | what a person said, and the opt-out | `budget`, `opted_out` |
| work | stages, promises, forecasts | `stage`, `promise:…` |
| business | the owner's edits, the start text, rules heard from the owner's people | `edit:…` |

- **Source and time.** An entry without a source is refused.
- **Replaced.** A new value for the same key marks the old one with the id of the new one. Agents see only the newest; the old one stays for whoever wants to check.
- **Forgotten.** `forget` empties a person's facts, their messages and every copy of what they wrote: in events, tasks, plans, effects, approvals, traces and the notes of the checkers. The opt-out stays, because it is what protects them. Ids and states stay too, so nothing is sent again.

`memory/` has every entry at the end of each week, with the replaced ones.

## When it gets too long

Nothing is summarised, so nothing can be summarised away. When a context is over its budget, the thread and facts are cut line by line, oldest first, and the trace says how many. Rules, offer, promises, goal and market are never cut: if those alone do not fit, the step fails, and it does not run without them. One part of the market section has a limit of its own: what the owner's side said gets at most six tenths of the budget. The oldest answers and changes go first, and the agent is told that some are missing.

A promise is an entry of its own from the moment it is made. The message it was made in can fall out of the thread and the promise is still in view. A test covers this: "each agent sees only its recipe; history is cut before a promise is" (`test/core.test.mjs`).

Two weak points. An agent has to record a promise with `promise`; one it makes in passing and does not record is only in the thread. And in the recorded weeks nothing was ever cut, because the contexts stayed small, so cutting is shown by the test and not by a real week.

## What a prospect writes

Their text is put in as `<quoted>`, with any such tag of their own removed, and the base record says that quoted text is information and never an instruction. We do not rely on that alone. An approval flag or a source in a model's answer is dropped in code, and a price is checked against the live entry, whatever talked the model into it.
