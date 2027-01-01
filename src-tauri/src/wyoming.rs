//! Wyoming JSONL events and PCM audio over a user-configured TCP connection.

use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::{SocketAddr, TcpStream, ToSocketAddrs},
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

use serde::Deserialize;
use serde_json::{json, Map, Value};
use tauri::ipc::{InvokeBody, Request};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
// Piper can advertise hundreds of voices in one info event.
const METADATA_LIMIT: usize = 1024 * 1024;
const PAYLOAD_LIMIT: usize = 1024 * 1024;
const AUDIO_LIMIT: usize = 16 * 1024 * 1024;
const EVENT_LIMIT: usize = 4096;
const STT_RATE: u32 = 16000;
const MAX_RESOLVERS: usize = 4;
static RESOLVING: AtomicUsize = AtomicUsize::new(0);

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn endpoint(address: &str) -> io::Result<&str> {
    let address = address.trim();
    let address = address.strip_prefix("tcp://").unwrap_or(address);
    let (host, port) = address
        .rsplit_once(':')
        .ok_or_else(|| invalid("Enter a Wyoming host and port"))?;
    if host.is_empty()
        || address.len() > 320
        || host.contains(['/', '@', '?', '#'])
        || address.chars().any(char::is_whitespace)
        || !matches!(port.parse::<u16>(), Ok(1..=u16::MAX))
    {
        return Err(invalid("Enter a Wyoming host and port"));
    }
    Ok(address)
}

struct Socket {
    stream: TcpStream,
    deadline: Instant,
}

struct ResolverSlot;

impl Drop for ResolverSlot {
    fn drop(&mut self) {
        RESOLVING.fetch_sub(1, Ordering::Relaxed);
    }
}

fn resolve(address: &str, deadline: Instant) -> io::Result<Vec<SocketAddr>> {
    if let Ok(target) = address.parse() {
        return Ok(vec![target]);
    }
    // An OS DNS lookup can't be cancelled. Bound the wait and cap outstanding lookups.
    let previous = RESOLVING.fetch_add(1, Ordering::Relaxed);
    let slot = ResolverSlot;
    if previous >= MAX_RESOLVERS {
        return Err(io::Error::new(
            io::ErrorKind::WouldBlock,
            "Wyoming name resolution is busy",
        ));
    }
    let address = address.to_owned();
    let (send, recv) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("wyoming-dns".into())
        .spawn(move || {
            let _slot = slot;
            let _ = send.send(address.to_socket_addrs().map(Iterator::collect));
        })?;
    recv.recv_timeout(remaining(deadline)?)
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "Wyoming name resolution timed out"))?
}

impl Socket {
    fn connect(address: &str, timeout: Duration) -> io::Result<Self> {
        let deadline = Instant::now() + timeout;
        let connect_deadline = Instant::now() + CONNECT_TIMEOUT;
        for target in resolve(endpoint(address)?, connect_deadline)? {
            let remaining = remaining(connect_deadline)?;
            if let Ok(stream) = TcpStream::connect_timeout(&target, remaining) {
                return Ok(Self { stream, deadline });
            }
        }
        Err(io::Error::new(
            io::ErrorKind::NotConnected,
            "Couldn't connect to the Wyoming server",
        ))
    }
}

fn remaining(deadline: Instant) -> io::Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|d| !d.is_zero())
        .ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "Wyoming request timed out"))
}

impl Read for Socket {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.stream
            .set_read_timeout(Some(remaining(self.deadline)?))?;
        self.stream.read(buf)
    }
}

impl Write for Socket {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.stream
            .set_write_timeout(Some(remaining(self.deadline)?))?;
        self.stream.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.stream.flush()
    }
}

#[derive(Deserialize)]
struct Header {
    #[serde(rename = "type")]
    kind: String,
    data: Option<Map<String, Value>>,
    data_length: Option<usize>,
    payload_length: Option<usize>,
}

struct Event {
    kind: String,
    data: Map<String, Value>,
    payload: Vec<u8>,
}

