# Sprigo on your phone (companion mode)

The desktop app is the server; the phone's browser is the screen, microphone and speaker. Data, speech recognition, Ollama and the cloud AI key stay on the desktop.

## 1. Why it can stay simple

1. **The UI already runs in a browser.** In dev mode the database runs on sql.js ([`src/db.ts`](../src/db.ts) `browserDb`), the AI on `window.fetch` ([`src/ai.ts`](../src/ai.ts)) and STT on Deepgram, all in the browser. No separate PWA layer is needed; only a few things depend on Tauri: the database, `transcribe`, and the addresses of Ollama and a cloud AI provider.
2. **No audio stream.** Voice activity detection runs in the browser ([`src/stt.ts`](../src/stt.ts) `listen`); what goes to the desktop is one batch of samples when an utterance ends. No WebSocket, a single POST.
3. **The Rust side is small.** SQL is bridged to the desktop webview (`companion-sql` event → `companion_reply`): same connection, same single writer, migrations in place. The bundled UI files are served with `app.asset_resolver()`, or from Vite under `tauri dev`.

## 2. Architecture

```
Phone browser ──HTTPS──▶ tailscale serve ──▶ 127.0.0.1:1430 (Sprigo desktop)
                                             ├─ GET  /*          bundled UI
                                             ├─ POST /sql        execute / select, through the webview
                                             ├─ POST /transcribe whisper, Deepgram or your own endpoint (f32 samples)
                                             ├─ /ai/*            → the cloud AI provider the desktop is set to, with its key
                                             └─ /ollama/*        → the configured Ollama address
```

- **HTTPS and access: Tailscale.** A phone microphone needs a secure context, so plain HTTP on the LAN does not work. `tailscale serve` provides a valid certificate and limits access to the learner's own tailnet. The server binds to `127.0.0.1` only. No QR pairing, tokens, rate limits, device list or self-signed certificates.
- **Rust:** [`src-tauri/src/companion.rs`](../src-tauri/src/companion.rs), a small HTTP server. Turned on in Settings, off by default.
- **Speech recognition runs on the desktop.** With Deepgram or a custom OpenAI-compatible endpoint selected, `/transcribe` reads the key (`stt-key.deepgram`, `stt-key.custom`) and the endpoint's saved address and model from the desktop. Keys stay on the desktop. The phone companion uses the desktop's Whisper recognizer when Wyoming is selected or when an older client omits the provider. An unknown provider gets HTTP 501. Standalone browser deployments can use the [Wyoming relays](../deploy/web/README.md).
- **The phone can only write the settings its UI actually uses.** `/sql` refuses writes to every other `device_settings` key, including the desktop-trusted ones: `ai`, `ai.backup`, `stt`, `stt.custom`, `tts`, `tts.local`, `update.beta`, `dev.*`, `companion` and `app.version`. Those steer the desktop's network calls, endpoints, providers, keys, updates or behaviour. The guard in [`companion.rs`](../src-tauri/src/companion.rs) tokenises every statement before it reaches the webview: `device_settings` writes must use the app's parameterised upsert (`setSetting`) with an allow-listed key the phone writes today (`last_profile`, `tts.phone`, `tts.speed`, `tts.accent.*`, `title-translations.*`), while DDL, `PRAGMA`, `ATTACH`, `VACUUM` and other statements are refused so the phone cannot install a trigger or view that edits a protected key. Learner tables still sync. `/transcribe` also reads the desktop's own `stt` setting and answers 400 unless the desktop owner picked the custom endpoint (defence in depth), and it redacts the key and the saved address from any error it sends back.
- **Cloud AI goes through the desktop too.** On the phone a cloud provider's calls go to `/ai/*` ([`src/aiRoute.ts`](../src/aiRoute.ts) `relay`) and the desktop repeats them at the provider it is set to, adding its keychain key ([`companion.rs`](../src-tauri/src/companion.rs) `ai`). The phone never sees the key, and it never names the upstream. An upstream 4xx/5xx is passed back as text, never as the vendor's body, a 3xx is not followed, and the key is scrubbed out of a successful body as well. Ollama keeps `/ollama`; LM Studio runs on the desktop's own localhost, so it is relayed too and the desktop's "runs locally on this computer" answer is what the phone shows.
- **The relay only reaches the provider's official API host.** The upstream is `AiProvider::default_base` — `api.openai.com`, `api.anthropic.com`, `generativelanguage.googleapis.com`, `openrouter.ai` — never the address saved in `device_settings`; the path the phone adds stays on that host and cannot climb out of it (not even percent-encoded). A saved custom endpoint (`baseURL`) is answered with 400 "Custom AI endpoints are not relayed to the phone" and works on the desktop only.
- **The relay is gated like `/sql`.** `/sql`, `/transcribe` and `/ai` all require the `X-Sprigo` header — a custom header forces a CORS preflight this server never answers, so another site's page cannot reach them. `/ai` also accepts GET (the model list); the other two are POST only. The phone calls its own origin, so its requests send the header without a preflight.
- **Writing through `/sql` is limited; the relays are still pinned.** The phone may write learner data and safe `device_settings` keys, but cannot change the desktop's provider, model or speech endpoint. The AI relay is pinned to the provider's official host anyway, as defence in depth: a rewritten setting could not point the relay at a host the phone controls, and the phone never sees the desktop's paid key.
- **UI:** `isCompanion` next to `isTauri`. Three things change: [`db.ts`](../src/db.ts) uses a remote `SqlDb` adapter, [`stt.ts`](../src/stt.ts) sends `transcribeSamples` to `/transcribe`, and [`ai.ts`](../src/ai.ts) points Ollama at `location.origin + "/ollama"` and a cloud provider at `location.origin + "/ai"` (routes in [`src/aiRoute.ts`](../src/aiRoute.ts)). Desktop-only screens (updates, data folder, autostart, notifications) are hidden.
- **One device at a time:** while the phone is connected, the desktop shows "Continuing on your phone"; "Continue here" reloads the data. No merging or conflict resolution.

## 3. Phone limits (iPhone Safari)

- Works: HTTPS through `tailscale serve`, microphone permission and VAD levels, the system voice, the `/ollama` proxy, and a cloud AI provider through the desktop's `/ai` relay (the key stays on the desktop).
- A custom AI endpoint saved on the desktop is refused on the phone (the relay only calls the official API host). A local model stays on the desktop: with LM Studio selected, the phone shows the desktop's "runs locally on this computer" answer.
- With the phone in silent mode, browser audio (system voice, Piper, Kokoro) is muted; the setup steps say so.
- Kokoro runs out of memory on iOS (`RangeError: Out of memory`, the WASM memory limit), so it is not offered on the phone.
- Piper works on the phone. The phone has its own voice setting (`tts.phone`): the system voice or Piper.

## 4. Out of scope

- A public URL (Cloudflare tunnel), QR pairing, tokens.
- A native mobile app (Tauri iOS/Android).
- Using the phone while the desktop is off.
- Choosing an AI provider on the phone: Settings there has no AI tab, and the relay always uses the desktop's provider and key.
- A custom AI endpoint on the phone: only the provider's official API host is relayed, so a custom `baseURL` works on the desktop only.
