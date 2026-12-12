import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli";
import type { Io } from "../src/core";
import { startFake, TOKENS } from "./fake-api";

const fake = startFake();
afterAll(() => fake.stop());
beforeEach(() => {
  fake.state.requests.length = 0;
  fake.state.mcp = {};
  fake.state.mcpUnknown = [];
  fake.state.mcpAgentTokens = [];
  fake.state.mcpCalls = [];
  delete fake.state.next;
});

const tx = (o: unknown) => ({ content: [{ type: "text", text: typeof o === "string" ? o : JSON.stringify(o) }] });
const H = "a".repeat(64);

async function cli(args: string[], o: { stdin?: string; tty?: boolean; sleep?: Io["sleep"]; now?: () => number; signal?: AbortSignal; token?: string } = {}) {
  const home = await mkdtemp(join(tmpdir(), "oly-"));
  let out = "", err = "";
  const code = await run(args, {
    env: { OLYMPUS_HOST: fake.url, OLYMPUS_API_KEY: o.token ?? TOKENS.owner, OLYMPUS_ORG: "acme" }, home, stdin: async () => o.stdin ?? "",
    out: (s) => { out += s; }, err: (s) => { err += s; }, now: o.now ?? Date.now, tty: o.tty ?? false,
    ...(o.sleep ? { sleep: o.sleep } : {}), ...(o.signal ? { signal: o.signal } : {}),
  });
  return { code, out, err };
}
const calls = () => fake.state.mcpCalls.filter((c) => c.method === "tools/call").map((c) => [c.name, c.arguments]);

test("each subcommand maps to its tool call", async () => {
  fake.state.mcp.script_read = tx({ path: "p", content: "x", sha256: H, bytes: 1, offset: 0, next_offset: null, redacted: false });
  fake.state.mcp.script_run = tx({ run_id: "r1", state: "done", exit_code: 0, output: "", next_offset: 0, past_wait_limit: false });
  const table: [string[], string, unknown][] = [
    [["list"], "scripts_list", {}],
    [["read", "p"], "script_read", { path: "p" }],
    [["read", "p", "--offset", "5"], "script_read", { path: "p", offset: 5 }],
    [["logs", "morning"], "cron_logs", { id: "morning" }],
    [["logs", "morning", "--profile", "h", "--limit", "3"], "cron_logs", { id: "morning", profile: "h", limit: 3 }],
    [["run", "p"], "script_run", { path: "p" }],
    [["run", "p", "a", "b", "--profile", "h"], "script_run", { path: "p", args: ["a", "b"], profile: "h" }],
    [["run", "p", "--", "--flag"], "script_run", { path: "p", args: ["--flag"] }],
    [["edit", "p", "--sha256", H, "--why", "w", "--old", "a", "--new", "b"], "script_edit", { path: "p", why: "w", expected_sha256: H, old_text: "a", new_text: "b" }],
    [["edit", "p", "--sha256", H, "--why", "w", "--old", "a", "--new", ""], "script_edit", { path: "p", why: "w", expected_sha256: H, old_text: "a", new_text: "" }],
    [["undo", "p", "--sha256", H], "script_undo", { path: "p", expected_sha256: H }],
    [["undo", "p", "--sha256", H, "--backup", "b1", "--why", "w"], "script_undo", { path: "p", expected_sha256: H, backup_id: "b1", why: "w" }],
  ];
  for (const [args, name, a] of table) {
    fake.state.mcpCalls.length = 0;
    const r = await cli(["scripts", ...args]);
    expect([args, r.code, r.err.startsWith("error")]).toEqual([args, 0, false]);
    expect(calls()).toEqual([[name, a]]);
  }
});

test("edit --file reads a file", async () => {
  const f = join(await mkdtemp(join(tmpdir(), "oly-")), "n.py");
  await writeFile(f, "print(1)\r\n");
  expect((await cli(["scripts", "edit", "p", "--sha256", H, "--why", "w", "--file", f])).code).toBe(0);
  expect(calls()).toEqual([["script_edit", { path: "p", why: "w", expected_sha256: H, content: "print(1)\r\n" }]]);
});

