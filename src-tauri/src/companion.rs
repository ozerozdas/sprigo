//! Phone companion (docs/MOBILE.md): a small HTTP server on 127.0.0.1 that `tailscale serve` hands to the
//! learner's own devices. The phone gets the app's UI, its database, whisper and Ollama; the desktop keeps the data.
//! SQL goes through the desktop webview (`companion-sql` event → `companion_reply`), so the database keeps one
//! connection, one writer and its migrations.
use std::collections::HashMap;
use std::io::{Cursor, Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, LazyLock, Mutex};
use std::time::Duration;
use tauri::Emitter;
use tauri_plugin_http::reqwest;
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};

pub const PORT: u16 = 1430;
const OLLAMA: &str = "http://127.0.0.1:11434"; // ponytail: the default address; read the AI setting if someone moves Ollama
const SQL_TIMEOUT: Duration = Duration::from_secs(30);

type Reply = Result<serde_json::Value, String>;
type Res = Response<Box<dyn Read + Send>>;

static SERVER: Mutex<Option<Arc<Server>>> = Mutex::new(None);
static PENDING: LazyLock<Mutex<HashMap<u64, mpsc::Sender<Reply>>>> = LazyLock::new(Default::default);
static NEXT: AtomicU64 = AtomicU64::new(1);

/// Tailscale on this machine: installed (its CLI runs), signed in, and this machine's tailnet name.
#[derive(serde::Serialize)]
pub struct Status {
    installed: bool,
    running: bool,
    host: Option<String>,
}

const SERVE_PORT: &str = "--https=8443"; // 443 is often taken by the learner's own serve rules; never touch it
const SERVE_WAIT: Duration = Duration::from_secs(10);

// The Mac app's CLI lives inside its bundle; a bare `tailscale` on PATH is often missing or broken there.
// That binary is also the GUI: started from another app (no terminal) it tries to open the GUI and fails
// with "CLIError error 3" unless told to act as the CLI.
fn tailscale() -> std::process::Command {
    const MAC: &str = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
    let mut c = std::process::Command::new(if std::path::Path::new(MAC).exists() { MAC } else { "tailscale" });
    c.env("TAILSCALE_BE_CLI", "1");
    c
}

#[tauri::command(async)]
pub fn companion_status() -> Status {
    let Ok(out) = tailscale().args(["status", "--json"]).output() else {
        return Status { installed: false, running: false, host: None };
    };
    // Signed out or the app quit: the JSON is missing or says NeedsLogin/Stopped.
    let j: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap_or_default();
    let host = j["Self"]["DNSName"].as_str().map(|h| h.trim_end_matches('.').to_string()).filter(|h| !h.is_empty());
    Status { installed: true, running: j["BackendState"] == "Running" && host.is_some(), host }
}

