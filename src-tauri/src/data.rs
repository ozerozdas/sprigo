//! Data folder, lock file and backups. The rules live in src/datarules.ts; these are the file operations
//! the webview can't do. ponytail: paths come from the webview, which can already read and write any file through
//! the sql plugin (`VACUUM INTO`, `ATTACH`), so they are not scoped here either.
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::ipc::{InvokeBody, Request};
use tauri::Manager;

const DB: &str = "sprigo.db";
const LOCK: &str = "sprigo.lock";
const POINTER: &str = "location.json";

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// "Özer's MacBook Pro" on macOS, the host name elsewhere.
fn device_name() -> &'static str {
    static NAME: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    NAME.get_or_init(|| {
        let run = |cmd: &str, args: &[&str]| {
            let out = std::process::Command::new(cmd).args(args).output().ok()?;
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            (out.status.success() && !s.is_empty()).then_some(s)
        };
        #[cfg(target_os = "macos")]
        let name = run("scutil", &["--get", "ComputerName"]).or_else(|| run("hostname", &[]));
        #[cfg(not(target_os = "macos"))]
        let name = run("hostname", &[]);
        name.unwrap_or_else(|| "?".into())
    })
}

// ---- Location ----

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pointer {
    data_dir: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    data_dir: String,
    default_dir: String,
    device: String,
}

fn config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(err)
}

/// `location.json` in the app config dir points at the data folder; without it the config dir itself is used
/// (where sprigo.db always lived), so existing installs see no change.
#[tauri::command]
pub fn data_location(app: tauri::AppHandle) -> Result<Location, String> {
    let default = config_dir(&app)?;
    std::fs::create_dir_all(&default).map_err(err)?;
    let custom = std::fs::read_to_string(default.join(POINTER)).ok()
        .and_then(|s| serde_json::from_str::<Pointer>(&s).ok())
        .map(|p| p.data_dir)
        .filter(|d| Path::new(d).is_absolute());
    let default = default.to_string_lossy().into_owned();
    Ok(Location { data_dir: custom.unwrap_or_else(|| default.clone()), default_dir: default, device: device_name().into() })
}

/// `None` goes back to the default folder.
#[tauri::command]
pub fn set_data_dir(app: tauri::AppHandle, dir: Option<String>) -> Result<(), String> {
    let file = config_dir(&app)?.join(POINTER);
    match dir {
        Some(d) if Path::new(&d).is_absolute() => {
            std::fs::write(file, serde_json::to_string(&Pointer { data_dir: d }).map_err(err)?).map_err(err)
        }
        Some(d) => Err(format!("not an absolute path: {d}")),
        None => match std::fs::remove_file(file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(err(e)),
            _ => Ok(()),
        },
    }
}

/// The folder is there (an unplugged SSD or an offline cloud folder is not).
#[tauri::command]
pub fn dir_ok(dir: String) -> bool {
    std::fs::read_dir(&dir).is_ok()
}

#[tauri::command]
pub fn file_exists(path: String) -> bool {
    Path::new(&path).is_file()
}

// ---- Lock ----

#[derive(serde::Serialize, serde::Deserialize)]
pub struct Lock {
    device: String,
    at: u64,
}

/// The folder this process holds the lock in, so it can be released on exit.
static HELD: std::sync::Mutex<Option<PathBuf>> = std::sync::Mutex::new(None);

/// A missing or unreadable lock (e.g. half-synced by a cloud client) counts as none.
#[tauri::command]
pub fn lock_read(dir: String) -> Option<Lock> {
    serde_json::from_str(&std::fs::read_to_string(Path::new(&dir).join(LOCK)).ok()?).ok()
}

/// Claims or refreshes the lock. Written to a temp file and renamed, so sync clients never see half a file.
#[tauri::command]
pub fn lock_write(dir: String) -> Result<(), String> {
    let dir = PathBuf::from(dir);
    let tmp = dir.join(format!("{LOCK}.tmp"));
    let body = serde_json::to_string(&Lock { device: device_name().into(), at: now_ms() }).map_err(err)?;
    std::fs::write(&tmp, body).map_err(err)?;
    std::fs::rename(&tmp, dir.join(LOCK)).map_err(err)?;
    *HELD.lock().map_err(err)? = Some(dir);
    Ok(())
}

