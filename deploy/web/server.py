"""Standalone HTTPS host for Sprigo's browser UI, local Ollama, and local Whisper."""
from array import array
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
import io
import json
import os
import ssl
import sys
import time
import threading
import tempfile
import wave
from faster_whisper import WhisperModel
from wyoming_relay import (
    STT_AUDIO_LIMIT as WYOMING_AUDIO_LIMIT,
    WyomingError,
    configured_endpoint,
    describe as describe_wyoming,
    synthesize as synthesize_wyoming,
    transcribe as transcribe_wyoming,
)

DIST = Path('/app/dist')
CERTS = Path('/app/certs')
OLLAMA = os.environ.get('OLLAMA_URL', 'http://host.docker.internal:11434').rstrip('/')
WHISPER_DIR = '/app/models'
_WHISPER = None
_WHISPER_LOCK = threading.Lock()
MODEL = os.environ.get('MODEL_NAME', 'qwen3.5:4b')
MAX_BODY = 2 * 1024 * 1024
MAX_WYOMING_JSON = 64 * 1024
ALLOWED = {'/api/generate', '/api/chat', '/v1/chat/completions'}


def configured_wyoming(name):
    try:
        return configured_endpoint(os.environ.get(name, ''))
    except ValueError:
        print(f'{name} must be a numeric IP address and port; Wyoming disabled', file=sys.stderr)
        return None


WYOMING_TTS = configured_wyoming('WYOMING_TTS_ADDRESS')
WYOMING_STT = configured_wyoming('WYOMING_STT_ADDRESS')


def wav_from_float32(body):
    if len(body) % 4:
        raise ValueError('Invalid float32 audio')
    values = array('f')
    values.frombytes(body)
    pcm = array('h', (int(max(-1, min(1, x)) * 32767) for x in values))
    out = io.BytesIO()
    with wave.open(out, 'wb') as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(16000)
        file.writeframes(pcm.tobytes())
    return out.getvalue()


def transcribe_english(wav):
    global _WHISPER
    with _WHISPER_LOCK:
        if _WHISPER is None:
            _WHISPER = WhisperModel('base.en', device='cpu', compute_type='int8',
                                    cpu_threads=4, num_workers=1, download_root=WHISPER_DIR)
        with tempfile.NamedTemporaryFile(suffix='.wav') as file:
            file.write(wav)
            file.flush()
            segments, _ = _WHISPER.transcribe(file.name, language='en', beam_size=1)
            return ' '.join(part.text.strip() for part in segments).strip()


