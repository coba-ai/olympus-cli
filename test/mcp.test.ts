import { afterAll, beforeEach, expect, test } from "bun:test";
import { api, CliError, fail, type Io } from "../src/core";
import { callTool, jsonArg, payload, render, rpc } from "../src/mcp";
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

const as = (token: string) => api(fake.url, token);
const owner = () => as(TOKENS.owner);
const text = (t: string) => ({ content: [{ type: "text", text: t }] });
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(CliError);
    return e as CliError;
  }
  throw new Error("expected a CliError");
};
const shape = (e: CliError) => [e.exit, (e.body.error as any).code] as const;

test("envelope: POST jsonrpc to the org mcp path, bearer, no origin", async () => {
  await rpc(owner(), "acme", "tools/list");
  const r = fake.state.requests[0]!;
  expect(r.method).toBe("POST");
  expect(r.path).toBe("/api/v1/orgs/acme/mcp");
  expect(r.auth).toBe(`Bearer ${TOKENS.owner}`);
  expect(r.body).toMatchObject({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  expect(fake.state.mcpCalls[0]!.origin).toBeNull();
});

test("initialize returns instructions; tools/list returns tools", async () => {
  const init = await rpc(owner(), "acme", "initialize", {});
  expect(init.instructions).toContain("Abe Owner");
  expect(init.instructions).toContain("\n\n");
  expect((await rpc(owner(), "acme", "tools/list")).tools.length).toBeGreaterThan(0);
});

test("callTool sends name and arguments, returns text of a single text item", async () => {
  const r = await callTool(owner(), "acme", "brain_search", { query: "x" });
  expect(JSON.parse(r.text!)).toEqual({ name: "brain_search", arguments: { query: "x" } });
  expect(fake.state.mcpCalls[0]).toMatchObject({ method: "tools/call", name: "brain_search", arguments: { query: "x" } });
});

test("fake mcp: array consumed in order, function gets call number", async () => {
  fake.state.mcp.a = [text("1"), text("2")];
  fake.state.mcp.b = (args: any, n: number) => text(`${args.q}${n}`);
  expect((await callTool(owner(), "acme", "a", {})).text).toBe("1");
  expect((await callTool(owner(), "acme", "a", {})).text).toBe("2");
  expect((await callTool(owner(), "acme", "b", { q: "z" })).text).toBe("z1");
});

test("401 -> 2", async () => {
  expect((await fails(rpc(as("oly_nope"), "acme", "tools/list"))).exit).toBe(2);
});
test("non-member and unknown org -> 3", async () => {
  expect((await fails(rpc(as(TOKENS.teammate), "beta", "tools/list"))).exit).toBe(3);
  expect((await fails(rpc(owner(), "nowhere", "tools/list"))).exit).toBe(3);
});
test("pinned elsewhere -> 3", async () => {
  expect((await fails(rpc(as(TOKENS.pinned), "beta", "tools/list"))).exit).toBe(3);
});
test("role refusal (403 JSON-RPC) -> 4 forbidden with server text", async () => {
  const e = await fails(rpc(as(TOKENS.teammate), "acme", "initialize"));
  expect(shape(e)).toEqual([4, "forbidden"]);
  expect((e.body.error as any).message).toBe("Not available for your role (owners only).");
});
test("agent_turn token -> 4 forbidden", async () => {
  fake.state.mcpAgentTokens = [TOKENS.owner];
  expect(shape(await fails(rpc(owner(), "acme", "tools/list")))).toEqual([4, "forbidden"]);
});
test("403 without JSON-RPC body keeps api() mapping (4)", async () => {
  fake.state.next = { status: 403, body: { error: { code: "forbidden", message: "nope" } } };
  const e = await fails(rpc(owner(), "acme", "tools/list"));
  expect(shape(e)).toEqual([4, "forbidden"]);
});
test("HTTP 400 JSON-RPC error -> 5 invalid_request", async () => {
  fake.state.next = { status: 400, body: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request." } } };
  expect(shape(await fails(rpc(owner(), "acme", "tools/list")))).toEqual([5, "invalid_request"]);
});
test("unknown tool -> 3 unknown_tool", async () => {
  fake.state.mcpUnknown = ["nope"];
  expect(shape(await fails(callTool(owner(), "acme", "nope", {})))).toEqual([3, "unknown_tool"]);
});
test("other -32602 -> 6 invalid_params", async () => {
  fake.state.next = { status: 200, body: { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Arguments must be an object." } } };
  expect(shape(await fails(rpc(owner(), "acme", "tools/call", { name: "x", arguments: 1 })))).toEqual([6, "invalid_params"]);
});
test("non-object arguments reach the fake as -32602 -> 6", async () => {
  expect(shape(await fails(rpc(owner(), "acme", "tools/call", { name: "x", arguments: [1] })))).toEqual([6, "invalid_params"]);
});
test("other JSON-RPC error -> 5 rpc_error", async () => {
  expect(shape(await fails(rpc(owner(), "acme", "ping" as any)))).toEqual([5, "rpc_error"]);
});
test("200 without result -> 5 bad_response", async () => {
  fake.state.next = { status: 200, body: { jsonrpc: "2.0", id: 1 } };
  expect(shape(await fails(rpc(owner(), "acme", "tools/list")))).toEqual([5, "bad_response"]);
});
test("429 and 503 -> 5", async () => {
  fake.state.next = { status: 429, body: { error: { code: "rate_limited", message: "slow" } }, headers: { "Retry-After": "3" } };
  expect((await fails(rpc(owner(), "acme", "tools/list"))).exit).toBe(5);
  fake.state.next = { status: 503, body: "" };
  expect((await fails(rpc(owner(), "acme", "tools/list"))).exit).toBe(5);
});
test("isError -> 6 tool_error with the text", async () => {
  fake.state.mcp.t = { isError: true, text: "Missing required argument: query." };
  const e = await fails(callTool(owner(), "acme", "t", {}));
  expect(shape(e)).toEqual([6, "tool_error"]);
  expect((e.body.error as any).message).toBe("Missing required argument: query.");
});
test("the three machine texts -> 5 machine_unavailable; others stay 6", async () => {
  for (const t of [
    "Your organization's machine is unreachable. Try again in a minute.",
    "Your organization's machine is busy. Retry shortly.",
    "Something went wrong on Olympus's side.",
  ]) {
    fake.state.mcp.t = { isError: true, text: t };
    const e = await fails(callTool(owner(), "acme", "t", {}));
    expect(shape(e)).toEqual([5, "machine_unavailable"]);
    expect((e.body.error as any).message).toBe(t);
  }
  fake.state.mcp.t = { isError: true, text: "Your organization has no machine yet." };
  expect((await fails(callTool(owner(), "acme", "t", {}))).exit).toBe(6);
});
test("token never appears in an error", async () => {
  fake.state.mcp.t = { isError: true, text: "bad" };
  const e = await fails(callTool(owner(), "acme", "t", {}));
  expect(JSON.stringify(e.body)).not.toContain(TOKENS.owner);
});

test("fail(): unknown_tool prints no org hint when none is passed", () => {
  const lines: string[] = [];
  const io = { err: (s: string) => lines.push(s), tty: false } as unknown as Io;
  fail(io, false, new CliError(3, { error: { code: "unknown_tool", message: "Unknown tool." } }));
  expect(lines.join("")).toBe("error: Unknown tool.\n");
});
// core.fail() adds the credentials.json org hint on every exit 3, including unknown_tool; fixing that is a core.ts change (reported).
test.todo("fail(): unknown_tool prints no org hint even when the org came from credentials.json", () => {});

test("payload", () => {
  expect(payload(text('{"a":1}'))).toEqual({ a: 1 });
  expect(payload(text("plain words"))).toBe("plain words");
  expect(payload(text("42"))).toBe(42);
  const img = { content: [{ type: "image", data: "AAAA", mimeType: "image/png" }] };
  expect(payload(img)).toEqual(img.content);
  const multi = { content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] };
  expect(payload(multi)).toEqual(multi.content);
});

test("render", () => {
  expect(render([])).toBe("");
  expect(render("raw\ntext")).toBe("raw\ntext");
  expect(render([{ id: "a", n: 1, nested: { x: 1 } }, { id: "b", n: 2 }])).toBe("id  n\na   1\nb   2");
  expect(render({ name: "x", tags: ["a"], n: null })).toBe('name  x\ntags  ["a"]\nn     -');
  expect(render(["a", "b"])).toBe("a\nb");
});

test("jsonArg", async () => {
  const stdin = async () => '{"a":1}';
  expect(await jsonArg(undefined, stdin)).toEqual({});
  expect(await jsonArg('{"b":2}', stdin)).toEqual({ b: 2 });
  expect(await jsonArg("-", stdin)).toEqual({ a: 1 });
  for (const bad of ["[1]", "3", "null", "{oops", '"s"']) expect((await fails(jsonArg(bad, stdin))).exit).toBe(1);
  expect((await fails(jsonArg("-", async () => ""))).exit).toBe(1);
});