/// Removes the lock only if it is still ours (another device may have taken over).
#[tauri::command]
pub fn lock_remove(dir: String) {
    if lock_read(dir.clone()).is_some_and(|l| l.device == device_name()) {
        let _ = std::fs::remove_file(Path::new(&dir).join(LOCK));
    }
    if let Ok(mut held) = HELD.lock() {
        if held.as_deref() == Some(Path::new(&dir)) {
            held.take();
        }
    }
}

/// On app exit.
pub fn release_lock() {
    let dir = HELD.lock().ok().and_then(|mut h| h.take());
    if let Some(d) = dir {
        lock_remove(d.to_string_lossy().into_owned());
    }
}

// ---- Backups and files ----

/// File names in `<dir>/backups`, creating the folder so `VACUUM INTO` can write there.
#[tauri::command]
pub fn backups_list(dir: String) -> Result<Vec<String>, String> {
    let b = Path::new(&dir).join("backups");
    std::fs::create_dir_all(&b).map_err(err)?;
    let mut out = Vec::new();
    for e in std::fs::read_dir(&b).map_err(err)? {
        out.push(e.map_err(err)?.file_name().to_string_lossy().into_owned());
    }
    Ok(out)
}

/// Deletes one file directly inside `<dir>/backups`.
#[tauri::command]
pub fn backups_remove(dir: String, name: String) -> Result<(), String> {
    if name.is_empty() || name.starts_with('.') || name.contains(['/', '\\']) {
        return Err(format!("bad backup name: {name}"));
    }
    std::fs::remove_file(Path::new(&dir).join("backups").join(name)).map_err(err)
}

#[tauri::command]
pub fn copy_file(from: String, to: String) -> Result<(), String> {
    std::fs::copy(from, to).map(|_| ()).map_err(err)
}

/// Writes a text file the learner picked in a save dialog (word list CSV, #24).
#[tauri::command]
pub fn write_text(path: String, text: String) -> Result<(), String> {
    std::fs::write(path, text).map_err(err)
}

/// Writes the PNG the learner picked in a save dialog (the Year in Review, 1.17). The bytes are the raw IPC body,
/// so a multi-MB PNG is never JSON-encoded as a number array, and the path rides in a percent-encoded header
/// (headers are ASCII only). Only a `.png` in an existing folder is written, never over a non-regular file.
#[tauri::command]
pub fn write_bytes(request: Request<'_>) -> Result<(), String> {
    let path = request
        .headers()
        .get("x-sprigo-path")
        .and_then(|v| v.to_str().ok())
        .and_then(percent_decode)
        .ok_or_else(|| "missing or invalid file path".to_string())?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("the PNG data must be sent as raw bytes".into());
    };
    write_png(&path, bytes)
}

/// `encodeURIComponent` keeps the header ASCII; turn it back into the path's bytes (UTF-8 paths included).
pub(crate) fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'%' if i + 2 < b.len() => {
                let hex = std::str::from_utf8(&b[i + 1..i + 3]).ok()?;
                out.push(u8::from_str_radix(hex, 16).ok()?);
                i += 3;
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

/// The checks `write_bytes` promises: an absolute path with a parent, a `.png` name, and no non-regular file in the
/// way, so the save dialog's result cannot be turned into a write to a device, a folder or a symlink.
fn write_png(path: &str, bytes: &[u8]) -> Result<(), String> {
    let p = Path::new(path);
    if !p.is_absolute() || p.parent().is_none() {
        return Err(format!("not an absolute file path: {path}"));
    }
    let png = p.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("png"));
    if !png {
        return Err(format!("only .png files can be written: {path}"));
    }
    match std::fs::symlink_metadata(p) {
        Ok(m) if !m.file_type().is_file() => Err(format!("not a regular file: {path}")),
        _ => std::fs::write(p, bytes).map_err(err),
    }
}

/// Only SQLite files can be imported.
#[tauri::command]
pub fn is_sqlite(path: String) -> bool {
    use std::io::Read;
    let mut head = [0u8; 16];
    std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut head)).is_ok() && &head == b"SQLite format 3\0"
}

