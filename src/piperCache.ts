// Writes Piper voice models into OPFS before @mintplex-labs/piper-tts-web loads them (#282).
// The library's own writeBlob swallows errors (createWritable fails silently in some webviews), and its
// readBlob only looks in OPFS at piper/<last URL segment>; writing there with the same names makes it skip
// the download on the next launch. Sync access handles are the worker-safe write path, with createWritable
// as fallback. Each file gets a `<name>.ok` sidecar holding its byte length, written only after the data file
// is closed and its size read back; a missing or mismatched sidecar means an interrupted write and a re-download.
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
type StoredFile = { size: number; text?(): Promise<string> };
type FileHandle = {
  getFile(): Promise<StoredFile>;
  createSyncAccessHandle?(): Promise<SyncAccess>;
  createWritable?(): Promise<Writable>;
};
type DirHandle = {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandle>;
  removeEntry?(name: string): Promise<void>;
};
type FetchLike = (url: string) => Promise<Response>;
export type PiperCacheDiagnostics = {
  step: "getDirectory" | "getDirectoryHandle" | "getFileHandle" | "fetch" | "write";
  file?: string;
  existingSize: number | null;
};
type CacheError = Error & { diagnostics: PiperCacheDiagnostics };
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
const encoder = new TextEncoder();

function failure(
  step: PiperCacheDiagnostics["step"],
  cause: unknown,
  file?: string,
  existingSize: number | null = null,
): CacheError {
  const why = String((cause as Error)?.message ?? cause);
  const existing = file ? ` (existing ${existingSize === null ? "none" : `${existingSize} bytes`})` : "";
  const err = new Error(`${file ? `Failed to cache ${file}` : "Piper model cache failed"} at ${step}${existing}: ${why}`) as CacheError;
  err.diagnostics = { step, file, existingSize };
  return err;
}

