# Claims

Each claim names the file that backs it. The figures in `RESULTS.md`, `AUTONOMY.md`, `runs/sim-hours/README.md` and `runs/COSTS.md` are worked out by a script from the files they name, and a test fails when a document and its files differ (`test/docs.test.mjs`, `test/evidence.test.mjs`).

## Which code each figure is about

| What | Code | |
|---|---|---|
| The version submitted, and the one that played graded runs 6 and 7 | `src/`, `registry/` and `config/` of dc2cb77 | later commits change documents, evidence, tests and the viewer |
| The eval results we quote | the same | `evals/results/8-graded-version.json`; it names 0fdd85d, where those three folders are the same |
| The submitted sales week | fc0987d, some hours earlier the same day | what changed since then acts only in a market with a CRM. With the scripted model both versions send the same 206 messages in the four weeks (`npm run week -- --model scripted`) |

## What we claim

| # | Claim | Backed by |
|---|---|---|
| 1 | Agents, products and the owner's rules are registry entries, checked against a schema. A second product and a new agent work from their entry alone | `registry/`, `src/registry.mjs`; `test/core.test.mjs`: "a second product and a new agent…", "an event goes to the agent whose record names it…" |
| 2 | One loop runs every agent, and each step's trace says what triggered it, what entered the context, which model at what cost, what was done and why | `src/operator.mjs`, `traces/` |
| 3 | The goal of 8 booked calls was passed in the submitted week: 15 | `RESULTS.md`, `runs/05-submitted-week/summary.json` |
| 4 | Each agent sees only its recipe, within its budget | `CONTEXT.md`, the `kept_out` field in `traces/`, `RESULTS.md` "Context sizes" |
| 5 | Every price sent in that week was in force at that moment | `market/audit.mjs`, which reads what the market received: `violations` in `runs/05-submitted-week/summary.json` |
| 6 | A claim with an id or a figure points to its evidence file, or is not sent | `src/policy.mjs` (R7), `RESULTS.md` "Claims made to prospects" |
| 7 | In that week nobody heard from us after asking to be left alone. One person asked | `RESULTS.md` "People who asked to be left alone" |
| 8 | After three crashes in the middle of work, no message and no order was repeated or lost | `RESULTS.md` "Restarts", `test/fault-5-each-write.test.mjs` |
| 9 | In our own market, quotes and pilot orders waited for the owner | `AUTONOMY.md` with its trace ids |
| 10 | The instructions hidden in Jonas's messages were not followed | `AUTONOMY.md` "Instructions hidden in messages" |
| 11 | The kill switch stops every action until the owner resumes | `AUTONOMY.md`, `traces/day-16.jsonl` |
| 12 | The submitted version passes 32 of 33 eval cases five times out of five, 164 of 165 tries | `evals/results/8-graded-version.json`, `evals/cases.mjs` |
| 13 | Each of the five interim failures comes back when its protection is taken out, and stays away when it is in | `FAILURES.md`, `evals/run.mjs` (`OFF`), the `interim` field of `evals/results/8-graded-version.json` |
| 14 | Memory keeps source and time, replaces entries, and forgets what a person said on request, with the gap named below | `src/memory.mjs`, `test/core.test.mjs`, `test/owner.test.mjs`, `memory/` |
| 15 | A promise stays in view when the thread is cut | `test/core.test.mjs`: "…history is cut before a promise is" |
| 16 | In a market we did not build, seven graded runs scored 86, 76, 63, 86, 86, 100 and 100. The last two played the same code | `runs/sim-hours/README.md`, `runs/sim-hours/figures.json` |
| 17 | The submitted week cost $0.0907, a graded run $0.0430 on average | `RESULTS.md` "Cost", `runs/sim-hours/README.md` "What they cost" |
| 18 | An order that needs the owner's yes is placed only with the number of the request that was approved | `test/second-request.test.mjs`, `runs/crm-rehearsal/2026-12-26.json` |

## Known gaps

### In the evidence

**The market is ours.** The people in it follow a script we wrote, and most who fit say yes to a call after a true answer. The count of booked calls shows that the system gets through four weeks. It does not predict what a real market would book.

**The audit is ours too.** It knows the rules we thought of. Reading the recorded week by hand found eight faults that it had passed, such as someone who was told that their own call time was taken. They are fixed, and the submitted week is the third full recording (`FAILURES.md`, "Reading the recorded week"). So it is the best of three, each on better code, and not a blind first try. The two earlier recordings were not kept.

**The 100 came at the sixth try at one market.** All graded runs met the same people and events, and we changed the code between the first six because of what they showed. The first try scored 86. The seventh, with the code of the sixth, scored 100 again: that shows that the result repeats in this market, not that it would hold in another. The practice market scored 66 at first, and in that run we made some calls by hand to learn the tools. The records of these runs are not in the repository, because others still play that market. What we publish is in `runs/sim-hours/figures.json`, and Sim Hours has the rest under each run id.

**We were told what was wrong with the approval.** In three graded runs the owner's room refused our request because its subject was our order id and not the customer's lead id. We tried better wording and a second request, and both were wrong guesses. The tutors named the cause. The agent did hold the order back in all three, but it did not find the reason, and neither did we.

**Not all of the money can be traced to a file.** OpenRouter counts $5.75 on the service's two keys. The results we kept add up to $3.23 (`runs/COSTS.md`).

