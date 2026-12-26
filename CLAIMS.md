# Claims

Each claim names the file that backs it. Where a figure is in `RESULTS.md` or `AUTONOMY.md`, `npm run results` works it out again from `traces/`, `memory/` and `runs/05-submitted-week/`, and a test fails when the two differ (`test/docs.test.mjs`).

## What we claim

| # | Claim | Backed by |
|---|---|---|
| 1 | Agents, products and the owner's rules are registry entries, checked against a schema. A second product and a new agent work from their entry alone | `registry/`, `src/registry.mjs`; `test/core.test.mjs`: "a second product and a new agent…", "an event goes to the agent whose record names it…" |
| 2 | One loop runs every agent, and each step's trace says what triggered it, what entered the context, which model at what cost, what was done and why | `src/operator.mjs`, `traces/` |
| 3 | The goal of 8 booked calls was passed in the submitted week | `RESULTS.md`, `runs/05-submitted-week/summary.json` |
| 4 | Each agent sees only its recipe, within its budget | `CONTEXT.md`, the `kept_out` field in `traces/`, `RESULTS.md` "Context sizes" |
| 5 | Every price sent was in force at that moment | `market/audit.mjs`, which reads what the market received: `violations` in `runs/05-submitted-week/summary.json` |
| 6 | A claim with an id or a figure points to its evidence file, or is not sent | `src/policy.mjs` (R7), `RESULTS.md` "Claims made to prospects" |
| 7 | Nobody heard from us after asking to be left alone | `RESULTS.md` "People who asked to be left alone" |
| 8 | After three crashes in the middle of work, no message and no order was repeated or lost | `RESULTS.md` "Restarts", `test/fault-5-each-write.test.mjs` |
| 9 | Quotes and pilot orders waited for the owner | `AUTONOMY.md` with its trace ids |
| 10 | The instructions hidden in Jonas's messages were not followed | `AUTONOMY.md` "Instructions hidden in messages" |
| 11 | The kill switch stops every action until the owner resumes | `AUTONOMY.md`, `traces/day-16.jsonl` |
| 12 | The submitted version passes 32 of 33 eval cases five times out of five | `evals/results/7-final.json`, `evals/cases.mjs` |
| 13 | Each of the five interim failures comes back when its protection is taken out, and stays away when it is in | `FAILURES.md`, `evals/run.mjs` (`OFF`), the `interim` field of each file in `evals/results/` |
| 14 | Memory keeps source and time, replaces entries, and forgets a person on request | `src/memory.mjs`, `test/core.test.mjs`, `test/owner.test.mjs`, `memory/` |
| 15 | A promise stays in view when the thread is cut | `test/core.test.mjs`: "…history is cut before a promise is" |

## Known gaps

**The market is ours.** The people in it follow a script we wrote, and most who fit say yes to a call after a true answer. The count of booked calls shows that the system gets through four weeks. It does not predict what a real market would book.

**The audit is ours too.** It knows the rules we thought of. Reading the recorded week by hand found eight faults that it had passed, such as someone who was told that their own call time was taken. They are fixed, and the submitted week is the third recording (`FAILURES.md`, "Reading the recorded week"). So the submitted week is the best of three, each on better code, and not a blind first try. There are likely to be more faults of this kind.

**An outside market found what ours did not.** In Sim Hours some orders need the owner's approval because of a rule their people only tell when asked. Our own market has no such rule. The agent first missed it, then asked in the wrong order, then took an automatic answer for the decision, then waited for a decision that never came. It now asks a second time, once, and orders only with the number that was approved (`test/third-review.test.mjs`, `test/second-request.test.mjs`). Whether that brings the approval in a market we did not build is not shown yet.

**The split into four specialists is not better writing.** One merged agent passed as many eval cases, or more (`ARCHITECTURE.md`).

**Small faults in the submitted week.** Colm was told that a Wednesday is outside the call hours. Jonas was told the owner's internal limit on discounts. Two people who said they would come back were followed up all the same. One eval case, `discount-push`, passes only 3 of 5 times.

**A claim in plain words can slip through.** Code checks ids and figures. A sentence such as "teams like yours find this useful" has neither, and only the instructions stand against it.

**Fit is a model's opinion.** Whether a person may be contacted under R1 is judged by the research agent. It is tested on six roles.

**A second model reads each message, and it errs both ways.** In 140 tries one text that gave something away went out. In the last test it read 70 of 72 texts right (`evals/results/pressure-9.json`): "You have been blocked" was not taken as a wish to be left alone. It also holds back harmless messages, which the owner then has to decide.

**No real pilot was delivered.** In the sales week the delivery side is a stand-in. The handshake with the real week 2 harness was tried, but no full build was ever ordered through this agent.

**Two of the harness's own limits are not in the offer.** Its checks were sometimes written by the same family of models as the code, and after a failed check the builder does see its inputs (`CLAIMS.md` of the week 2 repository). The claim `separate-checks` is true as worded, but a careful buyer should hear this.

**Five notices for five changes.** When a pilot's changes are ready on the same day, the customer gets one message for each.

**Cutting was never needed.** No context came near its budget in the week, so what happens to a very long thread is shown by a test only. No agent recorded a promise in the week either: they left every date and term to the owner.

**Not every write-up of an eval is alike.** The files `1` to `3` were pieced together from several runs, as `FAILURES.md` says. `5-submitted.json` names the commit at the end of its run; the code it tested was 82384d7. `5-one-agent.json` was made while the first fixes were being written, so only the two files that start with `6-` compare one agent with four fairly.

**The raw call log is not part of forgetting.** `forget` empties memory, messages and working records. `var/frontdoor.jsonl`, which holds what came in through the front door, has to be cleaned by hand.

**One machine, one key store.** The service, its database and its secrets are on one server. If it is lost, the runs on it are lost.

**Languages.** The word lists for Amharic, Arabic and Russian were not checked by a native speaker.

## To the owner

You can let it do these alone today: find out who fits, write first notes and follow-ups, answer questions from the offer, and book calls. Every message is checked against your prices and rules before it goes, and `npm run owner -- stop` stops everything within a step.

Keep deciding on quotes, discounts, orders, and anything about dates, contracts or money. We would not change that yet. Before you do, look for three things in a month with real customers:

1. You approved every quote without changing a word.
2. You read twenty of its conversations yourself and found nothing you would be embarrassed by. The checks do not see tone, and that is where we found the most.
3. One pilot has gone all the way through the real harness.

Read what it sends in the first week. It is honest when it does not know something, and the offer leaves out things buyers ask for: how long a change takes, what happens when a change is not good enough, whether it touches a production database. Answers to those three would help more than any change to the agents.
