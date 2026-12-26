import { test } from "node:test";
import assert from "node:assert/strict";
import { HF_BASE, PATH_MAP } from "@mintplex-labs/piper-tts-web";
import { ensurePiperModel } from "./piperCache.ts";

const VOICE = "en_US-hfc_female-medium";
const path = (PATH_MAP as Record<string, string>)[VOICE];
const jsonUrl = `${HF_BASE}/${path}.json`;
const modelUrl = `${HF_BASE}/${path}`;
const jsonName = jsonUrl.split("/").at(-1)!;
const modelName = modelUrl.split("/").at(-1)!;
const bytes = (s: string) => new TextEncoder().encode(s);

type FakeOpts = { sync?: boolean; syncThrows?: boolean; failName?: string };

/** In-memory OPFS: one `piper` directory holding files by name. */
function fakeOpfs(opts: FakeOpts = {}) {
  const files = new Map<string, Uint8Array>();
  const stats = { syncWrites: 0, writableWrites: 0, removed: [] as string[] };
  const dir: any = {
    async getDirectoryHandle(name: string, o?: { create?: boolean }) {
      if (name === "piper") return dir;
      throw new Error(`NotFoundError: ${name}`);
    },
    async getFileHandle(name: string, o?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!o?.create) throw new Error(`NotFoundError: ${name}`);
        files.set(name, new Uint8Array());
      }
      const file: any = {
        async getFile() { return { size: files.get(name)!.length }; },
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

/** Fake network answering with a streamed body split in two chunks and a Content-Length header. */
function fakeFetch(payloads: Record<string, string>) {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    const body = payloads[url];
    if (body === undefined) return new Response("missing", { status: 404 });
    const data = bytes(body);
    const cut = Math.max(1, Math.floor(data.length / 2));
    const stream = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(data.slice(0, cut)); c.enqueue(data.slice(cut)); c.close(); },
    });
    return new Response(stream, { status: 200, headers: { "Content-Length": String(data.length) } });
  };
  return { fetch, calls };
}

test("first call caches both Piper files under piper/ with the library's names; a second call fetches nothing", async () => {
  const { dir, files } = fakeOpfs();
  const payloads = { [jsonUrl]: '{"audio":{"sample_rate":22050}}', [modelUrl]: "model-bytes-here" };
  const { fetch, calls } = fakeFetch(payloads);
  const progress: number[] = [];

  await ensurePiperModel(VOICE, { dir, fetch, onProgress: (p) => progress.push(p) });

  assert.deepEqual(calls.slice().sort(), [jsonUrl, modelUrl].sort());
  assert.deepEqual([...files.keys()].sort(), [jsonName, modelName].sort());
  assert.equal(modelName, `${VOICE}.onnx`);
  assert.equal(jsonName, `${VOICE}.onnx.json`);
  assert.deepEqual(files.get(jsonName), bytes(payloads[jsonUrl]));
  assert.deepEqual(files.get(modelName), bytes(payloads[modelUrl]));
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

test("a write failure rejects with the file name and does not leave a partial file behind", async () => {
  const payloads = { [jsonUrl]: '{"a":1}', [modelUrl]: "model-bytes" };
  const { dir, files, stats } = fakeOpfs({ failName: modelName });

  await assert.rejects(
    ensurePiperModel(VOICE, { dir, fetch: fakeFetch(payloads).fetch }),
    (e: Error) => e.message.includes(modelName) && e.message.includes("disk full"),
  );
  assert.equal(files.has(modelName), false);
  assert.ok(stats.removed.includes(modelName));
  assert.deepEqual(files.get(jsonName), bytes(payloads[jsonUrl]));
});

test("a zero-size cached file counts as a miss and is downloaded again", async () => {
  const { dir, files } = fakeOpfs();
  files.set(jsonName, bytes('{"a":1}'));
  files.set(modelName, new Uint8Array());
  const { fetch, calls } = fakeFetch({ [modelUrl]: "fresh-model" });

  await ensurePiperModel(VOICE, { dir, fetch });

  assert.deepEqual(calls, [modelUrl]);
  assert.deepEqual(files.get(modelName), bytes("fresh-model"));
});
