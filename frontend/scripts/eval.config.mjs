import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["eval/run.mjs"], testTimeout: 1800000, silent: false },
});
