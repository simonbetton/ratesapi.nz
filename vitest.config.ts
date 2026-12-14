import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/api/test/**/*.oracle.ts"],
    env: { LOG_LEVEL: "silent" },
  },
});
