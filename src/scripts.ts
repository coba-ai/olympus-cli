import { CliError, print, realSleep, usage, type Io } from "./core";
import { clean } from "./format";
import { callTool, payload, render } from "./mcp";
import { checkFlags, type Plan } from "./tasks";

type Opts = Record<string, unknown>;
type Obj = Record<string, any>;

const RUN_TIMEOUT_MS = 60_000;
const SHA = /^[0-9a-f]{64}$/;
const isObj = (x: unknown): x is Obj => x !== null && typeof x === "object" && !Array.isArray(x);
const bad = (m: string) => new CliError(5, { error: { code: "bad_response", message: m } });

function int(v: unknown, flag: string, min: number, max = Infinity): number | undefined {
  if (v === undefined) return undefined;
  const n = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  if (!Number.isSafeInteger(n) || n < min || n > max) throw usage(`--${flag} must be an integer from ${min}${max === Infinity ? " up" : " to " + max}`);
  return n;
}
const flag = (v: Opts, k: string): string | undefined => {
  const x = v[k];
  if (x === undefined) return undefined;
  if (typeof x !== "string" || x === "") throw usage(`--${k} needs a value`);
  return x;
};
const sha = (v: Opts): string => {
  const s = flag(v, "sha256");
  if (s === undefined || !SHA.test(s)) throw usage("--sha256 must be 64 lowercase hex characters (see `olympus scripts read`)");
  return s;
};

// A write that failed with exit 5 may have landed. The sentence goes into the message, not only retryHint, because fail()
// prints retryHint on a terminal alone and an agent reads piped stderr.
async function unknownOutcome<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (!(e instanceof CliError) || e.exit !== 5) throw e;
    const { error } = e.body;
    throw new CliError(5, { error: { ...error, message: `${error.message} (outcome unknown; check before retrying)` } }, e.retryAfter, e.location, e.status);
  }
}

// File content: byte-exact when piped, controls stripped on a terminal.
const raw = (io: Io, s: string) => io.out(io.tty ? clean(s, true) : s);
const show = (p: unknown) => {
  const s = render(Array.isArray((p as any)?.entries) ? (p as any).entries : p);
  return clean(s, true);
};

const hintLine = (id: string, offset: unknown) => `olympus tool script_run_status '${JSON.stringify({ run_id: id, offset: typeof offset === "number" ? offset : 0 })}'`;
const FINAL_NOT = new Set(["running", "queued", "starting"]);
const live = (st: Obj) => typeof st.state === "string" && FINAL_NOT.has(st.state);

// pos = the words after "scripts" (subcommand first, e.g. ["run", PATH, ...args]); cli.ts strips "scripts".
export function scriptsPlan(pos: string[], v: Opts, io: Io, json: boolean, now: () => number, signal: AbortSignal = new AbortController().signal): Plan {
  const sub = pos[0] ?? "";
  const rest = pos.slice(1);
  const one = () => {
    if (rest.length !== 1 || rest[0] === "") throw usage(`scripts ${sub} takes one PATH`);
    return rest[0]!;
  };
  const call = (c: Parameters<Plan>[0], org: string, name: string, args: Obj, ms?: number) => callTool(c, org, name, args, ms);

  switch (sub) {
    case "list": {
      checkFlags(v, [], "scripts list");
      if (rest.length) throw usage("scripts list takes no arguments");
      return async (c, org) => {
        const p = payload((await call(c, await org(), "scripts_list", {})).result);
        print(io, json, { data: p }, () => show(p));
      };
    }
    case "read": {
      checkFlags(v, ["offset"], "scripts read");
      const path = one();
      const offset = int(v.offset, "offset", 0);
      return async (c, o) => {
        const slug = await o();
        let content = "", hash: string | undefined, next: number | undefined = offset, page: Obj = {}, last: number | undefined;
        for (;;) {
          const r = payload((await call(c, slug, "script_read", { path, ...(next === undefined ? {} : { offset: next }) })).result);
          if (!isObj(r) || typeof r.content !== "string" || typeof r.sha256 !== "string") throw bad("unexpected script_read response");
          if (hash !== undefined && r.sha256 !== hash)
            throw new CliError(5, { error: { code: "changed_while_reading", message: `${clean(path)} changed while it was being read; read it again` } });
          hash = r.sha256;
          content += r.content;
          page = r;
          const n = typeof r.next_offset === "number" ? r.next_offset : undefined;
          if (offset !== undefined || n === undefined) break;
          if (last !== undefined && n <= last) throw bad("script_read next_offset did not advance");
          last = next = n;
        }
        if (offset !== undefined) {
          if (json) return io.out(JSON.stringify({ data: page }) + "\n");
          raw(io, content);
          io.err(`sha256 ${hash}\n${page.redacted === true ? "redacted\n" : ""}${typeof page.next_offset === "number" ? `more: --offset ${page.next_offset}\n` : ""}`);
          return;
        }
        if (json) return io.out(JSON.stringify({ data: { path: page.path ?? path, content, sha256: hash, bytes: page.bytes, redacted: page.redacted === true } }) + "\n");
        raw(io, content);
        io.err(`sha256 ${hash}\n${page.redacted === true ? "redacted\n" : ""}`);
      };
    }
    case "logs": {
      checkFlags(v, ["profile", "limit"], "scripts logs");
      const id = one();
      const profile = flag(v, "profile");
      const limit = int(v.limit, "limit", 1, 5);
      return async (c, org) => {
        const p = payload((await call(c, await org(), "cron_logs", { id, ...(profile ? { profile } : {}), ...(limit === undefined ? {} : { limit }) })).result);
        print(io, json, { data: p }, () => show(p));
      };
    }
    case "run":
      return runPlan(rest, v, io, json, now, signal);
    case "edit": {
      checkFlags(v, ["sha256", "why", "file", "old", "new"], "scripts edit");
      const path = one();
      const expected_sha256 = sha(v);
      const why = flag(v, "why");
      if (why === undefined) throw usage("scripts edit needs --why");
      const file = flag(v, "file"), old = flag(v, "old");
      const nw = v.new;
      if (nw !== undefined && typeof nw !== "string") throw usage("--new needs a value");
      const byText = old !== undefined || nw !== undefined;
      if ((file !== undefined) === byText) throw usage("give either --file PATH|- or both --old and --new");
      if (byText && (old === undefined || nw === undefined)) throw usage("--old and --new go together");
      return async (c, org) => {
        let body: Obj;
        if (file !== undefined) {
          let content: string;
          try {
            content = file === "-" ? await io.stdin() : await Bun.file(file).text();
          } catch {
            throw usage(`cannot read ${clean(file)}`);
          }
          body = { path, why, expected_sha256, content };
        } else body = { path, why, expected_sha256, old_text: old, new_text: nw };
        const p = payload((await unknownOutcome(call(c, await org(), "script_edit", body))).result);
        print(io, json, { data: p }, () => show(p));
      };
    }
    case "undo": {
      checkFlags(v, ["sha256", "backup", "why"], "scripts undo");
      const path = one();
      const expected_sha256 = sha(v);
      const backup = flag(v, "backup"), why = flag(v, "why");
      return async (c, org) => {
        const p = payload((await unknownOutcome(call(c, await org(), "script_undo", { path, expected_sha256, ...(backup ? { backup_id: backup } : {}), ...(why ? { why } : {}) }))).result);
        print(io, json, { data: p }, () => show(p));
      };
    }
    default:
      throw usage(`unknown scripts command: ${sub}`);
  }
}