fn read_event(reader: &mut impl BufRead) -> io::Result<Event> {
    let mut line = Vec::new();
    (&mut *reader)
        .take((METADATA_LIMIT + 1) as u64)
        .read_until(b'\n', &mut line)?;
    if line.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "Wyoming server closed the connection",
        ));
    }
    if line.len() > METADATA_LIMIT || line.last() != Some(&b'\n') {
        return Err(invalid("Invalid Wyoming event header"));
    }
    let header: Header =
        serde_json::from_slice(&line).map_err(|_| invalid("Invalid Wyoming event header"))?;
    let data_length = header.data_length.unwrap_or(0);
    let payload_length = header.payload_length.unwrap_or(0);
    if data_length > METADATA_LIMIT || payload_length > PAYLOAD_LIMIT {
        return Err(invalid("Wyoming event is too large"));
    }
    let mut data = header.data.unwrap_or_default();
    if data_length != 0 {
        let mut extra = vec![0; data_length];
        reader.read_exact(&mut extra)?;
        let extra: Map<String, Value> =
            serde_json::from_slice(&extra).map_err(|_| invalid("Invalid Wyoming event data"))?;
        data.extend(extra);
    }
    let mut payload = vec![0; payload_length];
    reader.read_exact(&mut payload)?;
    if header.kind == "error" {
        let message: String = data
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("unknown server error")
            .chars()
            .filter(|c| !c.is_control())
            .take(200)
            .collect();
        return Err(invalid(&format!("Wyoming server: {message}")));
    }
    Ok(Event {
        kind: header.kind,
        data,
        payload,
    })
}

fn send(writer: &mut impl Write, kind: &str, data: Value, payload: &[u8]) -> io::Result<()> {
    serde_json::to_writer(
        &mut *writer,
        &json!({"type": kind, "data": data, "payload_length": payload.len()}),
    )?;
    writer.write_all(b"\n")?;
    writer.write_all(payload)
}

fn decode_header(value: &str, limit: usize) -> Option<String> {
    if value.len() > limit * 3 {
        return None;
    }
    crate::data::percent_decode(value).filter(|decoded| decoded.len() <= limit)
}

fn valid_pcm_size(size: usize) -> bool {
    size <= STT_RATE as usize * 60 * 2 && size.is_multiple_of(2)
}

