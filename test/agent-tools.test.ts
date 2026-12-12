import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli";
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

async function cli(args: string[], o: { env?: Record<string, string>; tty?: boolean; stdin?: string; creds?: string; home?: string } = {}) {
  const home = o.home ?? (await mkdtemp(join(tmpdir(), "oly-")));
  if (o.creds !== undefined) {
    await mkdir(join(home, ".config/olympus"), { recursive: true });
    await writeFile(join(home, ".config/olympus/credentials.json"), o.creds);
  }
  let out = "", err = "";
  const code = await run(args, {
    env: { OLYMPUS_HOST: fake.url, OLYMPUS_API_KEY: TOKENS.owner, ...o.env }, home, stdin: async () => o.stdin ?? "",
    out: (s) => { out += s; }, err: (s) => { err += s; }, tty: o.tty ?? false,
  });
  return { code, out, err };
}
const text = (t: string) => ({ content: [{ type: "text", text: t }] });
const calls = () => fake.state.mcpCalls.filter((c) => c.method === "tools/call");
const O = ["--org", "acme"];

test("every command maps to its tool and arguments", async () => {
  const table: [string[], string, unknown][] = [
    [["memory", "search", "pricing"], "brain_search", { query: "pricing" }],
    [["memory", "search", "pricing", "--scope", "org", "--limit", "5"], "brain_search", { query: "pricing", scope: "org", limit: 5 }],
    [["memory", "get", "clients/acme"], "brain_read", { slug: "clients/acme" }],
    [["memory", "save", "clients/acme", "Renews"], "brain_save", { slug: "clients/acme", content: "Renews" }],
    [["memory", "save", "clients/acme", "Renews", "--private"], "brain_save", { slug: "clients/acme", content: "Renews", private: true }],
    [["artifacts", "list"], "artifacts_list", {}],
    [["artifacts", "list", "--session", "s_1"], "artifacts_list", { session_id: "s_1" }],
    [["artifacts", "get", "s_1", "af_1"], "artifact_read", { session_id: "s_1", artifact_id: "af_1" }],
    [["artifacts", "get", "s_1", "af_1", "--offset", "0", "--length", "20000"], "artifact_read", { session_id: "s_1", artifact_id: "af_1", offset: 0, length: 20000 }],
    [["skills", "list"], "skills_list", {}],
    [["skills", "list", "--agent", "zeus"], "skills_list", { agent: "zeus" }],
    [["skills", "read", "my-skill/SKILL.md"], "skill_read", { path: "my-skill/SKILL.md" }],
    [["skills", "read", "my-skill/SKILL.md", "--agent", "zeus"], "skill_read", { path: "my-skill/SKILL.md", agent: "zeus" }],
    [["blueprint", "show"], "blueprint_read", {}],
    [["tool", "crm_deals", '{"status":"open"}'], "crm_deals", { status: "open" }],
    [["tool", "crons_list"], "crons_list", {}],
  ];
  for (const [args, name, expected] of table) {
    fake.state.mcpCalls.length = 0;
    const r = await cli([...args, ...O]);
    expect([args.join(" "), r.code]).toEqual([args.join(" "), 0]);
    expect(calls().map((c) => [c.name, c.arguments])).toEqual([[name, expected]]);
    expect(fake.state.mcpCalls[0]!.origin).toBeNull();
    expect(r.out + r.err).not.toContain(TOKENS.owner);
  }
});

test("artifacts upload: file, default name, --name, stdin", async () => {
  const dir = await mkdtemp(join(tmpdir(), "oly-up-"));
  await writeFile(join(dir, "notes.md"), "héllo\n");
  expect((await cli(["artifacts", "upload", "s_1", join(dir, "notes.md"), ...O])).code).toBe(0);
  expect((await cli(["artifacts", "upload", "s_1", join(dir, "notes.md"), "--name", "x.md", ...O])).code).toBe(0);
  expect((await cli(["artifacts", "upload", "s_1", "-", "--name", "in.txt", ...O], { stdin: "from stdin" })).code).toBe(0);
  expect(calls().map((c) => c.arguments)).toEqual([
    { session_id: "s_1", name: "notes.md", text: "héllo\n" },
    { session_id: "s_1", name: "x.md", text: "héllo\n" },
    { session_id: "s_1", name: "in.txt", text: "from stdin" },
  ]);
});