/// Puts `src` in place as `<dir>/sprigo.db`. Whatever was there (with its -wal/-shm) moves to
/// `<dir>/backups/replaced-<ms>.db*` first; nothing is deleted. The database must be closed.
#[tauri::command]
pub fn install_db(src: String, dir: String) -> Result<(), String> {
    if !is_sqlite(src.clone()) {
        return Err("not a SQLite database".into());
    }
    let dir = PathBuf::from(dir);
    let backups = dir.join("backups");
    std::fs::create_dir_all(&backups).map_err(err)?;
    let part = dir.join(format!("{DB}.part"));
    std::fs::copy(&src, &part).map_err(err)?;
    let stamp = now_ms();
    for suffix in ["", "-wal", "-shm"] {
        let old = dir.join(format!("{DB}{suffix}"));
        if old.exists() {
            std::fs::rename(&old, backups.join(format!("replaced-{stamp}.db{suffix}"))).map_err(err)?;
        }
    }
    std::fs::rename(&part, dir.join(DB)).map_err(err)
}

// ---- Developer logs (#232) ----

const LOGS: &str = "logs";
/// `log_read` never returns more than this: bigger files give their tail plus a marker line.
const LOG_READ_CAP: u64 = 5 * 1024 * 1024;

/// `talk/<file>` or `app/<file>` — exactly one known prefix and one plain file name, so a name from the webview
/// cannot leave `<dir>/logs`. A `:` and the Windows device names are refused everywhere: the data folder can be
/// synced to another platform and must not mean something else there.
fn log_name(name: &str) -> Result<(&str, &str), String> {
    let (sub, file) = name.split_once('/').ok_or_else(|| format!("bad log name: {name}"))?;
    let plain = !file.is_empty()
        && file != "."
        && file != ".."
        && !file.contains(['/', '\\', ':', '\0'])
        && !reserved_device(file);
    if !plain || name.contains('\\') || !matches!(sub, "talk" | "app") {
        return Err(format!("bad log name: {name}"));
    }
    Ok((sub, file))
}

/// `CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9` and `LPT1`-`LPT9`, with or without an extension: Windows opens those
/// as devices, not files, wherever the folder is.
fn reserved_device(file: &str) -> bool {
    let stem = file.split('.').next().unwrap_or_default().to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && matches!(stem.as_bytes()[3], b'1'..=b'9'))
}

fn log_path(dir: &str, name: &str) -> Result<PathBuf, String> {
    let (sub, file) = log_name(name)?;
    Ok(Path::new(dir).join(LOGS).join(sub).join(file))
}

/// Appends one batch of lines, creating `logs/<sub>/` on the first write. A final newline is added when the batch
/// has none, so one event stays on one line.
#[tauri::command]
pub fn log_append(dir: String, name: String, text: String) -> Result<(), String> {
    use std::io::Write;
    let path = log_path(&dir, &name)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(err)?;
    }
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&path).map_err(err)?;
    f.write_all(text.as_bytes()).map_err(err)?;
    if !text.is_empty() && !text.ends_with('\n') {
        f.write_all(b"\n").map_err(err)?;
    }
    Ok(())
}

/// One file in `logs/`; the field names are the JS contract (hence `modified_ms`, not camelCase).
#[derive(serde::Serialize)]
pub struct LogFile {
    name: String,
    size: u64,
    modified_ms: u64,
}

/// The files in `logs/<sub>` as `(<sub>/<file>, path, metadata)`; a folder that is not there is simply empty.
fn log_files(dir: &str, sub: &str) -> Result<Vec<(String, PathBuf, std::fs::Metadata)>, String> {
    let folder = Path::new(dir).join(LOGS).join(sub);
    let rd = match std::fs::read_dir(&folder) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(err(e)),
    };
    let mut out = Vec::new();
    for entry in rd {
        let entry = entry.map_err(err)?;
        // A sweep can remove a file between read_dir and metadata; that file is just not listed.
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_file() {
            out.push((format!("{sub}/{}", entry.file_name().to_string_lossy()), entry.path(), meta));
        }
    }
    Ok(out)
}

fn modified_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Both subfolders, newest first.
#[tauri::command]
pub fn log_list(dir: String) -> Result<Vec<LogFile>, String> {
    let mut out = Vec::new();
    for (name, _, meta) in log_files(&dir, "talk")?.into_iter().chain(log_files(&dir, "app")?) {
        out.push(LogFile { name, size: meta.len(), modified_ms: modified_ms(&meta) });
    }
    out.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| b.name.cmp(&a.name)));
    Ok(out)
}

