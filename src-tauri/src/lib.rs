use tauri::Manager;

mod companion;
mod data;
mod netcheck;
mod oauth;
mod repo_http;
mod wyoming;

/// User-installed courses (DECISIONS B3): `<app data>/courses/*.yml`, returned as (file name, text).
/// The folder is created on first call so users can find where to drop files.
#[tauri::command]
fn list_user_courses(app: tauri::AppHandle) -> Result<Vec<(String, String)>, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("courses");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        if matches!(path.extension().and_then(|e| e.to_str()), Some("yml" | "yaml")) {
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            out.push((name, std::fs::read_to_string(&path).map_err(|e| e.to_string())?));
        }
    }
    Ok(out)
}

/// Beta channel (#41): the updater's JS `check()` can't change endpoints, so beta testers check here.
/// The `updater-beta` release holds the latest.json of the newest published release, pre-releases included
/// (.github/workflows/channel.yml). Same metadata as the plugin's own `check`, so `new Update(meta)` installs it.
const BETA_ENDPOINT: &str = "https://github.com/ozerozdas/sprigo/releases/download/updater-beta/latest.json";

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateMeta {
    rid: tauri::ResourceId,
    current_version: String,
    version: String,
    body: Option<String>,
    raw_json: serde_json::Value,
}

#[tauri::command]
async fn check_beta(webview: tauri::Webview) -> Result<Option<UpdateMeta>, String> {
    use tauri_plugin_updater::UpdaterExt;
    let url = tauri::Url::parse(BETA_ENDPOINT).map_err(|e| e.to_string())?;
    let updater = webview.updater_builder().endpoints(vec![url]).map_err(|e| e.to_string())?.build().map_err(|e| e.to_string())?;
    Ok(updater.check().await.map_err(|e| e.to_string())?.map(|u| UpdateMeta {
        current_version: u.current_version.clone(),
        version: u.version.clone(),
        body: u.body.clone(),
        raw_json: u.raw_json.clone(),
        rid: webview.resources_table().add(u),
    }))
}

/// API keys live in the OS keychain (DECISIONS A6), never in SQLite.
fn secret_entry(key: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new("com.ozerozdas.sprigo", key).map_err(|e| e.to_string())
}

#[tauri::command]
fn secret_get(key: String) -> Result<Option<String>, String> {
    match secret_entry(&key)?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// `None` deletes the key.
#[tauri::command]
fn secret_set(key: String, value: Option<String>) -> Result<(), String> {
    let entry = secret_entry(&key)?;
    match value {
        Some(v) => entry.set_password(&v).map_err(|e| e.to_string()),
        None => match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        },
    }
}

/// Speech-to-text (DECISIONS D2): whisper.cpp runs in-process (Metal on Apple silicon); the model ships inside
/// the app bundle, so nothing has to be installed or started. Loaded on first use, then kept in memory.
const STT_MODEL: &str = "resources/ggml-base-q5_1.bin";
static STT: std::sync::Mutex<Option<(std::path::PathBuf, whisper_rs::WhisperContext)>> = std::sync::Mutex::new(None);

/// Bigger Whisper models the learner can download (Settings > Speech recognition > gear): `<app data>/models/<file>`.
/// `models/whisper.txt` names the chosen one; without it (or its file) the bundled base model is used.
fn stt_file(name: &str) -> Option<&'static str> {
    match name {
        "small" => Some("ggml-small-q5_1.bin"),
        "turbo" => Some("ggml-large-v3-turbo-q5_0.bin"),
        "large" => Some("ggml-large-v3-q5_0.bin"),
        _ => None,
    }
}
fn models_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("models"))
}

fn stt_model(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    if let Ok(dir) = models_dir(app) {
        let chosen = std::fs::read_to_string(dir.join("whisper.txt")).unwrap_or_default();
        if let Some(p) = stt_file(chosen.trim()).map(|f| dir.join(f)).filter(|p| p.exists()) {
            return Some(p);
        }
    }
    let p = app.path().resolve(STT_MODEL, tauri::path::BaseDirectory::Resource).ok()?;
    p.exists().then_some(p)
}

