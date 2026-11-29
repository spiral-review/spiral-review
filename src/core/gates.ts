// Gates: the reviewed repo's lint, types and tests commands, run before any review.
import { spawn } from "node:child_process";

/** Lines of output kept from a failing gate. */
export const TAIL_LINES = 50;
/** Characters kept at most, for very long lines. */
export const TAIL_CHARS = 8_000;
const KEEP_BYTES = 64 * 1024;
/** setTimeout's largest delay; a larger one fires at once. */
const MAX_DELAY_MS = 2 ** 31 - 1;
/** Wait for the pipes after the shell exits. */
const DRAIN_MS = 200;

export type GateResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /** The failing command, as configured. */
      readonly command: string;
      /** Null when killed by a signal (a timeout included). */
      readonly exitCode: number | null;
      readonly timedOut: boolean;
      /** Last lines of stdout and stderr, interleaved. */
      readonly tail: string;
    };

export interface GateOptions {
  /** The repo root. */
  readonly cwd: string;
  /** Per command; the command and its children are killed past it. */
  readonly timeoutMs: number;
  /** Aborting kills the running command's group; `runGates` then rejects with the signal's reason. */
  readonly signal?: AbortSignal;
}

/** Runs the commands in order and stops at the first failure. Rejects only when a command can't be started or on abort. */
export async function runGates(
  commands: readonly string[],
  options: GateOptions,
): Promise<GateResult> {
  for (const command of commands) {
    options.signal?.throwIfAborted();
    const run = await runOne(command, options);
    if (run.exitCode !== 0 || run.timedOut)
      return { ok: false, command, ...run };
  }
  return { ok: true };
}

interface Run {
  exitCode: number | null;
  timedOut: boolean;
  tail: string;
}

function runOne(command: string, { cwd, timeoutMs, signal }: GateOptions) {
  return new Promise<Run>((resolve, reject) => {
    // Own process group, so a timeout kills the command's children too.
    const proc = spawn(command, {
      cwd,
      shell: true,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let kept = Buffer.alloc(0);
    const keep = (chunk: Buffer) => {
      kept = Buffer.concat([kept, chunk]);
      if (kept.length > KEEP_BYTES) kept = kept.subarray(-KEEP_BYTES);
    };
    proc.stdout.on("data", keep);
    proc.stderr.on("data", keep);

    // A process outside the group may hold the pipes open: stop reading.
    const stop = () => {
      killGroup(proc.pid);
      proc.stdout.destroy();
      proc.stderr.destroy();
    };
    let timedOut = false;
    let drain: NodeJS.Timeout | undefined;
    const timer = setTimeout(
      () => {
        timedOut = true;
        stop();
      },
      Math.min(timeoutMs, MAX_DELAY_MS),
    );

    const abort = () => {
      stop();
    };
    signal?.addEventListener("abort", abort, { once: true });

    proc.on("error", (error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(error);
    });
    // The shell's exit ends the gate; what it left running in its group is
    // killed, and the output already written is still read.
    proc.on("exit", () => {
      clearTimeout(timer);
      killGroup(proc.pid);
      drain = setTimeout(stop, DRAIN_MS);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(drain);
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) {
        reject(signal.reason as Error);
        return;
      }
      resolve({
        exitCode: timedOut ? null : code,
        timedOut,
        tail: tailOf(kept.toString("utf8")),
      });
    });
  });
}

function killGroup(pid: number | undefined) {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

function tailOf(output: string): string {
  const lines = output.split("\n");
  const end = output.endsWith("\n") ? lines.length - 1 : lines.length;
  return lines
    .slice(Math.max(0, end - TAIL_LINES))
    .join("\n")
    .slice(0, TAIL_CHARS);
}
