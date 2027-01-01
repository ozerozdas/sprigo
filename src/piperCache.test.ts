import { test } from "node:test";
import assert from "node:assert/strict";
import { HF_BASE, PATH_MAP } from "@mintplex-labs/piper-tts-web";
import { ensurePiperModel, piperUrls, servedFetch } from "./piperCache.ts";

const VOICE = "en_US-hfc_female-medium";
const path = (PATH_MAP as Record<string, string>)[VOICE];
const jsonUrl = `${HF_BASE}/${path}.json`;
const modelUrl = `${HF_BASE}/${path}`;
const jsonName = jsonUrl.split("/").at(-1)!;
const modelName = modelUrl.split("/").at(-1)!;
const bytes = (s: string) => new TextEncoder().encode(s);
const decoder = new TextDecoder();

type FakeOpts = { sync?: boolean; syncThrows?: boolean; failName?: string; sizeReport?: (name: string, actual: number) => number };

/** In-memory OPFS: one `piper` directory holding files by name. */
function fakeOpfs(opts: FakeOpts = {}) {
  const files = new Map<string, Uint8Array>();
  const stats = { syncWrites: 0, writableWrites: 0, removed: [] as string[] };
  const dir: any = {
    async getDirectoryHandle(name: string) {
      if (name === "piper") return dir;
      throw new Error(`NotFoundError: ${name}`);
    },
    async getFileHandle(name: string, o?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!o?.create) throw new Error(`NotFoundError: ${name}`);
        files.set(name, new Uint8Array());
      }
      const file: any = {
        async getFile() {
          const data = files.get(name)!;
          return { size: opts.sizeReport?.(name, data.length) ?? data.length, text: async () => decoder.decode(data) };
        },
      };
      if (opts.sync !== false) {
        file.createSyncAccessHandle = async () => {
          if (opts.syncThrows) throw new Error("sync handle unsupported");
          let data = files.get(name)!;
          return {
            write(chunk: Uint8Array, { at = 0 } = {}) {
              if (opts.failName === name) throw new Error("disk full");
              stats.syncWrites++;
              if (at + chunk.length > data.length) {
                const grown = new Uint8Array(at + chunk.length);
                grown.set(data);
                data = grown;
              }
              data.set(chunk, at);
              files.set(name, data);
              return chunk.length;
            },
            truncate(size: number) { data = data.slice(0, size); files.set(name, data); },
            flush() {},
            close() {},
          };
        };
      }
      file.createWritable = async () => {
        let data = files.get(name)!;
        return {
          async write(chunk: Uint8Array) {
            if (opts.failName === name) throw new Error("disk full");
            stats.writableWrites++;
            const next = new Uint8Array(data.length + chunk.length);
            next.set(data);
            next.set(chunk, data.length);
            data = next;
            files.set(name, data);
          },
          async truncate(size: number) { data = data.slice(0, size); files.set(name, data); },
          async close() {},
        };
      };
      return file;
    },
    async removeEntry(name: string) { files.delete(name); stats.removed.push(name); },
  };
  return { dir, files, stats };
}

/** Marks a file as a complete cache entry: data plus the `<name>.ok` byte-length sidecar. */
function seed(files: Map<string, Uint8Array>, name: string, body: string) {
  files.set(name, bytes(body));
  files.set(`${name}.ok`, bytes(String(bytes(body).length)));
}

/** Fake network answering with a streamed body split in two chunks and a Content-Length header. */
function fakeFetch(payloads: Record<string, string>, length?: (actual: number) => number) {
  const calls: string[] = [];
  const cancelled: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    const body = payloads[url];
    if (body === undefined) return new Response("missing", { status: 404 });
    const data = bytes(body);
    const cut = Math.max(1, Math.floor(data.length / 2));
    const stream = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(data.slice(0, cut)); c.enqueue(data.slice(cut)); c.close(); },
      cancel() { cancelled.push(url); },
    });
    return new Response(stream, { status: 200, headers: { "Content-Length": String(length ? length(data.length) : data.length) } });
  };
  return { fetch, calls, cancelled };
}

