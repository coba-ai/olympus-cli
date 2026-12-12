import { CliError, seg, usage, type Api, type Io } from "./core";
import { clean, keyValue, table } from "./format";

// The org's MCP endpoint, spoken through the same api() client as every REST call: bearer token, no Origin header.
// api() maps HTTP statuses; this adds the JSON-RPC layer on top (error bodies carry a numeric `error.code`).
export async function rpc(
  call: Api,
  slug: string,
  method: "initialize" | "tools/list" | "tools/call",
  params?: Record<string, unknown>,
  timeoutMs = method === "tools/call" ? 60_000 : 30_000,
): Promise<any> {
  let res: any;
  try {
    res = await call("POST", `/orgs/${seg(slug)}/mcp`, { jsonrpc: "2.0", id: 1, method, params }, timeoutMs);
  } catch (e) {
    const err = e instanceof CliError ? (e.body?.error as any) : undefined;
    if (e instanceof CliError && typeof err?.code === "number") {
      // A JSON-RPC error body on a non-2xx status: 403 is a role or agent-token refusal, 400 means the CLI sent a bad envelope.
      const message = String(err.message ?? "");
      if (e.status === 403) throw new CliError(4, { error: { code: "forbidden", message } }, undefined, undefined, 403);
      if (e.status === 400) throw new CliError(5, { error: { code: "invalid_request", message } }, undefined, undefined, 400);
    }
    throw e;
  }
  const err = res?.error;
  if (err !== undefined && err !== null) {
    const message = typeof err.message === "string" ? err.message : "JSON-RPC error";
    if (err.code === -32602) {
      if (message === "Unknown tool.") throw new CliError(3, { error: { code: "unknown_tool", message } });
      throw new CliError(6, { error: { code: "invalid_params", message } });
    }
    throw new CliError(5, { error: { code: "rpc_error", message } });
  }
  if (res?.result === undefined || res.result === null) throw new CliError(5, { error: { code: "bad_response", message: "unexpected MCP response" } });
  return res.result;
}

// The server's UNREACHABLE, BUSY and INTERNAL_ERROR texts, matched byte for byte.
// Nothing enforces that they stay in step: a reworded server text falls through to tool_error (exit 6).
const MACHINE_TEXTS = new Set([
  "Your organization's machine is unreachable. Try again in a minute.",
  "Your organization's machine is busy. Retry shortly.",
  "Something went wrong on Olympus's side.",
]);

const singleText = (result: any): string | undefined => {
  const c = result?.content;
  return Array.isArray(c) && c.length === 1 && c[0]?.type === "text" && typeof c[0].text === "string" ? c[0].text : undefined;
};

export async function callTool(call: Api, slug: string, name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<{ result: any; text: string | undefined }> {
  const result = await rpc(call, slug, "tools/call", { name, arguments: args }, timeoutMs);
  const text = singleText(result);
  if (result.isError) {
    const message = text ?? (Array.isArray(result.content) ? result.content.filter((c: any) => c?.type === "text").map((c: any) => c.text).join("\n") : "") ?? "";
    if (text !== undefined && MACHINE_TEXTS.has(text)) throw new CliError(5, { error: { code: "machine_unavailable", message } });
    throw new CliError(6, { error: { code: "tool_error", message: message || "tool failed" } });
  }
  return { result, text };
}

export function payload(result: any): unknown {
  const text = singleText(result);
  if (text === undefined) return result?.content;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const isObj = (x: unknown): x is Record<string, any> => x !== null && typeof x === "object" && !Array.isArray(x);
const scalar = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);
export const cell = (v: unknown): string | null => (v === null || v === undefined ? null : typeof v === "object" ? JSON.stringify(v) : String(v));

// Whole-number option within [min, max]; usage error otherwise.
export function int(v: Record<string, unknown>, k: string, min: number, max = Infinity): number | undefined {
  const s = v[k];
  if (s === undefined) return undefined;
  const n = typeof s === "string" && /^\d+$/.test(s) ? Number(s) : NaN;
  if (!Number.isSafeInteger(n) || n < min || n > max) throw usage(`--${k} must be a whole number from ${min}${max === Infinity ? " up" : " to " + max}`);
  return n;
}

// File-like text: byte-exact when piped (so it can feed another command), control characters stripped on a terminal;
// `eol` adds the final newline a terminal needs.
export function raw(io: Io, s: string, eol = false): void {
  if (!io.tty) return io.out(s);
  const t = clean(s, true);
  io.out(eol && !t.endsWith("\n") ? t + "\n" : t);
}

// A write that failed with exit 5 may have landed. The sentence goes into the message, not only retryHint, because fail()
// prints retryHint on a terminal alone and an agent reads piped stderr.
export async function unknownOutcome<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (!(e instanceof CliError) || e.exit !== 5) throw e;
    const { error } = e.body;
    throw new CliError(5, { error: { ...error, message: `${error.message} (outcome unknown; check before retrying)` } }, e.retryAfter, e.location, e.status);
  }
}

// Server strings are cleaned of control characters (newlines kept) wherever they are rendered.
export function render(x: unknown): string {
  if (typeof x === "string") return clean(x, true);
  if (Array.isArray(x)) {
    if (x.length === 0) return "";
    if (!x.every(isObj)) return x.map((v) => (typeof v === "string" ? clean(v) : JSON.stringify(v))).join("\n");
    const cols: string[] = [];
    for (const r of x) for (const [k, v] of Object.entries(r)) if (scalar(v) && !cols.includes(k)) cols.push(k);
    if (cols.length === 0) return x.map((r) => JSON.stringify(r)).join("\n");
    return table(cols, x.map((r) => cols.map((k) => cell(r[k]))));
  }
  if (isObj(x)) return keyValue(Object.entries(x).map(([k, v]) => [k, cell(v)]));
  return x === undefined ? "" : JSON.stringify(x);
}

export async function jsonArg(s: string | undefined, stdin: () => Promise<string>): Promise<Record<string, unknown>> {
  if (s === undefined) return {};
  let v: unknown;
  try {
    v = JSON.parse(s === "-" ? await stdin() : s);
  } catch {
    throw usage("arguments must be valid JSON");
  }
  if (!isObj(v)) throw usage("arguments must be a JSON object");
  return v;
}
