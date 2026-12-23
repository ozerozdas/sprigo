import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPublicRepoHost, hostCheckFailureKind } from "./repoHost.ts";

test("the repo host check invokes the Rust command with the URL", async () => {
  const calls: unknown[] = [];
  await checkPublicRepoHost("https://raw.githubusercontent.com/acme/tutors/HEAD/sprigo-tutor.json", async (cmd, args) => {
    calls.push([cmd, args]);
    return null;
  });
  assert.deepEqual(calls, [["check_public_host", { url: "https://raw.githubusercontent.com/acme/tutors/HEAD/sprigo-tutor.json" }]]);
});

test("a rejected host check propagates the failure", async () => {
  await assert.rejects(
    checkPublicRepoHost("https://127.0.0.1/sprigo-tutor.json", async () => { throw "blocked: host resolves to a non-public address (127.0.0.1)"; }),
    /non-public/,
  );
});

test("host check failures map DNS lookup errors to network and blocked/unsupported hosts to unsupported", () => {
  assert.equal(hostCheckFailureKind("resolve:host resolved to no address"), "network");
  assert.equal(hostCheckFailureKind(new Error("resolve:failed to lookup address information: nodename nor servname provided")), "network");
  assert.equal(hostCheckFailureKind("blocked:host resolves to a non-public address (127.0.0.1)"), "unsupported");
  assert.equal(hostCheckFailureKind("unsupported:invalid URL"), "unsupported");
  assert.equal(hostCheckFailureKind(new Error("something else")), "unsupported");
});
