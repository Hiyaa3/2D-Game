import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Builds sim-cli once if it isn't built yet (the raid tests run it).
    globalSetup: ["./test/globalSetup.ts"],
  },
});