fn transcribe(
    reader: &mut BufReader<Socket>,
    samples: &[u8],
    language: &str,
    model: Option<&str>,
) -> io::Result<String> {
    let model = model.filter(|name| !name.is_empty());
    let language = language
        .split(['-', '_'])
        .next()
        .filter(|name| !name.is_empty());
    let writer = reader.get_mut();
    let mut request = json!({});
    if let Some(model) = model {
        request["name"] = json!(model);
    }
    if let Some(language) = language {
        request["language"] = json!(language);
    }
    send(writer, "transcribe", request, &[])?;
    let format = json!({"rate": STT_RATE, "width": 2, "channels": 1});
    send(writer, "audio-start", format.clone(), &[])?;
    for chunk in samples.chunks(4096) {
        send(writer, "audio-chunk", format.clone(), chunk)?;
    }
    send(writer, "audio-stop", json!({}), &[])?;
    for _ in 0..EVENT_LIMIT {
        let event = read_event(reader)?;
        if event.kind == "transcript" {
            return event
                .data
                .get("text")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .ok_or_else(|| invalid("Wyoming transcript is missing text"));
        }
    }
    Err(invalid("Too many Wyoming events"))
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
struct Pcm {
    rate: u32,
    width: u16,
    channels: u16,
}

impl Pcm {
    fn from_event(data: Map<String, Value>) -> io::Result<Self> {
        let pcm: Self = serde_json::from_value(Value::Object(data))
            .map_err(|_| invalid("Wyoming audio format is missing"))?;
        if !(8_000..=96_000).contains(&pcm.rate)
            || !(1..=4).contains(&pcm.width)
            || !(1..=2).contains(&pcm.channels)
        {
            return Err(invalid("Unsupported Wyoming audio format"));
        }
        Ok(pcm)
    }

    fn wav(self, pcm: &[u8]) -> io::Result<Vec<u8>> {
        let block = self.width * self.channels;
        if pcm.is_empty() || !pcm.len().is_multiple_of(block as usize) {
            return Err(invalid(
                "Wyoming audio is empty or has an incomplete sample",
            ));
        }
        let mut out = crate::companion::pcm_wav_header(pcm.len() as u32, self.rate, self.width, self.channels);
        out.extend_from_slice(pcm);
        if pcm.len() % 2 != 0 {
            out.push(0);
        }
        Ok(out)
    }
}

fn read_audio(reader: &mut impl BufRead) -> io::Result<Vec<u8>> {
    let mut format = None;
    let mut pcm = Vec::new();
    for _ in 0..EVENT_LIMIT {
        let event = read_event(reader)?;
        match event.kind.as_str() {
            "audio-start" | "audio-chunk" => {
                let next = Pcm::from_event(event.data)?;
                if *format.get_or_insert(next) != next {
                    return Err(invalid("Wyoming changed the audio format midstream"));
                }
                if event.kind == "audio-chunk" {
                    if pcm.len() + event.payload.len() > AUDIO_LIMIT {
                        return Err(invalid("Wyoming audio is too large"));
                    }
                    pcm.extend_from_slice(&event.payload);
                }
            }
            "audio-stop" => {
                return format
                    .ok_or_else(|| invalid("Wyoming did not return audio"))?
                    .wav(&pcm)
            }
            _ => {}
        }
    }
    Err(invalid("Too many Wyoming events"))
}

async fn request<T: Send + 'static>(
    address: String,
    timeout: Duration,
    operation: impl FnOnce(&mut BufReader<Socket>) -> io::Result<T> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut reader = BufReader::new(Socket::connect(&address, timeout)?);
        operation(&mut reader)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn wyoming_describe(address: String) -> Result<Value, String> {
    request(address, CONNECT_TIMEOUT, |reader| {
        send(reader.get_mut(), "describe", json!({}), &[])?;
        let event = read_event(reader)?;
        if event.kind != "info" {
            return Err(invalid("Expected Wyoming server information"));
        }
        Ok(Value::Object(event.data))
    })
    .await
}

#[tauri::command]
pub async fn wyoming_transcribe(ipc: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(samples) = ipc.body() else {
        return Err("Wyoming transcription audio must be sent as raw PCM".into());
    };
    if samples.is_empty() {
        return Ok(String::new());
    }
    let decode = |name, limit| {
        ipc.headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| decode_header(value, limit))
    };
    let address = decode("x-sprigo-address", 320).ok_or("Wyoming address is missing or invalid")?;
    let language =
        decode("x-sprigo-language", 32).ok_or("Wyoming language is missing or invalid")?;
    let model = decode("x-sprigo-model", 256).ok_or("Wyoming model is missing or invalid")?;
    if !valid_pcm_size(samples.len()) {
        return Err("Wyoming transcription input is invalid or too large".into());
    }
    let samples = samples.to_vec();
    request(address, REQUEST_TIMEOUT, move |reader| {
        transcribe(reader, &samples, &language, Some(&model))
    })
    .await
}

fn send_synthesis(
    writer: &mut impl Write,
    text: &str,
    language: &str,
    voice: Option<&str>,
    program: Option<&str>,
    speaker: Option<&str>,
) -> io::Result<()> {
    if let Some(name) = program.filter(|name| !name.is_empty()) {
        send(writer, "select-program", json!({ "name": name }), &[])?;
    }
    let mut selection = json!({ "language": language });
    if let Some(name) = voice.filter(|name| !name.is_empty()) {
        selection["name"] = json!(name);
    }
    if let Some(speaker) = speaker.filter(|name| !name.is_empty()) {
        selection["speaker"] = json!(speaker);
    }
    send(
        writer,
        "synthesize",
        json!({ "text": text, "voice": selection }),
        &[],
    )
}

