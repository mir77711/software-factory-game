# Red-Green Line

A bug report goes in; a pull request comes out only when a script has proved the
new test fails on `main` and passes after the fix.

    bug report -> reproduce -> gate-red -> fix -> gate-green -> publish PR
                     ^------------|         ^---------|   (at most 2 retries each)

`gate.mjs` uses no AI. **Red** requires exactly one new test file that fails by
assertion, twice, on `origin/main` while the existing suite passes. **Green**
proves red again, requires three passing runs and a full passing suite, and
rejects any change to tests, packages or the gate after red was confirmed.
Gates run the copy on `origin/main`, not the one on the agent's branch.

Limits: all stages share one sandbox, so the gate is protected by git checks, not
by isolation. A test can be valid and still miss part of the report, so a person
reviews and merges the PR.

Setup: Machine `gen-hackaton-machine-1`, then `agents/*.agent.toml`, then `red-green.line.toml`.
Run it with the text of `bug-report.md` as `bug_report`.
