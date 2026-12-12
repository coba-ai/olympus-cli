import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { CliError, print, usage, type Io } from "./core";
import { clean, keyValue, table } from "./format";
import { callTool, cell, int, isObj, jsonArg, payload, raw, render, rpc, unknownOutcome } from "./mcp";
import { checkFlags, type Plan } from "./tasks";

type Opts = Record<string, unknown>;
type Org = () => Promise<string>;

declare const OLYMPUS_VERSION: string;
const VERSION = typeof OLYMPUS_VERSION === "string" ? OLYMPUS_VERSION : "dev";

const MAX_UPLOAD = 256 * 1024;

// A list result may arrive bare or wrapped in one of these keys.
const LIST_KEYS = ["entries", "results", "artifacts", "tools", "items"];
function list(p: unknown): unknown {
  if (!isObj(p)) return p;
  const k = LIST_KEYS.find((k) => Array.isArray(p[k]));
  return k ? p[k] : p;
}

// One row per artifact (a session with none gets a row of dashes), the way `artifacts list` is read.
function artifactRows(p: unknown): string {
  if (!Array.isArray(p) || !p.every(isObj)) return render(list(p));
  const rows = p.flatMap((s) => {
    const files: any[] = Array.isArray(s.artifacts) ? s.artifacts.filter(isObj) : [];
    return files.length
      ? files.map((f) => [cell(s.session_id), cell(s.title), cell(f.id), cell(f.name), cell(f.kind), cell(f.size)])
      : [[cell(s.session_id), cell(s.title), null, null, null, null]];
  });
  return rows.length ? table(["session_id", "title", "id", "name", "kind", "size"], rows) : "";
}

const first = (s: unknown) => clean(String(s ?? "").split("\n")[0]);