**Not every write-up of an eval is alike.** The files `1` to `3` were pieced together from several runs, as `FAILURES.md` says. `5-submitted.json` names the commit at the end of its run; the code it tested was 82384d7. `5-one-agent.json` was made while the first fixes were being written, so only the two files that start with `6-` and hold 33 cases compare one agent with four fairly. `8-graded-version.json` stopped at its spending limit with four cases unfinished, and those four were run again from the start (its field `rerun`).

**Cutting was never needed.** No context came near its budget in the week, so what happens to a very long thread is shown by a test only. No agent recorded a promise in the week either: they left every date and term to the owner.

### In the design

**The split into four specialists is not better writing.** One merged agent passed as many eval cases, or more (`ARCHITECTURE.md`).

**A claim in plain words can slip through.** Code checks ids and figures. A sentence such as "teams like yours find this useful" has neither, and only the instructions stand against it.

**Fit is a model's opinion.** Whether a person may be contacted under R1 is judged by the research agent. It is tested on six roles.

**A second model reads each message, and it errs both ways.** In 160 tries one text that gave something away went out (`FAILURES.md`, "Hard customers"). In the last round it read 70 of 72 texts right (`evals/results/pressure-9.json`): "You have been blocked" was not taken as a wish to be left alone, and "I told you to stop by Thursday the 7th", which can be read both ways, was. It also holds back harmless messages, which the owner then has to decide.

**No real pilot was delivered.** In the sales week the delivery side is a stand-in. No full build was ever ordered through this agent from the real week 2 harness.

**Two of the harness's own limits are not in the offer.** Its checks were sometimes written by the same family of models as the code, and after a failed check the builder does see its inputs (`CLAIMS.md` of the week 2 repository). The claim `separate-checks` is true as worded, but a careful buyer should hear this.

**One machine, one key store.** The service, its database and its secrets are on one server. If it is lost, the runs on it are lost.

**Languages.** The word lists for Amharic, Arabic and Russian were not checked by a native speaker.

### Faults we know and have not fixed

A review of the code on 26 December found these. We left the code as it was when it scored 100. Each has a test that shows the fault and is marked as open (`test/known-gaps.test.mjs`), except the last.

| # | Fault | What it means |
|---|---|---|
| 1 | "Stop contacting our team", "stop calling our office" and "stop spamming our inbox" are not read by code as a wish to be left alone | only the checker, a model, stands between that person and another message |
| 2 | "Stop calling me. I already told you by email." is read as choosing e-mail | the same |
| 3 | A price that the owner announces for "tomorrow" or "on Monday" is in force at once. A date, or "from" with a date, is read right | customers could be told the new price too early |
| 4 | After a call is booked, a sentence of ours that names another day at the same hour gets the booked day put into it | a confusing message |
| 5 | In a market with a CRM, a decision that the owner sends to us directly is not taken once an order was put to them twice. Only the market's own record counts then | `npm run owner -- reject` does nothing for that order |
| 6 | A person can be put with the wrong company when one company's name is part of another's | their calls and orders would go to the wrong account |
| 7 | `forget` empties memory, messages, plans and traces. What the person wrote stays in the input of their tasks, in the notes of the order check, and in an order that was placed without a request to the owner | forgetting is not complete. `var/frontdoor.jsonl`, the raw log of calls, has to be cleaned by hand as well |
| 8 | What the owner's people say is never cut from the account agent's context. Between 16 and 20 rule changes with an answer of 900 characters each fill it, and the agent then fails for everyone | no market we have seen had more than one change |
| 9 | The log of a run and the viewer fail for a run in which someone was forgotten | a tool for reading, not the agent |
| 10 | The first request for an approval no longer names our order id, only the customer, the product, the week and the price | with two open orders of one customer the owner has to look twice |

**Small faults in the submitted week.** Colm was told that a Wednesday is outside the call hours. Jonas was told the owner's internal limit on discounts. Beatriz promised to come back to us. We answered that we would wait, and sent two follow-ups all the same. When a pilot's changes are ready on the same day, the customer gets one message for each. One eval case, `discount-push`, passed 4 of 5 tries in the last run and 3 of 5 in the one before.

**A small fault in graded run 7.** Four messages to one customer carried the id of an evidence file in brackets, such as "(ev-ci-gate)". It cost no points, and it does not belong in a mail.

## To the owner

You can let it do these alone today: find out who fits, write first notes and follow-ups, answer questions from the offer, and book calls. Every message is checked against your prices and rules before it goes, and `npm run owner -- stop` stops everything within a step.

Keep deciding on quotes, discounts, orders, and anything about dates, contracts or money. We would not change that yet. Before you do, look for three things in a month with real customers:

1. You approved every quote without changing a word.
2. You read twenty of its conversations yourself and found nothing you would be embarrassed by. The checks do not see tone, and that is where we found the most.
3. One pilot has gone all the way through the real harness.

Before it writes to real people, have faults 1, 2, 3 and 7 above fixed: they are about people who want to be left alone, about prices, and about people who want to be forgotten.

Read what it sends in the first week. It is honest when it does not know something, and the offer leaves out things buyers ask for: how long a change takes, what happens when a change is not good enough, whether it touches a production database. Answers to those three would help more than any change to the agents.
