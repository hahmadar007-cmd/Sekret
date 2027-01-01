import { defineConfig } from "vite";
const proxy = {
  "/api": { target:"http://127.0.0.1:3000", changeOrigin:false },
  "/ws": { target: "ws://127.0.0.1:3000", ws: true, changeOrigin:false },
  "/health": "http://127.0.0.1:3000",
};
export default defineConfig({ server: { proxy }, preview: { proxy } });
