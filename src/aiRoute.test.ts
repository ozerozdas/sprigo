import { test } from "node:test";
import assert from "node:assert/strict";
import { aiBaseURL, aiRoute, optionalBearerHeaders } from "./aiRoute.ts";

const phone = { origin: "https://mac-mini.tailnet.ts.net:8443", ollama: "https://mac-mini.tailnet.ts.net:8443/ollama" };

test("a cloud provider on the phone goes through the desktop relay", () => {
  assert.equal(aiRoute("openrouter", "phone"), "relay");
  assert.equal(aiRoute("openai", "phone"), "relay");
  assert.equal(aiRoute("anthropic", "phone"), "relay");
  assert.equal(aiRoute("gemini", "phone"), "relay");
  assert.equal(
    aiBaseURL({ route: "relay", baseURL: "https://openrouter.ai/api/v1", fallback: "https://openrouter.ai/api/v1", ...phone }),
    "https://mac-mini.tailnet.ts.net:8443/ai",
  );
});

test("Ollama on the phone keeps its own proxy, everything else asks the desktop", () => {
  assert.equal(aiRoute("ollama", "phone"), "local");
  // LM Studio runs on the desktop's localhost: relaying it is how its "runs locally on this computer" message arrives.
  assert.equal(aiRoute("lmstudio", "phone"), "relay");
  assert.equal(
    aiBaseURL({ route: "relay", baseURL: "http://localhost:1234/v1", fallback: "http://localhost:1234/v1", ...phone }),
    "https://mac-mini.tailnet.ts.net:8443/ai",
  );
  assert.equal(
    aiBaseURL({ route: "local", baseURL: "http://localhost:11434", fallback: "http://localhost:11434", ...phone }),
    "https://mac-mini.tailnet.ts.net:8443/ollama",
  );
});

test("the desktop, the web build and the browser preview call the provider themselves", () => {
  for (const mode of ["desktop", "web", "browser"] as const) {
    assert.equal(aiRoute("openrouter", mode), "direct");
    assert.equal(aiRoute("ollama", mode), "direct");
  }
  // The saved address wins, its provider default fills in when it is empty, and trailing slashes are trimmed.
  assert.equal(
    aiBaseURL({ route: "direct", baseURL: "https://openrouter.ai/api/v1/", fallback: "https://openrouter.ai/api/v1", ...phone }),
    "https://openrouter.ai/api/v1",
  );
  assert.equal(
    aiBaseURL({ route: "direct", baseURL: "", fallback: "https://api.anthropic.com/v1", ...phone }),
    "https://api.anthropic.com/v1",
  );
});

test("a local endpoint's optional bearer key is sent only on direct calls", () => {
  assert.deepEqual(optionalBearerHeaders("direct", "test-key"), { Authorization: "Bearer test-key" });
  assert.deepEqual(optionalBearerHeaders("direct", null), {});
  assert.deepEqual(optionalBearerHeaders("direct", ""), {});
  assert.deepEqual(optionalBearerHeaders("relay", "test-key"), {});
  assert.deepEqual(optionalBearerHeaders("local", "test-key"), {});
});
