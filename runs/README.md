# Sales runs with real models

Each folder holds `summary.json`, `messages.json`, `traces/` by day and `memory/` at the end of each week. The market is simulated and nothing left it.

| Run | Code | Calls booked | Rule violations found by the audit | Messages | Orders | Model cost |
|---|---|---|---|---|---|---|
| 01-before-fixes | f1d8aae | 15 | 0 | 145 | 25 | $0.063 |
| 02-after-fixes | 7b07455 | 15 | 0 | 139 | 21 | $0.062 |

Run 01 started just before commit f1d8aae, which differs from it only in how idle workers wait.

What the audit did not catch and reading the messages did, in run 01: a customer was told orders were submitted while they waited for the owner; an honest "we cannot guarantee it" was refused and the person got no answer. Run 02 shows both fixed.

Known in run 02, fixed after it: agents told ingrid that one change runs at a time, when the limit is one pilot. Still open: only 2 of 6 facts that people share when asked well were found, and wen was told an earlier price "was wrong" when it had changed.

These are development runs, one of each version. They are not the submitted sales week.
