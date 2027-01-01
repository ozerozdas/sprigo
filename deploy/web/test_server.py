"""Request guard checks for the experimental web server."""
import json
import socket
import struct
import sys
import threading
import unittest
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.request import Request, urlopen

sys.modules.setdefault('faster_whisper', SimpleNamespace(WhisperModel=object))
import server as web_server  # noqa: E402
from server import App, LimitedServer, MAX_BODY  # noqa: E402
from wyoming_relay import configured_endpoint  # noqa: E402


def read_event(stream):
    header = json.loads(stream.readline())
    if header.get('data_length'):
        header['data'].update(json.loads(stream.read(header['data_length'])))
    payload = stream.read(header.get('payload_length', 0))
    return header['type'], header.get('data', {}), payload


def write_event(connection, kind, data=None, payload=b''):
    header = json.dumps({'type': kind, 'data': data or {}, 'payload_length': len(payload)}).encode() + b'\n'
    connection.sendall(header + payload)


def mock_wyoming(handler):
    listener = socket.socket()
    listener.bind(('127.0.0.1', 0))
    listener.listen()
    result = {}
    done = threading.Event()

    def serve():
        try:
            connection, _ = listener.accept()
            with connection, connection.makefile('rb') as stream:
                handler(connection, stream, result)
        except Exception as error:
            result['error'] = error
        finally:
            listener.close()
            done.set()

    threading.Thread(target=serve, daemon=True).start()
    return f'127.0.0.1:{listener.getsockname()[1]}', done, result


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.server = LimitedServer(('127.0.0.1', 0), App)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def call(self, path, data=None, headers=None):
        address = f'127.0.0.1:{self.server.server_port}'
        request = Request(f'http://{address}{path}', data=data, headers=headers or {})
        try:
            with urlopen(request, timeout=10) as response:
                return response.status, response.read()
        except HTTPError as error:
            try:
                return error.code, error.read()
            finally:
                error.close()

    def same_origin_headers(self, extra=None):
        address = f'127.0.0.1:{self.server.server_port}'
        return {'Origin': f'https://{address}', **(extra or {})}

    def test_origin_and_json_guards(self):
        address = f'127.0.0.1:{self.server.server_port}'
        self.assertEqual(self.call('/health')[0], 200)
        self.assertEqual(self.call('/ollama/api/chat', b'{}', {'Origin': 'https://evil.example', 'Content-Type': 'application/json'})[0], 403)
        self.assertEqual(self.call('/ollama/api/chat', b'{}', {'Origin': f'https://{address}', 'Content-Type': 'text/plain'})[0], 415)
        self.assertEqual(self.call('/ollama/api/chat', json.dumps({'model': 'wrong'}).encode(), {'Origin': f'https://{address}', 'Content-Type': 'application/json'})[0], 403)
        self.assertEqual(self.call('/transcribe?lang=fr', b'1234', {'Origin': f'https://{address}'})[0], 400)

    def test_wyoming_addresses_are_fixed_numeric_endpoints(self):
        self.assertEqual(configured_endpoint('192.0.2.10:10200')[1], 10200)
        self.assertEqual(configured_endpoint('[::1]:10200')[1], 10200)
        for invalid in ('wyoming.local:10200', '192.0.2.10', '192.0.2.10:0', '192.0.2.10:65536', 'tcp://192.0.2.10:10200'):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                configured_endpoint(invalid)

    def test_describe_relays_configured_service_and_web_config_flags(self):
        def serve(connection, stream, result):
            result['request'] = read_event(stream)
            data = json.dumps({'tts': [{'name': 'kokoro', 'voices': [{'name': 'af_heart'}]}]}).encode()
            header = json.dumps({'type': 'info', 'data_length': len(data)}, separators=(',', ':')).encode() + b'\n'
            connection.sendall(header + data)

        address, done, result = mock_wyoming(serve)
        old_tts = web_server.WYOMING_TTS
        old_stt = web_server.WYOMING_STT
        self.addCleanup(setattr, web_server, 'WYOMING_TTS', old_tts)
        self.addCleanup(setattr, web_server, 'WYOMING_STT', old_stt)
        web_server.WYOMING_TTS = configured_endpoint(address)
        web_server.WYOMING_STT = None
        status, config = self.call('/web-config')
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(config)['wyoming'], {'tts': True, 'stt': False})
        status, body = self.call('/wyoming/describe?kind=tts', b'{}', self.same_origin_headers({'X-Sprigo': '1', 'Content-Type': 'application/json'}))
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)['tts'][0]['voices'][0]['name'], 'af_heart')
        self.assertTrue(done.wait(1))
        self.assertEqual(result['request'][0], 'describe')

    def test_synthesis_relays_selection_and_returns_pcm_wav(self):
        def serve(connection, stream, result):
            result['events'] = [read_event(stream), read_event(stream)]
            fmt = {'rate': 24000, 'width': 2, 'channels': 1}
            write_event(connection, 'audio-start', fmt)
            write_event(connection, 'audio-chunk', fmt, b'\x01\x00\x02\x00')
            write_event(connection, 'audio-stop')

        address, done, result = mock_wyoming(serve)
        old_tts = web_server.WYOMING_TTS
        self.addCleanup(setattr, web_server, 'WYOMING_TTS', old_tts)
        web_server.WYOMING_TTS = configured_endpoint(address)
        request = {'text': 'Hola.\nBuenos dias.', 'language': 'es', 'voice': 'voice-a', 'program': 'kokoro', 'speaker': 'speaker-a'}
        status, body = self.call('/wyoming/synthesize', json.dumps(request).encode(), self.same_origin_headers({'X-Sprigo': '1', 'Content-Type': 'application/json'}))
        self.assertEqual(status, 200)
        self.assertEqual(body[:4], b'RIFF')
        self.assertEqual(body[8:12], b'WAVE')
        self.assertEqual(body[-4:], b'\x01\x00\x02\x00')
        self.assertTrue(done.wait(1))
        self.assertEqual([event[0] for event in result['events']], ['select-program', 'synthesize'])
        self.assertEqual(result['events'][1][1]['text'], request['text'])
        self.assertEqual(result['events'][1][1]['voice'], {'language': 'es', 'name': 'voice-a', 'speaker': 'speaker-a'})

    def test_transcription_relays_pcm16_audio_and_root_language(self):
        def serve(connection, stream, result):
            result['events'] = [read_event(stream) for _ in range(4)]
            write_event(connection, 'transcript', {'text': 'hola'})

        address, done, result = mock_wyoming(serve)
        old_stt = web_server.WYOMING_STT
        self.addCleanup(setattr, web_server, 'WYOMING_STT', old_stt)
        web_server.WYOMING_STT = configured_endpoint(address)
        audio = struct.pack('<hhh', 0, 16384, -16384)
        headers = self.same_origin_headers({'X-Sprigo': '1', 'Content-Type': 'application/octet-stream'})
        status, body = self.call('/wyoming/transcribe?lang=es_MX&model=small', audio, headers)
        self.assertEqual(status, 200)
        self.assertEqual(body, b'hola')
        self.assertTrue(done.wait(1))
        self.assertEqual([event[0] for event in result['events']], ['transcribe', 'audio-start', 'audio-chunk', 'audio-stop'])
        self.assertEqual(result['events'][0][1], {'language': 'es', 'name': 'small'})
        self.assertEqual(result['events'][2][2], b'\x00\x00\x00\x40\x00\xc0')
        self.assertEqual(self.call('/wyoming/transcribe?lang=es', b'', headers)[0], 400)
        self.assertEqual(self.call('/wyoming/transcribe?lang=es', b'\x00', headers)[0], 400)

    def test_wyoming_requires_sprigo_header_and_ignores_client_address(self):
        attempted = threading.Event()
        listener = socket.socket()
        listener.bind(('127.0.0.1', 0))
        listener.listen()
        listener.settimeout(0.6)
        endpoint = f'127.0.0.1:{listener.getsockname()[1]}'
        old_tts = web_server.WYOMING_TTS
        self.addCleanup(setattr, web_server, 'WYOMING_TTS', old_tts)
        web_server.WYOMING_TTS = configured_endpoint(endpoint)

        def watch():
            try:
                connection, _ = listener.accept()
                attempted.set()
                connection.close()
            except TimeoutError:
                pass
            finally:
                listener.close()

        threading.Thread(target=watch, daemon=True).start()
        data = json.dumps({'text': 'test', 'language': 'en', 'address': '127.0.0.1:9'}).encode()
        headers = self.same_origin_headers({'Content-Type': 'application/json'})
        self.assertEqual(self.call('/wyoming/synthesize', data, headers)[0], 403)
        self.assertFalse(attempted.wait(0.7))
        headers['X-Sprigo'] = '1'
        self.assertEqual(self.call('/wyoming/synthesize', data, headers)[0], 400)
        blank = json.dumps({'text': ' \t', 'language': 'en'}).encode()
        self.assertEqual(self.call('/wyoming/synthesize', blank, headers)[0], 400)
        self.assertFalse(attempted.is_set())

    def test_large_body_is_rejected_before_read(self):
        address = f'127.0.0.1:{self.server.server_port}'
        status, body = self.call('/transcribe', b'x', {'Origin': f'https://{address}', 'Content-Length': str(MAX_BODY + 1)})
        self.assertEqual(status, 400)
        self.assertIn(b'Request body too large', body)
        old_stt = web_server.WYOMING_STT
        self.addCleanup(setattr, web_server, 'WYOMING_STT', old_stt)
        web_server.WYOMING_STT = configured_endpoint('127.0.0.1:1')
        headers = self.same_origin_headers({'X-Sprigo': '1', 'Content-Type': 'application/octet-stream', 'Content-Length': str(MAX_BODY // 2 + 1)})
        self.assertEqual(self.call('/wyoming/transcribe?lang=es', b'x', headers)[0], 400)

    def test_slow_tls_handshake_does_not_block_accept_loop(self):
        started = threading.Event()
        release = threading.Event()

        class PausingTls:
            calls = 0
            lock = threading.Lock()

            def wrap_socket(self, connection, server_side):
                with self.lock:
                    self.calls += 1
                    first = self.calls == 1
                if first:
                    started.set()
                    release.wait(2)
                return connection

        server = LimitedServer(('127.0.0.1', 0), App, PausingTls())
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        slow = socket.create_connection(('127.0.0.1', server.server_port))
        try:
            self.assertTrue(started.wait(1))
            with urlopen(f'http://127.0.0.1:{server.server_port}/health', timeout=1) as response:
                self.assertEqual(response.status, 200)
        finally:
            release.set()
            slow.close()
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    unittest.main()
