import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const frontendDir = path.dirname(fileURLToPath(import.meta.url));

function readAppVersion(): string {
  try {
    const raw = fs.readFileSync(path.resolve(frontendDir, "../VERSION"), "utf8");
    return raw.trim().replace(/^v/i, "") || "dev";
  } catch {
    return "dev";
  }
}

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(readAppVersion()),
  },
  cacheDir: path.resolve(frontendDir, "../data/cache/vite"),
  resolve: {
    alias: {
      "@": path.resolve(frontendDir, "src"),
      "@design-system": path.resolve(frontendDir, "design-system"),
    },
  },
  build: {
    // 富文本编辑器（TavernEditPage）仅编辑路由懒加载，约 575 kB；阈值留出合理余量。
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      output: {
        codeSplitting: {
          // leaflet 没有外部依赖，单独成组不会牵连首屏包；其余页面交由按路由懒加载自动拆分。
          groups: [
            {
              name: "leaflet",
              test: /node_modules[\\/]leaflet/,
            },
          ],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: Number(process.env.VITE_DEV_PORT || 6131),
    proxy: {
      "/api": {
        target: process.env.VITE_API_PROXY || "http://127.0.0.1:6130",
        changeOrigin: true,
        ws: true,
      },
      "/uploads": {
        target: process.env.VITE_API_PROXY || "http://127.0.0.1:6130",
        changeOrigin: true,
      },
      "/health": {
        target: process.env.VITE_API_PROXY || "http://127.0.0.1:6130",
        changeOrigin: true,
      },
    },
  },
});
