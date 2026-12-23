import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPublicRepoHost } from "./repoHost.ts";

test("the repo host check invokes the Rust command with the URL", async () => {
  const calls: unknown[] = [];
  await checkPublicRepoHost("https://raw.githubusercontent.com/acme/tutors/HEAD/sprigo-tutor.json", async (cmd, args) => {
    calls.push([cmd, args]);
    return null;
  });
  assert.deepEqual(calls, [["check_public_host", { url: "https://raw.githubusercontent.com/acme/tutors/HEAD/sprigo-tutor.json" }]]);
});

test("a rejected host check propagates the failure so the client can map it to unsupported", async () => {
  await assert.rejects(
    checkPublicRepoHost("https://127.0.0.1/sprigo-tutor.json", async () => { throw new Error("host resolves to a non-public address (127.0.0.1)"); }),
    /non-public/,
  );
});
