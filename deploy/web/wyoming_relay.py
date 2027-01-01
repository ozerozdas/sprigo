"""Bounded Wyoming protocol client for configured server-side endpoints."""
from contextlib import contextmanager
import ipaddress
import json
import socket
import struct
import time

CONNECT_TIMEOUT = 3
REQUEST_TIMEOUT = 30
METADATA_LIMIT = 1024 * 1024
PAYLOAD_LIMIT = 1024 * 1024
AUDIO_LIMIT = 16 * 1024 * 1024
EVENT_LIMIT = 4096
TEXT_LIMIT = 32_000
FIELD_LIMIT = 256
LANGUAGE_LIMIT = 32
TRANSCRIPT_LIMIT = 64 * 1024
STT_AUDIO_LIMIT = 1024 * 1024
STT_RATE = 16_000


class WyomingError(RuntimeError):
    pass


class WyomingInputError(ValueError):
    pass


def configured_endpoint(value):
    """Parse a fixed numeric IP:port from trusted server configuration."""
    if not value:
        return None
    text = value.strip()
    if text.startswith('['):
        closing = text.find(']')
        if closing < 0 or text[closing + 1:closing + 2] != ':':
            raise ValueError('Wyoming address must be an IP literal and port')
        host, port_text = text[1:closing], text[closing + 2:]
    else:
        host, separator, port_text = text.rpartition(':')
        if not separator or ':' in host:
            raise ValueError('Use brackets around an IPv6 address')
    try:
        address = ipaddress.ip_address(host)
        port = int(port_text)
    except ValueError as error:
        raise ValueError('Wyoming address must be an IP literal and port') from error
    if not 1 <= port <= 65535:
        raise ValueError('Wyoming port is out of range')
    return address, port


def _remaining(deadline):
    seconds = deadline - time.monotonic()
    if seconds <= 0:
        raise TimeoutError('Wyoming request timed out')
    return seconds


class _Wire:
    def __init__(self, sock, deadline):
        self.sock = sock
        self.deadline = deadline
        self.buffer = bytearray()

    def send(self, kind, data=None, payload=b''):
        body = {'type': kind, 'data': data or {}, 'payload_length': len(payload)}
        header = json.dumps(body, ensure_ascii=False, separators=(',', ':')).encode('utf-8') + b'\n'
        if len(header) > METADATA_LIMIT:
            raise WyomingError('Wyoming request metadata is too large')
        self.sock.settimeout(_remaining(self.deadline))
        self.sock.sendall(header)
        if payload:
            self.sock.settimeout(_remaining(self.deadline))
            self.sock.sendall(payload)

    def _receive(self, size):
        self.sock.settimeout(_remaining(self.deadline))
        chunk = self.sock.recv(size)
        if not chunk:
            raise WyomingError('Wyoming server closed the connection')
        return chunk

    def readline(self, limit):
        while True:
            newline = self.buffer.find(b'\n')
            if newline >= 0:
                if newline + 1 > limit:
                    raise WyomingError('Invalid Wyoming event header')
                line = bytes(self.buffer[:newline + 1])
                del self.buffer[:newline + 1]
                return line
            if len(self.buffer) >= limit:
                raise WyomingError('Invalid Wyoming event header')
            self.buffer.extend(self._receive(min(65536, limit - len(self.buffer))))

    def read_exact(self, size):
        while len(self.buffer) < size:
            self.buffer.extend(self._receive(min(65536, size - len(self.buffer))))
        result = bytes(self.buffer[:size])
        del self.buffer[:size]
        return result


def _read_event(reader):
    line = reader.readline(METADATA_LIMIT + 1)
    if not line or len(line) > METADATA_LIMIT or not line.endswith(b'\n'):
        raise WyomingError('Invalid Wyoming event header')
    try:
        header = json.loads(line)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise WyomingError('Invalid Wyoming event header') from error
    if not isinstance(header, dict) or not isinstance(header.get('type'), str):
        raise WyomingError('Invalid Wyoming event header')
    data_length = header.get('data_length', 0)
    payload_length = header.get('payload_length', 0)
    if (not isinstance(data_length, int) or isinstance(data_length, bool) or data_length < 0 or data_length > METADATA_LIMIT
            or not isinstance(payload_length, int) or isinstance(payload_length, bool) or payload_length < 0 or payload_length > PAYLOAD_LIMIT):
        raise WyomingError('Wyoming event is too large')
    data = header.get('data', {})
    if not isinstance(data, dict):
        raise WyomingError('Invalid Wyoming event data')
    if data_length:
        try:
            extra = json.loads(reader.read_exact(data_length))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise WyomingError('Invalid Wyoming event data') from error
        if not isinstance(extra, dict):
            raise WyomingError('Invalid Wyoming event data')
        data = {**data, **extra}
    payload = reader.read_exact(payload_length)
    if header['type'] == 'error':
        raise WyomingError('Wyoming server returned an error')
    return header['type'], data, payload


