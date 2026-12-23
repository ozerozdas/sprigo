import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import { createRequire } from "node:module";
// @ts-expect-error type error without @types/node package
import { dirname, resolve } from "node:path";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;
// Kokoro's onnxruntime-web is the nested version transformers.js pins (the root one is Piper's 1.18). Resolve it from
// that dependency chain so the worker bundles the exact wasm it asks for, not a hard-coded pnpm store path.
const require = createRequire(import.meta.url);
const transformersRequire = createRequire(
  createRequire(require.resolve("kokoro-js")).resolve("@huggingface/transformers"),
);
const kokoroOrtWasm = resolve(dirname(transformersRequire.resolve("onnxruntime-web")), "ort-wasm-simd-threaded.jsep.wasm");

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react()],
  resolve: { alias: [{ find: /^@kokoro-ort-wasm\?url$/, replacement: `${kokoroOrtWasm}?url` }] },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || "127.0.0.1", // not "localhost": that binds ::1 only, and tailscale serve dials 127.0.0.1
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
    // 4. phone spike (docs/MOBILE.md): `tailscale serve` reaches this dev server; Ollama is same-origin under /ollama.
    // Origin is dropped because Ollama refuses origins it doesn't know.
    allowedHosts: [".ts.net"],
    proxy: {
      "/ollama": {
        target: "http://127.0.0.1:11434",
        rewrite: (p: string) => p.replace(/^\/ollama/, ""),
        configure: (proxy: any) => proxy.on("proxyReq", (req: any) => req.removeHeader("origin")),
      },
    },
  },
}));
