// Local dev server (and a fallback host for Render/Railway/VPS).
// On Vercel this file is not used: /public is served statically and /api/* run as functions.
const http = require('http');
const fs = require('fs');
const path = require('path');

const routes = {
  '/api/scan': require('./api/scan'),
  '/api/health': require('./api/health'),
  '/api/telegram': require('./api/telegram'),
};

const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  const route = routes[pathname.replace(/\/$/, '')];
  if (route) return route(req, res);

  const file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'index.html' : decodeURIComponent(pathname)));
  if (!file.startsWith(PUBLIC)) return res.writeHead(403).end();
  fs.readFile(file, (err, data) => {
    if (err) return res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(data);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Token Safety Scanner running on http://localhost:${PORT}`));
