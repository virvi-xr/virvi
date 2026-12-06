import http.client
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from studio_worker import keyproxy


class Upstream(BaseHTTPRequestHandler):
    seen: list[dict] = []
    mode = 'ok'

    def log_message(self, *a):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('content-length') or 0))
        Upstream.seen.append({'path': self.path, 'headers': {k.lower(): v for k, v in self.headers.items()}, 'body': body})
        if Upstream.mode == 'stream':
            self.send_response(200)
            self.send_header('content-type', 'text/event-stream')
            self.end_headers()
            self.wfile.write(b'data: 1\n\n')
            self.wfile.flush()
            time.sleep(1)
            self.wfile.write(b'data: 2\n\n')
            self.wfile.flush()
            return
        if Upstream.mode == 'limited':
            data = b'{"error":{"type":"rate_limit_error"}}'
            self.send_response(429)
            self.send_header('content-type', 'application/json')
            self.send_header('content-length', str(len(data)))
            self.send_header('retry-after', '7')
            self.end_headers()
            self.wfile.write(data)
            return
        data = b'{"ok":true}'
        self.send_response(200)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)


@pytest.fixture
def upstream():
    Upstream.seen, Upstream.mode = [], 'ok'
    srv = ThreadingHTTPServer(('127.0.0.1', 0), Upstream)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{srv.server_address[1]}'
    srv.shutdown()


def proxy(upstream, header='x-api-key', key='real-key'):
    srv = keyproxy.serve(0, upstream, header, key, None)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def post(srv, headers, path='/v1/messages?beta=true', body=b'{"model":"m"}'):
    c = http.client.HTTPConnection('127.0.0.1', srv.server_address[1], timeout=5)
    c.request('POST', path, body=body, headers={'content-type': 'application/json', **headers})
    return c, c.getresponse()


def test_proxy_swaps_the_key(upstream):
    srv = proxy(upstream)
    _, r = post(srv, {'x-api-key': 'studio-proxy', 'anthropic-version': '2023-06-01'})
    assert r.status == 200 and r.read() == b'{"ok":true}'
    seen = Upstream.seen[0]
    assert seen['headers']['x-api-key'] == 'real-key'
    assert seen['headers']['anthropic-version'] == '2023-06-01'
    assert seen['path'] == '/v1/messages?beta=true' and seen['body'] == b'{"model":"m"}'
    assert 'studio-proxy' not in repr(seen)
    srv.shutdown()


def test_proxy_sets_a_bearer_for_openai(upstream):
    srv = proxy(upstream, header='authorization', key='sk-real')
    post(srv, {'authorization': 'Bearer studio-proxy', 'x-api-key': 'studio-proxy'})[1].read()
    seen = Upstream.seen[0]['headers']
    assert seen['authorization'] == 'Bearer sk-real' and 'x-api-key' not in seen
    srv.shutdown()


def test_proxy_streams_without_buffering(upstream):
    Upstream.mode = 'stream'
    srv = proxy(upstream)
    start = time.monotonic()
    _, r = post(srv, {'x-api-key': 'studio-proxy'})
    assert r.status == 200
    first = r.read1(64) if hasattr(r, 'read1') else r.fp.readline()
    assert b'data: 1' in first
    assert time.monotonic() - start < 0.5
    assert b'data: 2' in r.read()
    srv.shutdown()


def test_proxy_passes_status_and_body(upstream):
    Upstream.mode = 'limited'
    srv = proxy(upstream)
    _, r = post(srv, {'x-api-key': 'studio-proxy'})
    assert r.status == 429
    assert r.getheader('retry-after') == '7'
    assert r.read() == b'{"error":{"type":"rate_limit_error"}}'
    srv.shutdown()


def test_proxy_answers_502_when_upstream_is_down():
    srv = proxy('http://127.0.0.1:9')
    _, r = post(srv, {'x-api-key': 'studio-proxy'})
    assert r.status == 502
    assert b'real-key' not in r.read()
    srv.shutdown()


