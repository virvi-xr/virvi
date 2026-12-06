"""A loopback proxy that adds the real API key, so the agents never hold one.

Runs as its own `keyproxy` user (the agent can't read its environment) on 127.0.0.1: Anthropic on 8890, OpenAI on
8891, xAI on 8892. Each request is forwarded unchanged to the provider through the allowlisting proxy, with the client's key
headers replaced by the real one, and the response is streamed back as it arrives (server-sent events included).
Only the endpoints the agents use are forwarded; a refused one logs its method and path, nothing else. An xAI request
must be a JSON object whose tools are all the agent's own `function` tools: a tool xAI runs on its side (a search, a
remote MCP server, code) could leave the studio where the allowlist can't see it.

It also prices what passes through it (Meter): every response's token usage, or an estimate for one that ends without
any, goes into a running total in $KEYPROXY_STATE_DIR/spent. The worker sets a limit for each agent run in
$KEYPROXY_STATE_DIR/limit and stops the run past its ceiling; once the total reaches the limit, requests are refused.
So an agent that calls the proxy directly, outside its CLI's own reporting, still spends against its job's ceiling.
The directory belongs to the keyproxy user (the agent can't read or write it); root writes the limit.
"""
import http.client
import json
import math
import os
import sys
import threading
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ANTHROPIC_PORT, OPENAI_PORT, XAI_PORT = 8890, 8891, 8892
# The endpoints the agents use, and no others (no files, batches or fine-tunes on Virvi's keys): exact paths and prefixes
ANTHROPIC_PATHS = ({'/v1/messages', '/v1/messages/count_tokens', '/v1/models'}, ('/v1/models/',))
OPENAI_PATHS = ({'/v1/responses', '/v1/models'}, ('/v1/responses/', '/v1/models/'))
# Grok Build's: never /v1/images/generations, which only its (turned off) image tools use
XAI_PATHS = ({'/', '/v1/chat/completions', '/v1/responses', '/v1/models', '/v1/api-key'}, ('/v1/models/',))
UPSTREAM_TIMEOUT_SEC = 900  # between reads; an agent's stream can sit quiet while the model thinks
CHUNK = 65536
# Hop-by-hop headers, and the ones this proxy sets itself
DROP = {'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer',
        'transfer-encoding', 'upgrade', 'host', 'content-length', 'x-api-key', 'authorization'}
# Asked of the provider uncompressed, so the meter can read the usage in each response
REQUEST_DROP = DROP | {'accept-encoding'}
PRICES = Path(__file__).parent / 'prices.json'
# The price row for a model the table doesn't list: each provider's dearest agent model
FALLBACK_ROW = {'anthropic': 'claude-opus-5-5', 'openai': 'gpt-6.1-sol', 'xai': 'grok-4.7'}
# A response's text kept to look for usage in (a non-streamed one); past this it is estimated
BODY_KEEP = 4 * 1024 * 1024
# Hard cap on any request body (raw or decompressed) so an agent cannot OOM the proxy with a huge body or zip bomb
MAX_REQUEST_BODY = 64 * 1024 * 1024
# Hard cap on concurrent metered upstream requests so a parallel burst cannot multiply a run's cost ceiling
MAX_INFLIGHT_POSTS = 8
BYTES_PER_TOKEN = 4


class BodyTooLarge(Exception):
    """Raised when an incoming request body exceeds MAX_REQUEST_BODY."""


class BadRequest(Exception):
    """Raised when an incoming request has malformed Content-Length or chunked framing."""


def normal_usage(u: dict) -> dict[str, int]:
    """Anthropic's, OpenAI's and xAI's usage shapes as input (uncached), cached input, cache writes and output."""
    def n(v) -> int:
        return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else 0
    details = u.get('input_tokens_details') or u.get('prompt_tokens_details') or {}
    cached = n(u.get('cache_read_input_tokens')) or n(details.get('cached_tokens') if isinstance(details, dict) else 0)
    written = n(u.get('cache_creation_input_tokens'))
    total_in = n(u.get('input_tokens')) or n(u.get('prompt_tokens'))
    # Anthropic counts cached input apart from input_tokens; OpenAI and xAI include it
    uncached = total_in if 'cache_read_input_tokens' in u else max(0, total_in - cached)
    return {'input': uncached, 'cachedInput': cached, 'cacheWrite': written,
            'output': n(u.get('output_tokens')) or n(u.get('completion_tokens'))}


