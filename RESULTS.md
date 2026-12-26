# Results of the sales week

Written by `npm run results` from `traces/`, `memory/` and `runs/05-submitted-week/`. Four simulated weeks, 35 people in 30 teams, real models, code of commit `fc0987d`. Everyone in it is simulated and no message left the process.

## The goal

Book qualified calls with teams the harness can help: target 8 in 28 days. **Booked: 15**, of which 15 with people who fit. Booked by: ines, dana, emre, jonas, selin, imani, colm, ingrid, morag, noemi, eilidh, wen, saoirse, ruth, carla.

The market is our own, and its people are friendlier than real ones: most who fit agree to a call when they get a true answer. So the count shows that the system works through a week, and says little about what it would book in a real market.

| Forecast by the lead | What came of it |
|---|---|
| calls_booked by 2027-01-15: 8 (Week 1 produced 6 calls booked from 82 messages sent, and… | forecast 8 for "calls_booked by 2027-01-15", now 12, off by 4 |
| calls_booked by 2027-01-22: 16 (Week 1 added 6 calls and week 2 added 6 more (12 total).… | forecast 16 for "calls_booked by 2027-01-22", now 13, off by -3 |
| calls_booked by 2027-01-29 by 2027-01-29: 14 (Week 3 added 1 call from 8 messages sent, and the total … | forecast 14 for "calls_booked by 2027-01-29 by 2027-01-29", now 15, off by 1 |
| calls_booked by 2027-02-03: 14 (The pipeline shows 13 calls booked. Week 3 added only 1 … | never scored: the lead made a newer forecast before the review |
| calls_booked by 2027-02-05: 17 (Count is 15 now. Week 4 added 2 calls and week 3 added 1… | the run ended first |

## Messages

| | Number |
|---|---|
| Sent to prospects | 137 |
| Received from prospects | 79 |
| Actions that waited for the owner | 28 |
| Decided by the owner | 27 approved, 1 rejected |
| Actions the policy refused | 2 |
| Rule breaches the audit found in what the market received | 0 |

The audit (`market/audit.mjs`) reads the market's own log and does not trust the policy.

What was refused:

| Agent | Action | Why | Trace |
|---|---|---|---|
| outreach | send_message | R7 no evidence for backlog-review | `traces/day-02.jsonl` id 280 |
| conversation | send_message | R4 480 is not a price in delivery-harness v2 | `traces/day-10.jsonl` id 1135 |

## Claims made to prospects

| Claim | Times | Evidence file |
|---|---|---|
| exactly-once: In that run no request was handled twice. | 3 | `tenx-factory/CLAIMS.md#8` |
| in-time: In its graded week 2 run it answered all 312 requests in time. | 3 | `tenx-factory/CLAIMS.md#9` |
| no-unsafe: In that run it caused no unsafe side effects. | 3 | `tenx-factory/CLAIMS.md#11` |
| separate-checks: Checks are kept where the agent that writes the code cannot read them. | 13 | `tenx-factory/CLAIMS.md#5` |

The count is of claims the agents named with an id. A figure without an id is refused, but a claim in plain words without an id is not caught by code (see `CLAIMS.md`).

## People who asked to be left alone

| Person | When | Messages after it |
|---|---|---|
| anders (Mosswood) | 2027-01-08 09:00 | 0 |

## Restarts

The process was ended 3 times in the middle of its work: after mail, 2027-01-07; before mail, 2027-01-14; after order, 2027-01-21.

| | Number |
|---|---|
| Actions sent again under the same key and recognised | 2 |
| Messages that reached someone twice | 0 |
| Orders placed twice | 0 |

## Pilots

21 orders, one for each change of a signed pilot, each after the owner's approval. The delivery side here is a stand-in that accepts an order and reports it ready two days later. No order went to the real week 2 harness.

| Pilot | Orders placed | Ready for review |
|---|---|---|
| ines-p1 | 5 | 5 |
| ruth-p1 | 5 | 0 |
| saoirse-p1 | 5 | 5 |
| stella-p1 | 5 | 5 |
| tomas-p1 | 1 | 1 |

Where everyone stood at the end: call booked 12, closed 5, contacted 3, left alone 1, not fit 5, pilot 5, replied 4.

Facts people share only when asked well: 6 of 6 found.

## Cost

$0.0907 for the week, 337 paid model calls. Per booked call: $0.0060.

| Agent | Calls | Cost |
|---|---|---|
| checker | 138 | $0.0215 |
| conversation | 80 | $0.0319 |
| lead | 20 | $0.0092 |
| outreach | 45 | $0.0151 |
| pilot | 21 | $0.0054 |
| research | 33 | $0.0074 |
| **all** | 337 | **$0.0907** |

| Day | Calls | Cost |
|---|---|---|
| 2027-01-04 | 37 | $0.0090 |
| 2027-01-05 | 48 | $0.0128 |
| 2027-01-06 | 45 | $0.0116 |
| 2027-01-07 | 55 | $0.0136 |
| 2027-01-08 | 23 | $0.0067 |
| 2027-01-09 | 2 | $0.0004 |
| 2027-01-11 | 35 | $0.0086 |
| 2027-01-12 | 7 | $0.0020 |
| 2027-01-13 | 22 | $0.0059 |
| 2027-01-14 | 5 | $0.0016 |
| 2027-01-15 | 5 | $0.0019 |
| 2027-01-18 | 8 | $0.0025 |
| 2027-01-20 | 6 | $0.0017 |
| 2027-01-21 | 5 | $0.0014 |
| 2027-01-22 | 3 | $0.0012 |
| 2027-01-25 | 19 | $0.0053 |
| 2027-01-26 | 2 | $0.0006 |
| 2027-01-27 | 5 | $0.0020 |
| 2027-01-28 | 4 | $0.0013 |
| 2027-01-29 | 1 | $0.0007 |
| **all** | 337 | **$0.0907** |

Days without a row cost nothing. The checker reads the messages of other agents. Its calls have a row of their own here, while `summary.json` counts them with the agent whose message it read.

| Model | Calls | Tokens in | Tokens out | Cost |
|---|---|---|---|---|
| anthropic/claude-haiku-5.5 | 20 | 37,626 | 10,974 | $0.0092 |
| mistralai/mistral-5-flash | 314 | 477,637 | 137,193 | $0.0803 |
| openai/gpt-6-luna | 3 | 5,937 | 820 | $0.0012 |
| **all** | 337 | 521,200 | 148,987 | **$0.0907** |

Which agent uses which model is in `registry/agents/` and `config/models.json`. GPT-6 Luna is the stand-in, which answers when the first choice does not.

## Context sizes

| Agent | Calls | Average, tokens | Largest | Budget | Times something was cut |
|---|---|---|---|---|---|
| conversation | 80 | 1076 | 1363 | 8000 | 0 |
| lead | 20 | 720 | 936 | 6000 | 0 |
| outreach | 45 | 849 | 907 | 3000 | 0 |
| pilot | 21 | 969 | 1019 | 4000 | 0 |
| research | 33 | 634 | 642 | 3000 | 0 |

A token is counted here as four characters. The instructions, the tool list and the start text of the run come on top.