test("usage errors exit 1 with no MCP request", async () => {
  const dir = await mkdtemp(join(tmpdir(), "oly-up-"));
  await writeFile(join(dir, "bad.bin"), new Uint8Array([0xff, 0xfe, 0x41]));
  await writeFile(join(dir, "big.txt"), "a".repeat(256 * 1024 + 1));
  const bad: string[][] = [
    ["memory", "search"], ["memory", "search", "q", "--limit", "0"], ["memory", "search", "q", "--limit", "21"], ["memory", "search", "q", "--limit", "x"],
    ["memory", "search", "q", "--scope", "all"], ["memory", "search", "q", "--length", "3"], ["memory", "get"], ["memory", "save", "slug"],
    ["memory", "nope"], ["memory"],
    ["artifacts", "get", "s_1"], ["artifacts", "get", "s_1", "a", "--length", "61441"], ["artifacts", "get", "s_1", "a", "--length", "0"],
    ["artifacts", "get", "s_1", "a", "--offset", "-1"], ["artifacts", "list", "extra"], ["artifacts", "upload", "s_1", "-"],
    ["artifacts", "upload", "s_1", join(dir, "bad.bin")], ["artifacts", "upload", "s_1", join(dir, "big.txt")], ["artifacts", "upload", "s_1", join(dir, "missing")],
    ["skills", "read"], ["skills", "list", "--session", "s"], ["skills", "nope"], ["blueprint"], ["blueprint", "edit"], ["blueprint", "show", "x"],
    ["tool"], ["tool", "x", "[1]"], ["tool", "x", "nope"], ["tool", "x", "{}", "extra"], ["tool", "x", "--limit", "1"],
    ["guide", "x"], ["guide", "--scope", "org"], ["tools", "x"],
  ];
  for (const args of bad) {
    const r = await cli([...args, ...O]);
    expect([args.join(" "), r.code, r.out]).toEqual([args.join(" "), 1, ""]);
  }
  expect(fake.state.mcpCalls).toEqual([]);
  expect((await cli(["artifacts", "upload", "s_1", join(dir, "bad.bin"), ...O])).err).toContain("artifact_upload_url");
  expect((await cli(["artifacts", "upload", "s_1", "-", "--name", "n", ...O], { stdin: "a".repeat(256 * 1024 + 1) })).code).toBe(1);
  expect(fake.state.mcpCalls).toEqual([]);
});

test("guide prints the instructions verbatim", async () => {
  const r = await cli(["guide", ...O]);
  expect(r.code).toBe(0);
  expect(r.out).toBe("You are connected as Abe Owner in Acme (operator).\n\nSave durable facts with brain_save.\n\nAsk before you edit a script.\n");
  expect((fake.state.requests.find((q: any) => q.body?.method === "initialize")?.body as any)?.params).toMatchObject({ protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "olympus-cli" } });
  const j = JSON.parse((await cli(["guide", "--json", ...O])).out);
  expect(j.data.instructions).toContain("\n\nSave durable facts");
});

test("tools: table and --json with schemas", async () => {
  const r = await cli(["tools", ...O]);
  expect(r.out).toContain("brain_search");
  expect(r.out).toContain("Search the org brain.");
  const j = JSON.parse((await cli(["tools", "--json", ...O])).out);
  expect(j.data.tools[0].inputSchema.required).toEqual(["query"]);
});

