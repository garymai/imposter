const express = require('express');
const http = require('http');
const fs = require('fs');
const zlib = require('zlib');
const { Server } = require('socket.io');
const path = require('path');
const cors = require('cors');
const { registerSocketHandlers, clearPendingBroadcasts } = require('./socketHandlers');
const roomManager = require('./roomManager');
const { getLocalIpAddress } = require('./networkUtils');

function isPrivateOrLocalHostname(hostname) {
  if (!hostname) return false;
  const raw = hostname.toLowerCase();
  const lower = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower.endsWith('.local')
  ) {
    return true;
  }
  // IPv6 ULA (fc00::/7) and link-local (fe80::/10)
  if (/^f[cd][0-9a-f]{2}:[0-9a-f:]*$/.test(lower)) return true;
  if (/^fe[89ab][0-9a-f]:[0-9a-f:]*$/.test(lower)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lower)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(lower)) return true;
  const m172 = lower.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m172) {
    const octet = Number(m172[1]);
    if (octet >= 16 && octet <= 31) return true;
  }
  return false;
}

const configuredCorsOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean)
  : null;

function isAllowedOrigin(origin) {
  if (!origin) return true; // Same-origin or non-browser client
  if (configuredCorsOrigins && configuredCorsOrigins.length > 0) {
    return configuredCorsOrigins.includes('*') || configuredCorsOrigins.includes(origin);
  }
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return isPrivateOrLocalHostname(parsed.hostname);
  } catch {
    return false;
  }
}

const corsOriginHandler = (origin, callback) => {
  callback(null, isAllowedOrigin(origin));
};

function parseTrustProxy(val) {
  if (val === undefined || val === null || val === '') return false;
  const normalized = String(val).trim().toLowerCase();
  if (normalized === 'false' || normalized === '0' || normalized === 'off' || normalized === 'no') {
    return false;
  }
  if (normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (/^\d+$/.test(normalized)) {
    return Number(normalized);
  }
  return String(val).trim();
}

const app = express();
app.disable('x-powered-by');
const trustProxySetting = parseTrustProxy(process.env.TRUST_PROXY);
if (trustProxySetting !== false) {
  app.set('trust proxy', trustProxySetting);
}
const server = http.createServer(app);

const MIN_COMPRESS_BYTES = 1024;
const COMPRESSIBLE_CONTENT_TYPE = /^(?:text\/|application\/(?:x-)?javascript\b|application\/(?:[a-z0-9.+-]+\+)?json\b|application\/(?:[a-z0-9.+-]+\+)?xml\b|application\/manifest\+json\b|image\/svg\+xml\b)/i;

function appendVaryHeader(res, value) {
  const existing = res.getHeader('Vary');
  if (!existing) {
    res.setHeader('Vary', value);
    return;
  }
  const tokens = (Array.isArray(existing) ? existing.join(',') : String(existing))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!tokens.some((t) => t.toLowerCase() === value.toLowerCase())) {
    tokens.push(value);
    res.setHeader('Vary', tokens.join(', '));
  }
}

function selectContentEncoding(acceptEncodingHeader) {
  if (typeof acceptEncodingHeader !== 'string' || !acceptEncodingHeader.trim()) {
    return null;
  }
  const qualities = Object.create(null);
  let wildcardQ = null;
  for (const part of acceptEncodingHeader.split(',')) {
    const [rawName, ...params] = part.trim().split(';');
    const name = rawName ? rawName.trim().toLowerCase() : '';
    if (!name) continue;
    let q = 1;
    let invalid = false;
    let seenQ = false;
    for (const p of params) {
      const trimmed = p.trim();
      if (!/^q\s*=/i.test(trimmed)) continue;
      if (seenQ) {
        invalid = true;
        break;
      }
      // RFC 9110 §12.4.2 qvalue: "q=" followed by 0 (optional "." 0..3 digits) or 1 (optional "." 0..3 zeros)
      const m = trimmed.match(/^q=(0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?)$/i);
      if (!m) {
        invalid = true;
        break;
      }
      q = Number(m[1]);
      seenQ = true;
    }
    if (invalid) continue;
    if (name === '*') wildcardQ = q;
    else qualities[name] = q;
  }
  const brQ = qualities.br !== undefined ? qualities.br : (wildcardQ !== null ? wildcardQ : 0);
  const gzipQ = qualities.gzip !== undefined ? qualities.gzip : (wildcardQ !== null ? wildcardQ : 0);
  if (brQ > 0 && brQ >= gzipQ) return 'br';
  if (gzipQ > 0) return 'gzip';
  return null;
}

