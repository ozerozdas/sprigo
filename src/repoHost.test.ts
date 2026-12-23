import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchPublicRepo, repoGetFailure } from "./repoHost.ts";
import { TutorRepoError } from "./tutorRepo.ts";

const RAW_URL = "https://raw.githubusercontent.com/acme/tutors/HEAD/sprigo-tutor.json";

test("the desktop repo GET invokes the Rust command with the URL and byte cap", async () => {
  const calls: unknown[] = [];
  const bytes = await fetchPublicRepo(RAW_URL, 128 * 1024, async (cmd, args) => {
    calls.push([cmd, args]);
    return new Uint8Array([1, 2, 3]).buffer;
  });
  assert.deepEqual(calls, [["repo_http_get", { url: RAW_URL, maxBytes: 128 * 1024 }]]);
  assert.deepEqual([...bytes], [1, 2, 3]);
});

test("the desktop repo GET rejects with a TutorRepoError when the Rust lookup or fetch fails", async () => {
  await assert.rejects(
    fetchPublicRepo("https://127.0.0.1/sprigo-tutor.json", 1024, async () => { throw "blocked: host resolves to a non-public address (127.0.0.1)"; }),
    (e: unknown) => e instanceof TutorRepoError && e.kind === "unsupported",
  );
  await assert.rejects(
    fetchPublicRepo(RAW_URL, 1024, async () => { throw "resolve:failed to lookup address information"; }),
    (e: unknown) => e instanceof TutorRepoError && e.kind === "network",
  );
});

test("Rust repo GET failures map to the same TutorRepoError kinds as the web path", () => {
  const tooLarge = repoGetFailure("tooLarge:content-length", RAW_URL);
  assert.equal(tooLarge.kind, "tooLarge");
  assert.deepEqual(tooLarge.details, [RAW_URL]);

  const missing = repoGetFailure("status:404", RAW_URL);
  assert.equal(missing.kind, "notFound");
  assert.equal(missing.status, 404);

  assert.equal(repoGetFailure("status:429", RAW_URL).kind, "rateLimit");
  assert.equal(repoGetFailure("status:403", RAW_URL).kind, "rateLimit");
  assert.equal(repoGetFailure("status:500", RAW_URL).kind, "network");
  assert.equal(repoGetFailure("status:302", RAW_URL).kind, "network");
  assert.equal(repoGetFailure("unsupported:invalid URL", RAW_URL).kind, "unsupported");
  assert.equal(repoGetFailure("blocked:host resolves to a non-public address", RAW_URL).kind, "unsupported");
  assert.equal(repoGetFailure("resolve:no address", RAW_URL).kind, "network");
  assert.equal(repoGetFailure("network:connection refused", RAW_URL).kind, "network");
  assert.equal(repoGetFailure(new Error("something else"), RAW_URL).kind, "network");
});
