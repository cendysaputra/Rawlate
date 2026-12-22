"""Stand-in backend for the CI screenshot run: a few finished chapters, no real data."""
import json
import struct
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

COLORS = [(214, 92, 92), (88, 140, 214), (96, 176, 120), (210, 170, 70)]


def png(rgb, w=60, h=84):
    row = b'\x00' + bytes(rgb) * w
    raw = zlib.compress(row * h)

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))

    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', raw) + chunk(b'IEND', b'')


SERIES = [('Contoh Seri A', 3), ('Contoh Seri B', 2), ('Contoh Seri C', 1)]
JOBS = []
for s, (title, count) in enumerate(SERIES):
    for n in range(count, 0, -1):
        JOBS.append({
            'id': f'job{s}{n}', 'name': f'{title} Chapter {n}', 'title': title, 'source': 'browser',
            'source_url': None, 'status': 'done', 'total_pages': 12, 'done_pages': 12, 'failed_pages': 0,
            'progress': 1, 'error': None, 'created_at': '2026-12-15T08:00:00Z', 'updated_at': '2026-12-15T08:00:00Z',
            'options': {'source_lang': 'auto', 'honorifics': 'keep', 'translate_sfx': False,
                        'instructions': None, 'font': None, 'model': None},
        })

# A chapter with a failed page: retrying it makes the app wait for the chapter (notification check)
WAITING_ID = 'c0ffee00' * 4
WAITING = {**JOBS[0], 'id': WAITING_ID, 'name': 'Contoh Notifikasi 1', 'title': None, 'failed_pages': 1, 'done_pages': 11}


def waiting_job():
    page = {'index': 1, 'name': '1.png', 'status': WAITING['page'], 'error': None, 'seconds': 1, 'from_cache': False,
            'edited': False, 'version': None, 'rerender_pending': False}
    return {**{k: v for k, v in WAITING.items() if k != 'page'}, 'pages': [page]}


WAITING['page'] = 'failed'

HEALTH = {
    'status': 'ok', 'version': 'demo', 'auth_configured': True,
    'llm': {'provider': 'demo', 'model': 'demo'}, 'gpu': {'enabled': False},
    'queue': {'pending_pages': 0, 'current': None},
}


class Handler(BaseHTTPRequestHandler):
    def send(self, code, body, kind):
        self.send_response(code)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/health':
            return self.send(200, json.dumps(HEALTH).encode(), 'application/json')
        if path == '/titles':
            return self.send(200, json.dumps({'items': []}).encode(), 'application/json')
        if path == '/fonts':
            return self.send(200, json.dumps({'fonts': []}).encode(), 'application/json')
        if path == '/library':
            return self.send(200, json.dumps({'items': JOBS}).encode(), 'application/json')
        if path == f'/jobs/{WAITING_ID}':
            print('waiting job asked:', WAITING['status'], flush=True)
            return self.send(200, json.dumps(waiting_job()).encode(), 'application/json')
        if path == '/test/finish':
            WAITING.update(status='done', page='done', failed_pages=0, done_pages=12)
            return self.send(200, b'{}', 'application/json')
        if path.startswith('/jobs/') and '/pages/' in path:
            seed = sum(path.encode()) % len(COLORS)
            return self.send(200, png(COLORS[seed]), 'image/png')
        return self.send(200, b'{}', 'application/json')

    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length') or 0))
        if self.path == f'/jobs/{WAITING_ID}/pages/1/retry':
            WAITING.update(status='processing', page='processing', failed_pages=0)
        return self.send(200, b'{"index": 1}', 'application/json')

    def log_message(self, *args):
        pass


ThreadingHTTPServer(('0.0.0.0', 8099), Handler).serve_forever()