test("first call caches both Piper files and their sidecars; a second call fetches nothing", async () => {
  const { dir, files } = fakeOpfs();
  const payloads = { [jsonUrl]: '{"audio":{"sample_rate":22050}}', [modelUrl]: "model-bytes-here" };
  const { fetch, calls } = fakeFetch(payloads);
  const progress: number[] = [];

  await ensurePiperModel(VOICE, { dir, fetch, onProgress: (p) => progress.push(p) });

  assert.deepEqual(calls.slice().sort(), [jsonUrl, modelUrl].sort());
  assert.deepEqual([...files.keys()].sort(), [jsonName, modelName, `${jsonName}.ok`, `${modelName}.ok`].sort());
  assert.equal(modelName, `${VOICE}.onnx`);
  assert.equal(jsonName, `${VOICE}.onnx.json`);
  assert.deepEqual(files.get(jsonName), bytes(payloads[jsonUrl]));
  assert.deepEqual(files.get(modelName), bytes(payloads[modelUrl]));
  assert.equal(decoder.decode(files.get(`${jsonName}.ok`)), String(bytes(payloads[jsonUrl]).length));
  assert.equal(decoder.decode(files.get(`${modelName}.ok`)), String(bytes(payloads[modelUrl]).length));
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.length >= 2);
  assert.ok(progress.every((p) => p > 0 && p <= 1));

  calls.length = 0;
  progress.length = 0;
  await ensurePiperModel(VOICE, { dir, fetch, onProgress: (p) => progress.push(p) });
  assert.deepEqual(calls, []);
  assert.deepEqual(progress, []);
});

test("writes through createSyncAccessHandle, falling back to createWritable when it is unavailable or throws", async () => {
  const payloads = { [jsonUrl]: '{"a":1}', [modelUrl]: "model-bytes" };

  const sync = fakeOpfs();
  await ensurePiperModel(VOICE, { dir: sync.dir, fetch: fakeFetch(payloads).fetch });
  assert.ok(sync.stats.syncWrites > 0);
  assert.equal(sync.stats.writableWrites, 0);
  assert.deepEqual(sync.files.get(jsonName), bytes(payloads[jsonUrl]));
  assert.deepEqual(sync.files.get(modelName), bytes(payloads[modelUrl]));

  const noSync = fakeOpfs({ sync: false });
  await ensurePiperModel(VOICE, { dir: noSync.dir, fetch: fakeFetch(payloads).fetch });
  assert.equal(noSync.stats.syncWrites, 0);
  assert.ok(noSync.stats.writableWrites > 0);
  assert.deepEqual(noSync.files.get(jsonName), bytes(payloads[jsonUrl]));
  assert.deepEqual(noSync.files.get(modelName), bytes(payloads[modelUrl]));

  const syncThrows = fakeOpfs({ syncThrows: true });
  await ensurePiperModel(VOICE, { dir: syncThrows.dir, fetch: fakeFetch(payloads).fetch });
  assert.ok(syncThrows.stats.writableWrites > 0);
  assert.deepEqual(syncThrows.files.get(modelName), bytes(payloads[modelUrl]));
});

test("a write failure rejects with the file name, step and existing size, cancels the body and does not leave a partial file behind", async () => {
  const payloads = { [jsonUrl]: '{"a":1}', [modelUrl]: "model-bytes" };
  const { dir, files, stats } = fakeOpfs({ failName: modelName });
  files.set(modelName, bytes("partial")); // a stale file without a sidecar: miss, overwritten then removed on failure
  const { fetch, cancelled } = fakeFetch(payloads);

  await assert.rejects(
    ensurePiperModel(VOICE, { dir, fetch }),
    (e: Error) => e.message.includes(modelName) && e.message.includes("at write") && e.message.includes("existing 7 bytes") && e.message.includes("disk full"),
  );
  assert.equal(files.has(modelName), false);
  assert.equal(files.has(`${modelName}.ok`), false);
  assert.ok(stats.removed.includes(modelName));
  assert.deepEqual(files.get(jsonName), bytes(payloads[jsonUrl]));
  assert.ok(files.has(`${jsonName}.ok`));
  assert.deepEqual(cancelled, [modelUrl]);
});

test("a zero-size cached file counts as a miss and is downloaded again", async () => {
  const { dir, files } = fakeOpfs();
  seed(files, jsonName, '{"a":1}');
  files.set(modelName, new Uint8Array());
  const { fetch, calls } = fakeFetch({ [modelUrl]: "fresh-model" });

  await ensurePiperModel(VOICE, { dir, fetch });

  assert.deepEqual(calls, [modelUrl]);
  assert.deepEqual(files.get(modelName), bytes("fresh-model"));
  assert.equal(decoder.decode(files.get(`${modelName}.ok`)), String(bytes("fresh-model").length));
});

test("a truncated file without a sidecar is a miss, refetched and replaced", async () => {
  const { dir, files } = fakeOpfs();
  seed(files, jsonName, '{"a":1}');
  files.set(modelName, bytes("trunc")); // interrupted old write: size > 0, no `<name>.ok`
  const { fetch, calls } = fakeFetch({ [modelUrl]: "fresh-model" });

  await ensurePiperModel(VOICE, { dir, fetch });

  assert.deepEqual(calls, [modelUrl]);
  assert.deepEqual(files.get(modelName), bytes("fresh-model"));
  assert.equal(decoder.decode(files.get(`${modelName}.ok`)), String(bytes("fresh-model").length));
});

