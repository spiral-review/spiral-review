// Gates: the reviewed repo's lint, types and tests commands, run before any review.
import { spawn } from "node:child_process";

/** Lines of output kept from a failing gate. */
export const TAIL_LINES = 50;
/** Characters kept at most, for very long lines. */
export const TAIL_CHARS = 8_000;
const KEEP_BYTES = 64 * 1024;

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
}

/** Runs the commands in order and stops at the first failure. Rejects only when a command can't be started. */
export async function runGates(
  commands: readonly string[],
  options: GateOptions,
): Promise<GateResult> {
  for (const command of commands) {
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

function runOne(command: string, { cwd, timeoutMs }: GateOptions) {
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

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(proc.pid);
      // A process outside the group may still hold the pipes open.
      proc.stdout.destroy();
      proc.stderr.destroy();
    }, timeoutMs);

    proc.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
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
    .slice(-TAIL_CHARS);
}