type Sink = {
  write(chunk: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
  discard(): Promise<void>;
};

async function openWritable(file: FileHandle): Promise<Sink> {
  if (typeof file.createWritable !== "function") throw new Error("OPFS file handle has no writable path");
  const w = await file.createWritable();
  try { await w.truncate?.(0); } catch (e) { await w.close().catch(() => {}); throw e; }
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
    try { h.truncate?.(0); } catch (e) { try { h.close(); } catch { /* already closed */ } throw e; }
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

/** The cached file's current size and valid sidecar length (both null when missing/unreadable). */
async function probe(dir: DirHandle, name: string): Promise<{ existing: number | null; ok: number | null; hit: boolean }> {
  let existing: number | null = null;
  let ok: number | null = null;
  try { existing = (await (await dir.getFileHandle(name)).getFile()).size; } catch { /* missing or unreadable */ }
  try {
    const digits = (await (await (await dir.getFileHandle(`${name}.ok`)).getFile()).text?.())?.trim() ?? "";
    if (/^\d+$/.test(digits)) {
      const n = Number(digits);
      if (Number.isSafeInteger(n)) ok = n;
    }
  } catch { /* missing or unreadable: treat as a miss */ }
  return { existing, ok, hit: existing !== null && existing > 0 && ok === existing };
}

/** Writes `<name>.ok` with the byte length, only after the data file was closed and verified. */
async function writeSidecar(dir: DirHandle, name: string, length: number) {
  const file = await dir.getFileHandle(`${name}.ok`, { create: true });
  const sink = await openSink(file);
  try {
    await sink.write(encoder.encode(String(length)));
    await sink.close();
  } catch (e) {
    await sink.discard().catch(() => {});
    throw e;
  }
}

async function cacheFile(
  url: string,
  dir: DirHandle,
  doFetch: FetchLike,
  onProgress?: (loaded: number, total: number) => void,
) {
  const name = fileName(url);
  const { existing, ok, hit } = await probe(dir, name);
  if (hit) return;
  // A miss is rewritten from scratch: drop any stale sidecar first so a crash mid-write can never validate it.
  if (ok !== null) {
    try {
      if (!dir.removeEntry) throw new Error("OPFS directory handle has no removeEntry");
      await dir.removeEntry(`${name}.ok`);
    } catch (e) {
      throw failure("write", e, name, existing);
    }
  }
  let res: Response;
  try { res = await doFetch(url); }
  catch (e) { throw failure("fetch", e, name, existing); }
  if (!res.ok) throw failure("fetch", new Error(`HTTP ${res.status}`), name, existing);
  let file: FileHandle;
  try { file = await dir.getFileHandle(name, { create: true }); }
  catch (e) { throw failure("getFileHandle", e, name, existing); }
  let sink: Sink;
  try { sink = await openSink(file); }
  catch (e) { throw failure("write", e, name, existing); }
  const total = +(res.headers.get("Content-Length") ?? 0);
  let loaded = 0;
  let closed = false;
  let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;
  try {
    if (res.body) {
      reader = res.body.getReader();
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
    if (!loaded || (url.endsWith(".onnx") && !res.headers.get("Content-Encoding") && total > loaded)) {
      throw new Error(`incomplete model download: received ${loaded} of ${total || "unknown"} bytes`);
    }
    await sink.close();
    closed = true;
    const size = (await file.getFile()).size;
    if (size !== loaded) throw new Error(`read-back size ${size} does not match ${loaded} bytes written`);
    await writeSidecar(dir, name, loaded);
  } catch (e) {
    await reader?.cancel().catch(() => {});
    if (!closed) await sink.discard().catch(() => {});
    await dir.removeEntry?.(name).catch(() => {});
    await dir.removeEntry?.(`${name}.ok`).catch(() => {});
    throw e instanceof Error && "diagnostics" in e ? e : failure("write", e, name, existing);
  }
}

/** The two Hugging Face URLs the library fetches for `voiceId` (config first, then the model). */
export function piperUrls(voiceId: string): [string, string] {
  const path = (PATH_MAP as Record<string, string>)[voiceId];
  if (!path) throw new Error(`Unknown Piper voice: ${voiceId}`);
  return [`${HF_BASE}/${path}.json`, `${HF_BASE}/${path}`];
}

/** A metadata-only check. Opening a missing cache never creates files or directories. */
export async function cachedPiperFiles(voiceId: string, root?: DirHandle): Promise<boolean[]> {
  const urls = piperUrls(voiceId);
  try {
    const dir = await (root ?? await navigator.storage.getDirectory()).getDirectoryHandle(DIR);
    return await Promise.all(urls.map(async (url) => (await probe(dir, fileName(url))).hit));
  } catch {
    return urls.map(() => false);
  }
}

/** A fetch that answers `files` (by exact URL) from memory and passes everything else to `inner`.
 *  The desktop app reads the voice from disk (#282) and hands it to the library this way, since its readBlob only knows OPFS. */
export function servedFetch(files: Record<string, ArrayBuffer>, inner: typeof fetch): typeof fetch {
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = files[url];
    if (!body) return inner(input, init);
    return Promise.resolve(new Response(body, { headers: { "Content-Length": String(body.byteLength) } }));
  };
}

/** Makes sure both Piper files for `voiceId` are in OPFS so the library's readBlob hits them. Throws on failure. */
export async function ensurePiperModel(voiceId: string, opts: EnsureOptions = {}): Promise<void> {
  const path = (PATH_MAP as Record<string, string>)[voiceId];
  if (!path) throw new Error(`Unknown Piper voice: ${voiceId}`);
  let root!: DirHandle;
  try {
    if (opts.dir) root = opts.dir;
    else {
      const storage = globalThis.navigator?.storage;
      if (typeof storage?.getDirectory !== "function") throw new Error("OPFS is unavailable");
      root = await storage.getDirectory();
    }
  } catch (e) {
    throw failure("getDirectory", e);
  }
  const doFetch = opts.fetch ?? ((url: string) => globalThis.fetch(url));
  let dir!: DirHandle;
  try { dir = await root.getDirectoryHandle(DIR, { create: true }); }
  catch (e) { throw failure("getDirectoryHandle", e); }
  const urls = [`${HF_BASE}/${path}.json`, `${HF_BASE}/${path}`];
  for (const url of urls) {
    // The library only reports progress for the model file, not its config.
    const progress = url.endsWith(".json") ? undefined : (loaded: number, total: number) => opts.onProgress?.(Math.min(1, Math.max(0, loaded / total)));
    await cacheFile(url, dir, doFetch, progress);
  }
}