/// (model in use, downloaded models).
#[tauri::command]
fn stt_models(app: tauri::AppHandle) -> Result<(String, Vec<String>), String> {
    let dir = models_dir(&app)?;
    let chosen = std::fs::read_to_string(dir.join("whisper.txt")).unwrap_or_default().trim().to_string();
    let have: Vec<String> = ["small", "turbo", "large"].iter().filter(|n| dir.join(stt_file(n).unwrap()).exists()).map(|n| n.to_string()).collect();
    Ok((if have.contains(&chosen) { chosen } else { "base".into() }, have))
}

/// Uses `name` from the next recording on; "base" is the bundled model.
#[tauri::command]
fn stt_use(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let dir = models_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("whisper.txt"), name).map_err(|e| e.to_string())
}

/// Deletes a downloaded model; if it was in use, the bundled base model takes over.
#[tauri::command]
fn stt_remove(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let file = stt_file(&name).ok_or("unknown model")?;
    let dir = models_dir(&app)?;
    if std::fs::read_to_string(dir.join("whisper.txt")).unwrap_or_default().trim() == name {
        let _ = std::fs::remove_file(dir.join("whisper.txt"));
    }
    if let Ok(mut g) = STT.lock() {
        if g.as_ref().is_some_and(|(p, _)| p.ends_with(file)) { g.take(); } // free its memory too
    }
    std::fs::remove_file(dir.join(file)).map_err(|e| e.to_string())
}