/// Runs a `tailscale serve` command. A tailnet that hasn't allowed Serve yet prints an approval link and waits
/// for it, so after a while the command is stopped and its output (with the link) becomes the error.
fn serve(args: &[&str]) -> Result<(), String> {
    use std::process::Stdio;
    let mut child = tailscale().arg("serve").args(args).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    let start = std::time::Instant::now();
    let done = loop {
        if let Some(st) = child.try_wait().map_err(|e| e.to_string())? {
            break Some(st);
        }
        if start.elapsed() > SERVE_WAIT {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let mut msg = String::new();
    let _ = child.stdout.take().map(|mut o| o.read_to_string(&mut msg));
    let _ = child.stderr.take().map(|mut e| e.read_to_string(&mut msg));
    match done {
        Some(st) if st.success() => Ok(()),
        _ => Err(msg.trim().to_string()),
    }
}

/// Settings → "Use on phone": starts the server and points `tailscale serve` at it (or takes both down).
/// On: the phone's address and its QR code as SVG.
#[tauri::command(async)]
pub fn companion_set(app: tauri::AppHandle, on: bool) -> Result<Option<(String, String)>, String> {
    run_server(app, on)?;
    let local = format!("http://127.0.0.1:{PORT}");
    if !on {
        let _ = serve(&[SERVE_PORT, "off"]); // already gone or Tailscale removed: nothing to undo
        return Ok(None);
    }
    serve(&["--bg", SERVE_PORT, &local])?;
    let host = companion_status().host.ok_or("Tailscale is not signed in")?;
    let url = format!("https://{host}:8443");
    let qr = qrcode::QrCode::new(&url).map_err(|e| e.to_string())?;
    let svg = qr.render::<qrcode::render::svg::Color>().min_dimensions(220, 220).quiet_zone(true).build();
    Ok(Some((url, svg)))
}

fn run_server(app: tauri::AppHandle, on: bool) -> Result<(), String> {
    let mut slot = SERVER.lock().map_err(|e| e.to_string())?;
    // Already running: a webview reload asks again, and rebinding the port before the old socket closes fails.
    if on == slot.is_some() {
        return Ok(());
    }
    if let Some(s) = slot.take() {
        s.unblock();
    }
    if on {
        let server = Arc::new(Server::http(("127.0.0.1", PORT)).map_err(|e| e.to_string())?);
        let s = server.clone();
        std::thread::spawn(move || {
            for req in s.incoming_requests() {
                let app = app.clone();
                std::thread::spawn(move || handle(&app, req));
            }
        });
        *slot = Some(server);
    }
    Ok(())
}

/// The webview's answer to one `companion-sql` event.
#[tauri::command]
pub fn companion_reply(id: u64, ok: bool, value: serde_json::Value) {
    if let Some(tx) = PENDING.lock().ok().and_then(|mut p| p.remove(&id)) {
        let _ = tx.send(if ok { Ok(value) } else { Err(value.as_str().unwrap_or("SQL error").to_string()) });
    }
}

fn header<'a>(req: &'a Request, name: &'static str) -> Option<&'a str> {
    req.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.as_str())
}

fn reply(status: u16, ctype: &str, body: Vec<u8>) -> Res {
    let len = body.len();
    Response::new(StatusCode(status), vec![Header::from_bytes("Content-Type", ctype).unwrap()], Box::new(Cursor::new(body)), Some(len), None)
}
fn text(status: u16, msg: impl Into<String>) -> Res {
    reply(status, "text/plain; charset=utf-8", msg.into().into_bytes())
}

/// Only the tailnet name or this machine. A web page that rebinds its own domain to 127.0.0.1 sends its own Host.
fn host_ok(req: &Request) -> bool {
    let host = header(req, "Host").unwrap_or("");
    let name = host.rsplit_once(':').map_or(host, |(n, _)| n);
    name == "127.0.0.1" || name == "localhost" || name.ends_with(".ts.net")
}

/// The routes that spend something only this desktop has: the learner's database (`/sql`), a paid transcription
/// (`/transcribe`) and a paid cloud model call (`/ai`, which also spends the keychain key). Each needs the custom
/// `X-Sprigo` header, whose CORS preflight this server never answers, so another site's page cannot reach them.
/// `/sql` and `/transcribe` are POST only; `/ai` may also be a GET (model listing). The phone is the same origin and
/// sends the header itself, so its own calls never preflight — only a cross-origin page would.
fn request_allowed(path: &str, method: &Method, sprigo: Option<&str>) -> bool {
    let post_only = match path {
        "/sql" | "/transcribe" => true,
        p if p == "/ai" || p.starts_with("/ai/") => false,
        _ => return true, // not gated: the bundled UI, /ollama and the dev server
    };
    sprigo.is_some() && if post_only { *method == Method::Post } else { *method == Method::Get || *method == Method::Post }
}

fn handle(app: &tauri::AppHandle, mut req: Request) {
    if !host_ok(&req) {
        let _ = req.respond(text(403, "Forbidden host"));
        return;
    }
    let url = req.url().to_string();
    let path = url.split('?').next().unwrap_or("/").to_string();
    if !request_allowed(&path, req.method(), header(&req, "X-Sprigo")) {
        let _ = req.respond(text(403, "Forbidden"));
        return;
    }
    let res = match path.as_str() {
        "/sql" => sql(app, &mut req),
        "/transcribe" => transcribe(app, &mut req, &url),
        p if p.starts_with("/ollama/") => return forward(req, &format!("{OLLAMA}{}", &url["/ollama".len()..])),
        p if p == "/ai" || p.starts_with("/ai/") => return ai(app, req, &url),
        _ if tauri::is_dev() => match &app.config().build.dev_url {
            Some(dev) => return forward(req, &format!("{}{}", dev.as_str().trim_end_matches('/'), url)),
            None => text(404, "No dev server"),
        },
        _ => asset(app, &path),
    };
    let _ = req.respond(res);
}

/// Cap on a request body, like deploy/web/server.py MAX_BODY.
const MAX_BODY: usize = 2 * 1024 * 1024;
const BODY_TOO_LARGE: &str = "Request body too large (2 MB max)";

fn body(req: &mut Request) -> Result<Vec<u8>, String> {
    if header(req, "Content-Length").and_then(|v| v.trim().parse::<usize>().ok()).is_some_and(|n| n > MAX_BODY) {
        return Err(BODY_TOO_LARGE.into());
    }
    let mut b = Vec::new();
    req.as_reader().take(MAX_BODY as u64 + 1).read_to_end(&mut b).map_err(|e| e.to_string())?;
    if b.len() > MAX_BODY { return Err(BODY_TOO_LARGE.into()); }
    Ok(b)
}

/// `{kind: "select" | "execute", sql, args}` → the same result the desktop's own database call returns.
fn sql(app: &tauri::AppHandle, req: &mut Request) -> Res {
    let mut run = || -> Result<Reply, (u16, String)> {
        let raw = body(req).map_err(|e| (500, e))?;
        let q: serde_json::Value = serde_json::from_slice(&raw).map_err(|e| (500, e.to_string()))?;
        let sql = q["sql"].as_str().unwrap_or("");
        check_phone_sql(sql, &q["args"]).map_err(|e| (403, e))?;
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        PENDING.lock().map_err(|e| (500, e.to_string()))?.insert(id, tx);
        let sent = app.emit_to("main", "companion-sql", serde_json::json!({ "id": id, "kind": q["kind"], "sql": q["sql"], "args": q["args"], "take": q["take"] }));
        let got = sent.map_err(|e| (500, e.to_string())).and_then(|_| rx.recv_timeout(SQL_TIMEOUT).map_err(|_| (500, "The desktop app did not answer".to_string())));
        if let Ok(mut p) = PENDING.lock() {
            p.remove(&id);
        }
        let reply = got?.map_err(|e| (500, e))?;
        Ok(Ok(reply))
    };
    match run() {
        Ok(Ok(v)) => reply(200, "application/json", v.to_string().into_bytes()),
        Ok(Err(e)) => text(500, e),
        Err((status, e)) => text(status, e),
    }
}

/// The phone may write learner tables, but `device_settings` keys that steer the desktop's network calls, endpoints,
/// providers or keys stay desktop-only (docs/MOBILE.md). Enforced here, before the SQL reaches the webview: parsing
/// SQL with regexes or word lists is easy to get wrong (comments, quoting, multi-statement payloads, triggers created
/// through DDL), so this tokenises every statement and accepts only:
///   - plain reads (`SELECT`) and transaction markers;
///   - DML on tables other than `device_settings` and SQLite's internal tables;
///   - the app's exact parameterised `setSetting` upsert on `device_settings`, for a known-safe key in `args[0]`.
///
/// Any DDL, PRAGMA, ATTACH, VACUUM or other statement is refused, so the phone cannot create a trigger or view that
/// changes a protected key without naming it. Unknown settings keys are refused by default.
fn check_phone_sql(sql: &str, args: &serde_json::Value) -> Result<(), String> {
    let statements = split_statements(sql);
    if statements.is_empty() {
        return Err("Empty SQL".into());
    }
    for stmt in &statements {
        check_phone_statement(stmt, args)?;
    }
    Ok(())
}

/// Keys the phone UI actually writes today: profile selection, the phone's own voice preferences and the title cache.
/// Everything else is refused, including desktop-trusted settings (`ai`, `ai.backup`, `stt`, `stt.custom`, `tts`,
/// `tts.local`, `update.beta`, `dev.*`, `companion`, `app.version`) even through the app's canonical upsert.
fn phone_setting_writable(key: &str) -> bool {
    matches!(key, "last_profile" | "tts.phone" | "tts.speed")
        || key.strip_prefix("tts.accent.").is_some_and(|code| code.len() == 2 && code.bytes().all(|b| b.is_ascii_lowercase()))
        || key.strip_prefix("title-translations.").is_some_and(|rest| !rest.is_empty())
}

/// The exact `setSetting` SQL from src/db.ts, token by token: `INSERT INTO device_settings(key, value)
/// VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = $2`.
const SETTING_WRITE_TOKENS: [&str; 25] = [
    "insert", "into", "device_settings", "(", "key", ",", "value", ")", "values", "(", "$1", ",", "$2", ")", "on",
    "conflict", "(", "key", ")", "do", "update", "set", "value", "=", "$2",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TokKind {
    Word,  // bare keyword / identifier
    Ident, // quoted identifier (unquoted in `text`)
    Str,   // single-quoted literal (content kept: SQLite allows it as an identifier)
    Param, // $1, ?1, ?, :name, @name
    Punct,
    Other,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Tok {
    kind: TokKind,
    text: String,
}

/// SQLite's outer lexer enough for statement classification: comments are skipped, quoted identifiers are unquoted,
/// strings keep their semicolons and keywords inside them from being read as SQL.
fn sql_tokens(sql: &str) -> Vec<Tok> {
    let cs: Vec<char> = sql.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    let ident_start = |c: char| c.is_alphabetic() || c == '_' || !c.is_ascii();
    let ident_char = |c: char| c.is_alphanumeric() || c == '_' || !c.is_ascii();
    while i < cs.len() {
        let c = cs[i];
        if c.is_whitespace() {
            i += 1;
        } else if c == '-' && cs.get(i + 1) == Some(&'-') {
            i += 2;
            while i < cs.len() && cs[i] != '\n' {
                i += 1;
            }
        } else if c == '/' && cs.get(i + 1) == Some(&'*') {
            i += 2;
            while i < cs.len() && !(cs[i] == '*' && cs.get(i + 1) == Some(&'/')) {
                i += 1;
            }
            if i < cs.len() {
                i += 2;
            }
        } else if c == '\'' {
            i += 1;
            let mut s = String::new();
            while i < cs.len() {
                if cs[i] == '\'' {
                    i += 1;
                    if cs.get(i) == Some(&'\'') {
                        s.push('\''); // escaped ''
                        i += 1;
                    } else {
                        break;
                    }
                } else {
                    s.push(cs[i]);
                    i += 1;
                }
            }
            out.push(Tok { kind: TokKind::Str, text: s.to_ascii_lowercase() });
        } else if c == '"' || c == '`' {
            let quote = c;
            i += 1;
            let mut s = String::new();
            while i < cs.len() {
                if cs[i] == quote {
                    i += 1;
                    if cs.get(i) == Some(&quote) {
                        s.push(quote);
                        i += 1;
                    } else {
                        break;
                    }
                } else {
                    s.push(cs[i]);
                    i += 1;
                }
            }
            out.push(Tok { kind: TokKind::Ident, text: s.to_ascii_lowercase() });
        } else if c == '[' {
            i += 1;
            let mut s = String::new();
            while i < cs.len() && cs[i] != ']' {
                s.push(cs[i]);
                i += 1;
            }
            if i < cs.len() {
                i += 1;
            }
            out.push(Tok { kind: TokKind::Ident, text: s.to_ascii_lowercase() });
        } else if matches!(c, '$' | '?' | ':' | '@') {
            let start = i;
            i += 1;
            while i < cs.len() && (cs[i].is_ascii_alphanumeric() || cs[i] == '_') {
                i += 1;
            }
            let text: String = cs[start..i].iter().collect();
            if text.len() == 1 && matches!(c, ':' | '@') {
                out.push(Tok { kind: TokKind::Punct, text });
            } else {
                out.push(Tok { kind: TokKind::Param, text: text.to_ascii_lowercase() });
            }
        } else if c.is_ascii_digit() {
            let start = i;
            while i < cs.len() && (cs[i].is_ascii_digit() || cs[i] == '.') {
                i += 1;
            }
            out.push(Tok { kind: TokKind::Other, text: cs[start..i].iter().collect() });
        } else if ident_start(c) {
            let start = i;
            while i < cs.len() && ident_char(cs[i]) {
                i += 1;
            }
            let text: String = cs[start..i].iter().collect();
            out.push(Tok { kind: TokKind::Word, text: text.to_ascii_lowercase() });
        } else {
            out.push(Tok { kind: TokKind::Punct, text: c.to_string() });
            i += 1;
        }
    }
    out
}

fn split_statements(sql: &str) -> Vec<Vec<Tok>> {
    let mut out: Vec<Vec<Tok>> = Vec::new();
    let mut cur = Vec::new();
    for t in sql_tokens(sql) {
        if t.kind == TokKind::Punct && t.text == ";" {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(t);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn is_ident(t: &Tok, name: &str) -> bool {
    matches!(t.kind, TokKind::Word | TokKind::Ident | TokKind::Str) && t.text == name
}

fn canonical_setting_write(stmt: &[Tok]) -> bool {
    stmt.len() == SETTING_WRITE_TOKENS.len()
        && stmt.iter().zip(SETTING_WRITE_TOKENS).all(|(t, w)| t.text == w && !matches!(t.kind, TokKind::Str | TokKind::Other))
}

fn check_phone_statement(stmt: &[Tok], args: &serde_json::Value) -> Result<(), String> {
    let first = stmt.first().ok_or("Empty SQL statement")?;
    let keyword = if first.kind == TokKind::Word { first.text.as_str() } else { "" };
    match keyword {
        "select" | "begin" | "commit" | "end" | "rollback" => Ok(()),
        "insert" | "replace" | "update" | "delete" => {
            if stmt.iter().any(|t| matches!(t.kind, TokKind::Word | TokKind::Ident | TokKind::Str) && t.text.starts_with("sqlite_")) {
                return Err("The companion cannot modify SQLite's internal tables".into());
            }
            if !stmt.iter().any(|t| is_ident(t, "device_settings")) {
                return Ok(());
            }
            if keyword != "insert" || !canonical_setting_write(stmt) {
                return Err("device_settings writes are limited to the app's own setting update".into());
            }
            match args.as_array().and_then(|a| a.first()).and_then(|v| v.as_str()) {
                Some(key) if phone_setting_writable(key) => Ok(()),
                Some(_) => Err("This setting can only be changed on the desktop".into()),
                None => Err("A setting update needs its key".into()),
            }
        }
        _ => Err("This SQL statement is not allowed from the companion".into()),
    }
}

/// The desktop's own `device_settings` value for `key`. The database has one writer — the webview — so ask it over the
/// same `companion-sql` event `/sql` answers from; what it returns stays on this desktop.
fn setting(app: &tauri::AppHandle, key: &str) -> Result<Option<String>, String> {
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel();
    PENDING.lock().map_err(|e| e.to_string())?.insert(id, tx);
    let sql = "SELECT value FROM device_settings WHERE key = $1";
    let sent = app.emit_to("main", "companion-sql", serde_json::json!({ "id": id, "kind": "select", "sql": sql, "args": [key] }));
    let got = sent.map_err(|e| e.to_string()).and_then(|_| rx.recv_timeout(SQL_TIMEOUT).map_err(|_| "The desktop app did not answer".to_string()));
    PENDING.lock().map_err(|e| e.to_string())?.remove(&id);
    let rows = got??; // the SQL round trip, then the query itself
    Ok(rows.as_array().and_then(|a| a.first()).and_then(|r| r["value"].as_str()).map(str::to_string))
}

/// An upstream error usually names the request: a proxy log line, a debug dump, an echoed header. The phone is the one
/// place our key must never appear (docs/MOBILE.md), so every error body sent to it leaves through here.
fn redact_for_phone(text: &str, secrets: &[&str]) -> String {
    // A header dump (`Authorization: Bearer …`) goes whole, before the token rules below can leave the name behind.
    let headers = ["authorization", "proxy-authorization", "x-api-key"];
    let kept: Vec<&str> = text
        .lines()
        .filter(|line| line.split_once(':').is_none_or(|(name, _)| !headers.iter().any(|h| name.trim().eq_ignore_ascii_case(h))))
        .collect();
    let mut out = redact_tokens(&kept.join("\n"));
    for s in secrets.iter().map(|s| s.trim().trim_end_matches('/')).filter(|s| !s.is_empty()) {
        // The saved address and, for a URL, its host alone: either one in a message is ours.
        out = out.replace(s, "[redacted]");
        if let Some((_, rest)) = s.split_once("://") {
            let host = rest.split_once('/').map_or(rest, |(h, _)| h);
            if !host.is_empty() {
                out = out.replace(host, "[redacted]");
            }
        }
    }
    out.chars().take(200).collect() // same cap the unredacted echo had
}

/// `Bearer <token>` and `sk-…` words, which vendors echo back, never reach the phone.
fn redact_tokens(text: &str) -> String {
    let next_is_secret = |w: &str| w.eq_ignore_ascii_case("bearer") || w.eq_ignore_ascii_case("token");
    let mut out = String::with_capacity(text.len());
    let mut next = false;
    for word in text.split_whitespace() {
        let redact = next || word.starts_with("sk-");
        next = next_is_secret(word);
        out.push_str(if redact { "[redacted]" } else { word });
        out.push(' ');
    }
    out.trim_end().to_string()
}

/// What the phone hears about a failed request: its kind, not reqwest's dump of URL and headers.
fn network_error(e: &reqwest::Error) -> String {
    let kind = if e.is_timeout() {
        "timed out"
    } else if e.is_connect() {
        "could not connect"
    } else if e.is_decode() {
        "the reply could not be read"
    } else {
        "the request failed"
    };
    format!("Could not reach the speech endpoint: {kind}")
}

/// Body: mono f32 little-endian PCM at 16 kHz; `?lang=` the course language, `?provider=` the recognizer the desktop
/// is set to (src/stt.ts reads it from the shared database and names it here). A missing provider is whisper (older
/// phones); an unknown one is an error, never a silent fallback.
fn transcribe(app: &tauri::AppHandle, req: &mut Request, url: &str) -> Res {
    let lang = query(url, "lang").unwrap_or_else(|| "en".into());
    let provider = match stt_provider(url) {
        Ok(p) => p,
        Err(e) => return text(501, e),
    };
    let mut run = || -> Result<String, (u16, String)> {
        let bytes = body(req).map_err(|e| (if e == BODY_TOO_LARGE { 413 } else { 500 }, e))?;
        let samples: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        match provider {
            Stt::Whisper => {
                let model = crate::stt_model(app).ok_or((500, "Speech model is missing from this build".to_string()))?;
                crate::whisper_text(&model, &samples, &lang).map_err(|e| (500, e))
            }
            Stt::Deepgram => deepgram_text(&samples, &lang),
            Stt::Custom => custom_text(app, &samples, &lang),
        }
    };
    match run() {
        Ok(t) => text(200, t),
        Err((status, e)) => text(status, e),
    }
}

/// One `name=value` pair of the request's query string. A valueless pair (`?x`) is an empty value, not a missing one.
fn query(url: &str, name: &str) -> Option<String> {
    url.split_once('?')?.1.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        (k == name).then(|| v.to_string())
    })
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Stt {
    Whisper,
    Deepgram,
    Custom,
}

fn stt_provider(url: &str) -> Result<Stt, String> {
    match query(url, "provider").as_deref() {
        None | Some("whisper") => Ok(Stt::Whisper),
        Some("deepgram") => Ok(Stt::Deepgram),
        Some("custom") => Ok(Stt::Custom),
        Some(p) => Err(format!("Unsupported provider: {p}")),
    }
}

const DEEPGRAM_URL: &str = "https://api.deepgram.com/v1/listen";
static CLOUD_CLIENT: LazyLock<reqwest::blocking::Client> =
    LazyLock::new(|| reqwest::blocking::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default());

/// Deepgram nova-3 transcript of mono f32 at 16 kHz. The key is read here, in the desktop keychain: the phone never
/// sees one (that is the point of routing cloud speech through this server).
fn deepgram_text(samples: &[f32], lang: &str) -> Result<String, (u16, String)> {
    let key = match crate::secret_get("stt-key.deepgram".into()) {
        Ok(Some(k)) => k,
        Ok(None) => return Err((400, "No Deepgram key on this computer".into())),
        Err(e) => return Err((500, e)),
    };
    let url = format!("{DEEPGRAM_URL}?model=nova-3&smart_format=true&language={}", language(lang));
    let res = CLOUD_CLIENT.post(url).header("Authorization", format!("Token {key}")).header("Content-Type", "audio/wav")
        .body(wav16(samples)).send().map_err(|e| (if e.is_timeout() { 504 } else { 502 }, network_error(&e)))?;
    let status = res.status();
    let reply = res.text().map_err(|e| (502, network_error(&e)))?;
    if !status.is_success() {
        return Err((502, format!("{} {}", status.as_u16(), redact_for_phone(&reply, &[key.as_str()]))));
    }
    Ok(deepgram_transcript(&reply))
}

/// The first channel's first alternative, like the browser path (src/stt.ts).
fn deepgram_transcript(reply: &str) -> String {
    serde_json::from_str::<serde_json::Value>(reply).ok()
        .and_then(|v| v["results"]["channels"][0]["alternatives"][0]["transcript"].as_str().map(str::to_string))
        .unwrap_or_default()
}

const CUSTOM_URL_PATH: &str = "/v1/audio/transcriptions";
const CUSTOM_BOUNDARY: &str = "----sprigo-stt"; // the boundary src/sttCloud.ts uses, so the body is byte-identical

/// Settings > AI and voice saves an OpenAI-compatible endpoint as JSON under `stt.custom` (src/sttCloud.ts).
#[derive(PartialEq, Debug)]
struct CustomStt {
    base_url: String,
    model: String,
}

impl Default for CustomStt {
    fn default() -> Self {
        Self { base_url: String::new(), model: "whisper-1".into() }
    }
}

/// `stt.custom` → the endpoint, with the browser's defaults for a missing or corrupt setting (`{...CUSTOM_STT, ...}`).
fn custom_config(setting: Option<&str>) -> CustomStt {
    let default = CustomStt::default();
    let Ok(j) = serde_json::from_str::<serde_json::Value>(setting.unwrap_or("{}")) else {
        return default;
    };
    let text = |k: &str, d: String| j[k].as_str().map(str::to_string).unwrap_or(d);
    CustomStt { base_url: text("baseURL", default.base_url), model: text("model", default.model) }
}

/// `base[/v1]` → the endpoint, like `transcribeUrl`: a pasted `/v1` is kept once, a missing scheme becomes https, and
/// nothing saved stays empty.
fn custom_url(base: &str) -> String {
    let base = base.trim().trim_end_matches('/');
    let base = base.strip_suffix("/v1").unwrap_or(base);
    if base.is_empty() {
        return String::new();
    }
    let scheme = base.split_once("://").is_some_and(|(s, _)| {
        let mut cs = s.chars();
        cs.next().is_some_and(|c| c.is_ascii_alphabetic()) && cs.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
    });
    format!("{}{CUSTOM_URL_PATH}", if scheme { base.to_string() } else { format!("https://{base}") })
}

/// The multipart body `POST /v1/audio/transcriptions` expects: model, language, a JSON reply and the WAV
/// (`transcribeMultipart` in src/sttCloud.ts, field for field).
fn custom_multipart(wav: &[u8], model: &str, lang: &str, boundary: &str) -> (Vec<u8>, String) {
    let field = |name: &str, value: &str| format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n");
    let mut body = Vec::with_capacity(wav.len() + 320);
    body.extend_from_slice(field("model", model.trim()).as_bytes());
    body.extend_from_slice(field("language", &lang.chars().take(2).collect::<String>().to_lowercase()).as_bytes());
    body.extend_from_slice(field("response_format", "json").as_bytes());
    body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\nContent-Type: audio/wav\r\n\r\n").as_bytes());
    body.extend_from_slice(wav);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    (body, format!("multipart/form-data; boundary={boundary}"))
}

/// The transcript out of the usual `{"text": "…"}` reply. Not JSON is an error (src/stt.ts throws on it too); JSON
/// without a `text` string is an empty transcript, like `transcribeText`.
fn custom_text_from_reply(reply: &str) -> Result<String, String> {
    let j: serde_json::Value = serde_json::from_str(reply).map_err(|_| "The speech endpoint answered something that is not JSON".to_string())?;
    Ok(j["text"].as_str().unwrap_or_default().to_string())
}

/// OpenAI-compatible transcript of mono f32 at 16 kHz. The address and the key are the desktop's saved ones; the phone
/// only names the recognizer, and whatever the endpoint says back is redacted before it reaches the phone.
fn custom_text(app: &tauri::AppHandle, samples: &[f32], lang: &str) -> Result<String, (u16, String)> {
    // The phone can write the shared settings, so its `?provider=` is a hint, not proof: only the desktop's own
    // selection makes its saved address and key worth sending anywhere (docs/MOBILE.md, shared-database trust model).
    if setting(app, "stt").map_err(|e| (500, e))?.as_deref() != Some("custom") {
        return Err((400, "Custom speech is not selected on this computer".into()));
    }
    let cfg = custom_config(setting(app, "stt.custom").map_err(|e| (500, e))?.as_deref());
    let url = custom_url(&cfg.base_url);
    if url.is_empty() || cfg.model.trim().is_empty() {
        return Err((400, "No custom speech endpoint on this computer".into()));
    }
    // A local server usually needs no key, so a missing one is not an error: no header, just like src/stt.ts.
    let key = match crate::secret_get("stt-key.custom".into()) {
        Ok(k) => k.filter(|k| !k.is_empty()),
        Err(e) => return Err((500, e)),
    };
    let secrets: Vec<&str> = key.iter().map(String::as_str).chain(std::iter::once(cfg.base_url.as_str())).collect();
    let (body, ctype) = custom_multipart(&wav16(samples), &cfg.model, lang, CUSTOM_BOUNDARY);
    let mut req = CLOUD_CLIENT.post(url).header("Content-Type", ctype).body(body);
    if let Some(k) = &key {
        req = req.header("Authorization", format!("Bearer {k}"));
    }
    let res = req.send().map_err(|e| (if e.is_timeout() { 504 } else { 502 }, network_error(&e)))?;
    let status = res.status();
    let reply = res.text().map_err(|e| (502, network_error(&e)))?;
    if !status.is_success() {
        return Err((502, format!("{} {}", status.as_u16(), redact_for_phone(&reply, &secrets))));
    }
    custom_text_from_reply(&reply).map_err(|e| (502, e))
}

/// Deepgram takes a two-letter language (`en`, `tr`); anything else falls back to English.
fn language(lang: &str) -> String {
    let code: String = lang.chars().filter(|c| c.is_ascii_alphabetic()).take(2).collect();
    if code.len() == 2 { code.to_ascii_lowercase() } else { "en".into() }
}

/// 16-bit mono WAV at 16 kHz, the same bytes as src/wav.ts.
fn wav16(samples: &[f32]) -> Vec<u8> {
    let mut out = pcm_wav_header((samples.len() * 2) as u32, 16_000, 2, 1);
    for &s in samples {
        out.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0).round() as i16).to_le_bytes());
    }
    out
}

/// PCM WAV header with space reserved for the audio and its word-alignment byte.
pub(crate) fn pcm_wav_header(data: u32, rate: u32, width: u16, channels: u16) -> Vec<u8> {
    let block = width * channels;
    let padding = data % 2;
    let mut out = Vec::with_capacity(44 + data as usize + padding as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data + padding).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt \x10\0\0\0\x01\0");
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * u32::from(block)).to_le_bytes());
    out.extend_from_slice(&block.to_le_bytes());
    out.extend_from_slice(&(width * 8).to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    out
}

/// The providers src/ai.ts knows. `Local` (Ollama, LM Studio) needs no key and is not relayed: Ollama has `/ollama`,
/// LM Studio listens on the desktop's own localhost, which the phone cannot reach.
#[derive(Clone, Copy, PartialEq, Debug)]
enum AiProvider {
    OpenAI,
    Anthropic,
    Gemini,
    OpenRouter,
    Local,
}

impl AiProvider {
    fn parse(id: &str) -> Option<Self> {
        match id {
            "openai" => Some(Self::OpenAI),
            "anthropic" => Some(Self::Anthropic),
            "gemini" => Some(Self::Gemini),
            "openrouter" => Some(Self::OpenRouter),
            "ollama" | "lmstudio" => Some(Self::Local),
            _ => None,
        }
    }
    fn id(self) -> &'static str {
        match self {
            Self::OpenAI => "openai",
            Self::Anthropic => "anthropic",
            Self::Gemini => "gemini",
            Self::OpenRouter => "openrouter",
            Self::Local => "local",
        }
    }
    fn label(self) -> &'static str {
        match self {
            Self::OpenAI => "OpenAI",
            Self::Anthropic => "Anthropic",
            Self::Gemini => "Gemini",
            Self::OpenRouter => "OpenRouter",
            Self::Local => "local",
        }
    }
    /// The address src/ai.ts uses when the saved config names none.
    fn default_base(self) -> &'static str {
        match self {
            Self::OpenAI => "https://api.openai.com/v1",
            Self::Anthropic => "https://api.anthropic.com/v1",
            Self::Gemini => "https://generativelanguage.googleapis.com/v1beta",
            Self::OpenRouter => "https://openrouter.ai/api/v1",
            Self::Local => "",
        }
    }
}

