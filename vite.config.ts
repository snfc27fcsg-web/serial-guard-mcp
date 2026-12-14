import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig({
  root: path.resolve(import.meta.dirname, "ui"),
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("@wokwi")) return "vendor-wokwi";
          if (id.includes("@xterm")) return "vendor-xterm";
          if (id.includes("uplot")) return "vendor-uplot";
          if (id.includes("lucide-react")) return "vendor-icons";
          return "vendor-core";
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:3456",
      "/mcp": "http://localhost:3456",
      "/metrics": "http://localhost:3456",
      "/health": "http://localhost:3456",
      "/openapi.json": "http://localhost:3456",
      "/docs": "http://localhost:3456",
      "/ws": {
        target: "ws://localhost:3456",
        ws: true,
      },
    },
  },
});
