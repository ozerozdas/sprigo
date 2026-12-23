import { test } from "node:test";
import assert from "node:assert/strict";
import {
  INDEX_FILE, MANIFEST_FILE, RAW_GITHUB, REPO_INDEX_MAX, REPO_MANIFEST_MAX, REPO_TUTORS_MAX, TUTOR_INDEX_JSON_SCHEMA, TutorRepoError, assetUrlFor,
  blockedHost, httpErrorKind, importOriginFor, indexUrlFor, manifestUrlFor, manifestUrlOfOrigin, parseManifestJson,
  parseTutorIndex, parseTutorRepoUrl, rawFileUrl, repoSourceOfOrigin, updateOriginPatch, versionChange,
} from "./tutorRepo.ts";
import { TUTOR_FORMAT } from "./tutors.ts";

const manifest = {
  format: 2, id: "nils-the-baker", version: "1.0.0", name: "Nils", gender: "m", color: "#2f80ed", kokoroVoice: "am_michael",
  persona: "A baker who explains bread.", topics: [{ id: "bakery", goal: "order bread" }],
  art: { character: "character.svg", scene: "scene.svg" },
};

test("GitHub repo and folder URLs parse; ref defaults to HEAD", () => {
  assert.deepEqual(parseTutorRepoUrl("https://github.com/acme/tutors"), {
    ok: true, source: { kind: "github", owner: "acme", repo: "tutors", ref: "HEAD", path: "" },
  });
  assert.deepEqual(parseTutorRepoUrl("  https://github.com/acme/tutors.git/  "), {
    ok: true, source: { kind: "github", owner: "acme", repo: "tutors", ref: "HEAD", path: "" },
  });
  assert.deepEqual(parseTutorRepoUrl("https://www.github.com/acme/tutors/tree/v2/packs/nils"), {
    ok: true, source: { kind: "github", owner: "acme", repo: "tutors", ref: "v2", path: "packs/nils" },
  });
  assert.deepEqual(parseTutorRepoUrl("https://github.com/acme/tutors/tree/main"), {
    ok: true, source: { kind: "github", owner: "acme", repo: "tutors", ref: "main", path: "" },
  });
  assert.deepEqual(parseTutorRepoUrl("https://github.com/acme/tutors/tree/main/"), {
    ok: true, source: { kind: "github", owner: "acme", repo: "tutors", ref: "main", path: "" },
  });
  assert.deepEqual(parseTutorRepoUrl("https://github.com/acme/tutors?tab=readme#top"), {
    ok: true, source: { kind: "github", owner: "acme", repo: "tutors", ref: "HEAD", path: "" },
  });
  assert.deepEqual(parseTutorRepoUrl("github.com/acme/tutors"), {
    ok: true, source: { kind: "github", owner: "acme", repo: "tutors", ref: "HEAD", path: "" },
  });
  assert.deepEqual(parseTutorRepoUrl("github.com/acme/tutors/tree/main/tutors/nils"), {
    ok: true, source: { kind: "github", owner: "acme", repo: "tutors", ref: "main", path: "tutors/nils" },
  });
});

test("direct https manifest URLs parse; only https and .json are accepted", () => {
  assert.deepEqual(parseTutorRepoUrl("https://example.com/tutors/nils/sprigo-tutor.json"), {
    ok: true, source: { kind: "url", url: "https://example.com/tutors/nils/sprigo-tutor.json" },
  });
  assert.deepEqual(parseTutorRepoUrl("https://raw.githubusercontent.com/o/r/HEAD/t/sprigo-tutor.json?v=1"), {
    ok: true, source: { kind: "url", url: "https://raw.githubusercontent.com/o/r/HEAD/t/sprigo-tutor.json?v=1" },
  });
  for (const bad of [
    "", "not a url", "http://github.com/acme/tutors", "http://example.com/sprigo-tutor.json",
    "https://user:pass@example.com/sprigo-tutor.json", "https://example.com/tutors/",
    "https://github.com/acme", "https://github.com/acme/tutors/blob/main/sprigo-tutor.json",
    "https://github.com/acme/tutors/tree/main/../secret", "https://github.com/acme/tutors/tree/main/a/%2e%2e/b",
    "https://github.com/acme/tutors/tree/.", "https://github.com/../repo", "https://github.com/a%2Fb/repo",
    "https://github.com/acme/tutors/tree/main/..\\..\\secret", "https://github.com/acme/tutors/tree/main/a\\b",
    "https://github.com/acme/tutors/tree/main/%2E%2E/secret", "https://github.com/acme/tutors/tree/main/a%2Fb",
    "https://github.com/acme/tutors/tree/main/a%5Cb", "https://example.com/a%2e%2e/b.json",
    "https://example.com/a%2Fb.json", "https://example.com/a%5Cb.json", "https://example.com/..\\b.json",
    "https://example.com/./b.json",
  ]) {
    assert.deepEqual(parseTutorRepoUrl(bad), { ok: false, error: "unsupported" }, bad);
  }
});

