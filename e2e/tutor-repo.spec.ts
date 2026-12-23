// M2: repo tutor import (root index or manifest, direct URL) and manual update, with raw.githubusercontent.com mocked.
import initSqlJs from "sql.js";
import { expect, test, type Locator, type Page } from "./fixtures/test";
import { mockOllama } from "./mockAi";

const RAW = "https://raw.githubusercontent.com";
const cors = { "access-control-allow-origin": "*" };

const CHARACTER = (fill = "#f2c9a0") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <g data-when="idle"><circle cx="100" cy="90" r="55" fill="${fill}"/></g>
  <g data-when="talking"><circle cx="100" cy="90" r="55" fill="${fill}"/></g>
  <g data-mouth-frame="0"><ellipse cx="100" cy="125" rx="12" ry="3" fill="#7a3b2e"/></g>
  <g data-mouth-frame="1"><ellipse cx="100" cy="125" rx="10" ry="8" fill="#7a3b2e"/></g>
  <g data-mouth-frame="2"><ellipse cx="100" cy="125" rx="12" ry="15" fill="#7a3b2e"/></g>
  <g data-mouth-frame="3"><ellipse cx="100" cy="125" rx="14" ry="22" fill="#7a3b2e"/></g>
</svg>`;

const SCENE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">
  <rect width="400" height="300" fill="#eef1f4"/>
</svg>`;

type ManifestExtra = { id: string; name: string; version: string; persona?: string; art?: { character?: string; scene?: string } };
function manifest({ id, name, version, persona = "A tutor from the repository.", art = { character: "character.svg", scene: "scene.svg" } }: ManifestExtra) {
  return JSON.stringify({
    format: 2, id, version, name, gender: "m", color: "#2f80ed", kokoroVoice: "am_michael",
    persona, topics: [{ id: "orders", goal: "order bread" }], art,
  });
}

/** Mock raw.githubusercontent.com with CORS headers; each file key is the path after the host. */
async function mockRaw(page: Page, files: Record<string, string | Buffer | (() => string | Buffer)>) {
  const requests: string[] = [];
  await page.route(`${RAW}/**`, async (route) => {
    const url = new URL(route.request().url());
    const key = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    requests.push(key);
    const entry = files[key];
    if (entry === undefined) return route.fulfill({ status: 404, headers: cors, body: "404: Not Found" });
    const body = typeof entry === "function" ? entry() : entry;
    const type = key.endsWith(".json") ? "application/json" : "image/svg+xml";
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": type }, body });
  });
  return requests;
}

test.beforeEach(async ({ page }) => { await mockOllama(page); });