test("a sidecar length that does not match the file is a miss and the file is refetched", async () => {
  const { dir, files } = fakeOpfs();
  seed(files, jsonName, '{"a":1}');
  files.set(modelName, bytes("truncated"));
  files.set(`${modelName}.ok`, bytes("9999"));
  const { fetch, calls } = fakeFetch({ [modelUrl]: "fresh-model" });

  await ensurePiperModel(VOICE, { dir, fetch });

  assert.deepEqual(calls, [modelUrl]);
  assert.deepEqual(files.get(modelName), bytes("fresh-model"));
  assert.equal(decoder.decode(files.get(`${modelName}.ok`)), String(bytes("fresh-model").length));
});

test("a stale longer file is truncated to the new payload on both write paths", async () => {
  for (const opts of [{}, { sync: false }] as FakeOpts[]) {
    const { dir, files } = fakeOpfs(opts);
    seed(files, jsonName, '{"a":1}');
    files.set(modelName, bytes("old-and-much-longer-content"));
    files.set(`${modelName}.ok`, bytes("4")); // mismatch: miss
    const { fetch, calls } = fakeFetch({ [modelUrl]: "new!" });

    await ensurePiperModel(VOICE, { dir, fetch });

    assert.deepEqual(calls, [modelUrl]);
    assert.deepEqual(files.get(modelName), bytes("new!"));
    assert.equal(decoder.decode(files.get(`${modelName}.ok`)), "4");
  }
});

test("a read-back size mismatch after close rejects and removes the file", async () => {
  const report = (name: string, actual: number) => (name === modelName ? actual + 1 : actual);
  const { dir, files, stats } = fakeOpfs({ sizeReport: report });
  seed(files, jsonName, '{"a":1}');
  const { fetch } = fakeFetch({ [modelUrl]: "model-bytes" });

  await assert.rejects(
    ensurePiperModel(VOICE, { dir, fetch }),
    (e: Error) => e.message.includes(modelName) && e.message.includes("at write") && e.message.includes("does not match"),
  );
  assert.equal(files.has(modelName), false);
  assert.equal(files.has(`${modelName}.ok`), false);
  assert.ok(stats.removed.includes(modelName));
  assert.ok(files.has(jsonName));
});

test("missing OPFS rejects instead of throwing synchronously", async () => {
  let p!: Promise<void>;
  assert.doesNotThrow(() => { p = ensurePiperModel(VOICE); });
  await assert.rejects(p, (e: Error) => e.message.includes("at getDirectory") && e.message.includes("OPFS is unavailable"));
});

test("progress is clamped to 0..1 when Content-Length under-reports the body", async () => {
  const { dir } = fakeOpfs();
  const payloads = { [jsonUrl]: '{"a":1}', [modelUrl]: "01234567890123456789" };
  const { fetch } = fakeFetch(payloads, () => 4);
  const progress: number[] = [];

  await ensurePiperModel(VOICE, { dir, fetch, onProgress: (p) => progress.push(p) });

  assert.ok(progress.length >= 2);
  assert.ok(progress.every((p) => p >= 0 && p <= 1));
  assert.equal(progress.at(-1), 1);
});

test("a short model response is never marked cached and can be retried", async () => {
  const { dir, files } = fakeOpfs();
  seed(files, jsonName, '{"a":1}');
  const first = fakeFetch({ [modelUrl]: "short" }, () => 20);
  await assert.rejects(ensurePiperModel(VOICE, { dir, fetch: first.fetch }), /incomplete model download/);
  assert.equal(files.has(modelName), false);
  assert.equal(files.has(`${modelName}.ok`), false);
  const next = fakeFetch({ [modelUrl]: "complete model bytes" });
  await ensurePiperModel(VOICE, { dir, fetch: next.fetch });
  assert.deepEqual(next.calls, [modelUrl]);
  assert.equal(files.has(`${modelName}.ok`), true);
});

test("servedFetch answers the voice files from memory and passes other URLs through", async () => {
  const [json, model] = piperUrls(VOICE);
  assert.equal(json, jsonUrl);
  assert.equal(model, modelUrl);
  const seen: string[] = [];
  const inner = (async (u: string | URL) => { seen.push(String(u)); return new Response("net"); }) as typeof fetch;
  const f = servedFetch({ [modelUrl]: bytes("onnx").buffer as ArrayBuffer }, inner);
  const hit = await f(modelUrl);
  assert.equal(await hit.text(), "onnx");
  assert.equal(hit.headers.get("Content-Length"), "4");
  assert.equal(await (await f(new URL(jsonUrl))).text(), "net");
  assert.deepEqual(seen, [jsonUrl]);
});

test("piperUrls rejects an unknown voice", () => {
  assert.throws(() => piperUrls("xx_XX-none"), /Unknown Piper voice/);
});
