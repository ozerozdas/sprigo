import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { createServer } from "vite";
import { z } from "zod";

async function loadAi(t: TestContext, window: Window): Promise<typeof import("./ai.ts")> {
  const globals = { window, document: window.document, localStorage: window.localStorage, location: window.location, navigator: window.navigator };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.after(() => window.happyDOM.close());
  const vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
  t.after(() => vite.close());
  return await vite.ssrLoadModule("/src/ai.ts") as typeof import("./ai.ts");
}

test("both local providers use separate optional keys for model discovery and inference", async (t) => {
  const window = new Window({ url: "http://localhost:1420/" });
  const requests: [string, string | null][] = [];
  const model = "test-model";
  const providers = [
    { config: { provider: "lmstudio", baseURL: "http://localhost:1234/v1", model }, key: "lmstudio-fixture", list: "/v1/models" },
    { config: { provider: "ollama", baseURL: "http://localhost:11434", model }, key: "ollama-fixture", list: "/api/tags" },
  ] as const;
  window.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    requests.push([path, new Headers(init?.headers).get("authorization")]);
    if (path === "/v1/models") return Response.json({ data: [{ id: model }] });
    if (path === "/api/tags") return Response.json({ models: [{ name: model }] });
    if (path === "/api/generate") return Response.json({ done: true });
    assert.equal(path, "/v1/chat/completions");
    return Response.json({
      id: "test", created: 0, model,
      choices: [{ message: { role: "assistant", content: '{"result":"Connected"}' }, finish_reason: "stop" }],
    });
  };

  const ai = await loadAi(t, window);
  for (const { config, key } of providers) await ai.setKey(config.provider, key);
  for (const { config, key, list } of providers) {
    for (const expected of [key, null]) {
      const savedKey = await ai.getKey(config.provider);
      assert.equal(savedKey, expected);
      assert.deepEqual(await ai.listModels(config, savedKey), [model]);
      assert.deepEqual(
        await ai.generate(z.object({ result: z.string() }), "Test", "Test", "lesson", { cfg: config, key: savedKey }),
        { result: "Connected" },
      );
      const sent = [[list, expected && `Bearer ${expected}`], ["/v1/chat/completions", expected && `Bearer ${expected}`]];
      if (config.provider === "ollama") {
        await ai.activateConfig(config);
        ai.warmUp();
        sent.push(["/api/generate", expected && `Bearer ${expected}`]);
      }
      assert.deepEqual(requests.splice(0), sent);
      await ai.setKey(config.provider, null);
    }
  }
});

test("a desktop credential read failure leaves local providers usable without a key", async (t) => {
  const window = new Window({ url: "http://tauri.localhost/" });
  Object.assign(window, { __TAURI_INTERNALS__: {
    async invoke(command: string) {
      assert.equal(command, "secret_get");
      throw new Error("credential store unavailable");
    },
  } });
  const ai = await loadAi(t, window);
  await assert.rejects(ai.getKey("ollama"), /credential store unavailable/);
  await ai.activateConfig(
    { provider: "ollama", baseURL: "http://localhost:11434", model: "test-model" },
    { provider: "lmstudio", baseURL: "http://localhost:1234/v1", model: "test-backup" },
  );
  await assert.rejects(
    ai.activateConfig({ provider: "openai", baseURL: "", model: "test-model" }),
    /credential store unavailable/,
  );
});

test("a backup key read failure leaves the previous provider active and skips saving", async (t) => {
  const window = new Window({ url: "http://localhost:1420/" });
  const requests: string[] = [];
  window.fetch = async (url) => {
    requests.push(String(url));
    return Response.json({ done: true });
  };
  const ai = await loadAi(t, window);
  await ai.activateConfig({ provider: "ollama", baseURL: "http://localhost:11434", model: "current" });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem(key: string) {
      if (key === "sprigo.devkey.openai") throw new Error("credential read failed");
      return window.localStorage.getItem(key);
    },
  } });
  const persist = t.mock.fn(async () => {});
  await assert.rejects(ai.activateConfig(
    { provider: "lmstudio", baseURL: "http://localhost:1234/v1", model: "next" },
    { provider: "openai", baseURL: "", model: "backup" },
    persist,
  ), /credential read failed/);
  assert.equal(persist.mock.callCount(), 0);
  ai.warmUp();
  assert.deepEqual(requests, ["http://localhost:11434/api/generate"]);
});
