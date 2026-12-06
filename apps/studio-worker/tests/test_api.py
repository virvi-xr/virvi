import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from studio_worker.api import Api, ApiError, _safe_rel_path


class StubServer(BaseHTTPRequestHandler):
    seen: list[dict] = []
    mode = 'ok'

    def log_message(self, *a):
        pass

    def _record(self):
        StubServer.seen.append({
            'method': self.command,
            'path': self.path,
            'auth': self.headers.get('Authorization'),
        })

    def do_GET(self):
        self._record()
        if StubServer.mode == 'redirect':
            self.send_response(302)
            self.send_header('Location', '/redirected')
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        if StubServer.mode == 'big_header':
            body = b'x' * 1024
            self.send_response(200)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if StubServer.mode == 'big_stream':
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'y' * 1024)
            return
        data = b'{"jobId":"j1"}'
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_PUT(self):
        self._record()
        n = int(self.headers.get('Content-Length') or 0)
        self.rfile.read(n)
        self.send_response(204)
        self.send_header('Content-Length', '0')
        self.end_headers()


@pytest.fixture
def server():
    StubServer.seen, StubServer.mode = [], 'ok'
    srv = ThreadingHTTPServer(('127.0.0.1', 0), StubServer)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{srv.server_address[1]}'
    srv.shutdown()


def test_api_rejects_non_http_base_url():
    for bad in ('file:///etc/passwd', 'ftp://example.com', 'javascript:alert(1)', '/relative', '',
                'https://user:pass@example.com', 'https://example.com\r\n'):
        with pytest.raises(ValueError):
            Api(bad, 'tok', 'd1')
    with pytest.raises(ValueError):
        Api('https://example.com', 'tok\r\nX-Inject: 1', 'd1')


def test_api_never_follows_redirects(server):
    StubServer.mode = 'redirect'
    api = Api(server, 'secret-worker-token', 'd1', backoff=0.01)
    with pytest.raises(ApiError) as exc:
        api.next_job()
    assert exc.value.status == 302
    assert 'secret-worker-token' not in str(exc.value)
    assert len(StubServer.seen) == 1
    assert StubServer.seen[0]['path'] == '/api/studio/worker/designs/d1/jobs/next'


def test_api_enforces_response_size_cap_for_header_and_stream(server):
    api = Api(server, 'tok', 'd1', backoff=0.01, max_json_bytes=128, max_binary_bytes=128)
    for mode in ('big_header', 'big_stream'):
        StubServer.mode = mode
        with pytest.raises(ApiError, match='exceeds 128 bytes'):
            api.get_workspace()


def test_api_encodes_slashes_in_ids_and_blocks_unsafe_rel_paths(server):
    api = Api(server, 'tok', '../other', backoff=0.01)
    api.put_workspace(b'gz')
    assert StubServer.seen[0]['path'] == '/api/studio/worker/designs/..%2Fother/workspace'

    api2 = Api(server, 'tok', 'd1', backoff=0.01)
    api2.put_file('j1/../../admin', 'renders/front.png', b'png', 'image/png')
    assert StubServer.seen[1]['path'] == '/api/studio/worker/jobs/j1%2F..%2F..%2Fadmin/files/renders/front.png'

    for bad in ('', '/abs', '../escape', 'a/../b', 'a\\b', 'a\nb', 'a\x00b', 'a//b', '.'):
        with pytest.raises(ValueError):
            _safe_rel_path(bad)
