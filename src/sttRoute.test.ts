import { test } from "node:test";
import assert from "node:assert/strict";
import { companionTranscribeUrl, savedCustomSttProtocol, sttCard, sttTransport, transcribeRoute } from "./sttRoute.ts";

test("the phone always transcribes on the desktop, whichever provider is selected", () => {
  assert.equal(transcribeRoute("deepgram", "phone"), "desktop");
  assert.equal(transcribeRoute("whisper", "phone"), "desktop");
  // A custom endpoint (#220) is forwarded to the desktop too, which reads its own stt.custom setting and keychain
  // key (src-tauri/src/companion.rs): the phone still never sees a key.
  assert.equal(transcribeRoute("custom", "phone"), "desktop");
});

test("the desktop keeps its own provider", () => {
  assert.equal(transcribeRoute("deepgram", "desktop"), "deepgram");
  assert.equal(transcribeRoute("whisper", "desktop"), "whisper");
  assert.equal(transcribeRoute("custom", "desktop"), "custom");
  assert.equal(transcribeRoute("custom", "web"), "custom");
  assert.equal(transcribeRoute("custom", "browser"), "custom");
});

test("the web build is unchanged: Deepgram in the browser, whisper on its server", () => {
  assert.equal(transcribeRoute("deepgram", "web"), "deepgram");
  assert.equal(transcribeRoute("whisper", "web"), "desktop");
});

test("the browser preview keeps the dev key path", () => {
  assert.equal(transcribeRoute("deepgram", "browser"), "deepgram");
  assert.equal(transcribeRoute("whisper", "browser"), "whisper");
});

test("desktop Wyoming uses the bridge and standalone web Wyoming uses the relay", () => {
  assert.equal(transcribeRoute("wyoming", "desktop"), "wyoming");
  assert.equal(transcribeRoute("wyoming", "browser"), "whisper");
  assert.equal(transcribeRoute("wyoming", "phone"), "desktop");
  assert.equal(transcribeRoute("wyoming", "web"), "wyoming");
});

test("legacy Wyoming is shown under Custom endpoint but keeps a separate desktop transport", () => {
  assert.equal(sttCard(sttTransport("wyoming", "desktop")), "custom");
  assert.equal(transcribeRoute(sttTransport("wyoming", "desktop"), "desktop"), "wyoming");
  assert.equal(sttTransport("wyoming", "phone"), "whisper");
  assert.equal(sttTransport("custom", "phone"), "custom");
  assert.equal(sttTransport("wyoming", "web"), "whisper");
  assert.equal(sttCard(sttTransport("wyoming", "web", true)), "custom");
});

test("custom speech keeps the active or previously selected protocol on desktop", () => {
  assert.equal(savedCustomSttProtocol("wyoming", null, "desktop"), "wyoming");
  assert.equal(savedCustomSttProtocol("custom", "wyoming", "desktop"), "openai");
  assert.equal(savedCustomSttProtocol("whisper", "wyoming", "desktop"), "wyoming");
  assert.equal(savedCustomSttProtocol("deepgram", "openai", "desktop"), "openai");
  assert.equal(savedCustomSttProtocol("wyoming", "wyoming", "browser"), "openai");
  assert.equal(savedCustomSttProtocol("wyoming", null, "web", true), "wyoming");
});

test("the companion request names the provider and the language", () => {
  assert.equal(companionTranscribeUrl("deepgram", "pt-BR"), "/transcribe?provider=deepgram&lang=pt-BR");
  assert.equal(companionTranscribeUrl("whisper", "en"), "/transcribe?provider=whisper&lang=en");
});
