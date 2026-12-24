import { defineConfig } from "vite";

// Relative asset paths, so the site works at any address (GitHub Pages, a school server, or opened offline).
export default defineConfig({
  base: process.env.BASE_PATH ?? "./",
  worker: { format: "es" },
  build: { target: "es2022", sourcemap: true },
  test: { include: ["tests/**/*.test.ts"] },
});
