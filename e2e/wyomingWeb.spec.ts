import { Buffer } from "node:buffer";
import { expect, test } from "./fixtures/test";
import { createProfile, openSettings } from "./fixtures/profile";
import { wav16 } from "../src/wav";

test.skip(process.env.VITE_STANDALONE_WEB !== "1", "requires the standalone web app");

test("standalone web uses configured Wyoming relays without a desktop or a browser-supplied host", async ({ page }) => {
  let configRequests = 0;
  await page.route("**/web-config", (route) => {
    configRequests++;
    return route.fulfill({ json: { model: "mock:latest", wyoming: { tts: true, stt: true } } });
  });
  await page.route("**/wyoming/describe?*", (route) => {
    const kind = new URL(route.request().url()).searchParams.get("kind");
    expect(route.request().postDataJSON()).toEqual({});
    expect(route.request().headers()["x-sprigo"]).toBe("1");
    return route.fulfill({ json: kind === "tts"
      ? { tts: [{ name: "kokoro", voices: [{ name: "ef_dora", languages: ["es"] }] }] }
      : { asr: [{ name: "whisper", models: [{ name: "auto" }] }] },
    });
  });
  await page.route("**/wyoming/synthesize", (route) => route.fulfill({
    contentType: "audio/wav", body: Buffer.from(wav16(new Float32Array(1600))),
  }));
  await page.route("**/wyoming/transcribe?*", (route) => {
    expect(route.request().postDataBuffer()).toEqual(Buffer.from([0xff, 0x7f, 1, 0x80]));
    expect(new URL(route.request().url()).searchParams.get("lang")).toBe("es");
    return route.fulfill({ body: "hola" });
  });
  await page.goto("/");
  await createProfile(page);
  await openSettings(page, "AI & voice");
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = page.locator("#set-panel");
  const change = (name: string) => panel.locator(".od-row").filter({ has: page.getByText(name, { exact: true }) }).getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog");
  const save = sheet.getByRole("button", { name: "Save", exact: true });
  const closeTts = sheet.getByRole("button", { name: "Close", exact: true }).and(sheet.locator(".sheet-actions button"));

  await change("Text to speech");
  await sheet.getByRole("radio", { name: /Local speech server/ }).click();
  await expect(sheet.getByLabel("Server address", { exact: true })).toHaveCount(0);
  await save.click();
  await sheet.getByRole("button", { name: "Assign Voices" }).click();
  const female = sheet.getByLabel("Default female voice", { exact: true });
  await sheet.getByRole("combobox", { name: "Browse voices for Default female voice", exact: true }).selectOption("ef_dora");
  await expect(female).toHaveValue("ef_dora");
  const sample = page.waitForRequest((request) => request.url().endsWith("/wyoming/synthesize"));
  await sheet.getByRole("button", { name: "Preview voice for Default female voice" }).click();
  expect((await sample).postDataJSON()).toEqual({ text: expect.any(String), language: "es", voice: "ef_dora", program: null, speaker: null });
  await save.click();
  await closeTts.click();

  await page.reload();
  await page.getByRole("tab", { name: "AI & voice" }).click();
  await change("Text to speech");
  await sheet.getByRole("button", { name: "Assign Voices" }).click();
  await expect(female).toHaveValue("ef_dora");
  await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
  await closeTts.click();

  await change("Speech recognition");
  await sheet.getByRole("radio", { name: /Custom endpoint/ }).click();
  await sheet.getByRole("combobox", { name: "Protocol" }).selectOption("wyoming");
  await expect(sheet.getByLabel("Server address", { exact: true })).toHaveCount(0);
  await expect(sheet.getByLabel(/API key/i)).toHaveCount(0);
  await sheet.getByRole("button", { name: "Test connection" }).click();
  await expect(sheet.locator('datalist option[value="auto"]')).toHaveCount(1);
  await save.click();
  await expect(sheet.getByRole("radio", { name: /Custom endpoint.*Wyoming/ })).toHaveAttribute("aria-checked", "true");
  await expect(page.evaluate(async () => {
    const path = "/src/wyomingClient.ts";
    const { transcribeWyoming } = await import(path);
    return transcribeWyoming(new Float32Array([1, -1]), "es", "auto");
  })).resolves.toBe("hola");
  expect(configRequests).toBe(2); // One shared configuration request before and after reload.
});
