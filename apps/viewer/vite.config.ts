import { defineConfig } from "vite-plus";
import react from "@vitejs/plugin-react";

const api = "http://127.0.0.1:8710";
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/tiles": api, "/api": api, "/collab": { target: api, ws: true } } },
});
