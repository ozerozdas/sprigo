import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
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
const transformersEntry = createRequire(require.resolve("kokoro-js")).resolve("@huggingface/transformers");
const transformersRequire = createRequire(transformersEntry);
const transformersPkg = JSON.parse(readFileSync(resolve(dirname(transformersEntry), "..", "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
};
const ortEntry = transformersRequire.resolve("onnxruntime-web");
const ortDir = dirname(ortEntry);
const ortPkg = JSON.parse(readFileSync(resolve(ortDir, "..", "package.json"), "utf8")) as { version?: string };
const declaredOrt = transformersPkg.dependencies?.["onnxruntime-web"]?.trim();
const ortVersion = ortPkg.version;
if (!declaredOrt || !ortVersion) {
  throw new Error(
    `Kokoro's onnxruntime-web ${ortVersion ?? "unknown"} does not match the version @huggingface/transformers declares (${declaredOrt ?? "missing"}); update the wasm alias before building.`,
  );
}
// The alias below resolves onnxruntime-web's wasm from the installed package, so only its package version is
// checked: the paired JS glue ships in that same version and is not verified here. An exact pin is compared as-is;
// a range is checked only when a semver implementation already resolves at build time (semver is not a direct
// dependency), otherwise the check is skipped with a warning instead of blocking the build.
const exactOrt = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(declaredOrt);
if (exactOrt) {
  if (ortVersion !== declaredOrt.replace(/^v/, "")) {
    throw new Error(
      `Kokoro's onnxruntime-web ${ortVersion} does not match the version @huggingface/transformers declares (${declaredOrt}); update the wasm alias before building.`,
    );
  }
} else {
  let semver: { satisfies(version: string, range: string): boolean } | undefined;
  try {
    semver = require("semver") as { satisfies(version: string, range: string): boolean };
  } catch {
    console.warn(
      `[kokoro-ort] @huggingface/transformers declares onnxruntime-web ${declaredOrt}; semver is not resolvable, so the check against installed ${ortVersion} was skipped.`,
    );
  }
  if (semver && !semver.satisfies(ortVersion, declaredOrt)) {
    throw new Error(
      `Kokoro's onnxruntime-web ${ortVersion} does not satisfy the range @huggingface/transformers declares (${declaredOrt}); update the wasm alias before building.`,
    );
  }
}
const kokoroOrtWasm = resolve(ortDir, "ort-wasm-simd-threaded.jsep.wasm");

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
