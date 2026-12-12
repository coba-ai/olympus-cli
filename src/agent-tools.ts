import { usage, type Io } from "./core";
import type { Plan } from "./tasks";

type Opts = Record<string, unknown>;

// pos = the full positionals, command word first (guide|tools|tool|memory|artifacts|skills|blueprint), then its args.
export function agentToolsPlan(pos: string[], v: Opts, io: Io, json: boolean, now: () => number, signal: AbortSignal = new AbortController().signal): Plan {
  throw usage("not implemented");
}