class App(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIST), **kwargs)

    def setup(self):
        super().setup()
        self.connection.settimeout(15)

    def end_headers(self):
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        super().end_headers()

    def reply(self, status, data, content_type='text/plain; charset=utf-8', headers=None):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(data)

    def read_body(self, limit=MAX_BODY, allow_empty=False):
        try:
            size = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            raise ValueError('Missing content length')
        if size < 0 or (size == 0 and not allow_empty) or size > limit:
            raise ValueError('Request body too large or empty')
        chunks = []
        deadline = time.monotonic() + 15
        while size:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError('Request body timed out')
            self.connection.settimeout(min(remaining, 5))
            chunk = self.rfile.read1(min(size, 65536))
            if not chunk:
                raise ValueError('Incomplete request body')
            chunks.append(chunk)
            size -= len(chunk)
        return b''.join(chunks)

    def wyoming_post(self, path):
        if self.headers.get('X-Sprigo') != '1':
            return self.reply(403, b'Wyoming relay header required')
        query = urlsplit(self.path).query
        if len(query) > 512:
            return self.reply(400, b'Invalid Wyoming request')
        params = parse_qs(query, keep_blank_values=True)
        content_type = self.headers.get('Content-Type', '').split(';', 1)[0].strip().lower()
        if path == '/wyoming/describe':
            kinds = params.get('kind', [])
            if len(params) != 1 or len(kinds) != 1 or kinds[0] not in ('tts', 'stt'):
                return self.reply(400, b'Invalid Wyoming request')
            endpoint = WYOMING_TTS if kinds[0] == 'tts' else WYOMING_STT
        elif path == '/wyoming/synthesize':
            if params:
                return self.reply(400, b'Invalid Wyoming request')
            endpoint = WYOMING_TTS
        elif path == '/wyoming/transcribe':
            if set(params) - {'lang', 'model'} or len(params.get('lang', [])) != 1 or len(params.get('model', [])) > 1:
                return self.reply(400, b'Invalid Wyoming request')
            endpoint = WYOMING_STT
        else:
            return self.reply(404, b'Not found')
        if endpoint is None:
            return self.reply(503, b'Wyoming service is not configured')
        try:
            if path == '/wyoming/transcribe':
                if content_type != 'application/octet-stream':
                    return self.reply(415, b'Audio required')
                language = params['lang'][0]
                model = params.get('model', [None])[0]
                if not language or len(language) > 32 or (model is not None and len(model) > 256):
                    return self.reply(400, b'Invalid Wyoming request')
                body = self.read_body(WYOMING_AUDIO_LIMIT)
                text = transcribe_wyoming(endpoint, body, language, model)
                return self.reply(200, text.encode('utf-8'), 'text/plain; charset=utf-8')
            if content_type != 'application/json':
                return self.reply(415, b'JSON required')
            request = json.loads(self.read_body(MAX_WYOMING_JSON))
            if path == '/wyoming/describe':
                if request != {}:
                    return self.reply(400, b'Invalid Wyoming request')
                data = describe_wyoming(endpoint)
                return self.reply(200, json.dumps(data, separators=(',', ':')).encode('utf-8'), 'application/json')
            if not isinstance(request, dict) or set(request) - {'text', 'language', 'voice', 'program', 'speaker'} or 'text' not in request:
                return self.reply(400, b'Invalid Wyoming request')
            return self.reply(200, synthesize_wyoming(endpoint, **request), 'audio/wav')
        except (WyomingError, OSError):
            return self.reply(502, b'Wyoming service request failed')
        except ValueError as exc:
            return self.reply(400, str(exc).encode('utf-8'))

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == '/health':
            return self.reply(200, b'{"ok":true}', 'application/json')
        if path == '/web-config':
            return self.reply(200, json.dumps({'model': MODEL, 'wyoming': {'tts': WYOMING_TTS is not None, 'stt': WYOMING_STT is not None}}).encode(), 'application/json')
        if path == '/ollama/api/tags':
            return self.reply(200, json.dumps({'models': [{'name': MODEL, 'model': MODEL}]}).encode(), 'application/json')
        if path == '/ollama/v1/models':
            return self.reply(200, json.dumps({'object': 'list', 'data': [{'id': MODEL, 'object': 'model'}]}).encode(), 'application/json')
        if path.startswith('/ollama/'):
            return self.reply(404, b'Not found')
        if path == '/ca.crt':
            return self.reply(200, (CERTS/'ca.crt').read_bytes(), 'application/x-x509-ca-cert')
        if not (DIST/path.lstrip('/')).is_file():
            self.path = '/index.html'
        return super().do_GET()

    def do_POST(self):
        path = urlsplit(self.path).path
        try:
            if self.headers.get('Origin') != f"https://{self.headers.get('Host')}":
                return self.reply(403, b'Origin rejected')
            if path.startswith('/ollama/') and self.headers.get('Content-Type', '').split(';', 1)[0].strip().lower() != 'application/json':
                return self.reply(415, b'JSON required')
            if path.startswith('/wyoming/'):
                return self.wyoming_post(path)
            body = self.read_body()
            if path == '/transcribe':
                language = parse_qs(urlsplit(self.path).query).get('lang', ['en'])[0][:2]
                if language != 'en':
                    return self.reply(400, b'English transcription only')
                text = transcribe_english(wav_from_float32(body))
                return self.reply(200, text.encode('utf-8'))
            if path.startswith('/ollama/') and path[len('/ollama'):] in ALLOWED:
                data = json.loads(body)
                if data.get('model') != MODEL:
                    return self.reply(403, b'Model not available')
                req = Request(OLLAMA + path[len('/ollama'):], data=body,
                              headers={'Content-Type': 'application/json'}, method='POST')
                with urlopen(req, timeout=180) as response:
                    self.send_response(response.status)
                    self.send_header('Content-Type', response.headers.get('Content-Type', 'application/json'))
                    self.send_header('Cache-Control', 'no-store')
                    self.send_header('Connection', 'close')
                    self.end_headers()
                    self.close_connection = True
                    while chunk := response.read(8192):
                        self.wfile.write(chunk)
                        self.wfile.flush()
                return
            return self.reply(404, b'Not found')
        except (ValueError, json.JSONDecodeError) as exc:
            return self.reply(400, str(exc).encode())
        except HTTPError as exc:
            return self.reply(exc.code, exc.read()[:1000])
        except TimeoutError as exc:
            return self.reply(408, str(exc).encode())
        except URLError as exc:
            return self.reply(502, str(exc).encode())
        except Exception as exc:
            self.log_error('transcription failed: %s', exc)
            return self.reply(500, b'Transcription failed')


class LimitedServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, handler, tls=None):
        self.tls = tls
        self.slots = threading.BoundedSemaphore(8)
        super().__init__(address, handler)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            if not self.tls:
                try:
                    request.sendall(b'HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
                except OSError:
                    pass
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            if self.tls:
                try:
                    request.settimeout(3)
                    request = self.tls.wrap_socket(request, server_side=True)
                except OSError:
                    self.shutdown_request(request)
                    return
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


class CertOnly(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != '/ca.crt':
            self.send_error(404)
            return
        data = (CERTS/'ca.crt').read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', 'application/x-x509-ca-cert')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == '__main__':
    cert_server = LimitedServer(('0.0.0.0', 1432), CertOnly)
    threading.Thread(target=cert_server.serve_forever, daemon=True).start()
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(str(CERTS/'server.crt'), str(CERTS/'server.key'))
    server = LimitedServer(('0.0.0.0', 1431), App, context)
    server.serve_forever()