function runPlan(rest: string[], v: Opts, io: Io, json: boolean, now: () => number, signal: AbortSignal): Plan {
  checkFlags(v, ["profile", "wait", "timeout"], "scripts run");
  const path = rest[0];
  if (!path) throw usage("scripts run needs a PATH");
  const args = rest.slice(1);
  if (args.length > 10) throw usage("scripts run takes at most 10 arguments");
  const profile = flag(v, "profile");
  const secs = int(v.timeout, "timeout", 1) ?? 330;
  const wait = v.wait === true;
  const sleep = io.sleep ?? realSleep;

  const status = (r: any): Obj => {
    const p = payload(r);
    if (!isObj(p) || typeof p.run_id !== "string" || p.run_id === "" || typeof p.state !== "string") throw bad("unexpected script run response");
    return p;
  };
  const chunk = (s: Obj) => (typeof s.output === "string" ? s.output : "");
  const summary = (s: Obj) =>
    io.err(`state ${clean(s.state)}\n${s.exit_code === undefined || s.exit_code === null ? "" : `exit_code ${clean(s.exit_code)}\n`}run_id ${clean(s.run_id)}\n${s.message ? clean(s.message) + "\n" : ""}`);

  return async (c, o) => {
    const slug = await o();
    let st: Obj;
    try {
      st = status((await unknownOutcome(callTool(c, slug, "script_run", { path, ...(args.length ? { args } : {}), ...(profile ? { profile } : {}) }, RUN_TIMEOUT_MS))).result);
    } catch (e) {
      if (e instanceof CliError && e.exit === 130) throw new CliError(130, { error: { code: "cancelled", message: "cancelled; the run may have started (outcome unknown; check before retrying)" } });
      throw e;
    }
    const id = st.run_id as string;
    if (!wait) {
      if (json) return io.out(JSON.stringify({ data: st }) + "\n");
      raw(io, chunk(st));
      summary(st);
      if (live(st)) io.err(hintLine(id, st.next_offset) + "\n");
      return;
    }
    const deadline = now() + secs * 1000;
    let all = chunk(st);
    if (!json) raw(io, all);
    const cancelled = () => new CliError(130, { error: { code: "cancelled", message: `cancelled while waiting for run ${id}; it keeps running. Continue with: ${hintLine(id, st.next_offset)}` } });
    const limit = (why: string) => new CliError(5, { error: { code: "wait_limit", message: `${why}; run ${id} is still running. Continue with: ${hintLine(id, st.next_offset)}` } });
    while (live(st)) {
      if (signal.aborted) throw cancelled();
      if (st.past_wait_limit === true) throw limit("past the server's wait limit");
      if (now() >= deadline) throw limit(`still running after ${secs}s`);
      if (typeof st.retry_after_s === "number" && st.retry_after_s > 0) {
        await sleep(Math.min(st.retry_after_s * 1000, Math.max(0, deadline - now())), signal);
        if (signal.aborted) throw cancelled();
        if (now() >= deadline) throw limit(`still running after ${secs}s`);
      }
      try {
        st = status((await callTool(c, slug, "script_run_status", { run_id: id, offset: typeof st.next_offset === "number" ? st.next_offset : 0 }, RUN_TIMEOUT_MS)).result);
      } catch (e) {
        if (e instanceof CliError && (e.exit === 130 || signal.aborted)) throw cancelled();
        if (e instanceof CliError && e.exit === 5)
          throw new CliError(5, { error: { ...e.body.error, message: `${e.body.error.message}; the run was started. Continue with: ${hintLine(id, st.next_offset)}` } }, e.retryAfter, e.location, e.status);
        throw e;
      }
      const s = chunk(st);
      all += s;
      if (!json) raw(io, s);
    }
    if (json) return io.out(JSON.stringify({ data: { ...st, output: all } }) + "\n");
    summary(st);
  };
}
