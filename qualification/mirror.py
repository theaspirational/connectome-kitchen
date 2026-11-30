#!/usr/bin/python3
"""Serve staged dumb Git reads on IPv4 loopback port 443, with an operator-provisioned TLS certificate."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import re
import ssl
import socket


class Mirror(SimpleHTTPRequestHandler):
    def do_GET(self):
        if not re.fullmatch(r'/plain\.git/(HEAD|info/refs|objects/(info/packs|[a-f0-9]{2}/[a-f0-9]{38}|pack/pack-[a-f0-9]{40}\.(idx|pack)))(\?service=git-upload-pack)?', self.path):
            self.send_error(404)
            return
        super().do_GET()

    def log_message(self, *_):
        pass


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mirror_root')
    parser.add_argument('certificate')
    parser.add_argument('private_key')
    args = parser.parse_args()
    loopback = socket.inet_ntoa(socket.INADDR_LOOPBACK.to_bytes(4, 'big'))
    with ThreadingHTTPServer((loopback, 443), partial(Mirror, directory=args.mirror_root)) as server:
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(args.certificate, args.private_key)
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        server.serve_forever()
