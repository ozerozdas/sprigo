import { test } from "node:test";
import assert from "node:assert/strict";
import { wyomingAddress, wyomingAsrNames, wyomingConfig } from "./wyoming.ts";

test("Wyoming accepts only a TCP host and explicit port", () => {
  assert.equal(wyomingAddress("  tcp://voice.local:10300  "), "voice.local:10300");
  assert.equal(wyomingAddress("[::1]:10200"), "[::1]:10200");
  assert.equal(wyomingAddress("127.0.0.1:80"), "127.0.0.1:80");
  for (const address of ["voice.local", "https://voice.local:10300", "voice.local:0", "voice.local:65536", "user@voice.local:10300", "voice.local:10300/path", "voice.local:10300?query", "[:::]:10200"]) {
    assert.equal(wyomingAddress(address), null, address);
  }
});

test("Wyoming settings have a safe default and retain an optional model or voice", () => {
  assert.deepEqual(wyomingConfig(null), { address: "", name: "" });
  assert.deepEqual(wyomingConfig("broken JSON"), { address: "", name: "" });
  assert.deepEqual(wyomingConfig('{"address":3,"name":true}'), { address: "", name: "" });
  assert.deepEqual(wyomingConfig('{"address":"tcp://voice.local:10200","name":" voice-name "}'), {
    address: "voice.local:10200", name: "voice-name",
  });
});

test("Wyoming capability checks use the first ASR program and list installed models only", () => {
  const models = [null, { name: "base" }, { name: "base" }, { name: "missing", installed: false }, { name: 7 }];
  assert.deepEqual(wyomingAsrNames({ asr: [null, { models }, { models: [{ name: "small" }] }] }), ["base"]);
  assert.deepEqual(wyomingAsrNames({ tts: [{ models }] }), []);
  assert.deepEqual(wyomingAsrNames({ asr: [{ installed: false, models }] }), []);
  assert.deepEqual(wyomingAsrNames({ asr: [null, { models: "invalid" }] }), []);
});