@contextmanager
def _session(endpoint):
    if endpoint is None:
        raise WyomingError('Wyoming service is not configured')
    address, port = endpoint
    deadline = time.monotonic() + REQUEST_TIMEOUT
    with socket.create_connection((str(address), port), CONNECT_TIMEOUT) as sock:
        yield _Wire(sock, deadline)


def _events(wire):
    for _ in range(EVENT_LIMIT):
        yield _read_event(wire)
    raise WyomingError('Too many Wyoming events')


def _bounded_string(value, limit, allowed_whitespace=''):
    if not isinstance(value, str) or len(value) > limit or any(ord(char) < 32 and char not in allowed_whitespace for char in value):
        raise WyomingInputError('Invalid Wyoming request')
    return value


def describe(endpoint):
    with _session(endpoint) as wire:
        wire.send('describe')
        kind, data, _ = _read_event(wire)
        if kind != 'info':
            raise WyomingError('Expected Wyoming server information')
        if len(json.dumps(data, separators=(',', ':')).encode('utf-8')) > METADATA_LIMIT:
            raise WyomingError('Wyoming server information is too large')
        return data


def _pcm_format(data):
    rate, width, channels = data.get('rate'), data.get('width'), data.get('channels')
    if (not isinstance(rate, int) or isinstance(rate, bool) or not 8000 <= rate <= 96000
            or not isinstance(width, int) or isinstance(width, bool) or not 1 <= width <= 4
            or not isinstance(channels, int) or isinstance(channels, bool) or not 1 <= channels <= 2):
        raise WyomingError('Unsupported Wyoming audio format')
    return rate, width, channels


def _wav(pcm, rate, width, channels):
    block = width * channels
    if not pcm or len(pcm) % block:
        raise WyomingError('Wyoming audio is incomplete')
    padding = len(pcm) % 2
    return (b'RIFF' + struct.pack('<I', 36 + len(pcm) + padding) + b'WAVEfmt ' + struct.pack('<IHHIIHH', 16, 1, channels, rate, rate * block, block, width * 8)
            + b'data' + struct.pack('<I', len(pcm)) + pcm + (b'\0' if padding else b''))


def synthesize(endpoint, text, language=None, voice=None, program=None, speaker=None):
    text = _bounded_string(text, TEXT_LIMIT, '\t\r\n')
    language = _bounded_string(language, LANGUAGE_LIMIT)
    if not text.strip() or not language:
        raise WyomingInputError('Invalid Wyoming request')
    voice = _bounded_string(voice, FIELD_LIMIT) if voice is not None else None
    program = _bounded_string(program, FIELD_LIMIT) if program is not None else None
    speaker = _bounded_string(speaker, FIELD_LIMIT) if speaker is not None else None
    with _session(endpoint) as wire:
        if program:
            wire.send('select-program', {'name': program})
        selection = {'language': language}
        if voice:
            selection['name'] = voice
        if speaker:
            selection['speaker'] = speaker
        wire.send('synthesize', {'text': text, 'voice': selection})
        audio_format = None
        pcm = bytearray()
        for kind, data, payload in _events(wire):
            if kind in ('audio-start', 'audio-chunk'):
                current = _pcm_format(data)
                if audio_format is not None and current != audio_format:
                    raise WyomingError('Wyoming changed the audio format')
                audio_format = current
                if kind == 'audio-chunk':
                    if len(pcm) + len(payload) > AUDIO_LIMIT:
                        raise WyomingError('Wyoming audio is too large')
                    pcm.extend(payload)
            elif kind == 'audio-stop':
                if audio_format is None:
                    raise WyomingError('Wyoming returned no audio')
                return _wav(pcm, *audio_format)


def transcribe(endpoint, pcm, language, model=None):
    if not pcm or len(pcm) % 2 or len(pcm) > STT_AUDIO_LIMIT:
        raise WyomingInputError('Invalid Wyoming audio')
    language = _bounded_string(language, LANGUAGE_LIMIT)
    model = _bounded_string(model, FIELD_LIMIT) if model is not None else None
    with _session(endpoint) as wire:
        request = {'language': language.split('-', 1)[0].split('_', 1)[0]}
        if model:
            request['name'] = model
        wire.send('transcribe', request)
        audio_format = {'rate': STT_RATE, 'width': 2, 'channels': 1}
        wire.send('audio-start', audio_format)
        chunk_size = 4096  # 2048 PCM16 samples
        for offset in range(0, len(pcm), chunk_size):
            wire.send('audio-chunk', audio_format, pcm[offset:offset + chunk_size])
        wire.send('audio-stop')
        for kind, data, _ in _events(wire):
            if kind == 'transcript':
                text = data.get('text')
                if not isinstance(text, str) or len(text) > TRANSCRIPT_LIMIT:
                    raise WyomingError('Wyoming transcript is invalid')
                return text
