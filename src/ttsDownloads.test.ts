import assert from "node:assert/strict";
import { test } from "node:test";
import { completeDownload, downloadBytes } from "./ttsDownloads.ts";

test("voice size probes only headers for the required files", async () => {
  const requests: string[] = [];
  const files = ["https://voice.test/model.onnx.json", "https://voice.test/model.onnx"];
  const http: typeof fetch = async (url, init) => {
    assert.equal(init?.method, "HEAD");
    requests.push(String(url));
    return new Response(null, { headers: { "Content-Length": String(String(url).endsWith(".onnx") ? 45_000_000 : 5000) } });
  };
  assert.deepEqual(await downloadBytes(files, http), { bytes: 45_005_000 });
  assert.deepEqual(requests, files);
});

test("missing metadata never produces a misleading partial size", async () => {
  const files = ["https://voice.test/model.onnx", "https://voice.test/model.onnx.json"];
  const http: typeof fetch = async (url) => new Response(null, {
    headers: String(url).endsWith(".onnx") ? { "Content-Length": "45000000" } : {},
  });
  assert.deepEqual(await downloadBytes(files, http), { bytes: null });
  assert.deepEqual(await downloadBytes(files, http, files[0]), { bytes: 45_000_000, approximate: true });
  assert.deepEqual(await downloadBytes(files, async () => { throw new Error("offline"); }), { bytes: null });
});

test("a zero-byte or truncated cached asset cannot count as a completed download", () => {
  assert.equal(completeDownload(0, null), false);
  assert.equal(completeDownload(10, "12"), false);
  assert.equal(completeDownload(12, "12"), true);
  assert.equal(completeDownload(12, null), true);
});