function httpCompressionMiddleware(req, res, next) {
  if (
    req.method === 'OPTIONS' ||
    (req.path && req.path.startsWith('/socket.io'))
  ) {
    return next();
  }

  // Keep HEAD and Range requests uncompressed while still emitting Vary: Accept-Encoding on compressible responses
  const chosenEncoding = (req.method === 'HEAD' || req.headers.range)
    ? null
    : selectContentEncoding(req.headers['accept-encoding']);
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  const origSetHeader = res.setHeader.bind(res);
  let lastContentType = res.getHeader('Content-Type') || null;
  let decided = false;
  let compressing = false;
  let zlibStream = null;
  let pendingChunks = [];
  let pendingBytes = 0;

  res.setHeader = function trackContentTypeSetHeader(name, value) {
    const result = origSetHeader(name, value);
    if (typeof name === 'string' && name.toLowerCase() === 'content-type') {
      lastContentType = value;
    }
    return result;
  };

  function toBuffer(chunk, encoding) {
    if (chunk === undefined || chunk === null) return null;
    if (Buffer.isBuffer(chunk)) return chunk;
    return Buffer.from(chunk, typeof encoding === 'string' ? encoding : undefined);
  }

  function restoreMethods() {
    res.write = origWrite;
    res.end = origEnd;
    res.setHeader = origSetHeader;
  }

  function isResponseCompressible() {
    if (res.headersSent) return false;
    if (res.statusCode < 200 || res.statusCode === 204 || res.statusCode === 205 || res.statusCode === 206 || res.statusCode === 304) {
      return false;
    }
    if (res.getHeader('Content-Encoding')) return false;
    const cc = res.getHeader('Cache-Control');
    if (cc && /\bno-transform\b/i.test(String(cc))) return false;
    const ct = res.getHeader('Content-Type');
    if (!ct || !COMPRESSIBLE_CONTENT_TYPE.test(String(ct).trim())) return false;
    return true;
  }

  function shouldVaryOnEncoding() {
    if (res.headersSent) return false;
    const ct = res.getHeader('Content-Type') || (res.statusCode === 304 ? lastContentType : null);
    return Boolean(ct && COMPRESSIBLE_CONTENT_TYPE.test(String(ct).trim()));
  }

  function flushPassthrough(finalChunk, finalEnc, cb) {
    decided = true;
    restoreMethods();
    if (shouldVaryOnEncoding()) {
      appendVaryHeader(res, 'Accept-Encoding');
    }
    for (const item of pendingChunks) {
      origWrite(item);
    }
    pendingChunks = [];
    pendingBytes = 0;
    if (finalChunk !== undefined) {
      return origEnd(finalChunk, finalEnc, cb);
    }
    return origEnd(cb);
  }

  function prepareCompressedHeaders() {
    appendVaryHeader(res, 'Accept-Encoding');
    res.setHeader('Content-Encoding', chosenEncoding);
    res.removeHeader('Content-Length');
    const etag = res.getHeader('ETag');
    if (typeof etag === 'string' && !etag.startsWith('W/')) {
      res.setHeader('ETag', `W/${etag}`);
    }
  }

  function startZlibStream() {
    decided = true;
    compressing = true;
    res.setHeader = origSetHeader;
    prepareCompressedHeaders();
    zlibStream = chosenEncoding === 'br'
      ? zlib.createBrotliCompress({
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 }
        })
      : zlib.createGzip({ level: 6 });

    let waitingForZlibDrain = false;
    zlibStream.on('drain', () => {
      if (waitingForZlibDrain) {
        waitingForZlibDrain = false;
        res.emit('drain');
      }
    });
    zlibStream.on('data', (chunk) => {
      origWrite(chunk);
    });
    zlibStream.on('end', () => {
      origEnd();
    });
    zlibStream.on('error', () => {
      if (!res.writableEnded) {
        origEnd();
      }
    });
    res.once('close', () => {
      if (zlibStream && !zlibStream.destroyed) {
        zlibStream.destroy();
      }
    });

    let ok = true;
    for (const item of pendingChunks) {
      if (!zlibStream.write(item)) ok = false;
    }
    pendingChunks = [];
    pendingBytes = 0;
    if (!ok) waitingForZlibDrain = true;
    return {
      ok,
      markWaitingDrain: () => { waitingForZlibDrain = true; }
    };
  }

  let markZlibDrain = () => {};

  res.write = function compressedWrite(chunk, encoding, cb) {
    if (typeof encoding === 'function') {
      cb = encoding;
      encoding = undefined;
    }
    if (decided) {
      if (compressing) {
        const ok = zlibStream.write(chunk, encoding, cb);
        if (!ok) markZlibDrain();
        return ok;
      }
      return origWrite(chunk, encoding, cb);
    }
    if (!chosenEncoding || !isResponseCompressible()) {
      return flushPassthroughWrite(chunk, encoding, cb);
    }
    const contentLengthHeader = res.getHeader('Content-Length');
    const declaredLength = contentLengthHeader !== undefined ? Number(contentLengthHeader) : NaN;
    if (Number.isFinite(declaredLength) && declaredLength < MIN_COMPRESS_BYTES) {
      return flushPassthroughWrite(chunk, encoding, cb);
    }
    const buf = toBuffer(chunk, encoding);
    if (buf && buf.length > 0) {
      pendingChunks.push(buf);
      pendingBytes += buf.length;
    }
    if (pendingBytes >= MIN_COMPRESS_BYTES) {
      const started = startZlibStream();
      markZlibDrain = started.markWaitingDrain;
      if (typeof cb === 'function') cb();
      return started.ok;
    }
    if (typeof cb === 'function') cb();
    return true;
  };

  function flushPassthroughWrite(chunk, encoding, cb) {
    decided = true;
    restoreMethods();
    if (shouldVaryOnEncoding()) {
      appendVaryHeader(res, 'Accept-Encoding');
    }
    for (const item of pendingChunks) {
      origWrite(item);
    }
    pendingChunks = [];
    pendingBytes = 0;
    return origWrite(chunk, encoding, cb);
  }

  res.end = function compressedEnd(chunk, encoding, cb) {
    if (typeof chunk === 'function') {
      cb = chunk;
      chunk = undefined;
      encoding = undefined;
    } else if (typeof encoding === 'function') {
      cb = encoding;
      encoding = undefined;
    }

    if (decided) {
      if (compressing) {
        if (typeof cb === 'function') res.once('finish', cb);
        return zlibStream.end(chunk, encoding);
      }
      return origEnd(chunk, encoding, cb);
    }

    if (!chosenEncoding || !isResponseCompressible()) {
      return flushPassthrough(chunk, encoding, cb);
    }

    const buf = toBuffer(chunk, encoding);
    const totalBytes = pendingBytes + (buf ? buf.length : 0);
    if (totalBytes < MIN_COMPRESS_BYTES) {
      return flushPassthrough(chunk, encoding, cb);
    }

    // Single-shot compression with exact Content-Length
    if (pendingChunks.length === 0 && buf) {
      decided = true;
      restoreMethods();
      const compressed = chosenEncoding === 'br'
        ? zlib.brotliCompressSync(buf, {
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 }
          })
        : zlib.gzipSync(buf, { level: 6 });
      if (compressed.length >= buf.length) {
        appendVaryHeader(res, 'Accept-Encoding');
        return origEnd(buf, undefined, cb);
      }
      prepareCompressedHeaders();
      res.setHeader('Content-Length', compressed.length);
      return origEnd(compressed, undefined, cb);
    }

    if (buf && buf.length > 0) {
      pendingChunks.push(buf);
      pendingBytes += buf.length;
    }
    startZlibStream();
    if (typeof cb === 'function') res.once('finish', cb);
    return zlibStream.end();
  };

  next();
}

