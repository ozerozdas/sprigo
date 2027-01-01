// Kokoro runs here so onnx inference never blocks the UI thread (it froze the app for seconds per line).
// In: { type: "load" } | { type: "speak", id, text, voice } | { type: "cancel" }
// Out: progress/ready/error for load; chunk (one sentence)/end/error with the speak id.
import ortWasm from "@kokoro-ort-wasm?url";
import { completeDownload, KOKORO_CORE_FILES, KOKORO_MODEL } from "./ttsDownloads";

type KokoroModule = typeof import("kokoro-js");
type Kokoro = KokoroModule["KokoroTTS"]["prototype"];

const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);
let tts: Promise<Kokoro> | undefined;
let lib: KokoroModule | undefined;
let current = 0; // speak id being generated; a newer speak or a cancel drops the rest of the old one

function load() {
  return (tts ??= (async () => {
    const { KokoroTTS, env } = (lib = await import("kokoro-js"));
    // Ship onnxruntime's wasm with the app instead of transformers.js's jsdelivr default (the CSP allows no CDN;
    // see vite.config.ts for the resolved onnxruntime-web file).
    // Keep this an object: a string wasmPaths is a prefix and would also fetch the .mjs loader side-file, which we
    // do not ship; `wasm` overrides only the bundled binary. kokoro's shipped types resolve onnxruntime-common 1.18
    // (the file-map shape), but the runtime it bundles is 1.22, whose wasmPaths accepts `{ wasm }` (see web/lib/wasm
    // in onnxruntime-web 1.22).
    env.wasmPaths = { wasm: ortWasm } as unknown as typeof env.wasmPaths;
    const files: Record<string, [number, number]> = {};
    const progress_callback = (e: { status: string; file?: string; loaded?: number; total?: number }) => {
      if (e.status !== "progress" || !e.file || !e.total) return;
      files[e.file] = [e.loaded ?? 0, e.total];
      const all = Object.values(files);
      post({ type: "progress", p: all.reduce((n, f) => n + f[0], 0) / all.reduce((n, f) => n + f[1], 0) });
    };
    // ponytail: wasm only; kokoro-js wants fp32 (~320 MB) on webgpu, q8 keeps the download at ~90 MB
    return KokoroTTS.from_pretrained(KOKORO_MODEL, { dtype: "q8", device: "wasm", progress_callback });
  })().catch(async (e) => {
    tts = undefined;
    // On an initialization failure, invalidate only cache entries with demonstrably incomplete bytes.
    try {
      const cache = await globalThis.caches?.open("transformers-cache");
      if (cache) for (const url of KOKORO_CORE_FILES) {
        const file = await cache.match(url);
        if (file && !completeDownload((await file.arrayBuffer()).byteLength, file.headers.get("content-length"))) await cache.delete(url);
      }
    } catch { /* retain the original load error */ }
    throw e;
  }));
}

self.onmessage = async ({ data: m }: MessageEvent) => {
  if (m.type === "load") load().then(() => post({ type: "ready" }), (e) => post({ type: "error", message: String(e?.message ?? e) }));
  else if (m.type === "cancel") current = 0;
  else if (m.type === "speak") {
    current = m.id;
    try {
      const k = await load();
      // kokoro-js 1.2.1 never closes the splitter it makes for a string, so the last sentence would hang; hand it a closed one.
      const text = new lib!.TextSplitterStream();
      text.push(m.text);
      text.close();
      for await (const { audio } of k.stream(text, { voice: m.voice, speed: m.speed ?? 1 })) {
        if (current !== m.id) return;
        const a = audio.audio as Float32Array;
        post({ type: "chunk", id: m.id, audio: a, rate: audio.sampling_rate }, [a.buffer]);
        await new Promise((r) => setTimeout(r)); // let a cancel or a newer speak in between sentences
      }
      if (current === m.id) post({ type: "end", id: m.id });
    } catch (e) {
      post({ type: "error", id: m.id, message: String((e as Error)?.message ?? e) });
    }
  }
};