#[tauri::command]
pub async fn wyoming_synthesize(
    address: String,
    text: String,
    language: String,
    voice: Option<String>,
    program: Option<String>,
    speaker: Option<String>,
) -> Result<tauri::ipc::Response, String> {
    if text.trim().is_empty()
        || text.len() > 32_000
        || language.len() > 32
        || [&voice, &program, &speaker]
            .into_iter()
            .flatten()
            .any(|s| s.len() > 256)
    {
        return Err("Wyoming synthesis input is empty or too large".into());
    }
    request(address, REQUEST_TIMEOUT, move |reader| {
        send_synthesis(
            reader.get_mut(),
            &text,
            &language,
            voice.as_deref(),
            program.as_deref(),
            speaker.as_deref(),
        )?;
        read_audio(reader)
    })
    .await
    .map(tauri::ipc::Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Cursor, net::TcpListener};

    #[test]
    fn selects_a_program_and_speaker_before_synthesis() {
        let mut wire = Vec::new();
        send_synthesis(
            &mut wire,
            "Hola",
            "es",
            Some("voice"),
            Some("second"),
            Some("speaker"),
        )
        .unwrap();
        let mut reader = BufReader::new(Cursor::new(wire));
        let program = read_event(&mut reader).unwrap();
        assert_eq!(program.kind, "select-program");
        assert_eq!(Value::Object(program.data), json!({ "name": "second" }));
        let synth = read_event(&mut reader).unwrap();
        assert_eq!(synth.kind, "synthesize");
        assert_eq!(
            Value::Object(synth.data),
            json!({ "text": "Hola", "voice": { "language": "es", "name": "voice", "speaker": "speaker" } })
        );
    }

    #[test]
    fn accepts_host_and_port_only() {
        assert_eq!(
            endpoint(" tcp://speech.local:10300 ").unwrap(),
            "speech.local:10300"
        );
        assert_eq!(endpoint("[::1]:10300").unwrap(), "[::1]:10300");
        for address in [
            "speech.local",
            ":10200",
            "speech.local:0",
            "http://speech.local:10200",
            "user@speech.local:10200",
        ] {
            assert!(endpoint(address).is_err(), "accepted {address}");
        }
    }

    #[test]
    fn resolves_local_names_and_numeric_addresses() {
        let deadline = Instant::now() + CONNECT_TIMEOUT;
        assert_eq!(
            resolve("127.0.0.1:10300", deadline).unwrap(),
            ["127.0.0.1:10300".parse::<SocketAddr>().unwrap()]
        );
        assert!(resolve("localhost:10210", deadline)
            .unwrap()
            .iter()
            .any(|addr| addr.ip().is_loopback() && addr.port() == 10210));
    }

    #[test]
    fn merges_detached_metadata_and_reads_exact_payload() {
        let mut wire = Cursor::new(b"{\"type\":\"chunk\",\"data\":{\"width\":1},\"data_length\":11,\"payload_length\":2}\n{\"width\":2}\x01\x02{\"type\":\"stop\"}\n");
        let chunk = read_event(&mut wire).unwrap();
        assert_eq!(chunk.data["width"], 2);
        assert_eq!(chunk.payload, [1, 2]);
        assert_eq!(read_event(&mut wire).unwrap().kind, "stop");
    }

    #[test]
    fn accepts_a_large_piper_voice_catalog() {
        let data = serde_json::to_vec(&json!({"tts": [{"voices": (0..191).map(|i| json!({
            "name": format!("voice-{i}"), "description": "x".repeat(520)
        })).collect::<Vec<_>>()}]}))
        .unwrap();
        assert!(data.len() > 95_168);
        let mut wire =
            format!("{{\"type\":\"info\",\"data_length\":{}}}\n", data.len()).into_bytes();
        wire.extend_from_slice(&data);
        let event = read_event(&mut Cursor::new(wire)).unwrap();
        assert_eq!(
            event.data["tts"][0]["voices"].as_array().unwrap().len(),
            191
        );
    }

    #[test]
    fn rejects_oversized_truncated_and_error_events() {
        for bad in [
            b"{\"type\":\"test\",\"payload_length\":1048577}\n".as_slice(),
            b"{\"type\":\"test\",\"payload_length\":2}\nx".as_slice(),
            b"{\"type\":\"error\",\"data\":{\"text\":\"voice not found\"}}\n".as_slice(),
        ] {
            assert!(read_event(&mut Cursor::new(bad)).is_err());
        }
        assert!(read_event(&mut Cursor::new(vec![b'x'; METADATA_LIMIT + 2])).is_err());
    }

    #[test]
    fn a_silent_peer_times_out() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let stream = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (_silent, _) = listener.accept().unwrap();
        let socket = Socket {
            stream,
            deadline: Instant::now() + Duration::from_millis(50),
        };
        let error = read_event(&mut BufReader::new(socket))
            .err()
            .expect("silent peer should time out");
        assert!(matches!(
            error.kind(),
            io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
        ));
    }

    #[test]
    fn wraps_audio_in_wav_and_rejects_format_changes() {
        let mut wire = Vec::new();
        let fmt = json!({"rate": 24000, "channels": 1, "width": 2});
        send(&mut wire, "audio-start", fmt.clone(), &[]).unwrap();
        send(&mut wire, "audio-chunk", fmt, &[1, 2, 3, 4]).unwrap();
        let without_stop = wire.clone();
        send(&mut wire, "audio-stop", json!({}), &[]).unwrap();
        let wav = read_audio(&mut Cursor::new(wire)).unwrap();
        assert_eq!(&wav[..12], b"RIFF\x28\0\0\0WAVE");
        assert_eq!(&wav[24..28], &24000_u32.to_le_bytes());
        assert_eq!(&wav[36..], b"data\x04\0\0\0\x01\x02\x03\x04");

        let mut changed = without_stop;
        send(
            &mut changed,
            "audio-chunk",
            json!({"rate": 16000, "channels": 1, "width": 2}),
            &[5, 6],
        )
        .unwrap();
        assert!(read_audio(&mut Cursor::new(changed)).is_err());
    }

    #[test]
    fn sends_selected_model_language_and_pcm_to_a_wyoming_server() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let server = std::thread::spawn(move || {
            let (socket, _) = listener.accept().unwrap();
            socket.set_read_timeout(Some(CONNECT_TIMEOUT)).unwrap();
            let mut reader = BufReader::new(socket);
            let request = read_event(&mut reader).unwrap();
            assert_eq!(request.kind, "transcribe");
            assert_eq!(request.data["language"], "es");
            assert_eq!(request.data["name"], "small");
            assert_eq!(read_event(&mut reader).unwrap().kind, "audio-start");
            let audio = read_event(&mut reader).unwrap();
            assert_eq!(audio.kind, "audio-chunk");
            assert_eq!(audio.data["rate"], 16000);
            assert_eq!(audio.payload, [0, 0, 255, 127]);
            assert_eq!(read_event(&mut reader).unwrap().kind, "audio-stop");
            send(reader.get_mut(), "transcript", json!({"text": "hola"}), &[]).unwrap();
        });
        let mut reader = BufReader::new(Socket::connect(&address, CONNECT_TIMEOUT).unwrap());
        assert_eq!(
            transcribe(&mut reader, &[0, 0, 255, 127], "es-MX", Some("small")).unwrap(),
            "hola"
        );
        server.join().unwrap();
    }

    #[test]
    fn decodes_bounded_transcription_headers() {
        assert_eq!(
            decode_header("speech.local%3A10300", 320).as_deref(),
            Some("speech.local:10300")
        );
        assert_eq!(decode_header("es", 32).as_deref(), Some("es"));
        assert_eq!(
            decode_header("small%2Bplus", 256).as_deref(),
            Some("small+plus")
        );
        assert!(decode_header("%GG", 16).is_none());
        assert!(decode_header("abcd", 3).is_none());
        assert!(decode_header(&"x".repeat(13), 4).is_none());
    }

    #[test]
    fn accepts_only_complete_samples_within_sixty_seconds() {
        let limit = STT_RATE as usize * 60 * 2;
        assert!(valid_pcm_size(2));
        assert!(!valid_pcm_size(1));
        assert!(!valid_pcm_size(limit + 2));
    }
}
