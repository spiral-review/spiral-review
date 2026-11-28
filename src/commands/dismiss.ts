// `spiral-review dismiss <id> "<reason>"`: the finding stops blocking on the current branch (ADR-003 D5).
import { currentBranch, runGit } from "../core/git.js";
import { openState } from "../core/state.js";

export interface DismissCommandDeps {
  /** Any directory in the repo; state lives at its top level. */
  readonly cwd: string;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
}

/** A finding ID as `findingId` makes it. */
export const FINDING_ID = /^F-[0-9a-f]{6}$/;

/** Returns the exit code: 0 when saved, else 1 with one line on stderr. */
export async function dismissCommand(
  id: string,
  reason: string,
  { cwd, out, err }: DismissCommandDeps,
): Promise<number> {
  const fail = (line: string) => {
    err(`spiral-review dismiss: ${line}`);
    return 1;
  };
  if (!FINDING_ID.test(id))
    return fail(`not a finding ID: ${JSON.stringify(id)} (like F-1a2b3c)`);
  const why = reason.trim();
  if (why === "") return fail("the reason must not be empty");

  let root: string;
  try {
    root = (await runGit(["rev-parse", "--show-toplevel"], cwd))
      .toString()
      .trim();
  } catch {
    return fail("not in a git repository");
  }
  const branch = await currentBranch(root);
  if (branch === undefined)
    return fail("HEAD is detached; dismissals are per branch");
  try {
    await openState(root).addDismissal(branch, {
      id,
      reason: why,
    });
  } catch (error) {
    return fail(`could not save: ${String(error).split("\n")[0] ?? ""}`);
  }
  out(`spiral-review: dismissed ${id} on ${branch}`);
  return 0;
}
