import { defineConfig } from "vite-plus";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/trpc": "http://127.0.0.1:8700", "/api": "http://127.0.0.1:8700" } },
});
