// Guards for the desktop CSP config and the built HTML shape it relies on (tripwire: a stray inline <style>
// would need a Tauri hash/nonce that `dangerousDisableAssetCspModification: ["style-src"]` disables; Tauri still
// hashes scripts, so an inline <script> is not a CSP gap, just an invariant to keep built scripts external).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

type Security = {
  csp: string;
  devCsp?: string;
  dangerousDisableAssetCspModification?: unknown;
};

const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8")) as {
  app: { security: Security };
};
const distIndex = new URL("../dist/index.html", import.meta.url);

test("the desktop CSP disables Tauri's style-src nonce injection and has no devCsp", () => {
  const security = conf.app.security;
  assert.deepEqual(security.dangerousDisableAssetCspModification, ["style-src"]);
  assert.match(security.csp, /(?:^|;\s*)style-src 'self' 'unsafe-inline'(?:;|$)/);
  assert.equal(security.devCsp, undefined);
});

test("the built index.html has no <style> and no inline <script>", { skip: !existsSync(distIndex) && "run pnpm build first" }, () => {
  const html = readFileSync(distIndex, "utf8");
  assert.doesNotMatch(html, /<style[\s>]/i);
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0, "expected the built module script");
  for (const [tag, attrs, body] of scripts) {
    assert.equal(body.trim(), "", `unexpected inline script (Tauri would hash it; keep built scripts external): ${tag.slice(0, 80)}`);
    assert.match(attrs, /\bsrc=/, `script without src: ${tag.slice(0, 80)}`);
  }
});