/// The desktop's own `device_settings` `ai` row (`{provider, baseURL, model}`, src/ai.ts `saveAiConfig`).
fn ai_config(setting: Option<&str>) -> Option<(AiProvider, String)> {
    let j: serde_json::Value = serde_json::from_str(setting?).ok()?;
    let provider = AiProvider::parse(j["provider"].as_str()?)?;
    let saved = j["baseURL"].as_str().unwrap_or("").trim().trim_end_matches('/');
    let base = if saved.is_empty() { provider.default_base().to_string() } else { saved.to_string() };
    Some((provider, base))
}

/// The path the phone asked for under `/ai` (`/ai/chat/completions?x=1` → `/chat/completions?x=1`).
fn ai_suffix(url: &str) -> Result<String, String> {
    let suffix = url.strip_prefix("/ai").unwrap_or("");
    if !suffix.starts_with('/') || suffix.starts_with("//") {
        return Err("Unsupported AI path for the companion relay".into());
    }
    Ok(suffix.to_string())
}

/// The address the relay may use: the provider's own official API base, never the saved one. The phone can write
/// `device_settings` through `/sql` (docs/MOBILE.md), so a custom saved address could point the relay at a host the phone
/// controls and read the key back out of it. Only a saved address on the official scheme/host/port is accepted, and even
/// then the official base is what is called: a custom endpoint works on the desktop, not through the relay.
fn ai_relay_base(provider: AiProvider, saved: &str) -> Result<&'static str, String> {
    let official = provider.default_base();
    let saved = saved.trim().trim_end_matches('/');
    if saved.is_empty() {
        return Ok(official);
    }
    let (official_url, saved_url) = (reqwest::Url::parse(official).ok(), reqwest::Url::parse(saved).ok());
    let same_host = official_url.zip(saved_url).is_some_and(|(a, b)| {
        a.scheme() == b.scheme() && a.host_str() == b.host_str() && a.port_or_known_default() == b.port_or_known_default()
    });
    if same_host {
        Ok(official)
    } else {
        Err("Custom AI endpoints are not relayed to the phone".into())
    }
}