def usage_in(obj) -> tuple[dict | None, str | None]:
    """The usage and model in one response body or stream event (top level, or under message or response)."""
    if not isinstance(obj, dict):
        return None, None
    for holder in (obj, obj.get('message'), obj.get('response')):
        if isinstance(holder, dict) and isinstance(holder.get('usage'), dict):
            model = holder.get('model') or obj.get('model')
            return normal_usage(holder['usage']), model if isinstance(model, str) else None
    model = obj.get('model')
    return None, model if isinstance(model, str) else None


def price_row(table: dict, provider: str, model: str | None) -> dict:
    """The model's row (exactly, or the longest listed name it starts with), else the provider's fallback."""
    if model:
        if model in table:
            return table[model]
        starts = [k for k in table if model.startswith(k)]
        if starts:
            return table[max(starts, key=len)]
    return table[FALLBACK_ROW[provider]]


def usd(row: dict, usage: dict) -> float:
    return sum(usage[k] * row[k] for k in ('input', 'cachedInput', 'cacheWrite', 'output')) / 1_000_000


class Meter:
    """The running total of what the proxy has passed, in dollars, and the limit the worker set for this run."""

    def __init__(self, state_dir: str | None, table: dict | None = None, max_inflight: int = MAX_INFLIGHT_POSTS):
        self.dir = Path(state_dir) if state_dir else None
        self.table = table if table is not None else json.loads(PRICES.read_text())['models']
        self.total = 0.0
        self.inflight = 0
        self.max_inflight = max(1, int(max_inflight))
        self.lock = threading.Lock()
        self._write()

    def limit(self) -> float | None:
        if not self.dir:
            return None
        try:
            v = json.loads((self.dir / 'limit').read_text()).get('usd')
            return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None
        except (OSError, ValueError, AttributeError):
            return None

    def over(self) -> bool:
        lim = self.limit()
        with self.lock:
            return lim is not None and self.total >= lim

    def begin(self, initial_charge: float) -> str | None:
        """Atomically check the run's cost ceiling and concurrency cap, then reserve an in-flight slot and initial
        estimate before the upstream request is sent. Returns None on success, or 'limit' / 'concurrency' if refused."""
        lim = self.limit()
        with self.lock:
            if lim is not None and self.total >= lim:
                return 'limit'
            if self.inflight >= self.max_inflight:
                return 'concurrency'
            self.inflight += 1
            if initial_charge > 0:
                self.total = max(0.0, self.total + initial_charge)
                self._write()
            return None

    def end(self) -> None:
        with self.lock:
            self.inflight = max(0, self.inflight - 1)

    def add(self, amount: float) -> None:
        if not amount:
            return
        with self.lock:
            self.total = max(0.0, self.total + amount)
            self._write()

    def _write(self) -> None:
        if not self.dir:
            return
        try:
            tmp = self.dir / 'spent.tmp'
            tmp.write_text(json.dumps({'usd': self.total}))  # unrounded: a limit set from it must match exactly
            os.replace(tmp, self.dir / 'spent')
        except OSError:
            pass


