import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["scripts/**/*.test.ts", "realm-patch.test.ts", "admin-api.test.ts", "demo-app.test.ts", "relying-party.test.ts"],
    restoreMocks: true,
  },
});
