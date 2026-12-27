import { defineConfig } from "vitest/config";

export default defineConfig({
  // The UI's Karma/Jasmine specs are not run by Vitest.
  test: { include: ["src/**/*.test.ts"] },
});
