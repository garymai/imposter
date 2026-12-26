'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const VISUAL_PORT = process.env.VISUAL_PORT || '3107';
const VISUAL_CONTROL_PORT = Number(process.env.VISUAL_CONTROL_PORT || '3108');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imposter-visual-'));
const tmpQuestionsPath = path.join(tmpDir, 'custom_questions.json');
fs.writeFileSync(tmpQuestionsPath, '[]', 'utf-8');

let cleaned = false;
function cleanupTmp() {
  if (cleaned) return;
  cleaned = true;
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors on exit
  }
}

process.on('exit', cleanupTmp);
process.on('SIGINT', () => {
  cleanupTmp();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanupTmp();
  process.exit(0);
});

// Deterministic Mulberry32 PRNG (test-only; never touches production server code)
function createMulberry32(initialSeed) {
  let a = initialSeed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let currentSeed = 1337;
let prng = createMulberry32(currentSeed);
Math.random = () => prng();

process.env.PORT = VISUAL_PORT;
process.env.CUSTOM_QUESTIONS_PATH = tmpQuestionsPath;
process.env.SOCKET_EVENT_MAX_PER_5S = '10000';
process.env.CREATE_ROOM_MAX_PER_MINUTE = '10000';
process.env.JOIN_ROOM_MAX_PER_MINUTE = '10000';
process.env.JOIN_ROOM_FAIL_MAX_PER_MINUTE = '10000';

const networkUtils = require('../../server/networkUtils');
networkUtils.getLocalIpAddress = () => '192.168.1.50';

const roomManager = require('../../server/roomManager');
require('../../server/index.js');

const controlServer = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${VISUAL_CONTROL_PORT}`);
  if (req.method === 'POST' && reqUrl.pathname === '/reset') {
    const rawSeed = reqUrl.searchParams.get('seed');
    const parsedSeed = rawSeed !== null && rawSeed !== '' ? Number(rawSeed) : 1337;
    currentSeed = Number.isFinite(parsedSeed) ? (parsedSeed >>> 0) : 1337;

    for (const code of [...roomManager.rooms.keys()]) {
      roomManager.evictRoom(code);
    }
    roomManager.persistentCustomQuestions = [];
    fs.writeFileSync(tmpQuestionsPath, '[]', 'utf-8');
    prng = createMulberry32(currentSeed);

    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, seed: currentSeed }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

controlServer.listen(VISUAL_CONTROL_PORT, '127.0.0.1', () => {
  console.log(`Visual test control server ready at http://127.0.0.1:${VISUAL_CONTROL_PORT}`);
});