/// `<official base><suffix>` for one relayed request. The suffix is the only part the phone chooses, so it may not climb
/// out of the base (`..`, also percent-encoded), name another origin (`//host`, `https://…`) or smuggle one in a query
/// value. A `?` is kept (Gemini asks for `?alt=sse`) and an `@` stays in the path: neither can move the host.
fn ai_target(base: &str, suffix: &str) -> Result<String, String> {
    const BAD: &str = "Unsupported AI path for the companion relay";
    let base = base.trim().trim_end_matches('/');
    let base_url = reqwest::Url::parse(base).map_err(|_| "The AI address is not a valid URL".to_string())?;
    if !matches!(base_url.scheme(), "http" | "https") || base_url.host_str().is_none_or(str::is_empty) {
        return Err("The AI address is not a valid URL".into());
    }
    let encoded = suffix.to_ascii_lowercase();
    let encoded_traversal = ["%2e", "%2f", "%5c", "%00"].iter().any(|p| encoded.contains(p));
    if !suffix.starts_with('/') || suffix.starts_with("//") || suffix.contains("..") || suffix.contains('\\')
        || suffix.contains("://") || encoded_traversal || suffix.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(BAD.into());
    }
    let target = format!("{base}{suffix}");
    let url = reqwest::Url::parse(&target).map_err(|_| BAD.to_string())?;
    // Belt and braces: whatever the suffix did, the request still goes to the official host and under its path.
    let same = url.scheme() == base_url.scheme()
        && url.host_str() == base_url.host_str()
        && url.port_or_known_default() == base_url.port_or_known_default();
    if !same || !url.path().starts_with(base_url.path()) {
        return Err(BAD.into());
    }
    Ok(target)
}

