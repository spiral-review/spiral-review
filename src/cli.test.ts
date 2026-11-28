import { describe, expect, it } from "vitest";
import { createProgram } from "./cli.js";
import { VERSION } from "./index.js";

describe("cli", () => {
  it("exposes the planned commands", () => {
    const names = createProgram().commands.map((c) => c.name());
    expect(names).toEqual(["init", "review", "dismiss", "hook", "pr", "stats"]);
  });

  it("review takes --base and --json", () => {
    const review = createProgram().commands.find((c) => c.name() === "review");
    expect(review?.options.map((o) => o.long)).toEqual(["--base", "--json"]);
  });

  it("reports the package version", () => {
    expect(createProgram().version()).toBe(VERSION);
  });

  it("hook succeeds as a no-op", async () => {
    await expect(
      createProgram().parseAsync(["hook"], { from: "user" }),
    ).resolves.toBeDefined();
  });
});