async function onboard(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  await page.getByLabel("Name").fill("Ada");
  await page.getByRole("radiogroup", { name: "First course" }).getByRole("radio", { name: /Spanish/ }).click();
  await page.getByRole("button", { name: "Create profile" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Ollama found on this Mac")).toBeVisible();
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await sheet.getByRole("button", { name: "Cancel" }).click();
}

async function openImport(page: Page) {
  await onboard(page);
  await page.getByRole("button", { name: "Roleplay", exact: true }).click();
  await page.getByRole("button", { name: /Add a tutor/ }).click();
  const list = page.getByRole("dialog", { name: "My tutors" });
  await list.getByRole("button", { name: "Import", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Import a tutor" });
  await sheet.getByRole("tab", { name: "From a repo" }).click();
  return { list, sheet };
}

/** The row's ⋯ menu holds Update, so the row itself stays as compact as a local tutor's. */
async function updateTutor(list: Locator, name: string) {
  await list.getByRole("button", { name: `Options for ${name}` }).click();
  await list.getByRole("menuitem", { name: `Update ${name}` }).click();
}

/** Reads the tutor rows from the saved browser-preview DB (sql.js), so repeated reads never share a cached page module. */
async function storedTutors(page: Page) {
  const raw = await page.evaluate(() => localStorage.getItem("sprigo.devdb"));
  expect(raw).toBeTruthy();
  const SQL = await initSqlJs();
  const db = new SQL.Database(Buffer.from(raw!, "base64"));
  const result = db.exec("SELECT id, profile_id, data, art, scene, origin, source, created_at FROM tutors ORDER BY created_at, id");
  const cols = result[0]?.columns ?? [];
  const rows = (result[0]?.values ?? []).map((values) => {
    const row = Object.fromEntries(cols.map((c, i) => [c, values[i]]));
    return {
      ...JSON.parse(String(row.data)),
      id: row.id, profile_id: row.profile_id, art: row.art, scene: row.scene,
      origin: typeof row.origin === "string" ? JSON.parse(row.origin) : undefined,
      source: row.source, created_at: row.created_at,
    };
  });
  db.close();
  return rows as any[];
}

test("a GitHub index lists two tutors with previews and imports both with repo origins", async ({ page }) => {
  const files: Record<string, string> = {
    "acme/tutors/HEAD/sprigo-tutors.json": JSON.stringify({ format: 2, tutors: ["tutors/nils", "tutors/ada"] }),
    "acme/tutors/HEAD/tutors/nils/sprigo-tutor.json": manifest({ id: "nils", name: "Nils", version: "1.0.0" }),
    "acme/tutors/HEAD/tutors/nils/character.svg": CHARACTER(),
    "acme/tutors/HEAD/tutors/nils/scene.svg": SCENE,
    "acme/tutors/HEAD/tutors/ada/sprigo-tutor.json": manifest({ id: "ada", name: "Ada", version: "2.0.0" }),
    "acme/tutors/HEAD/tutors/ada/character.svg": CHARACTER("#c9d8f2"),
    "acme/tutors/HEAD/tutors/ada/scene.svg": SCENE,
  };
  await mockRaw(page, files);
  const { sheet } = await openImport(page);

  await sheet.getByLabel("GitHub repository or manifest URL").fill("https://github.com/acme/tutors");
  await sheet.getByRole("button", { name: "Find tutors" }).click();
  await expect(sheet.getByText("Pick the tutors to import:")).toBeVisible();
  await expect(sheet.getByRole("checkbox", { name: "Nils v1.0.0" })).toBeVisible();
  await expect(sheet.getByRole("checkbox", { name: "Ada v2.0.0" })).toBeVisible();
  await expect(sheet.locator(".face-svg")).toHaveCount(2);

  await sheet.getByRole("checkbox", { name: "Nils v1.0.0" }).check();
  await sheet.getByRole("checkbox", { name: "Ada v2.0.0" }).check();
  await sheet.getByRole("button", { name: "Import selected (2)" }).click();

  const consent = page.getByRole("dialog", { name: "Import a tutor" });
  await expect(consent.getByText("Nils", { exact: true })).toBeVisible();
  await expect(consent.getByText("Ada", { exact: true })).toBeVisible();
  await expect(consent.locator(".face-svg")).toHaveCount(2);
  await consent.getByLabel("I am responsible for this content").check();
  await consent.getByRole("button", { name: "Import tutor" }).click();

  const list = page.getByRole("dialog", { name: "My tutors" });
  await expect(list.getByText("Nils", { exact: true })).toBeVisible();
  await expect(list.getByText("Ada", { exact: true })).toBeVisible();
  for (const name of ["Nils", "Ada"]) {
    await list.getByRole("button", { name: `Options for ${name}` }).click();
    await expect(list.getByRole("menuitem", { name: `Update ${name}` })).toBeVisible();
    await list.getByRole("button", { name: `Options for ${name}` }).click();
  }

  const rows = await storedTutors(page);
  expect(rows).toHaveLength(2);
  const nils = rows.find((r) => r.name === "Nils")!;
  const ada = rows.find((r) => r.name === "Ada")!;
  expect(nils.id).not.toBe(ada.id);
  expect(nils.id).toMatch(/^custom:/);
  expect(nils.source).toBe("imported");
  expect(ada.source).toBe("imported");
  for (const row of rows) {
    expect(row.art).toContain('data-mouth-frame="3"');
  }
  expect(nils.origin).toMatchObject({
    kind: "github", owner: "acme", repo: "tutors", ref: "HEAD", path: "tutors/nils", id: "nils", version: "1.0.0", customized: false,
  });
  expect(ada.origin).toMatchObject({
    kind: "github", owner: "acme", repo: "tutors", ref: "HEAD", path: "tutors/ada", id: "ada", version: "2.0.0", customized: false,
  });
  expect(nils.scene).toMatch(/^data:image\/svg\+xml;base64,/);
});

test("a repo tutor falls back to the root manifest, checks updates and updates in place after an edit", async ({ page }) => {
  let version = "1.0.0";
  let name = "Nils";
  let fill = "#f2c9a0";
  const files: Record<string, () => string> = {
    "acme/one/HEAD/sprigo-tutor.json": () => manifest({ id: "nils", name, version, persona: "A baker who explains bread.", art: { character: "character.svg" } }),
    "acme/one/HEAD/character.svg": () => CHARACTER(fill),
  };
  const requests = await mockRaw(page, files);
  const { sheet } = await openImport(page);

  await sheet.getByLabel("GitHub repository or manifest URL").fill("https://github.com/acme/one");
  await sheet.getByRole("button", { name: "Find tutors" }).click();
  await sheet.getByRole("checkbox", { name: "Nils v1.0.0" }).check();
  await sheet.getByRole("button", { name: "Import selected (1)" }).click();
  const consent = page.getByRole("dialog", { name: "Import a tutor" });
  await consent.getByLabel("I am responsible for this content").check();
  await consent.getByRole("button", { name: "Import tutor" }).click();
  const list = page.getByRole("dialog", { name: "My tutors" });
  await expect(list.getByText("Nils", { exact: true })).toBeVisible();
  expect(requests).toContain("acme/one/HEAD/sprigo-tutors.json");
  expect(requests).toContain("acme/one/HEAD/sprigo-tutor.json");

  const before = (await storedTutors(page))[0];

  // Up to date: nothing to apply, just the stored version.
  await updateTutor(list, "Nils");
  let update = page.getByRole("dialog", { name: "Update Nils?" });
  await expect(update.getByText("Already up to date (v1.0.0).")).toBeVisible();
  await expect(update.getByRole("button", { name: "Update tutor" })).toHaveCount(0);
  await update.getByRole("button", { name: "Close" }).click();

  // Edit marks the tutor customized; the row now carries the edited name.
  await expect(list).toBeHidden();
  await page.getByRole("button", { name: /Add a tutor/ }).click();
  const list2 = page.getByRole("dialog", { name: "My tutors" });
  await list2.getByRole("button", { name: "Options for Nils" }).click();
  await list2.getByRole("menuitem", { name: "Edit" }).click();
  const form = page.getByRole("dialog", { name: "Edit tutor" });
  await form.getByLabel("Name").fill("Nils Berg");
  await form.getByRole("button", { name: "Save tutor" }).click();
  await expect(list2.getByText("Nils Berg", { exact: true })).toBeVisible();
  const edited = (await storedTutors(page))[0];
  expect(edited.id).toBe(before.id);
  expect(edited.origin?.customized).toBe(true);

  // A new manifest version is offered with `v1.0.0 → v1.1.0` and the customized warning.
  version = "1.1.0";
  name = "Nils Two";
  fill = "#123456";
  await updateTutor(list2, "Nils Berg");
  update = page.getByRole("dialog", { name: "Update Nils Berg?" });
  await expect(update.getByText("v1.0.0 → v1.1.0")).toBeVisible();
  await expect(update.getByText("You edited this tutor. Updating replaces your edits with the repository version.")).toBeVisible();
  await update.getByRole("button", { name: "Update tutor" }).click();

  const listAgain = page.getByRole("dialog", { name: "My tutors" });
  await expect(listAgain.getByText("Nils Two", { exact: true })).toBeVisible();
  const after = (await storedTutors(page))[0];
  expect(after.id).toBe(before.id);
  expect(after.created_at).toBe(before.created_at);
  expect(after.source).toBe("imported");
  expect(after.art).toContain("#123456");
  expect(after.persona).toBe("A baker who explains bread.");
  expect(after.origin).toMatchObject({
    kind: "github", owner: "acme", repo: "one", ref: "HEAD", path: "", id: "nils", version: "1.1.0", customized: false,
  });

  await updateTutor(listAgain, "Nils Two");
  update = page.getByRole("dialog", { name: "Update Nils Two?" });
  await expect(update.getByText("Already up to date (v1.1.0).")).toBeVisible();
});

const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=", "base64");

test("a direct https manifest URL imports with url origin, png scene and updates in place", async ({ page }) => {
  let version = "1.0.0";
  let failNextManifest = false;
  await page.route("https://example.com/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = (value: string | Buffer) => route.fulfill({ status: 200, headers: { ...cors }, body: value });
    if (path === "/t/sprigo-tutor.json") {
      if (failNextManifest) return route.fulfill({ status: 503, headers: cors, body: "down" });
      return route.fulfill({
        status: 200, headers: { ...cors, "content-type": "application/json" },
        body: manifest({ id: "nils", name: "Nils", version, art: { character: "character.svg", scene: "scene.png" } }),
      });
    }
    if (path === "/t/character.svg") return body(CHARACTER());
    if (path === "/t/scene.png") return body(PNG_1X1);
    return route.fulfill({ status: 404, headers: cors, body: "404" });
  });
  const { sheet } = await openImport(page);
  await sheet.getByLabel("GitHub repository or manifest URL").fill("https://example.com/t/sprigo-tutor.json");
  await sheet.getByRole("button", { name: "Find tutors" }).click();
  await sheet.getByRole("checkbox", { name: "Nils v1.0.0" }).check();
  await sheet.getByRole("button", { name: "Import selected (1)" }).click();
  const consent = page.getByRole("dialog", { name: "Import a tutor" });
  await expect(consent.locator(".scene-img")).toBeVisible();
  await consent.getByLabel("I am responsible for this content").check();
  await consent.getByRole("button", { name: "Import tutor" }).click();

  const list = page.getByRole("dialog", { name: "My tutors" });
  await expect(list.getByText("Nils", { exact: true })).toBeVisible();
  const before = (await storedTutors(page))[0];
  expect(before.origin).toMatchObject({ kind: "url", url: "https://example.com/t/sprigo-tutor.json", id: "nils", version: "1.0.0", customized: false });
  expect(before.scene).toBe(`data:image/png;base64,${PNG_1X1.toString("base64")}`);

  version = "1.2.0";
  failNextManifest = true;
  await updateTutor(list, "Nils");
  const update = page.getByRole("dialog", { name: "Update Nils?" });
  await expect(update.getByText("Could not reach the server. Check your connection and try again.")).toBeVisible();
  failNextManifest = false;
  await update.getByRole("button", { name: "Try again" }).click();
  await expect(update.getByText("v1.0.0 → v1.2.0")).toBeVisible();
  await expect(update.getByText("You edited this tutor. Updating replaces your edits with the repository version.")).toHaveCount(0);
  await update.getByRole("button", { name: "Update tutor" }).click();
  await expect(page.getByRole("dialog", { name: "My tutors" }).getByText("Nils", { exact: true })).toBeVisible();
  const after = (await storedTutors(page))[0];
  expect(after.id).toBe(before.id);
  expect(after.origin).toMatchObject({ kind: "url", url: "https://example.com/t/sprigo-tutor.json", id: "nils", version: "1.2.0", customized: false });
});

test("redirects to another origin are rejected without contacting the target", async ({ page }) => {
  let targetHits = 0;
  await page.route("https://evil.example/**", (route) => {
    targetHits += 1;
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: "{}" });
  });
  await page.route(`${RAW}/**`, (route) => route.fulfill({ status: 302, headers: { ...cors, location: "https://evil.example/leak" }, body: "" }));
  const { sheet } = await openImport(page);
  await sheet.getByLabel("GitHub repository or manifest URL").fill("https://github.com/acme/secret");
  await sheet.getByRole("button", { name: "Find tutors" }).click();
  await expect(sheet.getByText("Could not reach the server. Check your connection and try again.")).toBeVisible();
  expect(targetHits).toBe(0);
});

test("a body without Content-Length is streamed and cancelled once it exceeds its limit", async ({ page }) => {
  await page.goto("/");
  const r = await page.evaluate(async () => {
    const m = await import("/src/tutorRepoClient.ts");
    let pulls = 0, cancelled = 0;
    const big = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 100) { controller.close(); return; }
        controller.enqueue(new Uint8Array(1024));
      },
      cancel() { cancelled += 1; },
    });
    let tooLarge: string | undefined;
    try {
      await m.readCappedBody(new Response(big), "https://raw.githubusercontent.com/o/r/HEAD/a.svg", 4096);
    } catch (e) {
      tooLarge = `${(e as Error).name}:${(e as { kind?: string }).kind}`;
    }
    const okBytes = await m.readCappedBody(new Response(new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.enqueue(new Uint8Array([4, 5])); c.close(); },
    })), "https://raw.githubusercontent.com/o/r/HEAD/b.svg", 10);
    const budget = { used: 4 * 1024 * 1024 - 4 };
    let budgetLarge: string | undefined;
    try {
      await m.readCappedBody(new Response(new ReadableStream<Uint8Array>({
        start(c) { c.enqueue(new Uint8Array(5)); c.close(); },
      })), "https://raw.githubusercontent.com/o/r/HEAD/c.svg", 1000, budget);
    } catch (e) {
      budgetLarge = (e as { kind?: string }).kind;
    }
    return { tooLarge, pulls, cancelled, ok: [...okBytes], budgetLarge, budgetUsed: budget.used };
  });
  expect(r.tooLarge).toBe("TutorRepoError:tooLarge");
  expect(r.cancelled).toBeGreaterThan(0);
  expect(r.pulls).toBeLessThan(100);
  expect(r.ok).toEqual([1, 2, 3, 4, 5]);
  expect(r.budgetLarge).toBe("tooLarge");
  expect(r.budgetUsed).toBe(4 * 1024 * 1024 - 4);
});