/// The whole file, or its last 5 MB with a JSON marker line in front (every other line is still one event).
#[tauri::command]
pub fn log_read(dir: String, name: String) -> Result<String, String> {
    use std::io::{Read, Seek, SeekFrom};
    let path = log_path(&dir, &name)?;
    let mut f = std::fs::File::open(&path).map_err(err)?;
    let size = f.metadata().map_err(err)?.len();
    let mut buf = Vec::new();
    if size > LOG_READ_CAP {
        f.seek(SeekFrom::End(-(LOG_READ_CAP as i64))).map_err(err)?;
        buf.reserve(LOG_READ_CAP as usize);
    }
    f.read_to_end(&mut buf).map_err(err)?;
    let text = String::from_utf8_lossy(&buf);
    if size <= LOG_READ_CAP {
        return Ok(text.into_owned());
    }
    // The first line of the tail is cut mid-way; start after it so every line is a whole event.
    let tail = text.split_once('\n').map_or("", |(_, rest)| rest);
    Ok(format!("{{\"type\":\"truncated\",\"size\":{size},\"shown\":{}}}\n{tail}", tail.len()))
}

/// Deletes the named files; one that is already gone is not an error. Every name is checked before the first
/// delete, so one bad name removes nothing.
#[tauri::command]
pub fn log_remove(dir: String, names: Vec<String>) -> Result<(), String> {
    let paths = names.iter().map(|name| log_path(&dir, name)).collect::<Result<Vec<_>, _>>()?;
    for path in paths {
        match std::fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(err(e)),
            _ => {}
        }
    }
    Ok(())
}

