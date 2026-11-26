import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// `npm run build` writes the app to ../web/dist, which FastAPI (api.py) serves on port 8765.
// `npm run dev` serves it on 5173 with hot reload and proxies API calls to the backend on 8765.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  build: { outDir: "../web/dist", emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: {
    port: 5173,
    proxy: { "/api": "http://127.0.0.1:8765", "/letters": "http://127.0.0.1:8765", "/health": "http://127.0.0.1:8765" },
  },
});
