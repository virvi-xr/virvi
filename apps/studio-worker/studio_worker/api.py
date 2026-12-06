"""The worker's client for Virvi's API (CONTRACT.md). Standard library only.

Calls are retried 3 times on 5xx and connection errors; posting a job's result is retried until it succeeds or
RESULT_RETRY_SEC pass, because a lost result leaves the design waiting. Errors never carry the token."""
import json
import time
import urllib.error
import urllib.request
from urllib.parse import quote, urlsplit

RETRIES = 3
RESULT_RETRY_SEC = 600
TIMEOUT_SEC = 60
CHUNK_BYTES = 65536
MAX_JSON_BYTES = 4 * 1024 * 1024
MAX_BINARY_BYTES = 512 * 1024 * 1024


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Never follow 3xx redirects when carrying the worker Bearer token."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirectHandler)


def _safe_rel_path(path: str) -> str:
    """Validates a relative multi-segment path for `/files/<path>` or `/inputs/<path>` and quotes each segment."""
    if not path or path.startswith('/') or '\\' in path or any(ord(c) < 0x20 or ord(c) == 0x7f for c in path):
        raise ValueError(f'unsafe relative API path: {path!r}')
    parts = path.split('/')
    if any(p in ('', '.', '..') for p in parts):
        raise ValueError(f'unsafe relative API path: {path!r}')
    return '/'.join(quote(p, safe='') for p in parts)


def _read_bounded(resp, max_bytes: int, method: str, path: str) -> bytes:
    raw_len = resp.headers.get('Content-Length') if resp.headers else None
    if raw_len is not None:
        try:
            if int(raw_len.strip()) > max_bytes:
                raise ApiError(method, path, None, f'response exceeds {max_bytes} bytes')
        except ValueError:
            pass
    out = bytearray()
    while True:
        chunk = resp.read(min(CHUNK_BYTES, max_bytes - len(out) + 1))
        if not chunk:
            return bytes(out)
        out += chunk
        if len(out) > max_bytes:
            raise ApiError(method, path, None, f'response exceeds {max_bytes} bytes')


class ApiError(Exception):
    def __init__(self, method: str, path: str, status: int | None, reason: str):
        super().__init__(f'{method} {path}: {status or reason}')
        self.status = status


class Api:
    def __init__(self, base_url: str, token: str, design_id: str, backoff: float = 2.0,
                 max_binary_bytes: int = MAX_BINARY_BYTES, max_json_bytes: int = MAX_JSON_BYTES):
        if not isinstance(base_url, str) or any(ord(c) < 0x20 or ord(c) == 0x7f for c in base_url):
            raise ValueError('base_url must be an http or https URL')
        parsed = urlsplit(base_url)
        if parsed.scheme not in ('http', 'https') or not parsed.netloc or parsed.username or parsed.password:
            raise ValueError('base_url must be an http or https URL without embedded credentials')
        if not isinstance(token, str) or any(ord(c) < 0x20 or ord(c) == 0x7f for c in token):
            raise ValueError('token must not contain control characters')
        self.base = base_url.rstrip('/') + '/api/studio/worker'
        self._token = token
        self.design = design_id
        self.backoff = backoff
        self.max_binary_bytes = max_binary_bytes
        self.max_json_bytes = max_json_bytes

    def __repr__(self):  # never the token
        return f'Api({self.base!r}, design={self.design!r})'

    def get_workspace(self) -> bytes | None:
        status, body = self._call('GET', f'/designs/{quote(self.design, safe="")}/workspace', ok_missing=True,
                                  max_bytes=self.max_binary_bytes)
        return None if status == 404 else body

    def put_workspace(self, data: bytes) -> None:
        self._call('PUT', f'/designs/{quote(self.design, safe="")}/workspace', data, 'application/gzip')

    def next_job(self) -> dict | None:
        status, body = self._call('GET', f'/designs/{quote(self.design, safe="")}/jobs/next')
        return json.loads(body) if status == 200 and body else None

    def event(self, job_id: str, event: dict) -> None:
        self._call('POST', f'/jobs/{quote(job_id, safe="")}/events', json.dumps(event).encode(), 'application/json')

    def put_file(self, job_id: str, path: str, data: bytes, content_type: str) -> None:
        self._call('PUT', f'/jobs/{quote(job_id, safe="")}/files/{_safe_rel_path(path)}', data, content_type)

    def get_input(self, job_id: str, path: str) -> bytes:
        """One of a finalize job's input files: the paid revision's own bytes."""
        return self._call('GET', f'/jobs/{quote(job_id, safe="")}/inputs/{_safe_rel_path(path)}',
                          max_bytes=self.max_binary_bytes)[1]

    def post_result(self, job_id: str, result: dict) -> None:
        deadline = time.monotonic() + RESULT_RETRY_SEC
        while True:
            try:
                self._call('POST', f'/jobs/{quote(job_id, safe="")}/result', json.dumps(result).encode(),
                           'application/json')
                return
            except ApiError as e:
                if e.status and e.status < 500 or time.monotonic() > deadline:
                    raise
                time.sleep(max(self.backoff, 0.01))

    def _call(self, method: str, path: str, data: bytes | None = None, content_type: str | None = None,
              ok_missing: bool = False, max_bytes: int | None = None) -> tuple[int, bytes]:
        cap = self.max_json_bytes if max_bytes is None else max_bytes
        headers = {'Authorization': f'Bearer {self._token}'}
        if content_type:
            headers['Content-Type'] = content_type
        for attempt in range(RETRIES):
            req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
            try:
                with _OPENER.open(req, timeout=TIMEOUT_SEC) as resp:
                    return resp.status, _read_bounded(resp, cap, method, path)
            except urllib.error.HTTPError as e:
                if e.code == 404 and ok_missing:
                    return 404, b''
                error = ApiError(method, path, e.code, e.reason)
                if e.code < 500:
                    raise error from None
            except ApiError:
                raise
            except (urllib.error.URLError, OSError) as e:
                error = ApiError(method, path, None, str(getattr(e, 'reason', e)))
            if attempt < RETRIES - 1:
                time.sleep(self.backoff * (attempt + 1))
        raise error
