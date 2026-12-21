"""Serve only generated VOD review pages and audio on this computer."""
import argparse
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


class ReviewHandler(SimpleHTTPRequestHandler):
    def send_head(self):
        name = urlsplit(self.path).path.removeprefix("/") or "index.html"
        if self.headers.get("Host") != "127.0.0.1:48731" or not re.fullmatch(
            r"index\.html|[0-9]+-[0-9]+(?:\.[0-9]+)?\.(?:html|wav)", name
        ):
            return self.send_error(404)
        path = self.server.root / name
        if not path.is_file() or path.resolve().parent != self.server.root:
            return self.send_error(404)
        size = path.stat().st_size
        start, end = 0, size - 1
        match = re.fullmatch(r"bytes=([0-9]{1,18})-([0-9]{0,18})", self.headers.get("Range", ""))
        if match:
            start = int(match[1])
            end = min(end, int(match[2] or end))
            if start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return None
        stream = path.open("rb")
        stream.seek(start)
        self.remaining = end - start + 1
        self.send_response(206 if match else 200)
        if match:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Type", "audio/wav" if name.endswith(".wav") else "text/html; charset=utf-8")
        self.send_header("Content-Length", str(self.remaining))
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        return stream

    def copyfile(self, source, outputfile):
        while self.remaining:
            data = source.read(min(self.remaining, 65536))
            if not data:
                break
            outputfile.write(data)
            self.remaining -= len(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    root = parser.parse_args().root.resolve()
    if not (root / "index.html").is_file():
        parser.error("Missing review index.html")
    with ThreadingHTTPServer(("127.0.0.1", 48731), ReviewHandler) as server:
        server.root = root
        server.serve_forever()