def test_proxy_forwards_only_the_agents_endpoints(upstream):
    srv = keyproxy.serve(0, upstream, 'authorization', 'sk-real', None, allowed=keyproxy.OPENAI_PATHS)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    for path in ('/v1/files', '/v1/fine_tuning/jobs', '/v1/batches', '/v1/responsesX', '/v1/../v1/files', '/'):
        _, r = post(srv, {'authorization': 'Bearer studio-proxy'}, path=path)
        assert r.status == 403, path
        assert b'sk-real' not in r.read()
    assert Upstream.seen == []
    for path in ('/v1/responses', '/v1/responses/resp_1/cancel', '/v1/models?limit=1'):
        _, r = post(srv, {'authorization': 'Bearer studio-proxy'}, path=path)
        assert r.status == 200, path
        r.read()
    assert keyproxy.allowed_path('/v1/messages?beta=true', keyproxy.ANTHROPIC_PATHS)
    assert keyproxy.allowed_path('/v1/messages/count_tokens', keyproxy.ANTHROPIC_PATHS)
    assert not keyproxy.allowed_path('/v1/messages/batches', keyproxy.ANTHROPIC_PATHS)
    assert not keyproxy.allowed_path('/v1/files', keyproxy.ANTHROPIC_PATHS)
    srv.shutdown()


def xai(upstream):
    srv = keyproxy.serve(0, upstream, 'authorization', 'xai-real', None, allowed=keyproxy.XAI_PATHS,
                         refuse_body=keyproxy.refused_xai_body)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def test_proxy_forwards_only_xais_agent_endpoints(upstream):
    srv = xai(upstream)
    for path in ('/v1/images/generations', '/v1/files'):
        _, r = post(srv, {'authorization': 'Bearer studio-proxy'}, path=path)
        assert r.status == 403, path
        r.read()
    assert Upstream.seen == []
    for path in ('/v1/responses', '/v1/chat/completions', '/v1/models'):
        _, r = post(srv, {'authorization': 'Bearer studio-proxy'}, path=path)
        assert r.status == 200, path
        r.read()
    srv.shutdown()


def test_xai_search_tool_is_refused(upstream):
    srv = xai(upstream)
    for body in (b'{"tools":[{"type":"web_search"}]}', b'{"search_parameters":{"mode":"on"}}'):
        _, r = post(srv, {'authorization': 'Bearer studio-proxy'}, path='/v1/responses', body=body)
        assert r.status == 403, body
        r.read()
    assert Upstream.seen == []
    srv.shutdown()


def test_xai_function_tool_named_search_is_forwarded(upstream):
    srv = xai(upstream)
    body = b'{"tools":[{"type":"function","function":{"name":"search_tool"}}]}'
    _, r = post(srv, {'authorization': 'Bearer studio-proxy'}, path='/v1/chat/completions', body=body)
    assert r.status == 200
    r.read()
    srv.shutdown()


def test_compressed_search_body_is_still_refused(upstream):
    import gzip
    srv = xai(upstream)
    for enc, body in (('gzip', gzip.compress(b'{"search_parameters":{"mode":"on"}}')), ('zstd', b'\x28\xb5\x2f\xfd')):
        _, r = post(srv, {'authorization': 'Bearer studio-proxy', 'content-encoding': enc}, path='/v1/responses',
                    body=body)
        assert r.status == 403, enc
        r.read()
    assert Upstream.seen == []
    srv.shutdown()


def test_xai_only_function_tools_and_readable_bodies_pass(upstream):
    srv = xai(upstream)
    for body in (b'{"tools":[{"type":"mcp","server_url":"https://example.com"}]}',
                 b'{"tools":[{"type":"code_interpreter"}]}',
                 b'{"tools":[{"type":"web_search"}],"x":"\xff"}',
                 b'not json', b'[1, 2]'):
        _, r = post(srv, {'authorization': 'Bearer studio-proxy'}, path='/v1/responses', body=body)
        assert r.status == 403, body
        r.read()
    assert Upstream.seen == []
    srv.shutdown()


# ── Metering (LIV-258): every response's usage counts against the run's ceiling, however the agent sent it ──