test("usage errors exit 1 before any request", async () => {
  const f = "x.py";
  const bad: string[][] = [
    [], ["nope"], ["list", "x"], ["read"], ["read", "p", "--offset", "-1"], ["read", "p", "--offset", "x"], ["read", "p", "--bogus", "1"],
    ["logs"], ["logs", "c", "--limit", "9"], ["logs", "c", "--limit", "0"], ["logs", "c", "--bogus", "1"],
    ["run"], ["run", "p", ...Array(11).fill("a")], ["run", "p", "--timeout", "0"], ["run", "p", "--bogus"], 
    ["edit"], ["edit", "p", "--why", "w", "--old", "a", "--new", "b"], ["edit", "p", "--sha256", "XYZ", "--why", "w", "--old", "a", "--new", "b"],
    ["edit", "p", "--sha256", H.toUpperCase(), "--why", "w", "--old", "a", "--new", "b"],
    ["edit", "p", "--sha256", H, "--old", "a", "--new", "b"],
    ["edit", "p", "--sha256", H, "--why", "w", "--file", f, "--old", "a", "--new", "b"],
    ["edit", "p", "--sha256", H, "--why", "w"],
    ["edit", "p", "--sha256", H, "--why", "w", "--old", "a"],
    ["edit", "p", "--sha256", H, "--why", "w", "--new", "a"],
    ["edit", "p", "--sha256", H, "--why", "w", "--file", "/nonexistent/zz"],
    ["undo", "p"], ["undo", "p", "--sha256", "abc"], ["undo", "p", "--sha256", H, "--file", "x"],
  ];
  for (const args of bad) {
    const r = await cli(["scripts", ...args]);
    expect([args.join(" "), r.code, r.out]).toEqual([args.join(" "), 1, ""]);
  }
  expect(fake.state.mcpCalls).toEqual([]);
});

const page = (content: string, offset: number, next: number | null, sha = H, extra: object = {}) =>
  tx({ path: "p", content, sha256: sha, bytes: 99, offset, next_offset: next, redacted: false, ...extra });

test("read follows pages byte-exact and round-trips through edit --file -", async () => {
  const original = "a\tb\r\nline 2 é日本 \u{1F600}\n\n  trailing  ";
  const cut = original.indexOf("é") + 1; // never inside a code point
  fake.state.mcp.script_read = [page(original.slice(0, cut), 0, cut), page(original.slice(cut), cut, null)];
  const r = await cli(["scripts", "read", "p"]);
  expect(r.code).toBe(0);
  expect(r.out).toBe(original);
  expect(r.err).toBe(`sha256 ${H}\n`);
  expect(calls()).toEqual([["script_read", { path: "p" }], ["script_read", { path: "p", offset: cut }]]);
  fake.state.mcpCalls.length = 0;
  const e = await cli(["scripts", "edit", "p", "--file", "-", "--sha256", H, "--why", "x"], { stdin: r.out });
  expect(e.code).toBe(0);
  expect((calls()[0]![1] as any).content).toBe(original);
});

test("read: tty cleans, single page reports more, redacted noted, json shapes", async () => {
  fake.state.mcp.script_read = [page("a\u001b[31m\tb\n", 0, 7, H, { redacted: true })];
  const t = await cli(["scripts", "read", "p", "--offset", "0"], { tty: true });
  expect(t.out).toBe("a[31m b\n");
  expect(t.err).toBe(`sha256 ${H}\nredacted\nmore: --offset 7\n`);
  fake.state.mcp.script_read = [page("A", 0, 1), page("B", 1, null)];
  expect(JSON.parse((await cli(["scripts", "read", "p", "--json"])).out)).toEqual({ data: { path: "p", content: "AB", sha256: H, bytes: 99, redacted: false } });
  fake.state.mcp.script_read = [page("A", 0, 1)];
  expect(JSON.parse((await cli(["scripts", "read", "p", "--offset", "0", "--json"])).out).data).toMatchObject({ content: "A", next_offset: 1, offset: 0 });
});

test("read: sha change between pages exits 5", async () => {
  fake.state.mcp.script_read = [page("A", 0, 1), page("B", 1, null, "b".repeat(64))];
  const r = await cli(["scripts", "read", "p"]);
  expect(r.code).toBe(5);
  expect(r.err).toContain("changed while");
  expect(r.out).toBe("");
});

test("list and logs render payloads; --json wraps", async () => {
  const rows = [{ path: "a.py", bytes: 3 }, { path: "b.py", bytes: 4 }];
  fake.state.mcp.scripts_list = tx(rows);
  const t = await cli(["scripts", "list"]);
  expect(t.out).toContain("a.py");
  expect(t.out).toContain("PATH".toLowerCase());
  expect(JSON.parse((await cli(["scripts", "list", "--json"])).out)).toEqual({ data: rows });
  fake.state.mcp.cron_logs = tx("log text");
  expect((await cli(["scripts", "logs", "c"])).out).toBe("log text\n");
  expect(JSON.parse((await cli(["scripts", "logs", "c", "--json"])).out)).toEqual({ data: "log text" });
});

const st = (o: object) => tx({ run_id: "r_1", state: "running", exit_code: null, output: "", next_offset: 0, past_wait_limit: false, ...o });

test("run without --wait prints output, status lines and the continue hint", async () => {
  fake.state.mcp.script_run = st({ output: "hi\n", next_offset: 3 });
  const r = await cli(["scripts", "run", "p"]);
  expect(r.code).toBe(0);
  expect(r.out).toBe("hi\n");
  expect(r.err).toContain("state running");
  expect(r.err).toContain(`olympus tool script_run_status '{"run_id":"r_1","offset":3}'`);
  fake.state.mcp.script_run = st({ state: "done", exit_code: 2 });
  const d = await cli(["scripts", "run", "p"]);
  expect(d.code).toBe(0);
  expect(d.err).toContain("exit_code 2");
  expect(d.err).not.toContain("olympus tool");
});