test("tool: text, raw non-JSON text, --json raw result", async () => {
  fake.state.mcp.t1 = text('[{"id":"d_1","name":"Acme"}]');
  fake.state.mcp.t2 = text("line1\n\tline2\r\n");
  fake.state.mcp.t3 = { content: [{ type: "text", text: "hi" }, { type: "text", text: "there" }] };
  expect((await cli(["tool", "t1", ...O])).out).toContain("Acme");
  expect((await cli(["tool", "t2", ...O])).out).toBe("line1\n\tline2\r\n");
  const j = await cli(["tool", "t3", "--json", ...O]);
  expect(j.out).toBe(JSON.stringify(fake.state.mcp.t3) + "\n");
  expect(JSON.parse((await cli(["tool", "t2", "--json", ...O])).out)).toEqual(text("line1\n\tline2\r\n"));
});

test("tool and memory save read stdin with -", async () => {
  expect((await cli(["tool", "crm_deal_note", "-", ...O], { stdin: '{"id":"d_1","body":"x"}' })).code).toBe(0);
  expect((await cli(["memory", "save", "a/b", "-", ...O], { stdin: "multi\nline\n" })).code).toBe(0);
  expect(calls().map((c) => c.arguments)).toEqual([{ id: "d_1", body: "x" }, { slug: "a/b", content: "multi\nline\n" }]);
});

// Real shapes: external_agents/brain.rb (search {results}, read {slug, content, author}, save {slug, created}).
test("memory: --json passes the server's shapes through; text is a table, raw content, or the saved page", async () => {
  const hit = { slug: "clients/acme", title: "Acme", score: 0.9, snippet: "Renews in March", author: { name: "Abe" } };
  const page = { slug: "a", content: "# Page\n\ttab\r\n", author: { name: "Abe" } };
  fake.state.mcp.brain_search = text(JSON.stringify({ results: [hit] }));
  fake.state.mcp.brain_read = text(JSON.stringify(page));
  fake.state.mcp.brain_save = text(JSON.stringify({ slug: "a", created: true }));
  expect(JSON.parse((await cli(["memory", "search", "q", "--json", ...O])).out)).toEqual({ data: { results: [hit] } });
  const s = await cli(["memory", "search", "q", ...O]);
  expect(s.out.split("\n")[0]).toMatch(/^slug\s+title\s+score\s+snippet/);
  expect(s.out).toContain("clients/acme");
  expect((await cli(["memory", "get", "a", ...O])).out).toBe("# Page\n\ttab\r\n");
  expect(JSON.parse((await cli(["memory", "get", "a", "--json", ...O])).out)).toEqual({ data: page });
  expect(JSON.parse((await cli(["memory", "save", "a", "t", "--json", ...O])).out)).toEqual({ data: { slug: "a", created: true } });
  expect((await cli(["memory", "save", "a", "t", ...O])).out).toMatch(/slug\s+a\s*\ncreated\s+true/);
  const tty = await cli(["memory", "get", "a", ...O], { tty: true });
  expect(tty.out).toBe("# Page\n tab\n");
  // a bare string page is printed as it is, too
  fake.state.mcp.brain_read = text("plain\ttext\n");
  expect((await cli(["memory", "get", "a", ...O])).out).toBe("plain\ttext\n");
});

test("artifacts list: one row per artifact, a dash row for an empty session, --json passes through", async () => {
  const data = [
    { session_id: "1", title: "Plan", artifacts: [{ id: "af_1", name: "a.md", kind: "file", size: 23, updated_at: "2026-12-01T00:00:00Z" }, { id: "af_2", name: "b.png", kind: "image", size: null, updated_at: "2026-12-01T00:00:00Z" }] },
    { session_id: "2", title: "Empty", artifacts: [] },
  ];
  fake.state.mcp.artifacts_list = text(JSON.stringify(data));
  const r = await cli(["artifacts", "list", ...O]);
  expect(r.out.split("\n")).toEqual([
    expect.stringMatching(/^session_id\s+title\s+id\s+name\s+kind\s+size$/),
    expect.stringMatching(/^1\s+Plan\s+af_1\s+a\.md\s+file\s+23$/),
    expect.stringMatching(/^1\s+Plan\s+af_2\s+b\.png\s+image\s+-$/),
    expect.stringMatching(/^2\s+Empty\s+-\s+-\s+-\s+-$/),
    "",
  ]);
  expect(JSON.parse((await cli(["artifacts", "list", "--json", ...O])).out)).toEqual({ data });
  fake.state.mcp.artifacts_list = text("[]");
  expect((await cli(["artifacts", "list", ...O])).out).toBe("");
});