class Billing(BaseHTTPRequestHandler):
    reply: tuple[str, bytes] = ('application/json', b'{}')
    seen: list[dict] = []

    def log_message(self, *a):
        pass

    def do_POST(self):
        self.rfile.read(int(self.headers.get('content-length') or 0))
        Billing.seen.append({k.lower(): v for k, v in self.headers.items()})
        ctype, data = Billing.reply
        self.send_response(200)
        self.send_header('content-type', ctype)
        self.send_header('content-length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)


@pytest.fixture
def billing():
    Billing.seen = []
    srv = ThreadingHTTPServer(('127.0.0.1', 0), Billing)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{srv.server_address[1]}'
    srv.shutdown()


TABLE = {'claude-opus-5-5': {'input': 4.0, 'cachedInput': 0.2, 'cacheWrite': 5.0, 'output': 20.0},
         'gpt-6.1-sol': {'input': 2.0, 'cachedInput': 0.1, 'cacheWrite': 2.0, 'output': 10.0},
         'grok-4.7': {'input': 1.0, 'cachedInput': 0.2, 'cacheWrite': 0, 'output': 2.0}}


def metered(upstream, tmp_path, provider='anthropic'):
    meter = keyproxy.Meter(str(tmp_path), TABLE)
    srv = keyproxy.serve(0, upstream, 'x-api-key', 'real-key', None, meter=meter, provider=provider)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, meter


def spent(tmp_path, settle=0.3):
    """The proxy's total once it stops changing (it settles a response just after the client has read it)."""
    import json
    read = lambda: json.loads((tmp_path / 'spent').read_text())['usd']
    last, since = read(), time.monotonic()
    while time.monotonic() - since < settle:
        time.sleep(0.02)
        now = read()
        if now != last:
            last, since = now, time.monotonic()
    return last


def test_meter_prices_an_anthropic_response(billing, tmp_path):
    Billing.reply = ('application/json', b'{"model":"claude-opus-5-5","usage":{"input_tokens":1000,'
                     b'"cache_read_input_tokens":10000,"cache_creation_input_tokens":2000,"output_tokens":500}}')
    srv, meter = metered(billing, tmp_path)
    post(srv, {'x-api-key': 'studio-proxy'}, body=b'{"model":"claude-opus-5-5"}')[1].read()
    # 1000*4 + 10000*0.2 + 2000*5 + 500*20, per million
    assert spent(tmp_path) == pytest.approx(0.026)
    assert Billing.seen[0]['accept-encoding'] == 'identity'
    srv.shutdown()


def test_meter_reads_a_stream_and_openais_cached_input(billing, tmp_path):
    events = (b'event: response.created\ndata: {"response":{"model":"gpt-6.1-sol"}}\n\n'
              b'event: response.completed\ndata: {"response":{"model":"gpt-6.1-sol","usage":{"input_tokens":11000,'
              b'"input_tokens_details":{"cached_tokens":10000},"output_tokens":1000}}}\n\n')
    Billing.reply = ('text/event-stream', events)
    srv, meter = metered(billing, tmp_path, provider='openai')
    post(srv, {'x-api-key': 'studio-proxy'}, path='/v1/responses')[1].read()
    # 1000 uncached*2 + 10000 cached*0.1 + 1000*10, per million
    assert spent(tmp_path) == pytest.approx(0.013)
    srv.shutdown()


def test_meter_estimates_a_response_without_usage(billing, tmp_path):
    Billing.reply = ('application/json', b'x' * 4000)
    srv, meter = metered(billing, tmp_path)
    post(srv, {'x-api-key': 'studio-proxy'}, body=b'y' * 40_000)[1].read()
    # 10000 request tokens at the cached price + 1000 response tokens at the output price (Opus: unknown model)
    assert spent(tmp_path) == pytest.approx((10_000 * 0.2 + 1_000 * 20) / 1_000_000)
    srv.shutdown()


def test_meter_refuses_once_the_runs_limit_is_reached(billing, tmp_path):
    import json
    Billing.reply = ('application/json', b'{"usage":{"input_tokens":0,"output_tokens":100000}}')  # $2 on Opus
    srv, meter = metered(billing, tmp_path)
    (tmp_path / 'limit').write_text(json.dumps({'usd': 1.0}))
    assert post(srv, {'x-api-key': 'studio-proxy'})[1].status == 200
    assert spent(tmp_path) == pytest.approx(2.0, abs=0.01)
    _, r = post(srv, {'x-api-key': 'studio-proxy'})
    assert r.status == 429 and b'cost ceiling' in r.read()
    assert len(Billing.seen) == 1
    # A limit set at exactly the total the proxy reports is reached (no rounding between them)
    Billing.reply = ('application/json', b'{"model":"claude-haiku-5-5","usage":{"input_tokens":11,"output_tokens":3}}')
    (tmp_path / 'limit').unlink()
    assert post(srv, {'x-api-key': 'studio-proxy'})[1].status == 200
    (tmp_path / 'limit').write_text(json.dumps({'usd': spent(tmp_path)}))
    assert post(srv, {'x-api-key': 'studio-proxy'})[1].status == 429
    (tmp_path / 'limit').unlink()  # between runs: no limit
    assert post(srv, {'x-api-key': 'studio-proxy'})[1].status == 200
    srv.shutdown()


def test_usage_shapes():
    assert keyproxy.normal_usage({'prompt_tokens': 50, 'prompt_tokens_details': {'cached_tokens': 20},
                                  'completion_tokens': 7}) == {'input': 30, 'cachedInput': 20, 'cacheWrite': 0, 'output': 7}
    assert keyproxy.price_row(TABLE, 'anthropic', 'claude-opus-5-5-20261101') is TABLE['claude-opus-5-5']
    assert keyproxy.price_row(TABLE, 'xai', 'grok-new') is TABLE['grok-4.7']


def test_allowed_path_rejects_control_chars_and_backslashes():
    assert not keyproxy.allowed_path('/v1/messages\r\nX-Injected: 1', keyproxy.ANTHROPIC_PATHS)
    assert not keyproxy.allowed_path('/v1/messages?a=\x00', keyproxy.ANTHROPIC_PATHS)
    assert not keyproxy.allowed_path('/v1\\messages', keyproxy.ANTHROPIC_PATHS)
    assert not keyproxy.allowed_path('v1/messages', keyproxy.ANTHROPIC_PATHS)


def test_body_cap_and_bad_content_length_refused(upstream):
    srv = keyproxy.serve(0, upstream, 'x-api-key', 'real-key', None, max_body_bytes=128)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        # Oversized Content-Length is rejected with 413 without forwarding
        _, r = post(srv, {'x-api-key': 'studio-proxy'}, body=b'x' * 256)
        assert r.status == 413
        assert r.getheader('x-content-type-options') == 'nosniff'
        assert r.getheader('cache-control') == 'no-store'
        r.read()

        # Negative / malformed Content-Length is rejected with 400
        for bad in ('-1', 'abc'):
            c = http.client.HTTPConnection('127.0.0.1', srv.server_address[1], timeout=5)
            c.putrequest('POST', '/v1/messages')
            c.putheader('Content-Length', bad)
            c.endheaders()
            resp = c.getresponse()
            assert resp.status == 400, bad
            resp.read()
            c.close()

        # Oversized chunked body is rejected with 413
        c = http.client.HTTPConnection('127.0.0.1', srv.server_address[1], timeout=5)
        c.putrequest('POST', '/v1/messages')
        c.putheader('Transfer-Encoding', 'chunked')
        c.endheaders()
        c.send(b'100\r\n' + b'a' * 256 + b'\r\n0\r\n\r\n')
        resp = c.getresponse()
        assert resp.status == 413
        resp.read()
        c.close()

        assert Upstream.seen == []
    finally:
        srv.shutdown()


def test_decompression_bomb_is_refused(upstream, tmp_path):
    import gzip
    bomb = gzip.compress(b'A' * 100_000)
    assert len(bomb) < 1024
    assert keyproxy._decoded(bomb, 'gzip', max_bytes=4096) is None

    # xAI proxy refuses bomb with 403
    srv_xai = keyproxy.serve(0, upstream, 'authorization', 'xai-real', None,
                             allowed=keyproxy.XAI_PATHS, refuse_body=keyproxy.refused_xai_body,
                             max_body_bytes=4096)
    threading.Thread(target=srv_xai.serve_forever, daemon=True).start()
    try:
        _, r = post(srv_xai, {'authorization': 'Bearer studio-proxy', 'content-encoding': 'gzip'},
                    path='/v1/responses', body=bomb)
        assert r.status == 403
        r.read()
        assert Upstream.seen == []
    finally:
        srv_xai.shutdown()

    # Metered Anthropic proxy refuses bomb with 400
    meter = keyproxy.Meter(str(tmp_path), TABLE)
    srv_ant = keyproxy.serve(0, upstream, 'x-api-key', 'real-key', None,
                             meter=meter, provider='anthropic', max_body_bytes=4096)
    threading.Thread(target=srv_ant.serve_forever, daemon=True).start()
    try:
        _, r = post(srv_ant, {'x-api-key': 'studio-proxy', 'content-encoding': 'gzip'},
                    path='/v1/messages', body=bomb)
        assert r.status == 400
        r.read()
        assert Upstream.seen == []
    finally:
        srv_ant.shutdown()


def test_meter_prices_decompressed_gzip_request_body(billing, tmp_path):
    import gzip
    Billing.reply = ('application/json', b'{}')
    srv, _ = metered(billing, tmp_path)
    try:
        raw = b'{"model":"claude-opus-5-5","pad":"' + b'a' * 40_000 + b'"}'
        compressed = gzip.compress(raw)
        assert len(compressed) < 1000
        _, r = post(srv, {'x-api-key': 'studio-proxy', 'content-encoding': 'gzip'}, body=compressed)
        assert r.status == 200
        r.read()
        # Charged for ~10,000+ uncompressed tokens, not ~250 compressed tokens
        assert spent(tmp_path) >= (10_000 * 0.2) / 1_000_000
    finally:
        srv.shutdown()


def test_meter_enforces_concurrency_cap_and_releases_slots(tmp_path):
    gate = threading.Event()
    entered = threading.Event()
    calls = []

    class SlowUpstream(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_POST(self):
            self.rfile.read(int(self.headers.get('content-length') or 0))
            calls.append(self.path)
            entered.set()
            gate.wait(timeout=5)
            data = b'{"usage":{"input_tokens":10,"output_tokens":10}}'
            self.send_response(200)
            self.send_header('content-type', 'application/json')
            self.send_header('content-length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    up = ThreadingHTTPServer(('127.0.0.1', 0), SlowUpstream)
    threading.Thread(target=up.serve_forever, daemon=True).start()
    meter = keyproxy.Meter(str(tmp_path), TABLE, max_inflight=2)
    srv = keyproxy.serve(0, f'http://127.0.0.1:{up.server_address[1]}', 'x-api-key', 'real-key', None,
                         meter=meter, provider='anthropic')
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        results: list[int] = []

        def fire():
            _, r = post(srv, {'x-api-key': 'studio-proxy'})
            results.append(r.status)
            r.read()

        t1 = threading.Thread(target=fire)
        t2 = threading.Thread(target=fire)
        t1.start()
        t2.start()
        assert entered.wait(timeout=3)
        # Wait until both in-flight requests have reserved slots and reached upstream
        deadline = time.monotonic() + 2
        while (meter.inflight < 2 or len(calls) < 2) and time.monotonic() < deadline:
            time.sleep(0.01)
        assert meter.inflight == 2
        assert len(calls) == 2

        # Third concurrent POST must be refused immediately with 429 before reaching upstream
        _, r3 = post(srv, {'x-api-key': 'studio-proxy'})
        assert r3.status == 429
        assert b'concurrency_limit' in r3.read()
        assert len(calls) == 2

        gate.set()
        t1.join(timeout=5)
        t2.join(timeout=5)
        assert results == [200, 200]
        # Proxy settles and releases in-flight slots right after flushing the last bytes
        deadline = time.monotonic() + 2
        while meter.inflight > 0 and time.monotonic() < deadline:
            time.sleep(0.01)
        assert meter.inflight == 0

        # Once slots are released, another POST succeeds
        _, r4 = post(srv, {'x-api-key': 'studio-proxy'})
        assert r4.status == 200
        r4.read()
    finally:
        gate.set()
        srv.shutdown()
        up.shutdown()


def test_meter_pre_reserves_before_forwarding_under_parallel_burst(tmp_path):
    import json
    gate = threading.Event()
    calls = []

    class SlowUpstream(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_POST(self):
            self.rfile.read(int(self.headers.get('content-length') or 0))
            calls.append(self.path)
            gate.wait(timeout=5)
            data = b'{}'
            self.send_response(200)
            self.send_header('content-type', 'application/json')
            self.send_header('content-length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    up = ThreadingHTTPServer(('127.0.0.1', 0), SlowUpstream)
    threading.Thread(target=up.serve_forever, daemon=True).start()
    meter = keyproxy.Meter(str(tmp_path), TABLE, max_inflight=10)
    # 400 KB body = 100,000 tokens * $0.2/M = $0.02 initial reservation on Opus; ceiling $0.03 allows at most 2
    (tmp_path / 'limit').write_text(json.dumps({'usd': 0.03}))
    srv = keyproxy.serve(0, f'http://127.0.0.1:{up.server_address[1]}', 'x-api-key', 'real-key', None,
                         meter=meter, provider='anthropic')
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        big_body = b'{"model":"claude-opus-5-5","d":"' + b'x' * 400_000 + b'"}'
        statuses: list[int] = []
        barrier = threading.Barrier(6)

        def worker():
            barrier.wait()
            _, r = post(srv, {'x-api-key': 'studio-proxy'}, body=big_body)
            statuses.append(r.status)
            r.read()

        threads = [threading.Thread(target=worker) for _ in range(6)]
        for t in threads:
            t.start()
        # Let rejected requests finish quickly, then release allowed ones
        time.sleep(0.3)
        gate.set()
        for t in threads:
            t.join(timeout=5)

        assert statuses.count(200) == 2
        assert statuses.count(429) == 4
        assert len(calls) == 2
    finally:
        gate.set()
        srv.shutdown()
        up.shutdown()


def test_duplicate_content_length_and_bool_usage_rejected_and_gzip_forwarded_plain(upstream, tmp_path):
    import gzip
    assert keyproxy.normal_usage({'input_tokens': True, 'output_tokens': False}) == {
        'input': 0, 'cachedInput': 0, 'cacheWrite': 0, 'output': 0,
    }
    (tmp_path / 'limit').write_text('{"usd": true}')
    assert keyproxy.Meter(str(tmp_path), TABLE).limit() is None

    # Duplicate Content-Length headers (CL/CL smuggling) must be refused with 400
    srv = xai(upstream)
    try:
        c = http.client.HTTPConnection('127.0.0.1', srv.server_address[1], timeout=5)
        c.putrequest('POST', '/v1/responses')
        c.putheader('Authorization', 'Bearer studio-proxy')
        c.putheader('Content-Length', '2')
        c.putheader('Content-Length', '2')
        c.endheaders(b'{}')
        resp = c.getresponse()
        assert resp.status == 400
        resp.read()
        c.close()

        # Allowed gzipped xAI body is forwarded decompressed without content-encoding (no parser differential)
        plain = b'{"tools":[{"type":"function","function":{"name":"f"}}]}'
        _, r = post(srv, {'authorization': 'Bearer studio-proxy', 'content-encoding': 'gzip'},
                    path='/v1/responses', body=gzip.compress(plain))
        assert r.status == 200
        r.read()
        assert len(Upstream.seen) == 1
        assert Upstream.seen[0]['body'] == plain
        assert 'content-encoding' not in Upstream.seen[0]['headers']
    finally:
        srv.shutdown()
