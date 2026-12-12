import { CliError, print, realSleep, usage, type Exit, type Io } from "./core";
import { clean } from "./format";
import { callTool, int, isObj, payload, raw, render, unknownOutcome } from "./mcp";
import { checkFlags, type Plan } from "./tasks";

type Opts = Record<string, unknown>;
type Obj = Record<string, any>;

const PAGE = 64 * 1024; // the server's script_run_status page, in characters
const SHA = /^[0-9a-f]{64}$/;
const bad = (m: string) => new CliError(5, { error: { code: "bad_response", message: m } });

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

const redactedN = (x: Obj) => (typeof x.redacted === "number" ? x.redacted : 0);

const hintLine = (id: string, offset: unknown) => `olympus tool script_run_status '${JSON.stringify({ run_id: id, offset: typeof offset === "number" ? offset : 0 })}'`;
const live = (st: Obj) => st.state === "running" || st.state === "queued"; // the other states (done, failed, timed_out, lost) are final

// pos = the words after "scripts" (subcommand first, e.g. ["run", PATH, ...args]); cli.ts strips "scripts".
export function scriptsPlan(pos: string[], v: Opts, io: Io, json: boolean, now: () => number, signal: AbortSignal = new AbortController().signal): Plan {
  const sub = pos[0] ?? "";
  const rest = pos.slice(1);
  const one = () => {
    if (rest.length !== 1 || rest[0] === "") throw usage(`scripts ${sub} takes one PATH`);
    return rest[0]!;
  };

  switch (sub) {
    case "list": {
      checkFlags(v, [], "scripts list");
      if (rest.length) throw usage("scripts list takes no arguments");
      return async (c, org) => {
        const p = payload((await callTool(c, await org(), "scripts_list", {})).result);
        print(io, json, { data: p }, () => render(isObj(p) && Array.isArray(p.files) ? p.files : p));
        if (!json && isObj(p) && p.truncated === true) io.err("truncated: more files exist than are listed\n");
      };
    }
    case "read": {
      checkFlags(v, ["offset"], "scripts read");
      const path = one();
      const offset = int(v, "offset", 0);
      return async (c, o) => {
        const slug = await o();
        let content = "", hash: string | undefined, next: number | undefined = offset, page: Obj = {}, last: number | undefined;
        for (;;) {
          const r = payload((await callTool(c, slug, "script_read", { path, ...(next === undefined ? {} : { offset: next }) })).result);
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
          io.err(`sha256 ${hash}\n${redactedN(page) > 0 ? `redacted ${redactedN(page)}\n` : ""}${typeof page.next_offset === "number" ? `more: --offset ${page.next_offset}\n` : ""}`);
          return;
        }
        if (json) return io.out(JSON.stringify({ data: { path: page.path ?? path, content, sha256: hash, bytes: page.bytes, redacted: page.redacted } }) + "\n");
        raw(io, content);
        io.err(`sha256 ${hash}\n${redactedN(page) > 0 ? `redacted ${redactedN(page)}\n` : ""}`);
      };
    }
    case "logs": {
      checkFlags(v, ["profile", "limit"], "scripts logs");
      const id = one();
      const profile = flag(v, "profile");
      const limit = int(v, "limit", 1, 5);
      return async (c, org) => {
        const p = payload((await callTool(c, await org(), "cron_logs", { id, ...(profile ? { profile } : {}), ...(limit === undefined ? {} : { limit }) })).result);
        const outs: Obj[] | undefined = isObj(p) && Array.isArray(p.outputs) && p.outputs.every(isObj) ? p.outputs : undefined;
        if (json || !outs) return print(io, json, { data: p }, () => render(p));
        for (const o of outs) {
          io.out(`== ${clean(o.at)} ==\n`);
          const text = typeof o.content === "string" ? o.content : "";
          raw(io, text.endsWith("\n") || text === "" ? text : text + "\n");
        }
        const n = outs.reduce((t, o) => t + redactedN(o), 0);
        if (n > 0) io.err(`redacted ${n}\n`);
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
        const p = payload((await unknownOutcome(callTool(c, await org(), "script_edit", body))).result);
        print(io, json, { data: p }, () => render(p));
      };
    }
    case "undo": {
      checkFlags(v, ["sha256", "backup", "why"], "scripts undo");
      const path = one();
      const expected_sha256 = sha(v);
      const backup = flag(v, "backup"), why = flag(v, "why");
      return async (c, org) => {
        const p = payload((await unknownOutcome(callTool(c, await org(), "script_undo", { path, expected_sha256, ...(backup ? { backup_id: backup } : {}), ...(why ? { why } : {}) }))).result);
        print(io, json, { data: p }, () => render(p));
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
  const secs = int(v, "timeout", 1) ?? 330;
  const wait = v.wait === true;
  if (v.timeout !== undefined && !wait) throw usage("--timeout needs --wait");
  const sleep = io.sleep ?? realSleep;

  const status = (r: any): Obj => {
    const p = payload(r);
    if (!isObj(p) || typeof p.run_id !== "string" || p.run_id === "" || typeof p.state !== "string") throw bad("unexpected script run response");
    return p;
  };
  const chunk = (s: Obj) => (typeof s.output === "string" ? s.output : "");
  const offsetOf = (s: Obj) => (typeof s.next_offset === "number" ? s.next_offset : 0);
  const summary = (s: Obj) =>
    io.err(
      `state ${clean(s.state)}\n${s.exit_code === undefined || s.exit_code === null ? "" : `exit_code ${clean(s.exit_code)}\n`}run_id ${clean(s.run_id)}\n` +
        `${redactedN(s) > 0 ? `redacted ${redactedN(s)} (secrets are masked in this output)\n` : ""}${s.message ? clean(s.message) + "\n" : ""}`,
    );

  return async (c, o) => {
    const slug = await o();
    let st: Obj;
    try {
      st = status((await unknownOutcome(callTool(c, slug, "script_run", { path, ...(args.length ? { args } : {}), ...(profile ? { profile } : {}) }))).result);
    } catch (e) {
      if (e instanceof CliError && e.exit === 130) throw new CliError(130, { error: { code: "cancelled", message: "cancelled; the run may have started (outcome unknown; check before retrying)" } });
      throw e;
    }
    const id = st.run_id as string;
    if (!wait) {
      if (json) return io.out(JSON.stringify({ data: st }) + "\n");
      raw(io, chunk(st));
      summary(st);
      if (live(st) || chunk(st).length >= PAGE) io.err(hintLine(id, st.next_offset) + "\n");
      return;
    }
    if (!json) io.err(`run_id ${clean(id)}\n`);
    const deadline = now() + secs * 1000;
    let all = chunk(st);
    if (!json) raw(io, all);
    // Every early end names where to continue: next_offset is what was captured, and with --json `details.output` holds it
    // (text mode already streamed it), so the hint and the details always agree.
    const early = (exit: Exit, code: string, message: string, e?: CliError) =>
      new CliError(exit, { error: { ...(e?.body.error ?? {}), code: e?.body.error.code ?? code, message, ...(json ? { details: { run_id: id, output: all, next_offset: offsetOf(st) } } : {}) } }, e?.retryAfter, e?.location, e?.status);
    const cont = () => `Continue with: ${hintLine(id, st.next_offset)}`;
    const cancelled = () => early(130, "cancelled", `cancelled while waiting for run ${id}; it keeps running. ${cont()}`);
    const limit = (why: string) => early(5, "wait_limit", `${why}; run ${id} is still running. ${cont()}`);
    // A finished run still has output to read when its last page came back non-empty (pages are 64 KB).
    while (live(st) || chunk(st) !== "") {
      if (signal.aborted) throw cancelled();
      if (live(st)) {
        if (st.past_wait_limit === true) throw limit("past the server's wait limit");
        if (now() >= deadline) throw limit(`still running after ${secs}s`);
        if (typeof st.retry_after_s === "number" && st.retry_after_s > 0) {
          await sleep(Math.min(st.retry_after_s * 1000, Math.max(0, deadline - now())), signal);
          if (signal.aborted) throw cancelled();
          if (now() >= deadline) throw limit(`still running after ${secs}s`);
        }
      }
      const from = offsetOf(st);
      // A poll never outlives the deadline by more than its 1 s floor; draining a finished run's pages is not time-boxed.
      const ms = live(st) ? Math.max(1000, Math.min(60_000, deadline - now())) : 60_000;
      try {
        st = status((await callTool(c, slug, "script_run_status", { run_id: id, offset: from }, ms)).result);
      } catch (e) {
        if (e instanceof CliError && (e.exit === 130 || signal.aborted)) throw cancelled();
        if (!(e instanceof CliError)) throw e;
        // st is still the pre-poll state: a capped poll that timed out client-side past the deadline is the wait limit, not a network error.
        if (e.exit === 5 && live(st) && now() >= deadline) throw limit(`still running after ${secs}s`);
        throw early(e.exit, "wait_limit", `${e.body.error.message}; the run was started. ${cont()}`, e);
      }
      const s = chunk(st);
      all += s;
      if (!json) raw(io, s);
      if (!live(st) && offsetOf(st) <= from) break; // the server stopped advancing
    }
    if (json) return io.out(JSON.stringify({ data: { ...st, output: all } }) + "\n");
    summary(st);
  };
}