test("--wait: retry_after_s sleeps, otherwise re-polls at once, offsets and output chain", async () => {
  fake.state.mcp.script_run = st({ output: "a", next_offset: 1, retry_after_s: 4 });
  fake.state.mcp.script_run_status = [
    st({ output: "b", next_offset: 2 }),
    st({ output: "c", next_offset: 3, retry_after_s: 2 }),
    st({ state: "done", exit_code: 3, output: "d", next_offset: 4 }),
  ];
  const slept: number[] = [];
  const r = await cli(["scripts", "run", "p", "--wait"], { sleep: async (ms) => { slept.push(ms); } });
  expect(r.code).toBe(0);
  expect(r.out).toBe("abcd");
  expect(slept).toEqual([4000, 2000]);
  expect(calls().slice(1)).toEqual([
    ["script_run_status", { run_id: "r_1", offset: 1 }], ["script_run_status", { run_id: "r_1", offset: 2 }], ["script_run_status", { run_id: "r_1", offset: 3 }],
  ]);
  expect(r.err).toContain("exit_code 3");
});

test("--wait --json prints one final object with all output", async () => {
  fake.state.mcp.script_run = st({ output: "a", next_offset: 1 });
  fake.state.mcp.script_run_status = [st({ state: "done", exit_code: 3, output: "b", next_offset: 2 })];
  const r = await cli(["scripts", "run", "p", "--wait", "--json"]);
  expect(r.code).toBe(0);
  expect(r.out.trim().split("\n")).toHaveLength(1);
  expect(JSON.parse(r.out)).toEqual({ data: { run_id: "r_1", state: "done", exit_code: 3, output: "ab", next_offset: 2, past_wait_limit: false } });
});

test("--wait: past_wait_limit and deadline exit 5 with the exact hint", async () => {
  fake.state.mcp.script_run = st({ output: "a", next_offset: 1 });
  fake.state.mcp.script_run_status = [st({ next_offset: 9, past_wait_limit: true })];
  const a = await cli(["scripts", "run", "p", "--wait"]);
  expect(a.code).toBe(5);
  expect(a.err).toContain(`olympus tool script_run_status '{"run_id":"r_1","offset":9}'`);
  let t = 0;
  fake.state.mcp.script_run_status = (_a: unknown, _n: number) => st({ next_offset: 5 });
  const b = await cli(["scripts", "run", "p", "--wait", "--timeout", "2"], { now: () => (t += 1000) });
  expect(b.code).toBe(5);
  expect(b.err).toContain(`"run_id":"r_1","offset":5`);
  expect(JSON.parse((await cli(["scripts", "run", "p", "--wait", "--timeout", "1", "--json"], { now: () => (t += 1000) })).err).error.code).toBe("wait_limit");
});

test("--wait: abort exits 130 naming the run", async () => {
  const ctl = new AbortController();
  fake.state.mcp.script_run = st({ retry_after_s: 5 });
  const r = await cli(["scripts", "run", "p", "--wait"], { signal: ctl.signal, sleep: async () => { ctl.abort(); } });
  expect(r.code).toBe(130);
  expect(r.err).toContain("r_1");
});

test("errors: isError 6, machine text 5 with outcome unknown on writes", async () => {
  fake.state.mcp.script_edit = { isError: true, text: "Stale sha." };
  const e = await cli(["scripts", "edit", "p", "--sha256", H, "--why", "w", "--old", "a", "--new", "b"]);
  expect(e.code).toBe(6);
  expect(e.err).not.toContain("outcome unknown");
  const MACHINE = "Your organization's machine is unreachable. Try again in a minute.";
  fake.state.mcp.script_edit = { isError: true, text: MACHINE };
  fake.state.mcp.script_undo = { isError: true, text: MACHINE };
  fake.state.mcp.script_run = { isError: true, text: MACHINE };
  fake.state.mcp.script_read = { isError: true, text: MACHINE };
  for (const a of [["edit", "p", "--sha256", H, "--why", "w", "--old", "a", "--new", "b"], ["undo", "p", "--sha256", H], ["run", "p"]]) {
    const r = await cli(["scripts", ...a]);
    expect([a[0], r.code]).toEqual([a[0], 5]);
    expect(r.err).toContain("outcome unknown; check before retrying");
  }
  const rd = await cli(["scripts", "read", "p"]);
  expect(rd.code).toBe(5);
  expect(rd.err).not.toContain("outcome unknown");
});

test("a teammate is refused with 4; the token never reaches stdout or stderr", async () => {
  const r = await cli(["scripts", "list"], { token: TOKENS.teammate });
  expect(r.code).toBe(4);
  const all = [r, await cli(["scripts", "list"]), await cli(["scripts", "run", "p", "--wait", "--json"]), await cli(["scripts", "edit", "p"])];
  for (const x of all) for (const tok of Object.values(TOKENS)) expect(x.out + x.err).not.toContain(tok);
});