test("a batch import names the failed tutor, shows its detail and says nothing was saved", async ({ page }) => {
  const broken = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
    <g data-mouth-frame="0"/><g data-mouth-frame="1"/>
  </svg>`;
  const files: Record<string, string> = {
    "acme/tutors/HEAD/sprigo-tutors.json": JSON.stringify({ format: 2, tutors: ["tutors/nils", "tutors/ada"] }),
    "acme/tutors/HEAD/tutors/nils/sprigo-tutor.json": manifest({ id: "nils", name: "Nils", version: "1.0.0", art: { character: "character.svg" } }),
    "acme/tutors/HEAD/tutors/nils/character.svg": CHARACTER(),
    "acme/tutors/HEAD/tutors/ada/sprigo-tutor.json": manifest({ id: "ada", name: "Ada", version: "2.0.0", art: { character: "character.svg" } }),
    "acme/tutors/HEAD/tutors/ada/character.svg": broken,
  };
  await mockRaw(page, files);
  const { sheet } = await openImport(page);
  await sheet.getByLabel("GitHub repository or manifest URL").fill("https://github.com/acme/tutors");
  await sheet.getByRole("button", { name: "Find tutors" }).click();
  await sheet.getByRole("checkbox", { name: "Nils v1.0.0" }).check();
  await sheet.getByRole("checkbox", { name: "Ada v2.0.0" }).check();
  await sheet.getByRole("button", { name: "Import selected (2)" }).click();
  await expect(sheet.getByText("Ada could not be imported:")).toBeVisible();
  await expect(sheet.getByText("This tutor's art is not valid.")).toBeVisible();
  await expect(sheet.getByText("art.character: is missing mouth frame 2")).toBeVisible();
  await expect(sheet.getByText("Nothing was saved.")).toBeVisible();
  expect(await storedTutors(page)).toHaveLength(0);
});

test("repo import shows localized errors for unsupported URLs, 404, rate limits, invalid manifests and oversized art", async ({ page }) => {
  let mode: "missing" | "rate" | "invalid" | "big" = "missing";
  await page.route(`${RAW}/**`, (route) => {
    const key = decodeURIComponent(new URL(route.request().url()).pathname.replace(/^\/+/, ""));
    if (mode === "rate") return route.fulfill({ status: 429, headers: cors, body: "rate limited" });
    if (mode === "missing") return route.fulfill({ status: 404, headers: cors, body: "404" });
    if (mode === "invalid") {
      if (key.endsWith("sprigo-tutor.json")) {
        return route.fulfill({
          status: 200, headers: { ...cors, "content-type": "application/json" },
          body: JSON.stringify({ format: 2, id: "bad", version: "1.0.0", name: "Bad", art: { character: "character.svg" } }),
        });
      }
      return route.fulfill({ status: 404, headers: cors, body: "404" });
    }
    if (key === "acme/big/HEAD/sprigo-tutors.json") {
      return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ format: 2, tutors: ["tutors/nils"] }) });
    }
    if (key === "acme/big/HEAD/tutors/nils/sprigo-tutor.json") {
      return route.fulfill({
        status: 200, headers: { ...cors, "content-type": "application/json" },
        body: manifest({ id: "nils", name: "Nils", version: "1.0.0", art: { character: "character.svg" } }),
      });
    }
    if (key === "acme/big/HEAD/tutors/nils/character.svg") {
      return route.fulfill({ status: 200, headers: { ...cors, "content-type": "image/svg+xml" }, body: CHARACTER().replace("</svg>", `${" ".repeat(300 * 1024)}</svg>`) });
    }
    return route.fulfill({ status: 404, headers: cors, body: "404" });
  });
  const { sheet } = await openImport(page);
  const input = sheet.getByLabel("GitHub repository or manifest URL");
  const find = sheet.getByRole("button", { name: "Find tutors" });

  await input.fill("https://example.com/not-a-manifest");
  await find.click();
  await expect(sheet.getByText("Use a public GitHub repository link, a folder link inside it, or an https link to a sprigo-tutor.json file.")).toBeVisible();

  await input.fill("https://github.com/acme/missing");
  await find.click();
  await expect(sheet.getByText("No tutor was found at this address (404).")).toBeVisible();

  mode = "rate";
  await find.click();
  await expect(sheet.getByText("GitHub is limiting requests right now. Wait a few minutes and try again.")).toBeVisible();

  mode = "invalid";
  await input.fill("https://github.com/acme/bad");
  await find.click();
  await expect(sheet.getByText("This tutor manifest is not valid.")).toBeVisible();
  await expect(sheet.getByText(/persona:/)).toBeVisible();
  await expect(sheet.getByText(/topics:/)).toBeVisible();

  mode = "big";
  await input.fill("https://github.com/acme/big");
  await find.click();
  await sheet.getByRole("checkbox", { name: "Nils v1.0.0" }).check();
  await sheet.getByRole("button", { name: "Import selected (1)" }).click();
  await expect(sheet.getByText("This tutor or one of its files is too large to import.")).toBeVisible();
  expect(await storedTutors(page)).toHaveLength(0);
});

test("a repo tutor row keeps the name visible and its actions inside the row on a narrow screen", async ({ page }) => {
  const longName = "Moss Alexander Montgomery-Wellington";
  await mockRaw(page, {
    "acme/long/HEAD/sprigo-tutor.json": manifest({ id: "moss", name: longName, version: "1.0.0", art: { character: "character.svg" } }),
    "acme/long/HEAD/character.svg": CHARACTER(),
  });
  const { sheet } = await openImport(page);
  await sheet.getByLabel("GitHub repository or manifest URL").fill("https://github.com/acme/long");
  await sheet.getByRole("button", { name: "Find tutors" }).click();
  await sheet.getByRole("checkbox", { name: `${longName} v1.0.0` }).check();
  await sheet.getByRole("button", { name: "Import selected (1)" }).click();
  const consent = page.getByRole("dialog", { name: "Import a tutor" });
  await consent.getByLabel("I am responsible for this content").check();
  await consent.getByRole("button", { name: "Import tutor" }).click();

  const list = page.getByRole("dialog", { name: "My tutors" });
  await page.setViewportSize({ width: 360, height: 800 });
  const row = list.locator(".card.od-row").filter({ hasText: longName });
  await expect(row.getByRole("button", { name: `Options for ${longName}` })).toBeVisible();
  const layout = await row.evaluate((el) => {
    const rowBox = el.getBoundingClientRect();
    const name = el.querySelector("b")!;
    const line = name.parentElement!;
    const lineBox = line.getBoundingClientRect();
    const badge = el.querySelector(".soon-tag")!;
    const menu = el.querySelector(".menu-wrap button")!;
    const inside = (box: DOMRect) =>
      box.left >= rowBox.left - 0.5 && box.right <= rowBox.right + 0.5 && box.top >= rowBox.top - 0.5 && box.bottom <= rowBox.bottom + 0.5;
    return {
      nameVisible: lineBox.width > 0 && lineBox.height > 0 && line.scrollWidth > line.clientWidth,
      nameInRow: inside(lineBox),
      badgeInRow: inside(badge.getBoundingClientRect()),
      actionsInRow: inside(menu.getBoundingClientRect()),
      rowOverflows: el.scrollWidth > el.clientWidth + 1,
    };
  });
  expect(layout).toEqual({ nameVisible: true, nameInRow: true, badgeInRow: true, actionsInRow: true, rowOverflows: false });
});
