'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const tvStream = require('./tv-stream.js');

const port = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
const publicDir = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
};

function sendText(res, statusCode, body, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-cache',
  });
  res.end(body);
}

/** Sends the headers for all of a file or the part asked for: Apple's player may fetch it in pieces. */
function openRange(req, res, size, headers) {
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let start = 0;
  let end = size - 1;
  let partial = false;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(end, Number(range[2]));
    } else {
      start = Math.max(0, size - Number(range[2]));
    }
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return null;
    }
    partial = true;
  }
  res.writeHead(partial ? 206 : 200, {
    ...headers,
    'Content-Length': end - start + 1,
    'Accept-Ranges': 'bytes',
    ...(partial && { 'Content-Range': `bytes ${start}-${end}/${size}` }),
  });
  return { start, end };
}

const server = http.createServer((req, res) => {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  let pathname;
  try {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    pathname = decodeURIComponent(reqUrl.pathname);
  } catch {
    sendText(res, 400, 'Bad Request');
    return;
  }

  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    if (method === 'HEAD') {
      res.end();
    } else {
      res.end('ok');
    }
    return;
  }

  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolvedPath = path.resolve(publicDir, relativePath);

  if (resolvedPath !== publicDir && !resolvedPath.startsWith(publicDir + path.sep)) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  const ext = path.extname(resolvedPath).toLowerCase();
  const isAsset = relativePath.startsWith('assets/');
  const headers = {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': isAsset && ext !== '.m3u8' ? 'public, max-age=3600, must-revalidate' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    // Cast receivers fetch the TV loops from a page of their own
    ...(relativePath.startsWith('assets/tv/') && { 'Access-Control-Allow-Origin': '*' }),
  };

  const tv = /^assets\/tv\/([a-z]+)\/r(\d{1,4})\/(\d\.ts)$/.exec(relativePath);
  if (tv) {
    tvStream.piece(path.join(publicDir, 'assets', 'tv', tv[1]), Number(tv[2]), tv[3]).then(
      (body) => {
        const part = openRange(req, res, body.length, headers);
        if (part) res.end(method === 'HEAD' ? undefined : body.subarray(part.start, part.end + 1));
      },
      () => sendText(res, 404, 'Not Found')
    );
    return;
  }

  fs.stat(resolvedPath, (err, stats) => {
    if (err || !stats.isFile()) {
      sendText(res, 404, 'Not Found');
      return;
    }
    const part = openRange(req, res, stats.size, headers);
    if (!part) return;
    if (method === 'HEAD' || stats.size === 0) {
      res.end();
      return;
    }
    const stream = fs.createReadStream(resolvedPath, part);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });
});

server.listen(port, host, () => {
  console.log(`Alpine Hearth listening at http://localhost:${port}`);
});