// Apply HTTP security headers to all responses
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'"
  );
  next();
});

// Zero-dep brotli/gzip compression for text/JS/CSS/JSON/SVG responses >= 1 KB
app.use(httpCompressionMiddleware);

// Prevent caching of all /api and /api/* responses (including 404/error JSON)
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// Restrict CORS to configured CORS_ORIGIN allowlist, or localhost/private LAN origins by default.
// cors@2.8.5 skips Vary: Origin when a dynamic origin callback returns false, so always emit it
// to prevent shared caches from serving an ACAO-less response to allowed origins.
app.use((req, res, next) => {
  appendVaryHeader(res, 'Origin');
  next();
});
app.use(cors({ origin: corsOriginHandler }));
app.use(express.json({ limit: '16kb' }));

const PORT =
  process.env.PORT !== undefined && process.env.PORT !== ''
    ? Number(process.env.PORT)
    : 3000;

const io = new Server(server, {
  maxHttpBufferSize: 32 * 1024,
  allowRequest: (req, callback) => {
    callback(null, isAllowedOrigin(req.headers.origin));
  },
  cors: {
    origin: corsOriginHandler,
    methods: ['GET', 'POST']
  }
});

// Register WebSocket handlers
io.on('connection', (socket) => {
  registerSocketHandlers(io, socket);
});

