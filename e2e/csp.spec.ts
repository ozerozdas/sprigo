// The desktop CSP (src-tauri/tauri.conf.json app.security.csp) exercised in the browser preview: the dev HTML gets
// the production policy as a meta tag before any app script runs (Tauri itself only injects it into built assets),
// with the Vite dev needs (HMR socket, inline React refresh preamble by hash, the mocked Ollama host) added.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "./fixtures/test";
import { mockOllama } from "./mockAi";

type Conf = { app: { security: { csp: string } } };
const { csp } = (JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")) as Conf).app.security;

/** Parses `directive sources; …` into a map, so the test can extend a directive without string surgery. */
function directives(policy: string): Map<string, string[]> {
  return new Map(policy.split(";").map((d) => d.trim()).filter(Boolean).map((d) => {
    const [name, ...sources] = d.split(/\s+/);
    return [name, sources] as [string, string[]];
  }));
}

const serialize = (map: Map<string, string[]>) => [...map].map(([name, sources]) => [name, ...sources].join(" ")).join("; ");

/** The production policy plus what the Vite dev server and the mocked Ollama need; inline scripts are allowed by
 *  hash, exactly like Tauri adds their hashes to the built HTML. */
function devPolicy(html: string): string {
  const map = directives(csp);
  const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1])
    .filter((body) => body.trim())
    .map((body) => `'sha256-${createHash("sha256").update(body).digest("base64")}'`);
  map.set("script-src", [...(map.get("script-src") ?? []), ...hashes]);
  map.set("connect-src", [...(map.get("connect-src") ?? []), "ws://127.0.0.1:1420", "http://localhost:11434"]);
  return serialize(map);
}

type Violation = { directive: string; blocked: string; source: string; sample: string };
const violations = (page: Page) => page.evaluate(() => (window as unknown as { __cspViolations: Violation[] }).__cspViolations);

test.beforeEach(async ({ page }) => {
  await mockOllama(page);
  await page.addInitScript(() => {
    const list: Violation[] = [];
    (window as unknown as { __cspViolations: Violation[] }).__cspViolations = list;
    document.addEventListener("securitypolicyviolation", (e) => {
      list.push({ directive: e.violatedDirective, blocked: e.blockedURI, source: e.sourceFile, sample: e.sample });
    });
  });
});

test("the app boots under the desktop CSP; disallowed connections and scripts are blocked", async ({ page }) => {
  await page.route(
    (url) => url.origin === "http://127.0.0.1:1420" && url.pathname === "/",
    async (route) => {
      const response = await route.fetch();
      const html = await response.text();
      const meta = `<meta http-equiv="Content-Security-Policy" content="${devPolicy(html)}">`;
      await route.fulfill({ response, body: html.replace(/<head>/i, `<head>${meta}`) });
    },
  );
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();

  // The policy is on the page; an inline script is still blocked (no unsafe-inline in production).
  expect(await page.locator('meta[http-equiv="Content-Security-Policy"]').count()).toBe(1);
  const boot = await violations(page);
  // Only zod 4's allowsEval() probe (`new Function("")` in a try/catch, source in Vite deps) may fire on boot.
  const zodProbe = (v: Violation) => v.blocked === "eval" && /\/node_modules\/\.vite\/deps\/schemas-[^/]+\.js$/.test(v.source);
  expect(boot.filter((v) => !zodProbe(v))).toEqual([]);
  const before = boot.length;

  expect(await page.evaluate(() => new Promise((resolve) => {
    const s = document.createElement("script");
    s.textContent = "window.__cspInline = 1";
    document.head.appendChild(s);
    setTimeout(() => resolve((window as unknown as { __cspInline?: number }).__cspInline ?? "blocked"), 0);
  }))).toBe("blocked");
  expect(await page.evaluate(() => new Promise((resolve) => {
    const w = new Worker(URL.createObjectURL(new Blob(["postMessage('ok')"], { type: "text/javascript" })));
    w.onmessage = (e) => resolve(e.data);
    w.onerror = () => resolve("error");
  }))).toBe("ok");

  // Same-origin fetch works; an unlisted host is rejected before any request leaves the page. A cross-origin
  // script is blocked too (script-src-elem).
  expect(await page.evaluate(async () => (await fetch("/")).ok)).toBe(true);
  expect(await page.evaluate(async () => {
    try { await fetch("https://evil.example/csp-probe"); return "allowed"; } catch { return "blocked"; }
  })).toBe("blocked");
  expect(await page.evaluate(() => new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = "https://evil.example/x.js";
    s.onload = () => resolve("loaded");
    s.onerror = () => resolve("blocked");
    document.head.appendChild(s);
    setTimeout(() => resolve("timeout"), 1000);
  }))).toBe("blocked");
  await expect.poll(async () => (await violations(page)).filter((v) => v.blocked.includes("evil.example")).length).toBe(2);

  // Only this test's probes fired after boot: the inline script, the evil fetch and the evil script.
  const probes = (await violations(page)).slice(before);
  expect(probes.filter((v) => v.directive === "script-src-elem" && v.blocked === "inline")).toHaveLength(1);
  expect(probes.filter((v) => v.directive === "connect-src" && v.blocked.includes("evil.example"))).toHaveLength(1);
  expect(probes.filter((v) => v.directive === "script-src-elem" && v.blocked.includes("evil.example"))).toHaveLength(1);
  expect(probes).toHaveLength(3);
});