test("repo URLs point at raw.githubusercontent.com and encode file paths", () => {
  const source = { kind: "github" as const, owner: "acme", repo: "tutors", ref: "HEAD", path: "" };
  assert.equal(rawFileUrl(source, MANIFEST_FILE), `${RAW_GITHUB}/acme/tutors/HEAD/sprigo-tutor.json`);
  assert.equal(indexUrlFor(source), `${RAW_GITHUB}/acme/tutors/HEAD/sprigo-tutors.json`);
  assert.equal(indexUrlFor(source), `${RAW_GITHUB}/acme/tutors/HEAD/${INDEX_FILE}`);
  assert.equal(manifestUrlFor(source, "tutors/nils"), `${RAW_GITHUB}/acme/tutors/HEAD/tutors/nils/sprigo-tutor.json`);
  const nested = { ...source, ref: "v1.2.0", path: "packs" };
  assert.equal(manifestUrlFor(nested), `${RAW_GITHUB}/acme/tutors/v1.2.0/packs/sprigo-tutor.json`);
  assert.equal(manifestUrlFor(nested, "nils"), `${RAW_GITHUB}/acme/tutors/v1.2.0/packs/nils/sprigo-tutor.json`);
  assert.equal(rawFileUrl(source, "a b/c.svg"), `${RAW_GITHUB}/acme/tutors/HEAD/a%20b/c.svg`);
  const direct = { kind: "url" as const, url: "https://example.com/t/sprigo-tutor.json" };
  assert.equal(manifestUrlFor(direct), direct.url);
});

test("asset URLs resolve relative to the manifest URL on the same origin only", () => {
  assert.deepEqual(assetUrlFor("https://example.com/t/nils/sprigo-tutor.json", "character.svg"),
    { ok: true, url: "https://example.com/t/nils/character.svg" });
  assert.deepEqual(assetUrlFor(`${RAW_GITHUB}/acme/tutors/HEAD/tutors/nils/sprigo-tutor.json`, "art/scene.svg"),
    { ok: true, url: `${RAW_GITHUB}/acme/tutors/HEAD/tutors/nils/art/scene.svg` });
  for (const bad of ["", "../character.svg", "/character.svg", "https://evil.example/x.svg", "//evil.example/x.svg", "a/./b.svg", "a\\b.svg", "x.svg?y=1", "x.svg#a", "a/%2e%2e/b.svg"]) {
    const r = assetUrlFor("https://example.com/t/nils/sprigo-tutor.json", bad);
    assert.equal(r.ok, false, bad);
  }
  assert.equal(assetUrlFor("http://example.com/t/sprigo-tutor.json", "a.svg").ok, false);
  assert.equal(assetUrlFor("not a url", "a.svg").ok, false);
});

test("index parsing accepts folders and reports Zod paths for bad entries", () => {
  const ok = parseTutorIndex({ format: TUTOR_FORMAT, tutors: ["tutors/nils", "tutors/ada"] });
  assert.deepEqual(ok, { ok: true, folders: ["tutors/nils", "tutors/ada"] });
  const bad = parseTutorIndex({ format: 2, tutors: ["tutors/nils", "../x", "tutors/nils", ""] });
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.ok(bad.errors.some((e) => e.startsWith("tutors.1:")), bad.errors.join("\n"));
    assert.ok(bad.errors.some((e) => e.startsWith("tutors.2:") && /twice/.test(e)), bad.errors.join("\n"));
    assert.ok(bad.errors.some((e) => e.startsWith("tutors.3:")), bad.errors.join("\n"));
  }
  assert.equal(parseTutorIndex({ format: 1, tutors: ["a"] }).ok, false);
  assert.equal(parseTutorIndex({ format: 2, tutors: [] }).ok, false);
  assert.equal(parseTutorIndex({ format: 2, tutors: ["/abs"] }).ok, false);
  assert.equal(parseTutorIndex({ format: 2, tutors: ["https://x/y"] }).ok, false);
  assert.equal(REPO_TUTORS_MAX, 20);
  assert.equal(parseTutorIndex({ format: 2, tutors: Array.from({ length: REPO_TUTORS_MAX }, (_, i) => `t${i}`) }).ok, true);
  assert.equal(parseTutorIndex({ format: 2, tutors: Array.from({ length: REPO_TUTORS_MAX + 1 }, (_, i) => `t${i}`) }).ok, false);
  assert.ok(REPO_INDEX_MAX > 0);
  assert.ok(REPO_MANIFEST_MAX > 0 && REPO_MANIFEST_MAX < REPO_INDEX_MAX);
});

