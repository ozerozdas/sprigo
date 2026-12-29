# Plan: first-device AI setup as a wizard (after the first profile)

Asked 2026-12-29: on a device where AI was never set up, onboarding continues after profile creation with the AI
setup, step by step: model, then voice (TTS), then microphone (STT), so the first lesson works without visiting
Settings. If AI is already set up on the device (any later profile), nothing is shown. Branch `feature/ui-polish`.

## Today (facts)
- Model, backup, TTS and STT settings are device-wide (`device_settings`: `ai`, `ai.backup`, `tts`/`tts.*`,
  `stt`/`stt.*`; keys in the keychain). Shown in Settings → AI tab with a "device-wide" note (commit 94f00c9).
- First run: `createProfile` lands on `#settings` without AI; `App.tsx` opens the style choice, then `AiSheet` once
  per launch (`aiOffered`), step 8.
- `AiSheet` (`Settings.tsx:301`) → `AiConfigSheet`, whose save and back return with `openSheet(<AiSheet />)` (`:359`).
- `TtsSheet` / `SttSheet` (`VoiceSettings.tsx:75`, `:314`) open from `TtsRow` / `SttRow`; their sub-sheets
  (ElevenLabs, local TTS, Deepgram, custom STT, Whisper, try) return through a local `back()` that rebuilds the sheet.
- Defaults that already work with no setup: TTS `system`, STT `whisper`.

## Design
One optional prop, `setup?: SetupStep`, on `AiSheet`, `TtsSheet` and `SttSheet`:

```ts
// src/screens/setupWizard.ts (new, tiny)
export type SetupStep = { n: 1 | 2 | 3; next: () => void };
export const SETUP_TOTAL = 3;
```

- With `setup`, the sheet shows "Step n of 3" and a progress bar above its heading (same markup as the profile
  wizard), and its bottom Cancel becomes two buttons in one row: ghost "Skip" and primary "Next" (step 3: "Start
  learning"). Next on step 1 is enabled only once a provider is saved (`ai` set); Skip is always there. Without
  `setup` the sheets render exactly as today.
- Every `back()` / save-return inside these sheets passes the same `setup` through, so a sub-sheet returns to the
  wizard step, not to the plain sheet. (`AiConfigSheet` gets `setup` too and hands it back to `AiSheet`; voice sub-sheets
  get it through the existing `back` closure.)
- `src/App.tsx`: the `aiOffered` effect opens `<AiSheet setup={{ n: 1, next: step2 }} />` instead of `<AiSheet />`,
  only when `!ai` (unchanged condition, so a device with AI never sees it). `step2` opens
  `<TtsSheet initial={current} onChange={noop} setup={{ n: 2, next: step3 }} />`, `step3` the STT sheet, whose Next
  closes the sheet and `go("learn")`. Skip on any step moves to the next step; skipping step 3 also ends on Learn.
  `TtsSheet` and `SttSheet` get exported; their `initial` is read with the existing `ttsProvider()` / `sttProvider()`.
- Locales: `setup.step` ("Step {{n}} of {{total}}"), `setup.next`, `setup.skip`, `setup.start` ("Start learning");
  tr translated, others English (`src/locales.test.ts`).
- The lesson's "Set up" (step 8) and Settings keep opening the plain sheets.

## Tests
- e2e: the shared AI onboarding in specs saves Ollama then clicks Cancel today. With the wizard, Cancel is gone on
  the first-run sheet. Add one helper next to `createProfile` (`e2e/fixtures/profile.ts`): `finishAiSetup(page)` =
  save Ollama, Next, Next (voice), Start learning; then move each spec's inline Ollama block to it. Count first:
  `grep -l 'Ollama found on this Mac\|radio", { name: /Ollama/' e2e/*.spec.ts`. Specs that expect to be on
  Settings after onboarding get a short navigation instead (they fail loudly if missed).
- New `e2e/setupWizard.spec.ts`: first profile → style choice → wizard steps 1–3 with step labels and focus;
  Next disabled on step 1 until a model is saved; Skip moves on; finishing lands on Learn; a second profile on the
  same device shows no wizard; Settings → AI → Change still shows the plain sheet with Cancel; axe on each step.

## Milestones
A. Helper `finishAiSetup` + spec migration with today's behaviour (save, Cancel), no app change; e2e green; commit.
B. Wizard (props, App wiring, locales), helper switches to Next/Next/Start; new spec; all checks green; commit.

## Out of scope
- New providers, changing defaults, or downloading models on the user's behalf.
- Landing route of a new profile on later devices; the profile wizard itself.
