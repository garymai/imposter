'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');

const PORT = Number(process.env.GALLERY_PORT || '3109');
const GALLERY_PATH = path.join(__dirname, 'visual-gallery.html');
const BUILD_SCRIPT = path.join(__dirname, 'build-gallery.js');

if (!fs.existsSync(GALLERY_PATH)) {
  execFileSync(process.execPath, [BUILD_SCRIPT], { stdio: 'inherit' });
}

const server = http.createServer((req, res) => {
  const reqPath = (req.url || '/').split('?')[0];
  if (reqPath !== '/' && reqPath !== '/visual-gallery.html' && reqPath !== '/index.html') {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const html = fs.readFileSync(GALLERY_PATH);
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(html);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Visual Review Gallery running at http://localhost:${PORT}/`);
});