test("manifest JSON parsing reports readable paths", () => {
  const ok = parseManifestJson(JSON.stringify(manifest));
  assert.ok(ok.ok);
  if (ok.ok) assert.equal(ok.manifest.id, manifest.id);
  const badJson = parseManifestJson("{");
  assert.equal(badJson.ok, false);
  if (!badJson.ok) assert.deepEqual(badJson.errors, ["manifest: is not valid JSON"]);
  const bad = parseManifestJson(JSON.stringify({ ...manifest, art: { character: "../x.svg" }, topics: [] }));
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.ok(bad.errors.some((e) => e.startsWith("topics:")), bad.errors.join("\n"));
    assert.ok(bad.errors.some((e) => e.startsWith("art.character:")), bad.errors.join("\n"));
  }
  const missing = parseManifestJson(JSON.stringify({ ...manifest, persona: undefined }));
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.ok(missing.errors.some((e) => e.startsWith("persona:")), missing.errors.join("\n"));
});

test("direct URLs reject local, private, link-local and IPv4-mapped hosts", () => {
  for (const host of [
    "localhost", "foo.localhost", "localhost.", "127.0.0.1", "127.1.2.3", "10.0.0.1", "172.16.0.1", "172.31.255.255",
    "192.168.1.1", "169.254.169.254", "0.0.0.0", "0.1.2.3", "::1", "[::1]", "::", "fc00::1", "fd12:3456::1",
    "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:192.168.1.1", "::127.0.0.1", "%eth0",
    "100.64.0.1", "198.18.0.1", "192.0.0.1", "192.88.99.1", "240.0.0.1", "192.0.2.1", "198.51.100.1", "203.0.113.1",
    "::ffff:8.8.8.8", "::8.8.8.8", "2002:7f00:1::", "64:ff9b::127.0.0.1", "64:ff9b:1::1", "fec0::1", "ff02::1",
  ]) assert.equal(blockedHost(host), true, host);
  for (const host of [
    "example.com", "raw.githubusercontent.com", "8.8.8.8", "172.32.0.1", "11.0.0.1", "notlocalhost.com", "2606:4700::1",
    "[2606:4700::1]", "100.63.255.255", "198.20.0.0", "192.0.3.0", "2002:0808:0808::1", "64:ff9b::8.8.8.8",
  ]) assert.equal(blockedHost(host), false, host);
  for (const bad of [
    "https://localhost/sprigo-tutor.json", "https://foo.localhost/sprigo-tutor.json",
    "https://127.0.0.1/sprigo-tutor.json", "https://2130706433/sprigo-tutor.json",
    "https://10.0.0.1/sprigo-tutor.json", "https://172.16.0.1/sprigo-tutor.json",
    "https://192.168.1.10/sprigo-tutor.json", "https://169.254.169.254/sprigo-tutor.json",
    "https://0.0.0.0/sprigo-tutor.json", "https://[::1]/sprigo-tutor.json",
    "https://[fc00::1]/sprigo-tutor.json", "https://[fe80::1]/sprigo-tutor.json",
    "https://[::ffff:127.0.0.1]/sprigo-tutor.json", "https://[::ffff:192.168.1.1]/sprigo-tutor.json",
  ]) assert.deepEqual(parseTutorRepoUrl(bad), { ok: false, error: "unsupported" }, bad);
  assert.equal(parseTutorRepoUrl("https://8.8.8.8/t.json").ok, true);
  assert.equal(parseTutorRepoUrl("https://172.32.0.1/t.json").ok, true);
});

test("origin locators resolve back to their manifest URL and reject incomplete origins", () => {
  const githubOrigin = { kind: "github" as const, owner: "acme", repo: "tutors", ref: "HEAD", path: "tutors/nils", id: "nils-the-baker", version: "1.0.0", customized: false };
  assert.deepEqual(repoSourceOfOrigin(githubOrigin), { kind: "github", owner: "acme", repo: "tutors", ref: "HEAD", path: "tutors/nils" });
  assert.equal(manifestUrlOfOrigin(githubOrigin), `${RAW_GITHUB}/acme/tutors/HEAD/tutors/nils/sprigo-tutor.json`);
  const urlOrigin = { kind: "url" as const, url: "https://example.com/t/sprigo-tutor.json", version: "1.0.0" };
  assert.deepEqual(repoSourceOfOrigin(urlOrigin), { kind: "url", url: "https://example.com/t/sprigo-tutor.json" });
  assert.equal(manifestUrlOfOrigin(urlOrigin), "https://example.com/t/sprigo-tutor.json");
  assert.equal(repoSourceOfOrigin(undefined), null);
  assert.equal(repoSourceOfOrigin({ version: "1.0.0", customized: false }), null);
  assert.equal(repoSourceOfOrigin({ kind: "github", owner: "acme", repo: "tutors", path: "../x" }), null);
  assert.equal(repoSourceOfOrigin({ kind: "github", owner: "acme", repo: "" }), null);
  assert.equal(repoSourceOfOrigin({ kind: "github", owner: "acme", repo: "r", ref: "bad ref" }), null);
  assert.equal(repoSourceOfOrigin({ kind: "url", url: "http://example.com/a.json" }), null);
  assert.equal(manifestUrlOfOrigin(undefined), null);
});