class Charge:
    """One request's cost as its response arrives: the usage it reports once it does, an estimate until then.

    Until a response reports usage, its request is charged at the cached-input price per 4 bytes; a response that ends
    without any is also charged its own bytes at the output price. Reported usage then replaces the estimate."""

    def __init__(self, meter: Meter, provider: str, request_body: bytes, streamed: bool, _reserved: bool = False):
        self.meter, self.provider, self.streamed = meter, provider, streamed
        self.model = None
        try:
            m = json.loads(request_body.decode('utf-8')).get('model') if request_body else None
            self.model = m if isinstance(m, str) else None
        except (UnicodeDecodeError, ValueError, AttributeError):
            pass
        self.request_tokens = math.ceil(len(request_body) / BYTES_PER_TOKEN)
        self.usage: dict | None = None
        self.charged = 0.0
        self.received = 0
        self.pending = b''
        self.body = bytearray()
        self._reserved = _reserved
        self._closed = False
        if not _reserved:
            self._settle(self._estimate(0))

    @classmethod
    def start(cls, meter: Meter, provider: str, request_body: bytes) -> tuple['Charge | None', str | None]:
        """Atomically reserve budget and an in-flight slot before forwarding an upstream POST/PUT/PATCH."""
        charge = cls(meter, provider, request_body, streamed=False, _reserved=True)
        initial = charge._estimate(0)
        refused = meter.begin(initial)
        if refused is not None:
            return None, refused
        charge.charged = initial
        return charge, None

    def _row(self) -> dict:
        return price_row(self.meter.table, self.provider, self.model)

    def _estimate(self, response_bytes: int) -> float:
        row = self._row()
        return (self.request_tokens * row['cachedInput'] + math.ceil(response_bytes / BYTES_PER_TOKEN) * row['output']) \
            / 1_000_000

    def _settle(self, amount: float) -> None:
        self.meter.add(amount - self.charged)
        self.charged = amount

    def _seen(self, obj) -> None:
        usage, model = usage_in(obj)
        if model:
            self.model = model
        if usage:  # events report running totals: keep the largest of each
            self.usage = usage if self.usage is None else {k: max(self.usage[k], usage[k]) for k in usage}
            self._settle(usd(self._row(), self.usage))

    def feed(self, chunk: bytes) -> None:
        self.received += len(chunk)
        if not self.streamed:
            if len(self.body) < BODY_KEEP:
                self.body += chunk[:BODY_KEEP - len(self.body)]
            return
        self.pending += chunk
        *lines, self.pending = self.pending.split(b'\n')
        if len(self.pending) > BODY_KEEP:
            self.pending = b''
        for line in lines:
            line = line.strip()
            if line.startswith(b'data:'):
                try:
                    self._seen(json.loads(line[5:].strip().decode('utf-8')))
                except (UnicodeDecodeError, ValueError):
                    pass

    def finish(self) -> None:
        if self._closed:
            return
        self._closed = True
        try:
            if not self.streamed and len(self.body) < BODY_KEEP:
                try:
                    self._seen(json.loads(bytes(self.body).decode('utf-8')))
                except (UnicodeDecodeError, ValueError):
                    pass
            elif self.streamed and self.pending:
                self.feed(b'\n')
            if self.usage is None:
                self._settle(self._estimate(self.received))
        finally:
            if self._reserved:
                self.meter.end()


def allowed_path(path: str, rules) -> bool:
    if not path or not path.startswith('/') or '\\' in path:
        return False
    if any(ord(ch) < 0x20 or ord(ch) == 0x7f for ch in path):
        return False
    exact, prefixes = rules
    p = path.split('?', 1)[0]
    if '..' in p.split('/') or '//' in p or '%' in p:
        return False
    return p in exact or any(p.startswith(x) and len(p) > len(x) for x in prefixes)


def refused_xai_body(body: bytes) -> bool:
    """True unless the body is empty or a JSON object asking for nothing xAI runs itself: no `search_parameters`,
    and only `function` tools (the agent's own, whatever they're named). An unreadable body is refused, since the
    provider's parser might read it differently."""
    if not body:
        return False
    try:
        req = json.loads(body.decode('utf-8'))
    except (UnicodeDecodeError, ValueError):
        return True
    if not isinstance(req, dict) or 'search_parameters' in req:
        return True
    tools = req.get('tools', [])
    if not isinstance(tools, list):
        return True
    return any(not isinstance(t, dict) or t.get('type') != 'function' for t in tools)


def _decoded(body: bytes, encoding: str | None, max_bytes: int = MAX_REQUEST_BODY) -> bytes | None:
    """The body as the provider will read it, bounded to `max_bytes` so a decompression bomb cannot OOM the proxy;
    None for an unsupported, corrupt, or oversized encoding."""
    enc = (encoding or 'identity').strip().lower()
    if enc == 'identity':
        return body if len(body) <= max_bytes else None
    wbits = 16 + zlib.MAX_WBITS if enc == 'gzip' else zlib.MAX_WBITS if enc == 'deflate' else None
    if wbits is None:
        return None
    try:
        dec = zlib.decompressobj(wbits)
        out = dec.decompress(body, max_bytes + 1)
        if len(out) > max_bytes or dec.unconsumed_tail:
            return None
        tail = dec.flush(max_bytes + 1 - len(out))
        if len(out) + len(tail) > max_bytes or not dec.eof:
            return None
        return out + tail
    except (OSError, zlib.error, EOFError):
        return None


