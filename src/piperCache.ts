// Writes Piper voice models into OPFS before @mintplex-labs/piper-tts-web loads them (#282).
// The library's own writeBlob swallows errors (createWritable fails silently in some webviews), and its
// readBlob only looks in OPFS at piper/<last URL segment>; writing there with the same names makes it skip
// the download on the next launch. Sync access handles are the worker-safe write path, with createWritable
// as fallback.
import { HF_BASE, PATH_MAP } from "@mintplex-labs/piper-tts-web";

type SyncAccess = {
  write(data: Uint8Array, options?: { at?: number }): number;
  truncate?(size: number): void;
  flush?(): void;
  close(): void;
};
type Writable = {
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
  truncate?(size: number): Promise<void>;
  close(): Promise<void>;
};
type FileHandle = {
  getFile(): Promise<{ size: number }>;
  createSyncAccessHandle?(): Promise<SyncAccess>;
  createWritable?(): Promise<Writable>;
};
type DirHandle = {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandle>;
  removeEntry?(name: string): Promise<void>;
};
type FetchLike = (url: string) => Promise<Response>;
export type EnsureOptions = {
  /** OPFS root directory; defaults to navigator.storage.getDirectory(). */
  dir?: DirHandle;
  /** Defaults to globalThis.fetch. */
  fetch?: FetchLike;
  /** 0..1 of the model (.onnx) download, like the library's progress callback. */
  onProgress?: (p: number) => void;
};

const DIR = "piper";
// Exactly the library's naming (last URL segment), so its readBlob gets a hit.
const fileName = (url: string) => url.split("/").pop()!;

type Sink = {
  write(chunk: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
  discard(): Promise<void>;
};

async function openWritable(file: FileHandle): Promise<Sink> {
  if (typeof file.createWritable !== "function") throw new Error("OPFS file handle has no writable path");
  const w = await file.createWritable();
  return {
    write: (chunk) => w.write(chunk),
    close: () => w.close(),
    discard: async () => {
      try { await w.truncate?.(0); } finally { await w.close().catch(() => {}); }
    },
  };
}

async function openSink(file: FileHandle): Promise<Sink> {
  if (typeof file.createSyncAccessHandle === "function") {
    let h: SyncAccess;
    try { h = await file.createSyncAccessHandle(); }
    catch { return openWritable(file); }
    let at = 0;
    return {
      async write(chunk) {
        let off = 0;
        while (off < chunk.length) {
          const n = h.write(off ? chunk.subarray(off) : chunk, { at: at + off });
          if (!(n > 0)) throw new Error("short write");
          off += n;
        }
        at += chunk.length;
      },
      async close() {
        try { h.flush?.(); } finally { h.close(); }
      },
      async discard() {
        try { h.truncate?.(0); } finally { h.close(); }
      },
    };
  }
  return openWritable(file);
}

async function cachedSize(dir: DirHandle, name: string): Promise<number> {
  try {
    return (await (await dir.getFileHandle(name)).getFile()).size;
  } catch {
    return 0; // missing (or unreadable): treat as a miss and overwrite
  }
}

async function cacheFile(
  url: string,
  dir: DirHandle,
  doFetch: FetchLike,
  onProgress?: (loaded: number, total: number) => void,
) {
  const name = fileName(url);
  if (await cachedSize(dir, name) > 0) return;
  const res = await doFetch(url);
  if (!res.ok) throw new Error(`Failed to cache ${name}: HTTP ${res.status}`);
  const file = await dir.getFileHandle(name, { create: true });
  const sink = await openSink(file);
  const total = +(res.headers.get("Content-Length") ?? 0);
  let loaded = 0;
  try {
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.length) continue;
        await sink.write(value);
        loaded += value.length;
        if (total > 0) onProgress?.(loaded, total);
      }
    } else {
      const buf = new Uint8Array(await res.arrayBuffer());
      await sink.write(buf);
      loaded = buf.length;
      if (total > 0) onProgress?.(loaded, total);
    }
    await sink.close();
  } catch (e) {
    await sink.discard().catch(() => {});
    await dir.removeEntry?.(name).catch(() => {});
    throw new Error(`Failed to cache ${name}: ${String((e as Error)?.message ?? e)}`);
  }
}

/** Makes sure both Piper files for `voiceId` are in OPFS so the library's readBlob hits them. Throws on failure. */
export async function ensurePiperModel(voiceId: string, opts: EnsureOptions = {}): Promise<void> {
  const path = (PATH_MAP as Record<string, string>)[voiceId];
  if (!path) throw new Error(`Unknown Piper voice: ${voiceId}`);
  const root = opts.dir ?? await navigator.storage.getDirectory();
  const doFetch = opts.fetch ?? ((url: string) => globalThis.fetch(url));
  const dir = await root.getDirectoryHandle(DIR, { create: true });
  const urls = [`${HF_BASE}/${path}.json`, `${HF_BASE}/${path}`];
  for (const url of urls) {
    // The library only reports progress for the model file, not its config.
    const progress = url.endsWith(".json") ? undefined : (loaded: number, total: number) => opts.onProgress?.(loaded / total);
    await cacheFile(url, dir, doFetch, progress);
  }
}