test("server strings lose terminal escapes on a terminal in every text path", async () => {
  const osc = "a\u001b]0;pwn\u0007b";
  fake.state.mcp.brain_read = text(JSON.stringify({ slug: "a", content: osc }));
  fake.state.mcp.brain_search = text(JSON.stringify({ results: [{ slug: osc, title: osc }] }));
  fake.state.mcp.brain_save = text(osc);
  fake.state.mcp.artifacts_list = text(JSON.stringify([{ session_id: "1", title: osc, artifacts: [{ id: osc, name: osc, kind: "file", size: 1 }] }]));
  fake.state.mcp.t = text(osc);
  fake.state.mcp.skill_read = text(JSON.stringify({ entries: [{ name: osc }] }));
  for (const args of [["memory", "get", "a"], ["memory", "search", "q"], ["memory", "save", "a", "x"], ["artifacts", "list"], ["tool", "t"], ["skills", "read", "x"]]) {
    const r = await cli([...args, ...O], { tty: true });
    expect([args.join(" "), r.out.includes("\u001b"), r.out.includes("\u0007")]).toEqual([args.join(" "), false, false]);
    expect(r.out).toContain("]0;pwn");
  }
});

test("teammate is forbidden (4) with the server message; agent token 4; non-member 3", async () => {
  const t = await cli(["memory", "get", "a", ...O], { env: { OLYMPUS_API_KEY: TOKENS.teammate } });
  expect(t.code).toBe(4);
  expect(t.err).toContain("Not available for your role");
  expect(t.out).toBe("");
  fake.state.mcpAgentTokens.push(TOKENS.owner);
  expect((await cli(["guide", ...O])).code).toBe(4);
  fake.state.mcpAgentTokens.length = 0;
  expect((await cli(["guide", "--org", "nope"])).code).toBe(3);
  for (const r of [t]) expect(r.out + r.err).not.toContain(TOKENS.teammate);
});

test("unknown tool exits 3 with no credentials.json org hint", async () => {
  fake.state.mcpUnknown = ["blueprint_read"];
  const creds = JSON.stringify({ host: fake.url, token: TOKENS.owner, org: "acme" });
  const r = await cli(["blueprint", "show"], { creds, env: { OLYMPUS_API_KEY: "" } });
  expect(r.code).toBe(3);
  expect(r.err).toBe("error: Unknown tool.\n");
  // a real non-member on a stored org still gets the hint
  const n = await cli(["guide"], { creds: JSON.stringify({ host: fake.url, token: TOKENS.owner, org: "nope" }), env: { OLYMPUS_API_KEY: "" } });
  expect(n.code).toBe(3);
  expect(n.err).toContain("from credentials.json");
});

test("isError exits 6 with empty stdout; machine text on a write exits 5 with outcome unknown", async () => {
  fake.state.mcp.brain_read = { isError: true, text: "No such page." };
  const e = await cli(["memory", "get", "x", ...O]);
  expect([e.code, e.out]).toEqual([6, ""]);
  expect(e.err).toContain("No such page.");
  expect((await cli(["tool", "brain_read", "{}", "--json", ...O])).err).toContain('"tool_error"');
  fake.state.mcp.brain_save = { isError: true, text: "Your organization's machine is unreachable. Try again in a minute." };
  for (const json of [[], ["--json"]]) {
    const w = await cli(["memory", "save", "a", "t", ...json, ...O]);
    expect([w.code, w.out]).toEqual([5, ""]);
    expect(w.err).toContain("outcome unknown; check before retrying");
  }
  fake.state.mcp.brain_read = { isError: true, text: "Your organization's machine is unreachable. Try again in a minute." };
  expect((await cli(["memory", "get", "x", ...O])).err).not.toContain("outcome unknown");
});

