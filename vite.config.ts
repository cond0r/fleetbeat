import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: { printWidth: 120, ignorePatterns: ["**/*.md", "**/*.json", "**/*.html", "**/*.css", "**/*.yml", "**/*.yaml"] },
  lint: { options: { typeAware: true, typeCheck: true } },
  test: { include: ["packages/*/test/*.test.ts", "apps/*/test/*.test.ts"] },
});