def _handler(upstream: str, header: str, key: str, proxy: str | None, allowed=None, refuse_body=None,
             meter: Meter | None = None, provider: str = 'anthropic', max_body_bytes: int = MAX_REQUEST_BODY):
    up = urlsplit(upstream)
    via = urlsplit(proxy) if proxy else None

    def connect() -> http.client.HTTPConnection:
        if via:  # CONNECT through tinyproxy, then TLS to the provider
            c = http.client.HTTPSConnection(via.hostname, via.port or 8888, timeout=UPSTREAM_TIMEOUT_SEC)
            c.set_tunnel(up.hostname, up.port or 443)
            return c
        cls = http.client.HTTPSConnection if up.scheme == 'https' else http.client.HTTPConnection
        return cls(up.hostname, up.port, timeout=UPSTREAM_TIMEOUT_SEC)

    class Handler(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def log_message(self, *args):  # never log a request
            pass

        def _body(self) -> bytes:
            if 'chunked' in (self.headers.get('transfer-encoding') or '').lower():
                out = bytearray()
                while True:
                    line = self.rfile.readline(65536)
                    if not line:
                        raise BadRequest('truncated chunk header')
                    try:
                        size = int(line.split(b';', 1)[0].strip() or b'0', 16)
                    except ValueError as err:
                        raise BadRequest('invalid chunk size') from err
                    if size < 0:
                        raise BadRequest('negative chunk size')
                    if size == 0:
                        while self.rfile.readline(65536) not in (b'\r\n', b'\n', b''):
                            pass
                        return bytes(out)
                    if len(out) + size > max_body_bytes:
                        raise BodyTooLarge()
                    remaining = size
                    while remaining > 0:
                        part = self.rfile.read(min(CHUNK, remaining))
                        if not part:
                            raise BadRequest('truncated chunk body')
                        out += part
                        remaining -= len(part)
                    self.rfile.readline(65536)
            cl_headers = self.headers.get_all('content-length') or []
            if len(cl_headers) > 1:
                raise BadRequest('duplicate content-length')
            raw_len = cl_headers[0] if cl_headers else None
            if raw_len is None or raw_len == '':
                return b''
            try:
                length = int(raw_len.strip())
            except ValueError as err:
                raise BadRequest('invalid content-length') from err
            if length < 0:
                raise BadRequest('negative content-length')
            if length > max_body_bytes:
                raise BodyTooLarge()
            out = bytearray()
            remaining = length
            while remaining > 0:
                part = self.rfile.read(min(CHUNK, remaining))
                if not part:
                    raise BadRequest('truncated request body')
                out += part
                remaining -= len(part)
            return bytes(out)

        def _refuse(self, status=403, msg=b'{"error":"the key proxy does not forward this endpoint"}'):
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(msg)))
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(msg)
            print(f'keyproxy: refused ({status}) {self.command} {self.path.split("?", 1)[0][:100]}', file=sys.stderr,
                  flush=True)

        def _forward(self):
            try:
                body = self._body()
            except BodyTooLarge:
                self.close_connection = True
                return self._refuse(413, b'{"error":"request body too large"}')
            except BadRequest:
                self.close_connection = True
                return self._refuse(400, b'{"error":"invalid request body"}')
            if allowed is not None and not allowed_path(self.path, allowed):
                return self._refuse()
            encoding = self.headers.get('content-encoding')
            plain = body
            decoded_upstream = False
            if refuse_body is not None:  # a body it can't decode can't be checked, so it isn't forwarded
                decoded = _decoded(body, encoding, max_bytes=max_body_bytes)
                if decoded is None or refuse_body(decoded):
                    return self._refuse()
                plain = decoded
                decoded_upstream = bool(encoding and encoding.strip().lower() != 'identity')
            elif meter is not None and encoding and encoding.strip().lower() != 'identity':
                decoded = _decoded(body, encoding, max_bytes=max_body_bytes)
                if decoded is None:
                    return self._refuse(400, b'{"error":"unsupported or oversized content-encoding"}')
                plain = decoded
                decoded_upstream = True
            forward_body = plain if decoded_upstream else body
            charge = None
            if meter is not None:
                if self.command in ('POST', 'PUT', 'PATCH'):
                    charge, refused = Charge.start(meter, provider, plain)
                    if refused == 'limit':
                        return self._refuse(429, b'{"error":{"type":"cost_ceiling","message":"this run reached its cost ceiling"}}')
                    if refused == 'concurrency':
                        return self._refuse(429, b'{"error":{"type":"concurrency_limit","message":"too many concurrent requests"}}')
                elif meter.over():
                    return self._refuse(429, b'{"error":{"type":"cost_ceiling","message":"this run reached its cost ceiling"}}')
            drop_headers = REQUEST_DROP | ({'content-encoding'} if decoded_upstream else set())
            headers = {k: v for k, v in self.headers.items() if k.lower() not in drop_headers}
            headers['Host'] = up.netloc
            headers['Accept-Encoding'] = 'identity'
            headers[header] = f'Bearer {key}' if header == 'authorization' else key
            if forward_body or self.command in ('POST', 'PUT', 'PATCH'):
                headers['Content-Length'] = str(len(forward_body))
            try:
                conn = connect()
                conn.request(self.command, (up.path.rstrip('/') + self.path) or '/', body=forward_body or None, headers=headers)
                resp = conn.getresponse()
            except Exception as err:  # the provider is unreachable: say so without echoing anything sent
                if charge is not None:
                    charge.finish()
                msg = f'{{"error":"key proxy could not reach the provider: {type(err).__name__}"}}'.encode()
                self.send_response(502)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(msg)))
                self.send_header('X-Content-Type-Options', 'nosniff')
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(msg)
                return
            if charge is not None:
                charge.streamed = 'event-stream' in (resp.getheader('content-type') or '').lower()
            try:
                self.send_response(resp.status, resp.reason)
                length = resp.getheader('content-length')
                for k, v in resp.getheaders():
                    if k.lower() not in DROP:
                        self.send_header(k, v)
                if length is not None:
                    self.send_header('Content-Length', length)
                else:
                    self.send_header('Transfer-Encoding', 'chunked')
                self.end_headers()
                while chunk := resp.read1(CHUNK):
                    if charge is not None:
                        charge.feed(chunk)
                    if length is not None:
                        self.wfile.write(chunk)
                    else:
                        self.wfile.write(b'%x\r\n%s\r\n' % (len(chunk), chunk))
                    self.wfile.flush()
                if length is None:
                    self.wfile.write(b'0\r\n\r\n')
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                self.close_connection = True
            finally:
                if charge is not None:
                    charge.finish()
                conn.close()

        do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = _forward

    return Handler


