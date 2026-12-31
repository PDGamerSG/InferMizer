# Reviews that are not on the page yet

These reviews of 31 December 2026 looked at work that is not in the released version. The page [tested.html](../tested.html) leaves them out. The counts come from the developer who repaired the faults.

| What it looked at | Faults | The worst one | Branch |
|---|---|---|---|
| A statement that stops a switch at the gateway, three reviews (5, 6 and 4) | 15 | After a no, the gateway could not start again | `feature/statement` |
| The live site, with two simulated visitors, one of them on a phone | Not counted | An answer with $4460 instead of $446 was accepted, and nothing on the page pointed at it | `fix/live-tester` |

## When a branch is released

- **Statement:** add the row to the group “From a decision to the gateway” on the page. Add 15 to the sum of that group and to the sum of all rows.
- **Live site:** add the row to the group “Simulated users”. Remove the repaired findings from “What is still open” on the page and from “Found and still open” in the [README](../README.md#what-it-cannot-do). A test fails until this is done.
- Then remove the row here.
