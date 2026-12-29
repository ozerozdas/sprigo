// Hands-free live call (#32): voice commands don't become turns, "stop" says goodbye and ends, and the session ends
// itself after ten minutes. The fake microphone plays a tone/silence loop so the app's own VAD cuts utterances; the
// recognizer is mocked, and so is the system voice (utterances end at once in headless Chromium).
import { expect, test, type Page } from "./fixtures/test";
import { createProfile } from "./fixtures/profile";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mockOllama } from "./mockAi";

/** 1 s of tone, 1.6 s of silence, looping: enough for the VAD to cut one utterance after another. */
function micWav() {
  const rate = 48000, tone = rate, gap = Math.floor(rate * 1.6), cycles = 8, frames = (tone + gap) * cycles;
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + frames * 2, 4); wav.write("WAVE", 8);
  wav.write("fmt ", 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(frames * 2, 40);
  let at = 44;
  for (let c = 0; c < cycles; c++) {
    for (let s = 0; s < tone; s++) { wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * s) / rate) * 0.3 * 32767), at); at += 2; }
    at += gap * 2; // zeroed: the VAD hears the silence and cuts the utterance
  }
  return wav;
}
const MIC = join(tmpdir(), "sprigo-handsfree-mic.wav");
writeFileSync(MIC, micWav());
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${MIC}`] } });

let heard = ""; // what the mocked recognizer returns for the next utterance
let chats: any[] = []; // every chat completion request, so a test can prove a command made no turn
const chatText = () => chats.flatMap((b) => (b.messages ?? []).map((m: any) => String(m.content ?? ""))).join("\n");

/** Every utterance is 440 Hz in the fake devices, so the system voice is stubbed out: it starts and ends at once. */
async function stubVoice(page: Page) {
  await page.addInitScript(() => {
    const voices = [{ name: "Test", lang: "en-US", default: true, localService: true, voiceURI: "test" }];
    class Utterance {
      text: string; lang = ""; voice: unknown = null; pitch = 1; rate = 1;
      onstart: ((e: unknown) => void) | null = null; onend: ((e: unknown) => void) | null = null; onerror: ((e: unknown) => void) | null = null;
      constructor(text: string) { this.text = text; }
    }
    const synth = {
      getVoices: () => voices, speak: (u: Utterance) => { u.onstart?.({}); u.onend?.({ type: "end" }); },
      cancel() {}, pause() {}, resume() {}, addEventListener() {}, removeEventListener() {},
      speaking: false, pending: false, paused: false,
    };
    Object.defineProperty(window, "speechSynthesis", { configurable: true, get: () => synth });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { configurable: true, value: Utterance });
  });
}

test.beforeEach(async ({ page }) => {
  heard = "";
  chats = [];
  await mockOllama(page, { onChat: (body) => chats.push(body) });
  await stubVoice(page);
  await page.addInitScript(() => localStorage.setItem("sprigo.devkey.deepgram", "test-key"));
  await page.route("https://api.deepgram.com/**", (r) =>
    r.fulfill({ json: { results: { channels: [{ alternatives: [{ transcript: heard }] }] } } }));
});

/** First run: a profile learning Spanish, the mocked Ollama, and Deepgram as the recognizer. */
async function onboard(page: Page) {
  await page.goto("/");
  await createProfile(page);
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("tab", { name: "AI & voice" }).click();
  await page.locator("#set-panel .od-row").filter({ has: page.getByText("Speech recognition", { exact: true }) }).getByRole("button", { name: "Change" }).click();
  await page.getByRole("dialog").getByRole("radio", { name: /Deepgram/ }).click();
  await expect(page.getByText("Voice settings saved")).toBeVisible();
  await page.keyboard.press("Escape");
}

/** Onboards and opens Mia's live lesson, waiting for the call to listen. */
async function openCall(page: Page) {
  await onboard(page);
  await page.getByRole("button", { name: "Practice", exact: true }).click();
  await page.getByRole("button", { name: /Lesson with a tutor/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Mia\b/ }).click();
  await expect(page.getByRole("button", { name: "End call" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Turn microphone off" })).toBeVisible({ timeout: 15_000 });
}

test("a voice command is handled without becoming a learner turn, and stop says goodbye then ends", async ({ page }) => {
  await openCall(page);
  await page.getByRole("button", { name: "Hands-free mode" }).click();
  await expect(page.getByRole("button", { name: "Hands-free mode" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Messages" })).toBeHidden(); // the touch controls are gone
  await page.waitForTimeout(3000); // let the utterance already in flight when hands-free turned on drain (it is echo, not a command)

  const before = chats.length;
  heard = "repeat"; // the next utterance the mocked recognizer returns
  const replay = page.locator(".call-pane.tutor .call-transcript .call-line");
  await expect(replay).toContainText("hola", { timeout: 20_000 }); // the tutor's last turn, replayed
  await page.waitForTimeout(2500); // a few more VAD cycles: a turn would have reached the model by now
  expect(chats.length).toBe(before);
  expect(chatText()).not.toContain('The learner said: "repeat"');

  heard = "stop";
  await expect(page.getByText("Lesson complete!")).toBeVisible({ timeout: 25_000 });
  expect(chatText()).toContain("The learner said they want to stop"); // the tutor was asked for a goodbye first
  expect(chatText()).not.toContain('The learner said: "stop"');
});

test("hands-free ends itself after ten minutes", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-06-15T10:00:00") });
  await openCall(page);
  await page.getByRole("button", { name: "Hands-free mode" }).click();
  await expect(page.getByText(/10:00 left/)).toBeVisible();

  await page.clock.fastForward(10 * 60_000);
  await expect(page.getByText("Lesson complete!")).toBeVisible({ timeout: 30_000 });
  expect(chatText()).toContain("You close a language lesson"); // the spoken recap ran before the result screen
});