/// Downloads `name` from the whisper.cpp model repo, reporting 0..1 on `progress`.
#[tauri::command]
async fn stt_download(app: tauri::AppHandle, name: String, progress: tauri::ipc::Channel<f64>) -> Result<(), String> {
    let file = stt_file(&name).ok_or("unknown model")?;
    let dir = models_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        use std::io::{Read, Write};
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let url = format!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{file}");
        let client = tauri_plugin_http::reqwest::blocking::Client::builder().timeout(None).build().map_err(|e| e.to_string())?;
        let mut res = client.get(url).send().and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
        let total = res.content_length().unwrap_or(0) as f64;
        let part = dir.join(format!("{file}.part"));
        let mut out = std::fs::File::create(&part).map_err(|e| e.to_string())?;
        let (mut buf, mut got, mut sent) = (vec![0u8; 1 << 16], 0f64, 0f64);
        loop {
            let n = res.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 { break; }
            out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            got += n as f64;
            if total > 0.0 && got / total - sent >= 0.01 { sent = got / total; let _ = progress.send(sent); }
        }
        drop(out);
        std::fs::rename(&part, dir.join(file)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Piper voices live on disk (#282): WebKitGTK has no OPFS, so the web cache re-downloaded every launch.
const PIPER_BASE: &str = "https://huggingface.co/diffusionstudio/piper-voices/resolve/main";

/// A PATH_MAP entry like `en/en_US/x/medium/en_US-x-medium.onnx`: relative, no `..`, plain characters only.
fn piper_path_ok(path: &str) -> bool {
    path.ends_with(".onnx")
        && !path.starts_with('/')
        && path.split('/').all(|s| !s.is_empty() && s != "." && s != "..")
        && path.chars().all(|c| c.is_ascii_alphanumeric() || "_.-/".contains(c))
}

/// A plain file name inside the piper folder.
fn piper_name_ok(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && name.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
}

fn piper_file_cached(dir: &std::path::Path, name: &str) -> bool {
    let Ok(file) = std::fs::metadata(dir.join(name)) else { return false; };
    if !file.is_file() || file.len() == 0 { return false; }
    match std::fs::read_to_string(dir.join(format!("{name}.ok"))) {
        Ok(size) => size.trim().parse::<u64>() == Ok(file.len()),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound, // older versions had no size receipt
    }
}

#[tauri::command]
fn piper_cached(app: tauri::AppHandle, path: String) -> Result<[bool; 2], String> {
    if !piper_path_ok(&path) { return Err("invalid Piper voice path".into()); }
    let dir = models_dir(&app)?.join("piper");
    let model = path.rsplit('/').next().unwrap();
    Ok([piper_file_cached(&dir, &format!("{model}.json")), piper_file_cached(&dir, model)])
}

/// Downloads a Piper voice (`path` from the library's PATH_MAP) and its `.json` config into models/piper,
/// skipping files already there; reports 0..1 of the .onnx on `progress`.
#[tauri::command]
async fn piper_download(app: tauri::AppHandle, path: String, progress: tauri::ipc::Channel<f64>) -> Result<(), String> {
    if !piper_path_ok(&path) { return Err("invalid Piper voice path".into()); }
    let dir = models_dir(&app)?.join("piper");
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        use std::io::{Read, Write};
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let client = tauri_plugin_http::reqwest::blocking::Client::builder().timeout(None).build().map_err(|e| e.to_string())?;
        for rel in [format!("{path}.json"), path.clone()] {
            let file = rel.rsplit('/').next().unwrap().to_string();
            let dest = dir.join(&file);
            if piper_file_cached(&dir, &file) { continue; }
            let report = rel.ends_with(".onnx");
            let mut res = client.get(format!("{PIPER_BASE}/{rel}")).send().and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
            let total = res.content_length().unwrap_or(0);
            let part = dir.join(format!("{file}.part"));
            let mut out = std::fs::File::create(&part).map_err(|e| e.to_string())?;
            let (mut buf, mut got, mut sent) = (vec![0u8; 1 << 16], 0u64, 0f64);
            loop {
                let n = res.read(&mut buf).map_err(|e| e.to_string())?;
                if n == 0 { break; }
                out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
                got += n as u64;
                if report && total > 0 && got as f64 / total as f64 - sent >= 0.01 { sent = got as f64 / total as f64; let _ = progress.send(sent); }
            }
            out.sync_all().map_err(|e| e.to_string())?;
            drop(out);
            if got == 0 || (total > 0 && got != total) {
                let _ = std::fs::remove_file(&part);
                return Err(format!("{file}: incomplete Piper download ({got} bytes)"));
            }
            // Publish the size before the file. If a repair is interrupted, the stale file is still a cache miss.
            let receipt = dir.join(format!("{file}.ok.part"));
            std::fs::write(&receipt, got.to_string()).map_err(|e| e.to_string())?;
            std::fs::rename(receipt, dir.join(format!("{file}.ok"))).map_err(|e| e.to_string())?;
            std::fs::rename(&part, &dest).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Raw bytes of a downloaded Piper file (`name` is the last segment of its URL).
#[tauri::command]
async fn piper_read(app: tauri::AppHandle, name: String) -> Result<tauri::ipc::Response, String> {
    if !piper_name_ok(&name) { return Err("invalid Piper file name".into()); }
    let file = models_dir(&app)?.join("piper").join(name);
    let bytes = tauri::async_runtime::spawn_blocking(move || std::fs::read(file)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn stt_ready(app: tauri::AppHandle) -> bool {
    stt_model(&app).is_some()
}

/// `samples`: mono f32 PCM at 16 kHz; `lang`: ISO 639-1 of the course. Runs off the main thread.
#[tauri::command]
async fn transcribe(app: tauri::AppHandle, samples: Vec<f32>, lang: String) -> Result<String, String> {
    let model = stt_model(&app).ok_or("Speech model is missing from this build")?;
    tauri::async_runtime::spawn_blocking(move || whisper_text(&model, &samples, &lang))
        .await
        .map_err(|e| e.to_string())?
}

/// Silero speech detector (whisper.cpp's ggml port, ~0.9 MB), bundled like the base model.
const VAD_MODEL: &str = "resources/ggml-silero-v5.1.2.bin";
static VAD: std::sync::Mutex<Option<whisper_rs::WhisperVadContext>> = std::sync::Mutex::new(None);

/// Where speech starts and ends in `samples` (mono f32 at 16 kHz), in seconds: from the first detected segment's start
/// to the last one's end. None when nothing sounds like speech; an error when the detector model is missing.
#[tauri::command]
async fn speech_span(app: tauri::AppHandle, samples: Vec<f32>) -> Result<Option<(f32, f32)>, String> {
    let model = app.path().resolve(VAD_MODEL, tauri::path::BaseDirectory::Resource).ok().filter(|p| p.exists()).ok_or("Speech detector is missing from this build")?;
    tauri::async_runtime::spawn_blocking(move || vad_span(&model, &samples))
        .await
        .map_err(|e| e.to_string())?
}

fn vad_span(model: &std::path::Path, samples: &[f32]) -> Result<Option<(f32, f32)>, String> {
    let mut guard = VAD.lock().map_err(|e| e.to_string())?;
    if guard.is_none() {
        let path = model.to_str().ok_or("bad model path")?;
        // One thread: with the default four, the detector never finished on speech on Windows (x64, whisper-rs 0.16).
        // The model is 0.9 MB; a 7 s take takes ~40 ms on one thread.
        let mut params = whisper_rs::WhisperVadContextParams::default();
        params.set_n_threads(1);
        *guard = Some(whisper_rs::WhisperVadContext::new(path, params).map_err(|e| e.to_string())?);
    }
    let segs: Vec<_> = guard.as_mut().unwrap().segments_from_samples(whisper_rs::WhisperVadParams::default(), samples).map_err(|e| e.to_string())?.collect();
    // Segment times are in centiseconds.
    Ok(segs.first().zip(segs.last()).map(|(a, b)| (a.start / 100.0, b.end / 100.0)))
}

fn whisper_text(model: &std::path::Path, samples: &[f32], lang: &str) -> Result<String, String> {
    // ponytail: one global lock, recordings are short and one learner speaks at a time
    let mut guard = STT.lock().map_err(|e| e.to_string())?;
    if guard.as_ref().map_or(true, |(p, _)| p != model) { // first use, or another model was picked
        guard.take(); // free the old one before loading the next
        let path = model.to_str().ok_or("bad model path")?;
        *guard = Some((model.to_path_buf(), whisper_rs::WhisperContext::new_with_params(path, Default::default()).map_err(|e| e.to_string())?));
    }
    let mut state = guard.as_ref().unwrap().1.create_state().map_err(|e| e.to_string())?;
    let mut params = whisper_rs::FullParams::new(whisper_rs::SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(Some(lang));
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_special(false);
    params.set_print_timestamps(false);
    params.set_no_context(true);
    params.set_single_segment(true);
    state.full(params, samples).map_err(|e| e.to_string())?;
    let text: String = state.as_iter().map(|s| s.to_string()).collect();
    Ok(text.trim().to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn piper_paths_stay_inside_the_folder() {
        assert!(super::piper_path_ok("en/en_US/hfc_female/medium/en_US-hfc_female-medium.onnx"));
        for bad in ["../x.onnx", "/etc/x.onnx", "en//x.onnx", "en/./x.onnx", "en/x.json", "en/x y.onnx", "en\\..\\x.onnx"] {
            assert!(!super::piper_path_ok(bad), "{bad}");
        }
        assert!(super::piper_name_ok("en_US-hfc_female-medium.onnx.json"));
        for bad in ["", ".", "..", "a/b", "a\\b"] { assert!(!super::piper_name_ok(bad), "{bad}"); }
    }

    #[test]
    fn piper_cache_rejects_empty_or_truncated_files() {
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("sprigo-piper-cache-{}-{nonce}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let file = dir.join("voice.onnx");
        let receipt = dir.join("voice.onnx.ok");
        std::fs::write(&file, []).unwrap();
        assert!(!super::piper_file_cached(&dir, "voice.onnx"));
        std::fs::write(&file, b"complete").unwrap();
        std::fs::write(&receipt, b"8").unwrap();
        assert!(super::piper_file_cached(&dir, "voice.onnx"));
        std::fs::write(&file, b"short").unwrap();
        assert!(!super::piper_file_cached(&dir, "voice.onnx"));
        std::fs::remove_file(file).unwrap();
        std::fs::remove_file(receipt).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    /// `sentence` spoken by macOS `say` (with `voice`, if given), then transcribed in `lang`.
    fn heard(voice: Option<&str>, sentence: &str, lang: &str) -> String {
        let wav = std::env::temp_dir().join(format!("sprigo-stt-test-{lang}.wav"));
        let mut say = std::process::Command::new("say");
        if let Some(v) = voice { say.args(["-v", v]); }
        let ok = say.args(["-o", wav.to_str().unwrap(), "--data-format=LEI16@16000", sentence]).status().unwrap().success();
        assert!(ok);
        let bytes = std::fs::read(&wav).unwrap();
        // ponytail: skip the 4 KB header region `say` writes; leading silence is harmless to whisper
        let pcm = &bytes[4096..];
        let samples: Vec<f32> = pcm.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
        let model = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(super::STT_MODEL);
        let text = super::whisper_text(&model, &samples, lang).unwrap().to_lowercase();
        super::release_stt();
        println!("heard: {text}");
        text
    }

    /// Needs the detector model: `pnpm fetch-model`, then `cargo test -- --ignored`. Speech comes from macOS `say`,
    /// after 1.5 s of silence with a loud click in it (a tap on the button) and before 1 s of silence.
    #[test]
    #[ignore]
    fn speech_span_finds_the_speech_only() {
        let wav = std::env::temp_dir().join("sprigo-vad-test.wav");
        let ok = std::process::Command::new("say").args(["-o", wav.to_str().unwrap(), "--data-format=LEI16@16000", "Nice to meet you."]).status().unwrap().success();
        assert!(ok);
        let bytes = std::fs::read(&wav).unwrap();
        let speech: Vec<f32> = bytes[4096..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
        let mut samples = vec![0.0f32; 24000];
        for x in &mut samples[8000..8080] { *x = 0.9; } // the click
        samples.extend(&speech);
        samples.extend(vec![0.0f32; 16000]);
        let model = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(super::VAD_MODEL);
        let (start, end) = super::vad_span(&model, &samples).unwrap().expect("speech found");
        let total = samples.len() as f32 / 16000.0;
        println!("span {start:.2}..{end:.2} of {total:.2} s");
        assert!(start > 1.0 && start < 2.0, "{start}");
        assert!(end > total - 1.5 && end <= total, "{end}");
        assert_eq!(super::vad_span(&model, &vec![0.0f32; 48000]).unwrap(), None);
    }

    /// Needs the model: `pnpm fetch-model`, then `cargo test -- --ignored`. Speech comes from macOS `say`.
    #[test]
    #[ignore]
    fn whisper_transcribes_speech() {
        let text = heard(None, "Nice to meet you. How are you today?", "en");
        assert!(text.contains("nice to meet you"), "{text}");
    }

    /// The Hungarian course, spoken by the macOS Hungarian voice (Tünde).
    #[test]
    #[ignore]
    fn whisper_transcribes_hungarian() {
        let text = heard(Some("Tünde"), "Jó napot kívánok! Egy kávét kérek.", "hu");
        // whisper may write "jó napot" as one word; the lesson's speech check (speechMisses) accepts that too
        let flat = text.replace(' ', "");
        assert!(flat.contains("jónapotkívánok") && flat.contains("kávétkérek"), "{text}");
    }
}

/// Daily reminder (Settings): the check runs in the webview, so the app must stay alive to fire it.
/// While on, closing the window only hides it and the app starts hidden at login.
static KEEP_ALIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
const HIDDEN_ARG: &str = "--hidden";

#[tauri::command]
fn set_background(app: tauri::AppHandle, on: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    KEEP_ALIVE.store(on, std::sync::atomic::Ordering::Relaxed);
    let launch = app.autolaunch();
    // Skip no-op writes: enable() rewrites the LaunchAgent plist every time.
    if launch.is_enabled().unwrap_or(false) != on {
        if on { launch.enable() } else { launch.disable() }.map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// WebKitGTK denies getUserMedia unless the app answers its permission request, and Tauri doesn't (#138).
/// Allow microphone requests only; anything else keeps WebKit's default (deny).
#[cfg(target_os = "linux")]
fn allow_linux_mic(app: &tauri::AppHandle) {
    use webkit2gtk::{glib::prelude::*, PermissionRequestExt, SettingsExt, UserMediaPermissionRequest, UserMediaPermissionRequestExt, WebViewExt};
    let Some(w) = app.get_webview_window("main") else { return };
    let _ = w.with_webview(|wv| {
        let view = wv.inner();
        if let Some(s) = WebViewExt::settings(&view) {
            s.set_enable_media_stream(true);
        }
        view.connect_permission_request(|_, req| match req.downcast_ref::<UserMediaPermissionRequest>() {
            Some(m) if m.is_for_audio_device() && !m.is_for_video_device() => { req.allow(); true }
            _ => false,
        });
    });
}

/// WebKitGTK ships `StorageAPI`, `StorageAPIEstimate`, `FileSystem` and `FileSystemWritableStream` disabled, so
/// `navigator.storage` is undefined, OPFS is missing and the Piper model re-downloads on every launch (#282).
/// Enable those four where they are still off. The Rust bindings don't wrap the feature API and an older
/// WebKitGTK (< 2.42) has no such symbols, so they are resolved with `dlsym` and skipped when absent.
/// The window is created from tauri.conf.json before setup runs, so the first page may have started with the
/// old settings (WebKit snapshots them per page): reload once when anything changed. Settings are not
/// persisted, so every launch toggles and reloads once in setup, before the user can interact with the UI.
#[cfg(target_os = "linux")]
fn enable_linux_opfs(app: &tauri::AppHandle) {
    use webkit2gtk::{glib::translate::ToGlibPtr, WebViewExt};

    type Raw = *mut std::ffi::c_void;
    type GetAll = unsafe extern "C" fn() -> Raw;
    type GetLength = unsafe extern "C" fn(Raw) -> usize;
    type Get = unsafe extern "C" fn(Raw, usize) -> Raw;
    type GetIdentifier = unsafe extern "C" fn(Raw) -> *const std::ffi::c_char;
    type GetFeatureEnabled = unsafe extern "C" fn(Raw, Raw) -> i32;
    type SetFeatureEnabled = unsafe extern "C" fn(Raw, Raw, i32);
    type Unref = unsafe extern "C" fn(Raw);

    /// SAFETY: `name` must be NUL-terminated and `T` a function pointer type.
    unsafe fn sym<T: Copy>(name: &[u8]) -> Option<T> {
        let p = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr().cast()) };
        debug_assert_eq!(std::mem::size_of::<T>(), std::mem::size_of::<Raw>());
        (!p.is_null()).then(|| unsafe { std::mem::transmute_copy(&p) })
    }

    let Some(w) = app.get_webview_window("main") else { return };
    let _ = w.with_webview(|wv| {
        let view = wv.inner();
        let Some(settings) = WebViewExt::settings(&view) else { return };
        // SAFETY: webkit2gtk-4.1 is linked into the binary, so RTLD_DEFAULT resolves its symbols. A missing one
        // means an older WebKitGTK without the feature API (2.42+), which is left as it was.
        let fns = unsafe {
            (
                sym::<GetAll>(b"webkit_settings_get_all_features\0"),
                sym::<GetLength>(b"webkit_feature_list_get_length\0"),
                sym::<Get>(b"webkit_feature_list_get\0"),
                sym::<GetIdentifier>(b"webkit_feature_get_identifier\0"),
                sym::<GetFeatureEnabled>(b"webkit_settings_get_feature_enabled\0"),
                sym::<SetFeatureEnabled>(b"webkit_settings_set_feature_enabled\0"),
                sym::<Unref>(b"webkit_feature_list_unref\0"),
            )
        };
        let (Some(get_all), Some(get_length), Some(get), Some(identifier), Some(get_feature), Some(set_feature), Some(unref)) = fns
        else {
            eprintln!("sprigo: WebKitGTK has no feature API; OPFS stays off");
            return;
        };
        // SAFETY: the list is owned by us and freed with `unref`; features and identifiers belong to it.
        let changed = unsafe {
            let list = get_all();
            if list.is_null() {
                return;
            }
            let p: *mut webkit2gtk::ffi::WebKitSettings = settings.to_glib_none().0;
            let raw_settings: Raw = p.cast();
            let mut found = 0;
            let mut changed = 0;
            for i in 0..get_length(list) {
                let f = get(list, i);
                if f.is_null() {
                    continue;
                }
                let id = std::ffi::CStr::from_ptr(identifier(f)).to_bytes();
                if id == b"StorageAPI" || id == b"StorageAPIEstimate" || id == b"FileSystem" || id == b"FileSystemWritableStream" {
                    found += 1;
                    if get_feature(raw_settings, f) == 0 {
                        set_feature(raw_settings, f, 1);
                        changed += 1;
                    }
                }
            }
            unref(list);
            if found != 4 {
                eprintln!("sprigo: found {found} of 4 storage features; OPFS may be unavailable");
            }
            changed
        };
        if changed > 0 {
            view.reload();
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_autostart::Builder::new().args([HIDDEN_ARG]).build())
        .setup(|app| {
            // The window starts invisible (tauri.conf.json); a login launch keeps it that way.
            if !std::env::args().any(|a| a == HIDDEN_ARG) {
                show_main(app.handle());
            }
            #[cfg(target_os = "linux")]
            {
                enable_linux_opfs(app.handle());
                allow_linux_mic(app.handle());
            }
            Ok(())
        })
        .on_window_event(|w, e| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                if KEEP_ALIVE.load(std::sync::atomic::Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = w.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![list_user_courses, check_beta, secret_get, secret_set, stt_ready, stt_models, stt_use, stt_remove, stt_download, piper_cached, piper_download, piper_read, transcribe, speech_span, set_background,
            repo_http::repo_http_get,
            wyoming::wyoming_describe, wyoming::wyoming_transcribe, wyoming::wyoming_synthesize,
            oauth::openrouter_signin, oauth::openrouter_cancel,
            companion::companion_set, companion::companion_status, companion::companion_reply,
            data::data_location, data::set_data_dir, data::dir_ok, data::file_exists, data::lock_read, data::lock_write,
            data::lock_remove, data::backups_list, data::backups_remove, data::copy_file, data::write_text, data::write_bytes, data::is_sqlite, data::install_db,
            data::log_append, data::log_list, data::log_read, data::log_remove, data::log_sweep])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            // Dock icon click brings a hidden window back.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { has_visible_windows: false, .. } => show_main(app),
            tauri::RunEvent::Exit => {
                oauth::stop();
                companion::stop();
                release_stt();
                release_vad();
                data::release_lock();
            }
            _ => {}
        });
}

/// ggml-metal asserts at process exit if a model is still loaded (SIGABRT → "quit unexpectedly"); free it first.
fn release_stt() {
    if let Ok(mut g) = STT.lock() {
        g.take();
    }
}

/// The speech detector too, for the same reason.
fn release_vad() {
    if let Ok(mut g) = VAD.lock() {
        g.take();
    }
}