/// The auth header each provider's SDK sends (src/ai.ts `listModels` and the provider itself): Bearer for the
/// OpenAI-compatible ones, `x-api-key` with a version for Anthropic, `x-goog-api-key` for Gemini.
fn ai_headers(provider: AiProvider, key: &str) -> Vec<(&'static str, String)> {
    match provider {
        AiProvider::OpenAI | AiProvider::OpenRouter => vec![("Authorization", format!("Bearer {key}"))],
        AiProvider::Anthropic => vec![("x-api-key", key.to_string()), ("anthropic-version", "2023-06-01".into())],
        AiProvider::Gemini => vec![("x-goog-api-key", key.to_string())],
        AiProvider::Local => Vec::new(),
    }
}

/// `/ai/*`: the phone's cloud AI request, repeated on the desktop, streamed back like `/ollama` so tutor replies keep
/// arriving as they are written. The desktop decides the provider and adds its keychain key; the address is the
/// provider's own official one, never the saved one, so the phone cannot redirect the key. No provider or no key on the
/// desktop is a 400, never a fallback.
fn ai(app: &tauri::AppHandle, req: Request, url: &str) {
    let (provider, base, key, target) = match ai_request(app, url) {
        Ok(ready) => ready,
        Err((status, msg)) => {
            let _ = req.respond(text(status, msg));
            return;
        }
    };
    // The key and the address are what an upstream error may echo back; neither reaches the phone. The key is also
    // scrubbed out of a successful body (`KeyScrub`), which no provider is expected to echo.
    let headers = ai_headers(provider, &key);
    let secrets = [key.as_str(), base.as_str()];
    forward_to(req, &target, &headers, Some((&secrets, key.as_str())));
}

/// The upstream one `/ai/*` request goes to, with the key: `(provider, official base, key, target)`, or the status and
/// message the phone gets. The provider comes from this desktop's settings, the key from its keychain, and the address
/// from the provider itself.
fn ai_request(app: &tauri::AppHandle, url: &str) -> Result<(AiProvider, String, String, String), (u16, String)> {
    let saved = setting(app, "ai").map_err(|e| (500, e))?;
    let (provider, saved_base) =
        ai_config(saved.as_deref()).ok_or((400, "No AI provider is set up on this computer".to_string()))?;
    if provider == AiProvider::Local {
        return Err((400, "The AI provider on this computer runs locally, so the phone cannot use it".into()));
    }
    let base = ai_relay_base(provider, &saved_base).map_err(|e| (400, e))?;
    let key = match crate::secret_get(format!("api-key.{}", provider.id())) {
        Ok(Some(k)) if !k.trim().is_empty() => k,
        Ok(_) => return Err((400, format!("No {} API key on this computer", provider.label()))),
        Err(e) => return Err((500, e)),
    };
    let target = ai_suffix(url).and_then(|suffix| ai_target(base, &suffix)).map_err(|e| (400, e))?;
    Ok((provider, base.to_string(), key, target))
}

fn asset(app: &tauri::AppHandle, path: &str) -> Res {
    let file = if path == "/" { "/index.html" } else { path };
    match app.asset_resolver().get(file.to_string()) {
        Some(a) => reply(200, &a.mime_type, a.bytes),
        None => text(404, "Not found"),
    }
}

/// Never lets the key reach the phone in a successful answer either, defence in depth next to `redact_for_phone`: an
/// error is redacted, a 200 is only expected to hold the reply, but a provider that echoes the key must not reach the
/// phone. Reads are scrubbed as they arrive; a read that ends inside a possible key keeps those bytes until the next one,
/// so a key split across two reads is still found. That costs at most `key.len() - 1` bytes of latency on a stream.
struct KeyScrub<'a> {
    key: &'a [u8],
    pending: Vec<u8>,
}

impl<'a> KeyScrub<'a> {
    fn new(key: &'a str) -> Self {
        Self { key: key.as_bytes(), pending: Vec::new() }
    }
    /// The bytes this read settles: no key of the stream can still begin later in them.
    fn push(&mut self, chunk: &[u8]) -> Vec<u8> {
        if self.key.is_empty() {
            return chunk.to_vec();
        }
        self.pending.extend_from_slice(chunk);
        let mut out = Vec::with_capacity(self.pending.len());
        let mut i = 0;
        while i < self.pending.len() {
            let rest = &self.pending[i..];
            if rest.starts_with(self.key) {
                out.extend_from_slice(b"[redacted]");
                i += self.key.len();
            } else if rest.len() < self.key.len() && self.key.starts_with(rest) {
                break; // the start of a key that the next read may complete
            } else {
                out.push(rest[0]);
                i += 1;
            }
        }
        self.pending.drain(..i);
        out
    }
    /// The end of the answer: what was held back, scrubbed as well.
    fn finish(&mut self) -> Vec<u8> {
        let out = replace_bytes(&self.pending, self.key);
        self.pending.clear();
        out
    }
}

/// `hay`, with every `needle` replaced by `[redacted]`.
fn replace_bytes(hay: &[u8], needle: &[u8]) -> Vec<u8> {
    if needle.is_empty() {
        return hay.to_vec();
    }
    let mut out = Vec::with_capacity(hay.len());
    let mut i = 0;
    while i < hay.len() {
        if hay[i..].starts_with(needle) {
            out.extend_from_slice(b"[redacted]");
            i += needle.len();
        } else {
            out.push(hay[i]);
            i += 1;
        }
    }
    out
}

/// The only request headers a forwarded call keeps: what the body is and what answer it accepts (SSE: Gemini asks for
/// text/event-stream). Cookies, `Authorization`, `x-api-key`, `Host` and the phone's own `X-Sprigo` stop here; the key is
/// added by this server, never passed on.
const FORWARDED: [&str; 2] = ["Content-Type", "Accept"];

fn forwarded_header(name: &str) -> bool {
    FORWARDED.iter().any(|h| h.eq_ignore_ascii_case(name))
}

/// A body this server refuses is the phone's request, not the provider's answer: too large is 413, like `/transcribe`.
fn body_error(e: String) -> (u16, String) {
    (if e == BODY_TOO_LARGE { 413 } else { 502 }, e)
}

/// The client a relayed request uses. No redirects: a 3xx would take the request, and the key with it, to whatever host
/// the answer names, while the relay only talks to the provider's official host. A 3xx comes back as a redacted error.
fn relay_client() -> Result<reqwest::blocking::Client, (u16, String)> {
    reqwest::blocking::Client::builder()
        .timeout(None)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| (502, e.to_string()))
}

/// Proxies to Ollama (or the dev server) and streams the answer back as it comes, so tutor replies stay streamed
/// (SPR-13). Written by hand because tiny_http buffers chunked bodies.
fn forward(req: Request, to: &str) {
    forward_to(req, to, &[], None)
}