// cli.ts passes (now, signal) to every plan; nothing here waits, so they are unused.
export function agentToolsPlan(pos: string[], v: Opts, io: Io, json: boolean, _now?: unknown, _signal?: unknown): Plan {
  const [cmd, sub] = pos;
  const where = pos.slice(0, cmd === "guide" || cmd === "tools" || cmd === "tool" ? 1 : 2).join(" ");
  // pos is the full positionals: n = how many follow the command word (and subcommand, for groups).
  const rest = (skip: number, min: number, max: number, line: string) => {
    const a = pos.slice(skip);
    if (a.length < min || a.length > max) throw usage(`usage: olympus ${line}`);
    return a;
  };
  const flags = (...allowed: string[]) => checkFlags(v, allowed, where);

  // One tool call; a write that ends in exit 5 may have landed.
  const call1 = async (call: Parameters<Plan>[0], org: Org, name: string, args: Record<string, unknown>, write = false) => {
    const p = callTool(call, await org(), name, args);
    return write ? unknownOutcome(p) : p;
  };
  const data = (p: unknown, human: () => string) => print(io, json, { data: p }, human);

  if (cmd === "guide") {
    flags();
    rest(1, 0, 0, "guide");
    return async (call, org) => {
      const r = await rpc(call, await org(), "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "olympus-cli", version: VERSION } });
      if (typeof r.instructions !== "string") throw new CliError(5, { error: { code: "bad_response", message: "unexpected MCP response" } });
      if (json) return print(io, true, { data: { instructions: r.instructions } }, () => "");
      raw(io, r.instructions.endsWith("\n") ? r.instructions : r.instructions + "\n");
    };
  }

  if (cmd === "tools") {
    flags();
    rest(1, 0, 0, "tools");
    return async (call, org) => {
      const tools: any[] = (await rpc(call, await org(), "tools/list")).tools ?? [];
      data({ tools }, () => table(["name", "description"], tools.map((t) => [clean(t.name), first(t.description)])));
    };
  }

  if (cmd === "tool") {
    flags();
    const [name, arg] = rest(1, 1, 2, "tool NAME [JSON|-]");
    if (!name) throw usage("usage: olympus tool NAME [JSON|-]");
    return async (call, org) => {
      const args = await jsonArg(arg, io.stdin);
      const { result } = await call1(call, org, name, args);
      if (json) return print(io, true, result, () => "");
      const p = payload(result);
      if (typeof p === "string") raw(io, p, true);
      else print(io, false, p, () => render(p));
    };
  }

  if (cmd === "memory") {
    if (sub === "search") {
      flags("scope", "limit");
      const [query] = rest(2, 1, 1, "memory search QUERY [--scope org|private|both] [--limit N]");
      const scope = v.scope;
      if (scope !== undefined && !["org", "private", "both"].includes(scope as string)) throw usage("--scope must be org, private or both");
      const limit = int(v, "limit", 1, 20);
      const args: Record<string, unknown> = { query };
      if (scope !== undefined) args.scope = scope;
      if (limit !== undefined) args.limit = limit;
      return async (call, org) => {
        const p = payload((await call1(call, org, "brain_search", args)).result);
        data(p, () => render(list(p)));
      };
    }
    if (sub === "get") {
      flags();
      const [slug] = rest(2, 1, 1, "memory get SLUG");
      return async (call, org) => {
        const p = payload((await call1(call, org, "brain_read", { slug })).result);
        if (json) return data(p, () => "");
        if (typeof p === "string") raw(io, p, true);
        else if (isObj(p) && typeof p.content === "string") raw(io, p.content, true);
        else print(io, false, p, () => render(p));
      };
    }
    if (sub === "save") {
      flags("private");
      const [slug, text] = rest(2, 2, 2, "memory save SLUG TEXT|- [--private]");
      return async (call, org) => {
        const content = text === "-" ? await io.stdin() : text!;
        const args: Record<string, unknown> = { slug, content };
        if (v.private === true) args.private = true;
        const p = payload((await call1(call, org, "brain_save", args, true)).result);
        data(p, () => render(p));
      };
    }
    throw usage("usage: olympus memory search|get|save");
  }

  if (cmd === "artifacts") {
    if (sub === "list") {
      flags("session");
      rest(2, 0, 0, "artifacts list [--session ID]");
      const args: Record<string, unknown> = v.session !== undefined ? { session_id: v.session } : {};
      return async (call, org) => {
        const p = payload((await call1(call, org, "artifacts_list", args)).result);
        data(p, () => artifactRows(p));
      };
    }
    if (sub === "get") {
      flags("offset", "length");
      const [session, artifact] = rest(2, 2, 2, "artifacts get SESSION ARTIFACT [--offset N] [--length N]");
      const args: Record<string, unknown> = { session_id: session, artifact_id: artifact };
      const offset = int(v, "offset", 0, Number.MAX_SAFE_INTEGER), length = int(v, "length", 1, 61440);
      if (offset !== undefined) args.offset = offset;
      if (length !== undefined) args.length = length;
      return async (call, org) => {
        const { result } = await call1(call, org, "artifact_read", args);
        const p = payload(result);
        if (json) return data(p, () => "");
        const img = Array.isArray(result.content) ? result.content.find((c: any) => c?.type === "image") : undefined;
        if (img) {
          const b64 = String(img.data ?? "");
          const bytes = Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
          return print(io, false, null, () => `image ${clean(img.mimeType)}, ${bytes} bytes (use --json for the data)`);
        }
        if (isObj(p) && typeof p.text === "string") {
          raw(io, p.text, true);
          if (p.next_offset !== null && p.next_offset !== undefined) io.err(`more: --offset ${clean(p.next_offset)}\n`);
        } else print(io, false, p, () => render(p));
      };
    }
    if (sub === "upload") {
      flags("name");
      const [session, file] = rest(2, 2, 2, "artifacts upload SESSION FILE|- [--name NAME]");
      if (file === "-" && v.name === undefined) throw usage("--name is required when reading from stdin");
      const name = (v.name as string | undefined) ?? basename(file!);
      return async (call, org) => {
        const refuse = () => usage(`${name}: only UTF-8 text up to 256 KB can be uploaded this way; use \`olympus tool artifact_upload_url\` for other files`);
        let text: string;
        if (file === "-") {
          text = await io.stdin();
          // stdin arrives already decoded: invalid bytes show up as U+FFFD, so any U+FFFD is refused (a file that really holds one is uploaded from its path instead).
          if (Buffer.byteLength(text) > MAX_UPLOAD || text.includes("�")) throw refuse();
        } else {
          let bytes: Uint8Array;
          try {
            bytes = await readFile(file!);
          } catch {
            throw usage(`cannot read ${file}`);
          }
          if (bytes.length > MAX_UPLOAD) throw refuse();
          try {
            text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          } catch {
            throw refuse();
          }
        }
        const p = payload((await call1(call, org, "artifact_upload", { session_id: session, name, text }, true)).result);
        data(p, () => render(p));
      };
    }
    throw usage("usage: olympus artifacts list|get|upload");
  }

  if (cmd === "skills") {
    if (sub === "list") {
      flags("agent");
      rest(2, 0, 0, "skills list [--agent P]");
      const args: Record<string, unknown> = v.agent !== undefined ? { agent: v.agent } : {};
      return async (call, org) => {
        const p = payload((await call1(call, org, "skills_list", args)).result);
        data(p, () => render(list(p)));
      };
    }
    if (sub === "read") {
      flags("agent");
      const [path] = rest(2, 1, 1, "skills read PATH [--agent P]");
      const args: Record<string, unknown> = { path };
      if (v.agent !== undefined) args.agent = v.agent;
      return async (call, org) => {
        const { result, text } = await call1(call, org, "skill_read", args);
        // A file's text is never parsed (a .json skill file stays a string); only a directory listing, {entries:[…]}, is.
        let p: unknown = text ?? result.content;
        if (text !== undefined) {
          try {
            const j = JSON.parse(text);
            if (isObj(j) && Array.isArray(j.entries)) p = j;
          } catch {}
        }
        if (json) return data(p, () => "");
        if (typeof p === "string") raw(io, p, true);
        else print(io, false, p, () => render(list(p)));
      };
    }
    throw usage("usage: olympus skills list|read");
  }

  if (cmd === "blueprint") {
    if (sub !== "show") throw usage("usage: olympus blueprint show");
    flags();
    rest(2, 0, 0, "blueprint show");
    return async (call, org) => {
      const p = payload((await call1(call, org, "blueprint_read", {})).result);
      data(p, () => {
        if (!isObj(p)) return render(p);
        const pairs: [string, string | null][] = [];
        for (const [k, x] of Object.entries(p)) {
          if (k === "document") continue;
          if (k === "draft") pairs.push([k, x ? "yes" : "no"]);
          else if (k === "saved_by" && isObj(x)) for (const f of ["name", "via", "at"]) pairs.push([`saved_by.${f}`, x[f] === undefined ? null : String(x[f])]);
          else pairs.push([k, x === null || x === undefined ? null : typeof x === "object" ? JSON.stringify(x) : String(x)]);
        }
        const head = keyValue(pairs);
        return p.document === undefined ? head : `${head}\n\n${clean(JSON.stringify(p.document, null, 2), true)}`;
      });
    };
  }

  throw usage(`unknown command: ${pos.join(" ")}`);
}
