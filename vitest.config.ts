import { configDefaults, defineConfig } from "vitest/config";

// Nested worktrees hold other copies of the repo.
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, ".worktrees/**", ".claude/**"] },
});