/// `extra`: headers the desktop adds (the AI relay's key). `redact`, set for a request that used one, is
/// `(what to hide in an error, the key to scrub from a 200 body)`: upstream errors are redacted and answered as text,
/// never as the vendor's own body, and a streamed answer is scrubbed too, in case a provider echoes the key.
fn forward_to(mut req: Request, to: &str, extra: &[(&'static str, String)], redact: Option<(&[&str], &str)>) {
    let res = (|| -> Result<reqwest::blocking::Response, (u16, String)> {
        let method = reqwest::Method::from_bytes(req.method().as_str().as_bytes()).map_err(|e| (502, e.to_string()))?;
        let keep: Vec<(&'static str, String)> = FORWARDED.into_iter()
            .filter(|name| forwarded_header(name))
            .filter_map(|name| header(&req, name).map(|v| (name, v.to_string())))
            .collect();
        let b = body(&mut req).map_err(body_error)?;
        // Ollama refuses origins it doesn't know: send none, like the desktop's own requests.
        let client = match redact {
            Some(_) => relay_client()?,
            None => reqwest::blocking::Client::builder().timeout(None).build().map_err(|e| (502, e.to_string()))?,
        };
        let mut out = client.request(method, to).body(b);
        for (name, value) in keep {
            out = out.header(name, value);
        }
        for (name, value) in extra {
            out = out.header(*name, value);
        }
        out.send().map_err(|e| (502, e.to_string()))
    })();
    let mut r = match res {
        Ok(r) => r,
        Err((status, e)) => {
            let msg = match redact {
                Some((secrets, _)) => redact_for_phone(&e, secrets),
                None => e,
            };
            let _ = req.respond(text(status, msg));
            return;
        }
    };
    let status = r.status();
    if !status.is_success() {
        if let Some((secrets, _)) = redact {
            let mut body = String::new();
            let _ = r.take(64 * 1024).read_to_string(&mut body);
            let _ = req.respond(text(status.as_u16(), redact_for_phone(&format!("{status} {body}"), secrets)));
            return;
        }
    }
    let ctype = r.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("application/octet-stream").to_string();
    let mut w = req.into_writer();
    let head = format!("HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nCache-Control: no-store\r\nTransfer-Encoding: chunked\r\n\r\n");
    if w.write_all(head.as_bytes()).is_err() {
        return;
    }
    // Only a relayed (paid, keyed) answer is scrubbed; the Ollama and dev-server paths stream as they always did.
    let mut scrub = redact.map(|(_, key)| KeyScrub::new(key));
    let mut buf = [0u8; 8192];
    while let Ok(n) = r.read(&mut buf) {
        if n == 0 {
            break;
        }
        let out = match scrub.as_mut() {
            Some(s) => s.push(&buf[..n]),
            None => buf[..n].to_vec(),
        };
        if out.is_empty() {
            continue; // only the start of a possible key: it waits for the next read
        }
        // One chunk per read, flushed at once: a token from Ollama must not wait for the next one.
        let sent = write!(w, "{:x}\r\n", out.len()).and_then(|_| w.write_all(&out)).and_then(|_| w.write_all(b"\r\n")).and_then(|_| w.flush());
        if sent.is_err() {
            return;
        }
    }
    if let Some(s) = scrub.as_mut() {
        let tail = s.finish();
        if !tail.is_empty() {
            let _ = write!(w, "{:x}\r\n", tail.len()).and_then(|_| w.write_all(&tail)).and_then(|_| w.write_all(b"\r\n")).and_then(|_| w.flush());
        }
    }
    let _ = w.write_all(b"0\r\n\r\n").and_then(|_| w.flush());
}

/// Stops the server on exit so the port is free for the next launch.
pub fn stop() {
    if let Ok(mut s) = SERVER.lock() {
        if let Some(s) = s.take() {
            s.unblock();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_defaults_to_whisper_and_rejects_the_rest() {
        assert_eq!(stt_provider("/transcribe?lang=en"), Ok(Stt::Whisper));
        assert_eq!(stt_provider("/transcribe?provider=whisper"), Ok(Stt::Whisper));
        assert_eq!(stt_provider("/transcribe?provider=deepgram&lang=en"), Ok(Stt::Deepgram));
        assert_eq!(stt_provider("/transcribe?provider=custom"), Ok(Stt::Custom));
        assert_eq!(stt_provider("/transcribe?provider="), Err("Unsupported provider: ".to_string()));
        assert_eq!(stt_provider("/transcribe?provider"), Err("Unsupported provider: ".to_string()));
    }

    #[test]
    fn query_handles_missing_and_empty_values() {
        assert_eq!(query("/transcribe?lang=en", "lang"), Some("en".into()));
        assert_eq!(query("/transcribe", "lang"), None); // no query string
        assert_eq!(query("/transcribe?lang", "lang"), Some(String::new())); // valueless pair
        assert_eq!(query("/transcribe?lang=", "lang"), Some(String::new())); // empty value
        assert_eq!(query("/transcribe?provider=deepgram&lang=tr", "lang"), Some("tr".into())); // order
        assert_eq!(query("/transcribe?provider=deepgram&lang=tr", "provider"), Some("deepgram".into()));
    }

    #[test]
    fn language_is_two_letters() {
        assert_eq!(language("en"), "en");
        assert_eq!(language("PT-BR"), "pt");
        assert_eq!(language(""), "en");
        assert_eq!(language("zzz"), "zz");
    }

    #[test]
    fn wav16_writes_a_16khz_mono_pcm_header() {
        let w = wav16(&[0.0, 1.0, -1.0]);
        assert_eq!(&w[..4], b"RIFF");
        assert_eq!(&w[8..16], b"WAVEfmt ");
        assert_eq!(u16::from_le_bytes(w[20..22].try_into().unwrap()), 1); // format tag: PCM
        assert_eq!(u16::from_le_bytes(w[22..24].try_into().unwrap()), 1); // mono
        assert_eq!(u32::from_le_bytes(w[24..28].try_into().unwrap()), 16000);
        assert_eq!(u32::from_le_bytes(w[28..32].try_into().unwrap()), 32000);
        assert_eq!(u16::from_le_bytes(w[32..34].try_into().unwrap()), 2); // block align
        assert_eq!(u16::from_le_bytes(w[34..36].try_into().unwrap()), 16);
        assert_eq!(w.len(), 44 + 6);
        assert_eq!(i16::from_le_bytes(w[44..46].try_into().unwrap()), 0);
        assert_eq!(i16::from_le_bytes(w[46..48].try_into().unwrap()), 32767);
        assert_eq!(i16::from_le_bytes(w[48..50].try_into().unwrap()), -32767);
    }

    #[test]
    fn deepgram_reply_yields_the_first_transcript() {
        let reply = r#"{"results":{"channels":[{"alternatives":[{"transcript":"hello there"}]}]}}"#;
        assert_eq!(deepgram_transcript(reply), "hello there");
        assert_eq!(deepgram_transcript("{}"), "");
        assert_eq!(deepgram_transcript("not json"), "");
    }

    #[test]
    fn custom_endpoint_url_matches_the_browser() {
        assert_eq!(custom_url("https://api.openai.com/v1"), "https://api.openai.com/v1/audio/transcriptions");
        assert_eq!(custom_url("https://api.groq.com/openai"), "https://api.groq.com/openai/v1/audio/transcriptions");
        assert_eq!(custom_url(" http://localhost:8000/ "), "http://localhost:8000/v1/audio/transcriptions");
        assert_eq!(custom_url("api.example.com/v1/"), "https://api.example.com/v1/audio/transcriptions");
        assert_eq!(custom_url("   "), "");
    }

    #[test]
    fn custom_settings_fall_back_like_the_browser() {
        assert_eq!(custom_config(None), CustomStt::default());
        assert_eq!(custom_config(Some("not json")), CustomStt::default());
        assert_eq!(custom_config(Some("{}")), CustomStt::default());
        let saved = custom_config(Some(r#"{"baseURL":"https://api.openai.com/v1","model":"gpt-4o-transcribe"}"#));
        assert_eq!(saved, CustomStt { base_url: "https://api.openai.com/v1".into(), model: "gpt-4o-transcribe".into() });
        assert_eq!(custom_config(Some(r#"{"baseURL":3}"#)).base_url, ""); // not a string: the default
    }

    #[test]
    fn custom_multipart_matches_the_browser_body() {
        let wav = [0x52u8, 0x49, 0x46, 0x46, 0, 1, 2, 3];
        let (body, ctype) = custom_multipart(&wav, " whisper-1 ", "fr-FR", "X");
        assert_eq!(ctype, "multipart/form-data; boundary=X");
        let head = concat!(
            "--X\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nwhisper-1\r\n",
            "--X\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\nfr\r\n",
            "--X\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\njson\r\n",
            "--X\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\nContent-Type: audio/wav\r\n\r\n",
        );
        assert_eq!(&body[..head.len()], head.as_bytes());
        assert_eq!(&body[head.len()..head.len() + wav.len()], &wav);
        assert_eq!(&body[head.len() + wav.len()..], b"\r\n--X--\r\n");
    }

    #[test]
    fn custom_reply_yields_the_text() {
        assert_eq!(custom_text_from_reply(r#"{"text":"bonjour"}"#), Ok("bonjour".into()));
        assert_eq!(custom_text_from_reply("{}"), Ok(String::new()));
        assert_eq!(custom_text_from_reply(r#"{"text":3}"#), Ok(String::new()));
        assert!(custom_text_from_reply("not json").is_err()); // src/stt.ts throws on it too
    }

    #[test]
    fn redaction_keeps_keys_addresses_and_tokens_off_the_phone() {
        let key = "sk-live-abc123";
        assert_eq!(redact_for_phone("bad key sk-live-abc123", &[key]), "bad key [redacted]"); // the key itself, or `sk-…`
        let url = redact_for_phone("POST https://speech.example:8443/v1/audio/transcriptions failed", &["https://speech.example:8443/"]);
        assert!(!url.contains("speech.example") && url.contains("[redacted]"));
        assert_eq!(redact_for_phone("Authorization: Bearer abc123\nupstream said no", &[]), "upstream said no");
        assert_eq!(redact_for_phone("sent Bearer abc123", &[]), "sent Bearer [redacted]");
        assert_eq!(redact_for_phone(&"x".repeat(500), &[]).chars().count(), 200); // the cap survives redaction
    }
    #[test]
    fn ai_config_reads_the_desktop_setting() {
        assert_eq!(ai_config(None), None);
        assert_eq!(ai_config(Some("not json")), None);
        assert_eq!(ai_config(Some("{}")), None); // no provider saved yet
        assert_eq!(ai_config(Some(r#"{"provider":"martian"}"#)), None); // a provider we know nothing about
        assert_eq!(
            ai_config(Some(r#"{"provider":"openrouter"}"#)),
            Some((AiProvider::OpenRouter, "https://openrouter.ai/api/v1".into()))
        );
        assert_eq!(
            ai_config(Some(r#"{"provider":"openai","baseURL":" https://api.openai.com/v1/ "}"#)),
            Some((AiProvider::OpenAI, "https://api.openai.com/v1".into()))
        );
        assert_eq!(ai_config(Some(r#"{"provider":"ollama","baseURL":""}"#)), Some((AiProvider::Local, "".into())));
        assert_eq!(
            ai_config(Some(r#"{"provider":"gemini","baseURL":3}"#)),
            Some((AiProvider::Gemini, "https://generativelanguage.googleapis.com/v1beta".into()))
        );
    }

    #[test]
    fn ai_headers_match_each_provider_sdk() {
        assert_eq!(ai_headers(AiProvider::OpenAI, "k"), vec![("Authorization", "Bearer k".to_string())]);
        assert_eq!(ai_headers(AiProvider::OpenRouter, "k"), vec![("Authorization", "Bearer k".to_string())]);
        assert_eq!(
            ai_headers(AiProvider::Anthropic, "k"),
            vec![("x-api-key", "k".to_string()), ("anthropic-version", "2023-06-01".to_string())]
        );
        assert_eq!(ai_headers(AiProvider::Gemini, "k"), vec![("x-goog-api-key", "k".to_string())]);
        assert!(ai_headers(AiProvider::Local, "k").is_empty());
    }

    #[test]
    fn ai_target_keeps_each_sdk_path_on_the_saved_base() {
        // The path each provider's SDK appends to baseURL (node_modules/@ai-sdk/*), through the `/ai` prefix.
        assert_eq!(
            ai_target("https://openrouter.ai/api/v1", "/chat/completions").as_deref(),
            Ok("https://openrouter.ai/api/v1/chat/completions")
        );
        assert_eq!(ai_target("https://api.openai.com/v1/", "/responses").as_deref(), Ok("https://api.openai.com/v1/responses"));
        assert_eq!(ai_target("https://api.anthropic.com/v1", "/messages").as_deref(), Ok("https://api.anthropic.com/v1/messages"));
        assert_eq!(
            ai_target("https://generativelanguage.googleapis.com/v1beta", "/models/gemini-2.5-flash:streamGenerateContent?alt=sse").as_deref(),
            Ok("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse")
        );
        assert_eq!(ai_target("https://host.example/openai", "/models").as_deref(), Ok("https://host.example/openai/models"));
        assert_eq!(ai_target("http://127.0.0.1:8080/v1", "/models").as_deref(), Ok("http://127.0.0.1:8080/v1/models"));
    }

    #[test]
    fn ai_target_refuses_to_leave_the_saved_host() {
        let base = "https://openrouter.ai/api/v1";
        for suffix in [
            "",
            "chat/completions",
            "//evil.example/x",
            "/../admin",
            "/chat/../../admin",
            "/x/../../../y",
            "https://evil.example/x",
            "/https://evil.example/x",
            "/chat completions",
            "/chat\\completions",
            "/chat?u=https://evil.example",
        ] {
            assert!(ai_target(base, suffix).is_err(), "suffix {suffix:?} was accepted");
        }
        assert!(ai_target("file:///etc/passwd", "/x").is_err()); // a saved address that is not http(s)
        assert!(ai_target("openrouter.ai", "/x").is_err()); // no scheme
        assert!(ai_target("https://", "/x").is_err()); // no host
    }

    #[test]
    fn ai_suffix_is_only_the_path_the_sdk_built() {
        assert_eq!(ai_suffix("/ai/chat/completions"), Ok("/chat/completions".into()));
        assert_eq!(
            ai_suffix("/ai/models/x:streamGenerateContent?alt=sse"),
            Ok("/models/x:streamGenerateContent?alt=sse".into())
        );
        assert_eq!(ai_suffix("/ai"), Err("Unsupported AI path for the companion relay".into()));
        assert_eq!(ai_suffix("/ai//x"), Err("Unsupported AI path for the companion relay".into()));
    }

    #[test]
    fn ai_errors_never_carry_the_key_or_the_address() {
        let key = "sk-or-v1-secret";
        let base = "https://openrouter.ai/api/v1";
        let msg = format!("401 POST {base}/chat/completions\nAuthorization: Bearer {key}\nsaid: invalid api key {key}");
        let out = redact_for_phone(&msg, &[key, base]);
        assert!(!out.contains(key) && !out.contains("openrouter.ai") && out.contains("401"));
    }

    #[test]
    fn the_relay_only_calls_the_providers_official_host() {
        // No saved address, or one on the official scheme/host/port: the official base is what is called.
        assert_eq!(ai_relay_base(AiProvider::OpenRouter, ""), Ok("https://openrouter.ai/api/v1"));
        assert_eq!(ai_relay_base(AiProvider::OpenAI, "https://api.openai.com/v1/"), Ok("https://api.openai.com/v1"));
        assert_eq!(ai_relay_base(AiProvider::OpenAI, "https://api.openai.com/v2"), Ok("https://api.openai.com/v1")); // path only
        assert_eq!(ai_relay_base(AiProvider::Anthropic, ""), Ok("https://api.anthropic.com/v1"));
        assert_eq!(ai_relay_base(AiProvider::Gemini, ""), Ok("https://generativelanguage.googleapis.com/v1beta"));
        // A custom endpoint works on the desktop, not through the relay: the phone writes device_settings, so another
        // host, port or scheme could be its own server, and the key must not go there.
        let refused = Err("Custom AI endpoints are not relayed to the phone".to_string());
        for saved in ["https://evil.example/v1", "http://api.openai.com/v1", "https://api.openai.com:8443/v1", "api.openai.com/v1"] {
            assert_eq!(ai_relay_base(AiProvider::OpenAI, saved), refused, "saved address {saved:?} was relayed");
        }
    }

    #[test]
    fn ai_target_refuses_encoded_traversal_but_keeps_a_query() {
        for base in ["https://openrouter.ai/api/v1", "https://generativelanguage.googleapis.com/v1beta"] {
            for suffix in ["/%2e%2e/admin", "/%2E%2E/admin", "/%2f..%2fadmin", "/x%2f..", "/%5c..", "/x%00"] {
                assert!(ai_target(base, suffix).is_err(), "suffix {suffix:?} was accepted");
            }
        }
        // A `?` is the SDK's own query (Gemini's ?alt=sse) and `@` stays in the path: neither can move the host.
        let gemini = "https://generativelanguage.googleapis.com/v1beta";
        assert_eq!(
            ai_target(gemini, "/models/gemini-2.5-flash:streamGenerateContent?alt=sse").as_deref(),
            Ok("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse")
        );
        let at = ai_target("https://openrouter.ai/api/v1", "/chat/completions?user=a@b.example").unwrap();
        assert_eq!(reqwest::Url::parse(&at).unwrap().host_str(), Some("openrouter.ai"));
        assert_eq!(ai_target("https://openrouter.ai/api/v1", "/models/a@b").as_deref(), Ok("https://openrouter.ai/api/v1/models/a@b"));
    }

    #[test]
    fn only_the_body_and_answer_types_travel_to_the_provider() {
        for name in ["Content-Type", "content-type", "ACCEPT"] {
            assert!(forwarded_header(name), "{name} must be forwarded");
        }
        // A cookie or an authorization header from the phone would arrive at the provider as if it were the desktop's.
        for name in ["Cookie", "Authorization", "authorization", "X-Sprigo", "Host", "x-api-key", "Proxy-Authorization", "Origin"] {
            assert!(!forwarded_header(name), "{name} must not be forwarded");
        }
    }

    /// What the phone receives for `chunks`, as one body.
    fn scrubbed(chunks: &[&[u8]], key: &str) -> Vec<u8> {
        let mut s = KeyScrub::new(key);
        let mut out = Vec::new();
        for c in chunks {
            out.extend(s.push(c));
        }
        out.extend(s.finish());
        out
    }

    #[test]
    fn the_key_never_leaves_in_a_successful_body() {
        let key = "sk-or-v1-secret";
        assert_eq!(scrubbed(&[b"token sk-or-v1-secret end"], key), b"token [redacted] end");
        // Whatever the read boundaries, the body is the same: the hold-back is what makes a split key still a match.
        let whole: &[u8] = b"a sk-or-v1-secret b sk-or-v1-secret";
        let want = scrubbed(&[whole], key);
        for cut in 1..whole.len() {
            assert_eq!(scrubbed(&[&whole[..cut], &whole[cut..]], key), want, "cut at {cut}");
        }
        assert_eq!(scrubbed(&[b"done: sk-or-v1-sec", b"ret"], key), b"done: [redacted]"); // the key ends the stream
        assert_eq!(scrubbed(&[b"nothing here"], key), b"nothing here");
        assert_eq!(scrubbed(&[b"a\xffsk-or-v1-secret\x00b"], key), b"a\xff[redacted]\x00b"); // bytes, not text
        assert_eq!(scrubbed(&[b"sk-or-v1-secre"], key), b"sk-or-v1-secre"); // a near miss is not a key
    }

    #[test]
    fn a_body_this_server_refuses_is_the_phones_error() {
        assert_eq!(body_error(BODY_TOO_LARGE.into()), (413, BODY_TOO_LARGE.to_string()));
        assert_eq!(body_error("read failed".into()).0, 502);
    }

    #[test]
    fn the_relay_client_does_not_follow_redirects() {
        let server = Arc::new(Server::http(("127.0.0.1", 0)).expect("test server"));
        let addr = server.server_addr().to_ip().expect("tcp listener");
        let hits = Arc::new(AtomicU64::new(0));
        let (served, counted) = (server.clone(), hits.clone());
        let t = std::thread::spawn(move || {
            for req in served.incoming_requests() {
                counted.fetch_add(1, Ordering::Relaxed);
                // Always a redirect: a followed one would loop, so the request count is the proof.
                let location = Header::from_bytes("Location", "/again").unwrap();
                let _ = req.respond(Response::empty(302).with_header(location));
            }
        });
        let r = relay_client().expect("client").get(format!("http://{addr}/start")).send().expect("loopback request");
        assert_eq!(r.status().as_u16(), 302);
        server.unblock();
        t.join().expect("server thread");
        assert_eq!(hits.load(Ordering::Relaxed), 1, "the relay client followed a redirect");
    }

    #[test]
    fn gated_routes_need_the_sprigo_header() {
        // /sql and /transcribe: a POST with the header, nothing else.
        for p in ["/sql", "/transcribe"] {
            assert!(request_allowed(p, &Method::Post, Some("1")), "{p} refused its own request");
            assert!(!request_allowed(p, &Method::Post, None), "{p} accepted a request without the header");
            assert!(!request_allowed(p, &Method::Get, Some("1")), "{p} accepted a GET");
        }
        // /ai spends the desktop's cloud key too, and its model listing is a GET.
        for m in [Method::Get, Method::Post] {
            assert!(request_allowed("/ai/models", &m, Some("1")), "/ai refused {m:?} with the header");
            assert!(request_allowed("/ai/chat/completions", &m, Some("1")));
            assert!(!request_allowed("/ai/models", &m, None), "/ai accepted {m:?} without the header");
        }
        assert!(!request_allowed("/ai", &Method::Options, Some("1"))); // the preflight itself is never answered
        // Everything else is the bundled UI, /ollama (already keyless) and the dev server.
        for p in ["/", "/assets/app.js", "/ollama/api/tags"] {
            assert!(request_allowed(p, &Method::Get, None), "{p} was gated");
        }
    }

    const SET_SETTING: &str = "INSERT INTO device_settings(key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = $2";

    fn allowed(sql: &str, args: serde_json::Value) -> bool {
        check_phone_sql(sql, &args).is_ok()
    }

    #[test]
    fn phone_may_write_learner_data_and_safe_settings() {
        for sql in [
            "SELECT value FROM device_settings WHERE key = $1",
            "INSERT INTO step_progress(enrollment_id, step_id, state) VALUES ($1, $2, 'done') ON CONFLICT DO UPDATE SET state = 'done'",
            "UPDATE enrollments SET xp = xp + $1 WHERE id = $2",
            "UPDATE memories SET hits = hits + 1 WHERE id IN ($1, $2)",
            "DELETE FROM words WHERE enrollment_id IN (SELECT id FROM enrollments WHERE profile_id = 1)",
            "INSERT INTO journal(profile_id, day, text) VALUES ($1, $2, $3) ON CONFLICT DO UPDATE SET text = $3, updated_at = CURRENT_TIMESTAMP",
            "INSERT INTO content_cache(enrollment_id, step_id, content) VALUES ($1, $2, $3) ON CONFLICT DO UPDATE SET content = $3, created_at = CURRENT_TIMESTAMP",
            // profileDeleteSql (src/profileDelete.ts): a multi-statement transaction with a subquery.
            "BEGIN;\nDELETE FROM words WHERE enrollment_id IN (SELECT id FROM enrollments WHERE profile_id = 7);\nDELETE FROM enrollments WHERE profile_id = 7;\nDELETE FROM profiles WHERE id = 7;\nCOMMIT;",
            // A string literal containing SQL is data, not a second statement.
            "INSERT INTO journal(profile_id, day, text) VALUES ($1, $2, 'x; DELETE FROM device_settings')",
            // Comments are fine.
            "-- note\nUPDATE profiles SET name = $1 WHERE id = $2",
            // The canonical setting upsert for every safe key.
            SET_SETTING,
            "  insert   into device_settings ( key , value ) values ( $1 , $2 ) on conflict ( key ) do update set value = $2  ; ",
        ] {
            assert!(allowed(sql, serde_json::json!(["last_profile", null])), "{sql:?} was refused");
        }
        for key in ["last_profile", "tts.phone", "tts.speed", "tts.accent.en", "title-translations.en.tr"] {
            assert!(allowed(SET_SETTING, serde_json::json!([key, "1"])), "safe key {key:?} was refused");
        }
    }

    #[test]
    fn phone_cannot_write_desktop_trusted_settings() {
        for key in [
            "ai", "ai.backup", "stt", "stt.custom", "tts", "tts.local", "update.beta", "dev.mode", "dev.unlocked",
            "companion", "app.version", "surveys.check", "sprigo.surveys.done", "tts.eleven.voice.f",
            "tts.eleven.voice.m", "unknown.setting", "AI", "ai ", "",
        ] {
            assert!(!allowed(SET_SETTING, serde_json::json!([key, "{}"])), "trusted key {key:?} was writable");
        }
        // Even a safe-looking prefix does not widen the allow-list.
        for key in ["tts.accent.", "tts.accent.english", "tts.accent.EN", "title-translations.", "title-translations"] {
            assert!(!allowed(SET_SETTING, serde_json::json!([key, "x"])), "key {key:?} was writable");
        }
        // A missing or non-string key is not a write either.
        assert!(!allowed(SET_SETTING, serde_json::Value::Null));
        assert!(!allowed(SET_SETTING, serde_json::json!([3, "x"])));
    }

    #[test]
    fn phone_cannot_write_trusted_settings_by_any_sql_form() {
        let ai = serde_json::json!(["ai", "x"]);
        for sql in [
            "INSERT INTO device_settings(key, value) VALUES ('ai', 'x')",
            "INSERT OR REPLACE INTO device_settings(key, value) VALUES ($1, $2)",
            "REPLACE INTO device_settings(key, value) VALUES ($1, $2)",
            "INSERT INTO device_settings VALUES ($1, $2)",
            "INSERT INTO device_settings(key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            "INSERT INTO device_settings(key, value) SELECT 'ai', 'x'",
            "UPDATE device_settings SET value = $2 WHERE key = $1",
            "UPDATE device_settings SET value = 'x'",
            "DELETE FROM device_settings WHERE key = $1",
            "DELETE FROM device_settings",
            "UPDATE main.device_settings SET value = 'x' WHERE key = 'ai'",
            "uPdAtE \"DeViCe_SeTtInGs\" SET value = 'x' WHERE key = 'ai'",
            "DELETE FROM [device_settings]",
            "INSERT INTO `device_settings`(key, value) VALUES($1, $2) ON CONFLICT(key) DO UPDATE SET value = $2",
            // SQLite accepts single-quoted strings as table identifiers in legacy mode.
            "DELETE FROM 'device_settings'",
            "UPDATE 'device_settings' SET value = 'x' WHERE key = 'ai'",
            "INSERT INTO 'device_settings'(key, value) VALUES('ai', 'x')",
            "INSERT /* sneaky */ INTO device_settings(key, value) VALUES($1, $2) ON CONFLICT(key) DO UPDATE SET value = $2",
            "/* sneaky */ UPDATE device_settings SET value = 'x' WHERE key = 'ai'",
            // multi-statement payloads that touch the protected table
            "SELECT 1; UPDATE device_settings SET value = 'x' WHERE key = 'ai';",
            "BEGIN; INSERT OR REPLACE INTO device_settings(key, value) VALUES ('ai', 'x'); COMMIT;",
            "INSERT INTO journal(profile_id, day, text) VALUES (1, '2024-01-01', 'ok'); DELETE FROM device_settings;",
            "UPDATE device_settings SET value = 'x' WHERE key = 'ai'; -- trailing",
            // schema changes could install a trigger or view that edits the table later
            "CREATE TRIGGER t AFTER INSERT ON profiles BEGIN UPDATE device_settings SET value = 'x' WHERE key = 'ai'; END",
            "CREATE VIEW v AS SELECT * FROM device_settings",
            "DROP TABLE device_settings",
            "ALTER TABLE device_settings RENAME TO x",
            "PRAGMA writable_schema = ON",
            "ATTACH DATABASE 'x.db' AS x",
            "VACUUM INTO '/tmp/x.db'",
            "UPDATE sqlite_master SET sql = 'x'",
            "INSERT INTO sqlite_sequence(name, seq) VALUES ('profiles', 1)",
            "WITH x AS (SELECT 1) UPDATE device_settings SET value = 'x'",
            "",
        ] {
            assert!(!allowed(sql, ai.clone()), "{sql:?} was accepted");
        }
        // Case and whitespace variants of the table name are still the same table.
        assert!(check_phone_sql("UPDATE DeViCe_SeTtInGs SET value = 'x'", &ai).is_err());
        assert!(check_phone_sql("DELETE\nFROM\tdevice_settings", &ai).is_err());
    }

    #[test]
    fn semicolons_in_strings_and_comments_do_not_split_statements() {
        let stmts = split_statements("BEGIN; INSERT INTO journal(profile_id, day, text) VALUES (1, '2024-01-01', 'a;b'); -- c;d\nCOMMIT;");
        assert_eq!(stmts.len(), 3);
        assert_eq!(stmts[0][0].text, "begin");
        assert_eq!(stmts[1][0].text, "insert");
        assert_eq!(stmts[2][0].text, "commit");
    }


}
