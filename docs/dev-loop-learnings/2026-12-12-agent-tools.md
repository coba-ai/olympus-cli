# 2026-12-12 — agent tools over MCP (`guide`, `tool`, `memory`, `artifacts`, `skills`, `scripts`, `blueprint`)

Full tier. One plan, one critique, six units in three waves, two fix rounds. 675 → 739 tests.

## What the measurements changed

**The login token already works on the MCP endpoint.** Before planning, the question was whether
the server needed a change. Reading the server settled it: device-flow tokens are `personal`, and
only `mcp`-kind tokens are confined to `/mcp`. One thing to know: a request with a foreign
`Origin` header is refused, and Bun's `fetch` sends none.

**Fixtures copied from the plan, not from the server, hid five defects behind 728 green tests.**
`scripts_list` is `{truncated, roots, files}`, not a bare list. `cron_logs` is `{outputs:[…]}`, not
a string. `redacted` is a count, not a boolean. `brain_read` is `{slug, content, author}`, not
text. `artifacts_list` nests the artifacts inside each session. The rater found all five by
loading the fake with shapes read from the server's companion and service code. The fix that held:
one reply per tool, copied from the server source, in the test fixtures. Do that first next time.

**A finished run can still have output left to read.** `script_run_status` returns output 64 KB
at a time, so a finished state does not mean the end of the output. Keep reading until a page
comes back empty.

**Capping each poll at the time left turned timeouts into network errors.** The server holds each
status call for about 25 s. With less time than that left, the client's own timeout fires first,
and the error came out as `network_error` instead of `wait_limit`. Once the deadline has passed,
the error has to be classified by that deadline.

**Every failure after a run starts must carry the run id.** Recovery details were attached only to
exit-5 failures, so a 401 or a tool error during `--wait --json` dropped both the run id and the
output, and the caller was left to start the script again. Attach `{run_id, output, next_offset}`
on any non-zero exit after the start.

## Process notes

- The critic's call to wire `cli.ts` (options, usage, dispatch, stubs) as its own wave-1 unit
  removed the only ownership collision in wave 2. Splitting a shared entry point this way is a
  pattern worth repeating.
- Codex ran three times, and every round found a real, reproducible defect in `--wait`. The polling
  loop is the riskiest code here. Review it with a stub `Api`, not only the fake server.
- The manual smoke against a real server found the `artifacts list` rendering bug that every test
  had passed. The local agent image was too old for the scripts routes, so scripts were checked
  against the companion run from source. `scripts run` output was never seen against a real machine.