/// Removes the files in `logs/talk` and `logs/app` modified before `cutoff_ms` (milliseconds since the epoch — the
/// caller passes `now - 14 days`), creating nothing. Returns how many were removed.
#[tauri::command]
pub fn log_sweep(dir: String, cutoff_ms: u64) -> Result<u64, String> {
    let mut removed = 0;
    for (_, path, meta) in log_files(&dir, "talk")?.into_iter().chain(log_files(&dir, "app")?) {
        if modified_ms(&meta) < cutoff_ms && std::fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sprigo-data-test-{name}-{}", now_ms()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn install_db_moves_the_old_file_aside() {
        let dir = temp("install");
        let src = dir.join("new.db");
        std::fs::write(&src, b"SQLite format 3\0new").unwrap();
        std::fs::write(dir.join(DB), b"SQLite format 3\0old").unwrap();
        std::fs::write(dir.join(format!("{DB}-wal")), b"wal").unwrap();
        install_db(s(&src), s(&dir)).unwrap();
        assert_eq!(std::fs::read(dir.join(DB)).unwrap(), b"SQLite format 3\0new");
        assert!(!dir.join(format!("{DB}-wal")).exists());
        let mut kept = backups_list(s(&dir)).unwrap();
        kept.sort();
        assert_eq!(kept.len(), 2);
        assert!(kept[0].starts_with("replaced-") && kept[0].ends_with(".db"));
        assert!(kept[1].ends_with(".db-wal"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn install_db_rejects_non_sqlite_and_keeps_the_old_file() {
        let dir = temp("reject");
        let src = dir.join("notes.txt");
        std::fs::write(&src, b"hello").unwrap();
        std::fs::write(dir.join(DB), b"SQLite format 3\0old").unwrap();
        assert!(install_db(s(&src), s(&dir)).is_err());
        assert_eq!(std::fs::read(dir.join(DB)).unwrap(), b"SQLite format 3\0old");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn lock_round_trip_and_foreign_lock_survives_remove() {
        let dir = temp("lock");
        assert!(lock_read(s(&dir)).is_none());
        lock_write(s(&dir)).unwrap();
        assert_eq!(lock_read(s(&dir)).unwrap().device, device_name());
        lock_remove(s(&dir));
        assert!(lock_read(s(&dir)).is_none());
        std::fs::write(dir.join(LOCK), r#"{"device":"other-mac","at":1}"#).unwrap();
        lock_remove(s(&dir));
        assert_eq!(lock_read(s(&dir)).unwrap().device, "other-mac");
        assert!(backups_remove(s(&dir), "../sprigo.lock".into()).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn log_name_takes_one_known_prefix_and_a_plain_file() {
        assert_eq!(log_name("talk/x.jsonl").unwrap(), ("talk", "x.jsonl"));
        for ok in ["talk/2026-12-12_abc.jsonl", "app/2026-12-12.jsonl"] {
            assert!(log_name(ok).is_ok(), "{ok}");
        }
        for bad in [
            "",
            "..",
            "/etc/x",
            "talk/../../x",
            "x.jsonl",
            "talk/a/b.jsonl",
            "app/..",
            "talk/",
            "logs/talk/x.jsonl",
            r"talk\2026-12-12.jsonl",
            "talk/C:evil",
            "talk/C:",
            "talk/NUL",
            "app/con.jsonl",
        ] {
            assert!(log_name(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn log_files_append_list_read_remove_and_sweep() {
        let dir = temp("logs");
        let name = "talk/2026-12-12_abc.jsonl";
        log_append(s(&dir), name.into(), "{\"a\":1}\n".into()).unwrap();
        log_append(s(&dir), name.into(), "{\"a\":2}\n".into()).unwrap();
        log_append(s(&dir), "app/2026-12-12.jsonl".into(), "{\"b\":1}\n".into()).unwrap();

        let files = log_list(s(&dir)).unwrap();
        let mut names: Vec<&str> = files.iter().map(|f| f.name.as_str()).collect();
        names.sort();
        assert_eq!(names, ["app/2026-12-12.jsonl", name]);
        assert_eq!(files.iter().find(|f| f.name == name).unwrap().size, 16);

        assert_eq!(log_read(s(&dir), name.into()).unwrap(), "{\"a\":1}\n{\"a\":2}\n");
        assert!(log_read(s(&dir), "../sprigo.db".into()).is_err());

        // `cutoff_ms` is a cutoff: nothing is that old yet, then everything is.
        assert_eq!(log_sweep(s(&dir), 1).unwrap(), 0);
        assert_eq!(log_list(s(&dir)).unwrap().len(), 2);
        assert_eq!(log_sweep(s(&dir), now_ms() + 1_000).unwrap(), 2);
        assert!(log_list(s(&dir)).unwrap().is_empty());

        log_append(s(&dir), name.into(), "{}\n".into()).unwrap();
        log_remove(s(&dir), vec![name.into(), "app/gone.jsonl".into()]).unwrap();
        assert!(log_list(s(&dir)).unwrap().is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn log_list_is_newest_first_and_creates_no_folder() {
        let dir = temp("logs-order");
        assert!(log_list(s(&dir)).unwrap().is_empty());
        assert_eq!(log_sweep(s(&dir), u64::MAX).unwrap(), 0);
        assert!(!dir.join(LOGS).exists());

        log_append(s(&dir), "talk/a.jsonl".into(), "{}".into()).unwrap();
        log_append(s(&dir), "app/b.jsonl".into(), "{}\n".into()).unwrap();
        // `log_append` ends a batch that came without its last newline.
        assert_eq!(log_read(s(&dir), "talk/a.jsonl".into()).unwrap(), "{}\n");
        for (name, ms) in [("talk/a.jsonl", 1_000u64), ("app/b.jsonl", 2_000u64)] {
            let f = std::fs::File::options().write(true).open(log_path(&s(&dir), name).unwrap()).unwrap();
            f.set_modified(UNIX_EPOCH + std::time::Duration::from_millis(ms)).unwrap();
        }
        let names: Vec<String> = log_list(s(&dir)).unwrap().into_iter().map(|f| f.name).collect();
        assert_eq!(names, ["app/b.jsonl", "talk/a.jsonl"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn log_read_a_big_file_returns_its_tail_and_a_marker() {
        let dir = temp("logs-big");
        let name = "app/big.jsonl";
        let path = log_path(&s(&dir), name).unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let line = format!("{{\"pad\":\"{}\"}}\n", "x".repeat(1024));
        let mut body = String::new();
        while body.len() as u64 <= LOG_READ_CAP + 1024 * 1024 {
            body.push_str(&line);
        }
        std::fs::write(&path, &body).unwrap();

        let out = log_read(s(&dir), name.into()).unwrap();
        assert!(out.starts_with("{\"type\":\"truncated\","), "{}", &out[..32]);
        assert!(out.len() as u64 <= LOG_READ_CAP + 128, "{}", out.len());
        for line in out.lines() {
            serde_json::from_str::<serde_json::Value>(line).unwrap();
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
