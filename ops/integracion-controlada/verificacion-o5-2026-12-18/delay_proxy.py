#!/usr/bin/env python3
"""Delay proxy for the O-5 functional test (local only). Forwards every request to the backend; before answering it
sleeps as the rules in rules.json say (re-read per request): [{"contains": "<substring of the path>", "ms": N} |
{"contains": "...", "random_ms": [lo, hi]}]. Logs one JSON line per request to proxy.log."""
import http.server, json, random, socketserver, sys, time, urllib.request, urllib.error
import os, mimetypes
BACKEND, PORT, DIST = sys.argv[1], int(sys.argv[2]), sys.argv[3]   # /api/* → backend (prefix removed); rest → DIST (SPA)
HOP = {"connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade", "proxy-authorization", "proxy-authenticate", "host", "content-length"}
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def _static(self):
        path = self.path.split("?")[0]
        f = os.path.normpath(os.path.join(DIST, path.lstrip("/")))
        if not f.startswith(os.path.abspath(DIST)) or not os.path.isfile(f): f = os.path.join(DIST, "index.html")
        data = open(f, "rb").read()
        self.send_response(200); self.send_header("Content-Type", mimetypes.guess_type(f)[0] or "application/octet-stream")
        self.send_header("Cache-Control", "no-store"); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
    def _go(self):
        if not self.path.startswith("/api/"): return self._static()
        self.path = self.path[4:]
        t0 = time.time()
        n = int(self.headers.get("Content-Length") or 0); body = self.rfile.read(n) if n else None
        try: rules = json.load(open("rules.json"))
        except Exception: rules = []
        delay = 0
        for r in rules:
            if r.get("method", self.command) == self.command and r["contains"] in self.path:
                delay = r["ms"] if "ms" in r else random.randint(*r["random_ms"]); break
        req = urllib.request.Request(BACKEND + self.path, data=body, method=self.command,
                                     headers={k: v for k, v in self.headers.items() if k.lower() not in HOP})
        try:
            resp = urllib.request.urlopen(req, timeout=60); status, hdrs, data = resp.status, resp.getheaders(), resp.read()
        except urllib.error.HTTPError as e:
            status, hdrs, data = e.code, e.headers.items(), e.read()
        if delay: time.sleep(delay / 1000)
        self.send_response(status)
        for k, v in hdrs:
            if k.lower() not in HOP: self.send_header(k, v)
        self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
        with open("proxy.log", "a") as f:
            f.write(json.dumps({"t": round(t0, 3), "done": round(time.time(), 3), "m": self.command, "path": self.path[:160], "status": status, "delay_ms": delay}) + "\n")
    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = _go
class S(socketserver.ThreadingMixIn, http.server.HTTPServer): daemon_threads = True
S(("127.0.0.1", PORT), H).serve_forever()
