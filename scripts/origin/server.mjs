// Local test origin for the host apps: fixed videos over HTTP, and the same
// files over HTTPS with a certificate nobody vouches for.
//
//   bash scripts/origin/fixtures.sh
//   node scripts/origin/server.mjs [--log <file>] [--mode <mode>]
//
// Listens on 127.0.0.1 only: HTTP on 8899 (RNCV_ORIGIN_PORT), HTTPS on 8898
// (RNCV_ORIGIN_TLS_PORT). On an Android emulator: `adb reverse` both ports.
//
// Every request, and every failed TLS handshake, is one JSON line on stdout and
// in the log file. Modes: normal, slow (the body trickles), error (500) and
// stopped (the connection is cut). Change it while running with
// GET /__mode?set=<mode>. /rncv/report only records its query.

import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '.fixtures');
const { values } = parseArgs({
  options: { log: { type: 'string' }, mode: { type: 'string' } },
});
const MODES = ['normal', 'slow', 'error', 'stopped'];
let mode = values.mode ?? 'normal';
if (!MODES.includes(mode)) {
  throw new Error(`unknown mode: ${mode}`);
}

const PORT = Number(process.env.RNCV_ORIGIN_PORT ?? 8899);
const TLS_PORT = Number(process.env.RNCV_ORIGIN_TLS_PORT ?? 8898);
const SLOW_CHUNK = 16 * 1024;
const SLOW_PAUSE_MS = 100;
const TYPES = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.m4s': 'video/iso.segment',
  '.mp4': 'video/mp4',
};

function record(entry) {
  const line = JSON.stringify({ ts: Date.now(), ...entry });
  console.log(line);
  if (values.log) {
    fs.appendFileSync(values.log, `${line}\n`);
  }
}

// The one range a player asks for, or undefined for the whole file.
function rangeOf(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match || (!match[1] && !match[2])) {
    return undefined;
  }
  const first = match[1] ? Number(match[1]) : Math.max(size - Number(match[2]), 0);
  const last = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return first <= last ? { first, last } : null;
}

function send(response, body, slow) {
  if (!slow) {
    response.end(body);
    return;
  }
  let sent = 0;
  const timer = setInterval(() => {
    response.write(body.subarray(sent, sent + SLOW_CHUNK));
    sent += SLOW_CHUNK;
    if (sent >= body.length) {
      clearInterval(timer);
      response.end();
    }
  }, SLOW_PAUSE_MS);
  response.on('close', () => clearInterval(timer));
}

function answer(scheme, request, response) {
  const url = new URL(request.url, 'http://origin');
  const entry = {
    scheme,
    method: request.method,
    path: url.pathname,
    range: request.headers.range,
  };

  // Control addresses work in every mode.
  if (url.pathname === '/__mode') {
    const next = url.searchParams.get('set');
    if (MODES.includes(next)) {
      mode = next;
    }
    record({ ...entry, mode });
    response.end(mode);
    return;
  }
  if (url.pathname === '/rncv/report') {
    record({ ...entry, report: Object.fromEntries(url.searchParams) });
    response.writeHead(204).end();
    return;
  }

  if (mode === 'stopped') {
    record({ ...entry, mode });
    request.socket.destroy();
    return;
  }
  let file;
  try {
    file = path.join(root, decodeURIComponent(url.pathname));
  } catch {
    file = root;
  }
  const inside = file.startsWith(root + path.sep) && !file.includes(`${path.sep}tls${path.sep}`);
  const body = inside && fs.statSync(file, { throwIfNoEntry: false })?.isFile()
    ? fs.readFileSync(file)
    : undefined;
  let status = 200;
  let part = body;
  const headers = {};
  if (mode === 'error') {
    status = 500;
    part = Buffer.alloc(0);
  } else if (!body) {
    status = 404;
    part = Buffer.alloc(0);
  } else {
    headers['Content-Type'] = TYPES[path.extname(file)] ?? 'application/octet-stream';
    headers['Accept-Ranges'] = 'bytes';
    const range = rangeOf(request.headers.range, body.length);
    if (range === null) {
      status = 416;
      headers['Content-Range'] = `bytes */${body.length}`;
      part = Buffer.alloc(0);
    } else if (range) {
      status = 206;
      headers['Content-Range'] = `bytes ${range.first}-${range.last}/${body.length}`;
      part = body.subarray(range.first, range.last + 1);
    }
  }
  headers['Content-Length'] = part.length;
  record({ ...entry, status, bytes: part.length, mode });
  response.writeHead(status, headers);
  if (request.method === 'HEAD') {
    response.end();
  } else {
    send(response, part, mode === 'slow');
  }
}

const plain = http.createServer((request, response) => answer('http', request, response));
const secure = https.createServer(
  {
    cert: fs.readFileSync(path.join(root, 'tls', 'cert.pem')),
    key: fs.readFileSync(path.join(root, 'tls', 'key.pem')),
  },
  (request, response) => answer('https', request, response)
);
secure.on('tlsClientError', (error) => {
  record({ scheme: 'https', event: 'tls-error', reason: error.code ?? error.message });
});

plain.listen(PORT, '127.0.0.1', () => {
  secure.listen(TLS_PORT, '127.0.0.1', () => {
    record({ event: 'listening', port: PORT, tlsPort: TLS_PORT, mode });
  });
});