test("skills read: file text stays a string, directory listing is a table", async () => {
  fake.state.mcp.skill_read = [text('{"a":1}\n'), text('{"entries":[{"name":"SKILL.md","type":"file"}]}')];
  expect((await cli(["skills", "read", "x/config.json", ...O])).out).toBe('{"a":1}\n');
  fake.state.mcp.skill_read = [text('{"a":1}')];
  expect(JSON.parse((await cli(["skills", "read", "x/config.json", "--json", ...O])).out)).toEqual({ data: '{"a":1}' });
  fake.state.mcp.skill_read = [text('{"entries":[{"name":"SKILL.md","type":"file"}]}')];
  const d = await cli(["skills", "read", "x", ...O]);
  expect(d.out).toContain("SKILL.md");
  expect(d.out).toContain("name");
  fake.state.mcp.skills_list = text('{"entries":[{"name":"my-skill"}],"agents":["zeus"]}');
  expect((await cli(["skills", "list", ...O])).out).toContain("my-skill");
});

test("artifacts get: text raw with more hint, last page, image line, --json", async () => {
  const page = { name: "a.md", offset: 0, next_offset: 4, total_bytes: 9, text: "ab\tc\n" };
  fake.state.mcp.artifact_read = [text(JSON.stringify(page)), text(JSON.stringify({ ...page, offset: 4, next_offset: null }))];
  const a = await cli(["artifacts", "get", "s", "a", ...O]);
  expect([a.out, a.err]).toEqual(["ab\tc\n", "more: --offset 4\n"]);
  const b = await cli(["artifacts", "get", "s", "a", "--offset", "4", ...O]);
  expect([b.out, b.err]).toEqual(["ab\tc\n", ""]);
  const png = { content: [{ type: "image", mimeType: "image/png", data: Buffer.from("12345678").toString("base64") }] };
  fake.state.mcp.artifact_read = [png, png];
  expect((await cli(["artifacts", "get", "s", "a", ...O])).out).toBe("image image/png, 8 bytes (use --json for the data)\n");
  expect(JSON.parse((await cli(["artifacts", "get", "s", "a", "--json", ...O])).out).data[0].type).toBe("image");
});

test("blueprint show: key values and the document", async () => {
  fake.state.mcp.blueprint_read = text(JSON.stringify({
    exists: true, sha256: "abc", valid: true, saved_by: { name: "Abe", via: "web", at: "2026-12-01T00:00:00Z" },
    last_change: null, changed_on_machine: false, draft: null, document: { goals: ["grow"] },
  }));
  const r = await cli(["blueprint", "show", ...O]);
  expect(r.out).toMatch(/exists\s+true/);
  expect(r.out).toMatch(/saved_by\.name\s+Abe/);
  expect(r.out).toMatch(/draft\s+no/);
  expect(r.out).toContain('"goals": [\n    "grow"');
  expect(JSON.parse((await cli(["blueprint", "show", "--json", ...O])).out).data.sha256).toBe("abc");
});

test("blueprint show: a null document prints no document block", async () => {
  fake.state.mcp.blueprint_read = text(JSON.stringify({ exists: false, sha256: null, document: null }));
  const r = await cli(["blueprint", "show", ...O]);
  expect(r.out).toMatch(/exists\s+false/);
  expect(r.out).not.toContain("null\n\n");
  expect(r.out.trimEnd().split("\n").pop()).not.toBe("null");
});

test("the token never reaches stdout or stderr", async () => {
  fake.state.mcp.brain_read = { isError: true, text: "nope" };
  for (const args of [["guide"], ["tools"], ["memory", "get", "x"], ["memory", "get", "x", "--json"], ["tool", "zz", "nope"], ["guide", "--org", "nope"]]) {
    const r = await cli([...args, ...(args.includes("--org") ? [] : O)]);
    expect(r.out + r.err).not.toContain(TOKENS.owner);
  }
});
