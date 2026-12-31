# Kinds of faults that came back

Reviews on 31 December 2026 found more than 100 faults. Many were the same few kinds in new places. Read this list before you change how answers are counted, and run the random tests in [fault-kinds.test.js](../test/fault-kinds.test.js).

| Kind | What happened | Rule | Random test |
|---|---|---|---|
| **Names** | `Large` was blocked and `large` was approved | Compare names only with `fold` or `names` in `src/engine.js` | Another spelling never changes a decision |
| **Several files** | A second file added good answers and hid bad ones | The stricter result of one answer wins, whichever file comes last | Splitting, repeating and sorting the checks never changes a decision |
| **Order** | A backdated line changed which answers counted | Sort by date and then by a fixed id. Never rely on the order of lines | The order of the lines never changes a decision |
| **Later starts** | A filter hid that other candidates were tried before | Work out the number of tries first, then filter | Choosing one candidate hides nothing, and an earlier try never makes a yes easier |
| **State in two places** | New costs, a new table or saved work lost a serious mistake | Keep one record, and work everything else out from it | A random walk on the page First decision with saving and opening keeps every mistake |
| **A new kind of entry** | The gateway wrote a new kind of log line. Its own reader called the log damaged, so it could not start again. The tests had only used the entries in memory | The same check runs before a line is written and when it is read (`check` in `gateway/log.js`). A test of a restart goes through a real file | After any order of events, a restart from the file gives the same state |
| **A text that decides for itself** | The weekly check said "done" while the decision said "keep the larger model" | Only `decide` and `afterSwitch` in `src/engine.js` say if a yes holds. A page adds what to read and by when | The weekly check never says "done" when the decision is no yes |

Two more kinds have their tests elsewhere:

- **A rule that is right for one look only.** People look again and again. See `evaluation/labels.js`, `evaluation/repeats.js` and [the benchmark](benchmark.md).
- **A gateway that forgets.** A restart, a full disk or a second writer lost bad news. See `test/gateway-rules.test.js` and `test/sixth-review.test.js`.

## When a test fails

The message starts with a seed. `SEED=12 node --test test/fault-kinds.test.js` runs only that case. `RUNS=600` runs more cases. Before you trust a new test, put the old fault back and see it fail.
