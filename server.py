"""Локальный сервер «Видеоконтроля». Запуск на Mac: python3 server.py"""

import argparse
import base64
import errno
import ipaddress
import json
import re
import subprocess
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from vendor.qrcodegen import QrCode


def local_addresses():
    """IPv4 физических и мостовых интерфейсов macOS, включая iPhone USB."""
    listing = subprocess.check_output(["/sbin/ifconfig", "-a"], text=True)
    name = ""
    addresses = {}
    for line in listing.splitlines():
        if line and not line[0].isspace():
            name = line.partition(":")[0]
        elif re.fullmatch(r"(?:en|bridge|bond|vlan|ap)\d+", name):
            fields = line.split()
            if len(fields) >= 2 and fields[0] == "inet":
                address = ipaddress.IPv4Address(fields[1])
                if not (address.is_loopback or address.is_unspecified):
                    addresses[str(address)] = name
    return addresses


def qr_image(url):
    code = QrCode.encode_text(url, QrCode.Ecc.MEDIUM)
    size = code.get_size()
    squares = (
        f"M{x + 4},{y + 4}h1v1h-1z"
        for y in range(size) for x in range(size) if code.get_module(x, y)
    )
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size + 8} {size + 8}"'
           f' shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/>'
           f'<path d="{"".join(squares)}"/></svg>')
    return "data:image/svg+xml;base64," + base64.b64encode(svg.encode()).decode()


class CameraPage(SimpleHTTPRequestHandler):
    def send_head(self):
        path = urlsplit(self.path).path
        if path == "/device-links.json":
            try:
                addresses = local_addresses()
            except (OSError, subprocess.SubprocessError):
                self.send_error(503, "Network interface list unavailable")
                return None
            incoming = self.connection.getsockname()[0]
            # При входе по адресу сети сначала предлагаем ту же сеть.
            ordered = sorted(addresses, key=lambda ip: (ip != incoming, ipaddress.IPv4Address(ip).is_link_local))
            links = []
            for ip in ordered:
                url = f"http://{ip}:{self.server.server_port}/interface.html"
                links.append({"url": url, "label": f"{ip} ({addresses[ip]})", "qr": qr_image(url)})
            body = json.dumps(links).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if self.command == "GET":
                self.wfile.write(body)
            return None
        if path == "/":
            self.path = "/interface.html"
        return super().send_head()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", nargs="?", type=int, help="Порт (автоматически от 8000)")
    args = parser.parse_args()
    handler = partial(CameraPage, directory=str(Path(__file__).resolve().parent))
    ports = [args.port] if args.port is not None else range(8000, 8011)
    for port in ports:
        try:
            server = ThreadingHTTPServer(("", port), handler)
            break
        except OSError as error:
            if error.errno != errno.EADDRINUSE or args.port is not None:
                parser.exit(1, f"Не удалось запустить сервер на порту {port}: {error}\n")
    else:
        parser.exit(1, "Порты 8000–8010 заняты. Укажи другой: python3 server.py 8100\n")
    with server:
        print(f"Открой на Mac: http://localhost:{server.server_port}/interface.html", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
