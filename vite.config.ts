import { defineConfig } from "vite";

// GitHub Pages serves the site at https://<user>.github.io/ems-mcoo/, so assets live under /ems-mcoo/.
export default defineConfig({
  base: process.env.BASE_PATH ?? "/ems-mcoo/",
  worker: { format: "es" },
  build: { target: "es2022", sourcemap: true },
  test: { include: ["tests/**/*.test.ts"] },
});
