import { defineConfig } from "vitest/config";

export default defineConfig({
  // The UI has its own tests, which `ng test` runs.
  test: { include: ["src/**/*.test.ts"] },
});