// API health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: Date.now() });
});

// API network info endpoint (returns host LAN IP for mobile clients on allowed origins)
app.get('/api/network-info', (req, res) => {
  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin)) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }
  const boundPort = server.address() && typeof server.address() === 'object'
    ? server.address().port
    : PORT;
  res.json({
    localIp: getLocalIpAddress(),
    port: boundPort
  });
});

// Return JSON 404 for unknown /api and /api/* endpoints before SPA catch-all
app.all(['/api', '/api/*'], (req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

// Serve frontend in production if built
const clientDistPath = path.join(__dirname, '../client/dist');
const clientAssetsPath = path.join(clientDistPath, 'assets');
app.use(
  express.static(clientDistPath, {
    setHeaders: (res, filePath) => {
      const relToAssets = path.relative(clientAssetsPath, filePath);
      if (relToAssets && !relToAssets.startsWith('..') && !path.isAbsolute(relToAssets)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else if (path.basename(filePath) === 'index.html') {
        res.setHeader('Cache-Control', 'no-cache');
      }
    }
  })
);

app.get('*', (req, res) => {
  const indexPath = path.join(clientDistPath, 'index.html');
  res.setHeader('Cache-Control', 'no-cache');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath, { cacheControl: false });
  } else {
    res.send('Imposter Game Server is running. Start the client dev server via "npm run dev:client" or build client.');
  }
});

// Centralized JSON error middleware (prevents HTML stack traces on malformed JSON)
app.use((err, req, res, _next) => {
  if (
    err &&
    (err.type === 'entity.parse.failed' ||
      (err instanceof SyntaxError && err.status === 400 && 'body' in err))
  ) {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return res.status(413).json({ error: 'Payload too large' });
  }
  return res.status(err?.status || 500).json({ error: 'Internal server error' });
});

server.listen(PORT, '0.0.0.0', () => {
  const boundPort = server.address() && typeof server.address() === 'object'
    ? server.address().port
    : PORT;
  const localIp = getLocalIpAddress();
  console.log(`🎮 Imposter Game Server running at:`);
  console.log(`   - Local:  http://localhost:${boundPort}`);
  if (localIp && localIp !== 'localhost') {
    console.log(`   - Network: http://${localIp}:${boundPort}`);
  }
});

let isShuttingDown = false;
async function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  const safetyTimer = setTimeout(() => {
    console.error(`Forced exit after shutdown timeout on ${signal}`);
    process.exit(1);
  }, 5000);
  if (safetyTimer.unref) safetyTimer.unref();

  clearPendingBroadcasts();

  try {
    await new Promise((resolve) => {
      if (typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }
      const forceConnTimer = setTimeout(() => {
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
      }, 1000);
      if (forceConnTimer.unref) forceConnTimer.unref();

      io.close(() => {
        clearTimeout(forceConnTimer);
        if (server.listening) {
          server.close(() => resolve());
        } else {
          resolve();
        }
      });
    });
  } catch (err) {
    console.error(`Error closing server on ${signal}:`, err.message);
  }

  try {
    await roomManager.flushCustomQuestions();
  } catch (err) {
    console.error(`Error flushing custom questions on ${signal}:`, err.message);
  }

  clearTimeout(safetyTimer);
  process.exit(0);
}

process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.once('SIGINT', () => gracefulShutdown('SIGINT'));
