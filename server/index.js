const express = require('express');
const http = require('http');
const fs = require('fs');
const { Server } = require('socket.io');
const path = require('path');
const cors = require('cors');
const { registerSocketHandlers } = require('./socketHandlers');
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

// Restrict CORS to configured CORS_ORIGIN allowlist, or localhost/private LAN origins by default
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
app.use(express.static(clientDistPath));

app.get('*', (req, res) => {
  const indexPath = path.join(clientDistPath, 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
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
