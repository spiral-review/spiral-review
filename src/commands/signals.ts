// SIGINT/SIGTERM abort a command's work; gates run in their own process group, so they must be killed through the signal.
import { constants } from "node:os";

/** The abort reason when a signal interrupts a command. */
export class Interrupted extends Error {
  override readonly name = "Interrupted";
  /** 128 + the signal's number, as a shell reports it. */
  readonly exitCode: number;

  constructor(readonly signal: "SIGINT" | "SIGTERM") {
    super(`interrupted by ${signal}`);
    this.exitCode = 128 + constants.signals[signal];
  }
}

/** Exit code of an aborted command. */
export const interruptedCode = (signal: AbortSignal): number =>
  signal.reason instanceof Interrupted ? signal.reason.exitCode : 130;

/** Runs `fn` with a signal aborted by the first SIGINT or SIGTERM; a second one gets Node's default (exit). */
export async function withSignals<T>(
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const onSignal = (signal: "SIGINT" | "SIGTERM") => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    controller.abort(new Interrupted(signal));
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    return await fn(controller.signal);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}
