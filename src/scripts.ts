import { usage, type Io } from "./core";
import type { Plan } from "./tasks";

type Opts = Record<string, unknown>;

// pos = the words after "scripts" (subcommand first, e.g. ["run", PATH, ...args]); cli.ts strips "scripts".
export function scriptsPlan(pos: string[], v: Opts, io: Io, json: boolean, now: () => number, signal: AbortSignal = new AbortController().signal): Plan {
  throw usage("not implemented");
}