test("import and update origin patches record the source, id, version and reset customized", () => {
  const github = { kind: "github" as const, owner: "acme", repo: "tutors", ref: "HEAD", path: "packs" };
  assert.deepEqual(importOriginFor(github, { id: "nils", version: "1.0.0" }, "nils"), {
    kind: "github", owner: "acme", repo: "tutors", ref: "HEAD", path: "packs/nils", id: "nils", version: "1.0.0", customized: false,
  });
  assert.deepEqual(importOriginFor(github, { id: "nils", version: "1.0.0" }), {
    kind: "github", owner: "acme", repo: "tutors", ref: "HEAD", path: "packs", id: "nils", version: "1.0.0", customized: false,
  });
  assert.deepEqual(importOriginFor({ kind: "url", url: "https://example.com/t.json" }, { id: "nils", version: "1.0.0" }), {
    kind: "url", url: "https://example.com/t.json", id: "nils", version: "1.0.0", customized: false,
  });
  const stored = { kind: "github" as const, owner: "acme", repo: "tutors", ref: "v2", path: "packs/nils", id: "nils", version: "1.0.0", customized: true, futureField: "keep" as unknown as boolean };
  assert.deepEqual(updateOriginPatch(stored, { id: "nils", version: "1.1.0" }), {
    kind: "github", owner: "acme", repo: "tutors", ref: "v2", path: "packs/nils", id: "nils", version: "1.1.0", customized: false,
  });
  assert.deepEqual(updateOriginPatch({ kind: "url", url: "https://example.com/t.json", id: "nils", version: "1.0.0", customized: true }, { id: "nils", version: "2.0.0" }), {
    kind: "url", url: "https://example.com/t.json", id: "nils", version: "2.0.0", customized: false,
  });
  assert.deepEqual(updateOriginPatch({ version: "1.0.0", customized: true }, { id: "nils", version: "2.0.0" }), {});
});

test("versionChange reports whether an update is available", () => {
  assert.deepEqual(versionChange("1.0.0", "1.1.0"), { changed: true, from: "1.0.0", to: "1.1.0" });
  assert.deepEqual(versionChange("1.1.0", "1.1.0"), { changed: false, from: "1.1.0", to: "1.1.0" });
  assert.deepEqual(versionChange(undefined, "1.0.0"), { changed: true, from: "", to: "1.0.0" });
});

test("the index JSON Schema describes format 2 and the tutor folder list", () => {
  const schema = TUTOR_INDEX_JSON_SCHEMA as {
    properties?: { format?: { const?: number }; tutors?: { type?: string; minItems?: number; maxItems?: number } };
    required?: string[];
  };
  assert.equal(schema.properties?.format?.const, TUTOR_FORMAT);
  assert.equal(schema.properties?.tutors?.type, "array");
  assert.equal(schema.properties?.tutors?.minItems, 1);
  assert.equal(schema.properties?.tutors?.maxItems, REPO_TUTORS_MAX);
  assert.deepEqual(schema.required, ["format", "tutors"]);
});

test("HTTP status classification: 404 not found, GitHub 403/429 rate limited, everything else network", () => {
  assert.equal(httpErrorKind(404, `${RAW_GITHUB}/o/r/HEAD/x`), "notFound");
  assert.equal(httpErrorKind(403, `${RAW_GITHUB}/o/r/HEAD/x`), "rateLimit");
  assert.equal(httpErrorKind(429, `${RAW_GITHUB}/o/r/HEAD/x`), "rateLimit");
  assert.equal(httpErrorKind(403, "https://example.com/t.json"), "network");
  assert.equal(httpErrorKind(500, `${RAW_GITHUB}/o/r/HEAD/x`), "network");
  const err = new TutorRepoError("invalidManifest", "bad", { details: ["persona: too small"] });
  assert.equal(err.kind, "invalidManifest");
  assert.deepEqual(err.details, ["persona: too small"]);
});
