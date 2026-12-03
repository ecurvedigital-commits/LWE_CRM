import process from "node:process";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const hostingerBuild = process.env.LWE_HOSTINGER_BUILD === "1";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // In development, /api and /socket.io can also be proxied to the backend.
    proxy: { "/socket.io": { target: "http://localhost:4000", ws: true } },
  },
  build: {
    outDir: hostingerBuild ? "../backend/public" : "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 900,
  },
  test: { environment: "jsdom", include: ["src/**/*.test.{js,jsx}"] },
});