def serve(port: int, upstream: str, header: str, key: str, proxy: str | None, allowed=None,
          refuse_body=None, meter: Meter | None = None, provider: str = 'anthropic',
          max_body_bytes: int = MAX_REQUEST_BODY) -> ThreadingHTTPServer:
    srv = ThreadingHTTPServer(('127.0.0.1', port),
                              _handler(upstream, header, key, proxy, allowed, refuse_body, meter, provider,
                                       max_body_bytes=max_body_bytes))
    srv.daemon_threads = True
    return srv


def main() -> None:
    proxy = os.environ.get('HTTPS_PROXY') or None
    meter = Meter(os.environ.get('KEYPROXY_STATE_DIR') or '/run/keyproxy')
    servers = [
        serve(ANTHROPIC_PORT, 'https://api.anthropic.com', 'x-api-key', os.environ.get('ANTHROPIC_API_KEY', ''), proxy,
              ANTHROPIC_PATHS, meter=meter, provider='anthropic'),
        serve(OPENAI_PORT, 'https://api.openai.com', 'authorization', os.environ.get('OPENAI_API_KEY', ''), proxy,
              OPENAI_PATHS, meter=meter, provider='openai'),
        serve(XAI_PORT, 'https://api.x.ai', 'authorization', os.environ.get('XAI_API_KEY', ''), proxy, XAI_PATHS,
              refuse_body=refused_xai_body, meter=meter, provider='xai'),
    ]
    for k in ('ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY'):
        os.environ.pop(k, None)
    threads = [threading.Thread(target=s.serve_forever, daemon=True) for s in servers]
    for t in threads:
        t.start()
    print('keyproxy: listening on 127.0.0.1:8890, 127.0.0.1:8891 and 127.0.0.1:8892', file=sys.stderr, flush=True)
    for t in threads:
        t.join()


if __name__ == '__main__':
    main()
