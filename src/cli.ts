import { Command } from "@commander-js/extra-typings";
import { dismissCommand } from "./commands/dismiss.js";
import { reviewCommand } from "./commands/review.js";
import { withSignals } from "./commands/signals.js";
import type { ReviewDeps } from "./core/review.js";
import { VERSION } from "./index.js";

/** The CLI's collaborators; tests replace them (ADR-001 D7). */
export interface CliDeps {
  readonly cwd?: string;
  readonly out?: (text: string) => void;
  readonly err?: (text: string) => void;
  readonly exit?: (code: number) => void;
  /** `runReview`'s collaborators, the reviewer factory included. */
  readonly review?: Partial<ReviewDeps>;
}

function notImplemented(name: string): never {
  console.error(`spiral-review ${name}: not implemented yet`);
  process.exit(1);
}

export function createProgram(deps: CliDeps = {}): Command {
  const io = {
    cwd: deps.cwd ?? process.cwd(),
    out:
      deps.out ??
      ((text: string) => {
        process.stdout.write(`${text}\n`);
      }),
    err:
      deps.err ??
      ((text: string) => {
        process.stderr.write(`${text}\n`);
      }),
  };
  const exit =
    deps.exit ??
    ((code: number) => {
      process.exitCode = code;
    });

  const program = new Command()
    .name("spiral-review")
    .description(
      "Risk-tiered, budget-aware, multi-model code review around your coding agent",
    )
    .version(VERSION);

  program
    .command("init")
    .description("Check prerequisites and install the coding-agent integration")
    .action(() => {
      notImplemented("init");
    });

  program
    .command("review")
    .description("Review the current branch against its base")
    .option("--base <ref>", "base ref (default: the remote's default branch)")
    .option("--json", "print the result as JSON")
    .action(async (options) => {
      exit(
        await withSignals((signal) =>
          reviewCommand(options, { ...deps.review, ...io, signal }),
        ),
      );
    });

  program
    .command("dismiss")
    .description("Stop a finding blocking on the current branch")
    .argument("<id>", "the finding's ID, like F-1a2b3c")
    .argument("<reason>", "why the finding is wrong")
    .action(async (id, reason) => {
      exit(await dismissCommand(id, reason, io));
    });

  program
    .command("hook")
    .description(
      "Entry point for coding-agent hooks (not meant to be run by hand)",
    )
    .action(() => {
      // Never fail closed (north star R7): a stub hook must let the agent's turn end.
    });

  program
    .command("pr")
    .description("Review a pull request and post the digest")
    .option("--create", "review the branch, then open the PR")
    .action(() => {
      notImplemented("pr");
    });

  program
    .command("stats")
    .description("Show accepted/rejected findings per lens and model")
    .action(() => {
      notImplemented("stats");
    });

  return program;
}
