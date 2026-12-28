'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');

let socketIoClientPath;
try {
  socketIoClientPath = require.resolve('socket.io-client', {
    paths: [__dirname, path.join(__dirname, '../client/node_modules')]
  });
} catch {
  socketIoClientPath = 'socket.io-client';
}
const { io: ClientIO } = require(socketIoClientPath);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isExecutableFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findBrowserExecutable() {
  if (process.env.BROWSER_PATH) {
    const explicit = process.env.BROWSER_PATH.trim();
    if (explicit && isExecutableFile(explicit)) {
      return explicit;
    }
    throw new Error(`BROWSER_PATH was set to "${explicit}" but no executable was found there.`);
  }

  const pathEnv = process.env.PATH || '';
  const pathDirs = pathEnv.split(path.delimiter).filter(Boolean);
  const candidates =
    process.platform === 'win32'
      ? ['msedge.exe', 'chrome.exe', 'google-chrome.exe', 'chromium.exe', 'msedge', 'google-chrome', 'chromium']
      : ['msedge', 'google-chrome', 'chromium', 'chromium-browser', 'chrome'];

  for (const dir of pathDirs) {
    for (const bin of candidates) {
      const full = path.join(dir, bin);
      if (isExecutableFile(full)) return full;
    }
  }

  const fallbacks = [];
  if (process.platform === 'win32') {
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const localApp = process.env.LOCALAPPDATA || '';
    fallbacks.push(
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe')
    );
    if (localApp) {
      fallbacks.push(
        path.join(localApp, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe')
      );
    }
  } else if (process.platform === 'darwin') {
    fallbacks.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    );
  } else {
    fallbacks.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium'
    );
  }

  for (const candidate of fallbacks) {
    if (isExecutableFile(candidate)) return candidate;
  }

  throw new Error(
    'No headless Chromium/Chrome/Edge browser found. Set BROWSER_PATH to a browser executable.'
  );
}

// Minimal RFC 6455 WebSocket client (zero dependencies, Node 20+ compatible)
class MinimalWsClient {
  constructor(socket, initialBuffer) {
    this.socket = socket;
    this.buffer = initialBuffer && initialBuffer.length ? Buffer.from(initialBuffer) : Buffer.alloc(0);
    this.closed = false;
    this.messageHandlers = [];
    this.closeHandlers = [];
    this.fragmentOpcode = null;
    this.fragmentChunks = [];

    socket.on('data', (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this._drainFrames();
    });
    socket.on('error', () => {
      this._emitClose();
    });
    socket.on('close', () => {
      this._emitClose();
    });

    if (this.buffer.length > 0) {
      setImmediate(() => this._drainFrames());
    }
  }

  static connect(wsUrl, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const parsed = new URL(wsUrl);
      if (parsed.protocol !== 'ws:') {
        return reject(new Error(`Unsupported WebSocket protocol: ${parsed.protocol}`));
      }
      const key = crypto.randomBytes(16).toString('base64');
      const expectedAccept = crypto
        .createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');

      const req = http.request({
        hostname: parsed.hostname,
        port: Number(parsed.port) || 80,
        path: `${parsed.pathname}${parsed.search}`,
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': key
        }
      });

      const timer = setTimeout(() => {
        req.destroy();
        reject(new Error(`WebSocket connect timeout for ${wsUrl}`));
      }, timeoutMs);

      req.on('upgrade', (res, socket, head) => {
        clearTimeout(timer);
        if (res.headers['sec-websocket-accept'] !== expectedAccept) {
          socket.destroy();
          return reject(new Error('Invalid Sec-WebSocket-Accept header'));
        }
        resolve(new MinimalWsClient(socket, head));
      });

      req.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      req.on('response', (res) => {
        clearTimeout(timer);
        reject(new Error(`Unexpected HTTP status ${res.statusCode} during WebSocket upgrade`));
      });

      req.end();
    });
  }

  onMessage(fn) {
    this.messageHandlers.push(fn);
  }

  onClose(fn) {
    this.closeHandlers.push(fn);
  }

  _emitClose() {
    if (this.closed) return;
    this.closed = true;
    for (const fn of this.closeHandlers) {
      try {
        fn();
      } catch {
        // Ignore close listener errors
      }
    }
  }

  _sendFrame(opcode, payloadBuf) {
    if (this.closed || this.socket.destroyed) return;
    const payload = payloadBuf || Buffer.alloc(0);
    const mask = crypto.randomBytes(4);
    let header;
    if (payload.length < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | payload.length;
    } else if (payload.length <= 0xffff) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    const masked = Buffer.allocUnsafe(payload.length);
    for (let i = 0; i < payload.length; i += 1) {
      masked[i] = payload[i] ^ mask[i & 3];
    }
    this.socket.write(Buffer.concat([header, mask, masked]));
  }

  sendText(str) {
    this._sendFrame(0x1, Buffer.from(str, 'utf8'));
  }

  close() {
    if (this.closed) return;
    try {
      this._sendFrame(0x8, Buffer.alloc(0));
    } catch {
      // Ignore write errors during shutdown
    }
    this._emitClose();
    try {
      this.socket.destroy();
    } catch {
      // Ignore destroy errors
    }
  }

  _drainFrames() {
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const isMasked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(Number.MAX_SAFE_INTEGER)) {
          this.close();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskLen = isMasked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + payloadLen) return;

      let payload = this.buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (isMasked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      }
      this.buffer = this.buffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        this.close();
        return;
      }
      if (opcode === 0x9) {
        this._sendFrame(0xa, payload);
        continue;
      }
      if (opcode === 0xa) {
        continue;
      }

      if (opcode === 0x0) {
        this.fragmentChunks.push(Buffer.from(payload));
        if (fin && this.fragmentOpcode === 0x1) {
          const text = Buffer.concat(this.fragmentChunks).toString('utf8');
          this.fragmentOpcode = null;
          this.fragmentChunks = [];
          this._deliverText(text);
        }
      } else if (!fin) {
        this.fragmentOpcode = opcode;
        this.fragmentChunks = [Buffer.from(payload)];
      } else if (opcode === 0x1) {
        this._deliverText(payload.toString('utf8'));
      }
    }
  }

  _deliverText(text) {
    for (const fn of this.messageHandlers) {
      fn(text);
    }
  }
}

class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();

    ws.onMessage((raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`CDP error (${entry.method}): ${msg.error.message || JSON.stringify(msg.error)}`));
        } else {
          entry.resolve(msg.result);
        }
      } else if (msg.method) {
        const handlers = this.eventHandlers.get(msg.method);
        if (handlers) {
          for (const h of handlers) h(msg.params || {});
        }
      }
    });

    ws.onClose(() => {
      for (const [, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`CDP connection closed while awaiting ${entry.method}`));
      }
      this.pending.clear();
    });
  }

  send(method, params = {}, timeoutMs = 15000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.sendText(JSON.stringify({ id, method, params }));
    });
  }

  on(method, handler) {
    if (!this.eventHandlers.has(method)) this.eventHandlers.set(method, []);
    this.eventHandlers.get(method).push(handler);
  }

  async eval(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise
    });
    if (res.exceptionDetails) {
      const detail =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Unknown evaluation exception';
      throw new Error(`Page eval failed: ${detail}`);
    }
    return res.result ? res.result.value : undefined;
  }

  async waitFor(expression, label, timeoutMs = 10000, pollMs = 50) {
    const deadline = Date.now() + timeoutMs;
    let lastErr = null;
    while (Date.now() < deadline) {
      try {
        const val = await this.eval(expression);
        if (val) return val;
      } catch (err) {
        lastErr = err;
      }
      await sleep(pollMs);
    }
    throw new Error(`Timed out waiting for ${label}${lastErr ? ` (last error: ${lastErr.message})` : ''}`);
  }

  async pressKey(key, code, windowsVirtualKeyCode, modifiers = 0) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode: windowsVirtualKeyCode,
      modifiers
    });
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode: windowsVirtualKeyCode,
      modifiers
    });
  }

  close() {
    this.ws.close();
  }
}

function httpRequest(port, reqPath, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, ...options },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })
        );
      }
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function httpGetJson(urlStr, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const req = http.get(urlStr, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (err) {
          reject(err);
        }
      });
    });
    const timer = setTimeout(() => {
      req.destroy();
      reject(new Error(`HTTP GET timeout: ${urlStr}`));
    }, timeoutMs);
    req.on('response', () => clearTimeout(timer));
    req.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function isAllowedOfflineFontError(text) {
  return (
    /fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(text) &&
    /failed to load|err_name_not_resolved|err_internet_disconnected|err_connection|network/i.test(text)
  );
}

function emitAck(socket, event, payload, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Ack timeout on ${event}`)), timeoutMs);
    socket.emit(event, payload, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

async function attachErrorCollectors(cdp, label, collector) {
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      window.__cspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        window.__cspViolations.push({
          blockedURI: e.blockedURI,
          effectiveDirective: e.effectiveDirective,
          violatedDirective: e.violatedDirective,
          sourceFile: e.sourceFile
        });
      });
    `
  });

  cdp.on('Runtime.exceptionThrown', (params) => {
    const desc =
      params.exceptionDetails?.exception?.description ||
      params.exceptionDetails?.text ||
      'Runtime exception';
    collector.exceptions.push(`[${label}] ${desc}`);
  });

  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (params.type !== 'error') return;
    const text = (params.args || [])
      .map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type))
      .join(' ');
    if (isAllowedOfflineFontError(text)) return;
    collector.consoleErrors.push(`[${label}] ${text}`);
  });

  cdp.on('Log.entryAdded', (params) => {
    const entry = params.entry;
    if (!entry || entry.level !== 'error') return;
    const combined = `${entry.text || ''} ${entry.url || ''}`;
    if (isAllowedOfflineFontError(combined)) return;
    collector.consoleErrors.push(`[${label}] ${combined.trim()}`);
  });
}

async function setViewportAndZoom(cdp, width, height, rootFontPx) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 2,
    mobile: width <= 500
  });
  await cdp.eval(`
    document.documentElement.style.fontSize = '${rootFontPx}px';
    new Promise((r) => {
      let done = false;
      const finish = () => { if (!done) { done = true; r(true); } };
      setTimeout(finish, 150);
      requestAnimationFrame(() => requestAnimationFrame(finish));
    });
  `);
}

async function assertNoHorizontalOverflow(cdp, label, checks = []) {
  const result = await cdp.eval(`(() => {
    const vw = window.innerWidth;
    const sw = document.documentElement.scrollWidth;
    const clipped = [];
    for (const selector of ${JSON.stringify(checks)}) {
      const el = document.querySelector(selector);
      if (!el) {
        clipped.push({ selector, missing: true });
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || rect.left < -1 || rect.right > vw + 1) {
        clipped.push({
          selector,
          left: Math.round(rect.left * 10) / 10,
          right: Math.round(rect.right * 10) / 10,
          width: Math.round(rect.width * 10) / 10,
          vw
        });
      }
    }
    return { vw, sw, clipped };
  })()`);
  assert.ok(
    result.sw <= result.vw + 1,
    `[${label}] horizontal overflow detected: scrollWidth=${result.sw} > innerWidth=${result.vw}`
  );
  assert.deepStrictEqual(
    result.clipped,
    [],
    `[${label}] clipped or missing controls: ${JSON.stringify(result.clipped)}`
  );
}

async function verifyModalFocusTrap(cdp, triggerSelector, dialogCloseSelector, label) {
  // Click trigger via DOM focus + click so activeElement starts on trigger
  await cdp.eval(`(() => {
    const btn = document.querySelector(${JSON.stringify(triggerSelector)});
    if (!btn) throw new Error('Missing modal trigger: ' + ${JSON.stringify(triggerSelector)});
    btn.focus();
    btn.click();
  })()`);

  await cdp.waitFor(
    `Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'))`,
    `${label} dialog open`
  );

  // Confirm initial focus is inside dialog
  const initiallyInside = await cdp.eval(`(() => {
    const dlg = document.querySelector('[role="dialog"][aria-modal="true"]');
    return Boolean(dlg && dlg.contains(document.activeElement));
  })()`);
  assert.strictEqual(initiallyInside, true, `[${label}] initial focus must move inside dialog`);

  // Close button exists & accessible
  const closeExists = await cdp.eval(
    `Boolean(document.querySelector(${JSON.stringify(dialogCloseSelector)}))`
  );
  assert.strictEqual(closeExists, true, `[${label}] close button must exist`);

  // Tab trap forward
  for (let i = 0; i < 12; i += 1) {
    await cdp.pressKey('Tab', 'Tab', 9, 0);
    const inside = await cdp.eval(`(() => {
      const dlg = document.querySelector('[role="dialog"][aria-modal="true"]');
      return Boolean(dlg && dlg.contains(document.activeElement));
    })()`);
    assert.strictEqual(inside, true, `[${label}] Tab #${i + 1} escaped modal focus trap`);
  }

  // Shift+Tab trap backward
  for (let i = 0; i < 12; i += 1) {
    await cdp.pressKey('Tab', 'Tab', 9, 8);
    const inside = await cdp.eval(`(() => {
      const dlg = document.querySelector('[role="dialog"][aria-modal="true"]');
      return Boolean(dlg && dlg.contains(document.activeElement));
    })()`);
    assert.strictEqual(inside, true, `[${label}] Shift+Tab #${i + 1} escaped modal focus trap`);
  }

  // Escape closes dialog and restores focus to trigger
  await cdp.pressKey('Escape', 'Escape', 27, 0);
  await cdp.waitFor(
    `!document.querySelector('[role="dialog"][aria-modal="true"]')`,
    `${label} dialog close on Escape`
  );
  await sleep(60);
  const restored = await cdp.eval(`(() => {
    const btn = document.querySelector(${JSON.stringify(triggerSelector)});
    return Boolean(btn && document.activeElement === btn);
  })()`);
  assert.strictEqual(restored, true, `[${label}] Escape must restore focus to trigger button`);
}

async function clickButtonByText(cdp, pattern, exact = false, timeoutMs = 8000) {
  const clicked = await cdp.waitFor(
    `(() => {
      const re = new RegExp(${JSON.stringify(pattern)}, 'i');
      const btns = Array.from(document.querySelectorAll('button')).filter((b) => !b.disabled);
      const target = btns.find((b) => {
        const t = (b.innerText || b.textContent || '').trim();
        return ${exact} ? t.toLowerCase() === ${JSON.stringify(pattern)}.toLowerCase() : re.test(t);
      });
      if (!target) return null;
      target.click();
      return (target.innerText || target.textContent || '').trim();
    })()`,
    `enabled button matching "${pattern}"`,
    timeoutMs,
    50
  );
  assert.ok(clicked, `Could not find enabled button matching "${pattern}"`);
  return clicked;
}

async function setInputValue(cdp, selector, value) {
  const ok = await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      || Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter && el instanceof HTMLInputElement) setter.call(el, ${JSON.stringify(value)});
    else {
      const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
      if (taSetter && el instanceof HTMLTextAreaElement) taSetter.call(el, ${JSON.stringify(value)});
      else el.value = ${JSON.stringify(value)};
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  assert.strictEqual(ok, true, `Missing input for selector ${selector}`);
}

async function main() {
  const startedAt = Date.now();
  const distDir = path.join(__dirname, '../client/dist');
  const distAssetsDir = path.join(distDir, 'assets');
  assert.ok(
    fs.existsSync(path.join(distDir, 'index.html')) && fs.existsSync(distAssetsDir),
    'client/dist must be built before running test_browser_e2e.js (run "npm run build")'
  );

  const browserPath = findBrowserExecutable();
  console.log(`🌐 Using headless browser: ${browserPath}`);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imposter_browser_e2e_'));
  const customQuestionsPath = path.join(tempDir, 'custom_questions.json');
  const browserProfileDir = path.join(tempDir, 'profile');
  fs.writeFileSync(customQuestionsPath, '[]', 'utf8');
  fs.mkdirSync(browserProfileDir, { recursive: true });

  let serverProc = null;
  let browserProc = null;
  let hostCdp = null;
  let imposterCdp = null;
  let browserCdp = null;
  const botSockets = [];
  const collector = { exceptions: [], consoleErrors: [] };

  try {
    // 1. Spawn production server on ephemeral PORT=0
    serverProc = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
      cwd: path.join(__dirname, '..'),
      env: {
        ...process.env,
        PORT: '0',
        CUSTOM_QUESTIONS_PATH: customQuestionsPath,
        SOCKET_EVENT_MAX_PER_5S: process.env.SOCKET_EVENT_MAX_PER_5S || '100'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let serverErr = '';
    serverProc.stderr.on('data', (d) => { serverErr += d.toString(); });
    const port = await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error(`Server startup timeout. stderr=${serverErr}`)), 10000);
      serverProc.stdout.on('data', (d) => {
        out += d.toString();
        const m = out.match(/http:\/\/localhost:(\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      serverProc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited early (${code}). stderr=${serverErr}`));
      });
    });
    const baseUrl = `http://127.0.0.1:${port}`;
    console.log(`📡 Browser E2E server listening at ${baseUrl}`);

    // 2. Verify live HTTP security headers, Cache-Control, and Content-Encoding (br/gzip)
    const assets = fs.readdirSync(distAssetsDir);
    const jsAsset = assets.find((f) => /^index-.*\.js$/.test(f));
    const cssAsset = assets.find((f) => /^index-.*\.css$/.test(f));
    assert.ok(jsAsset && cssAsset, 'Built index JS and CSS bundles must exist');

    const rootRaw = await httpRequest(port, '/');
    assert.strictEqual(rootRaw.status, 200);
    assert.strictEqual(rootRaw.headers['x-powered-by'], undefined, 'X-Powered-By must be disabled');
    assert.strictEqual(rootRaw.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(rootRaw.headers['x-frame-options'], 'DENY');
    assert.strictEqual(rootRaw.headers['referrer-policy'], 'no-referrer');
    assert.ok(
      typeof rootRaw.headers['content-security-policy'] === 'string' &&
      rootRaw.headers['content-security-policy'].includes("default-src 'self'") &&
      rootRaw.headers['content-security-policy'].includes("frame-ancestors 'none'"),
      'CSP header missing required directives'
    );
    assert.strictEqual(rootRaw.headers['cache-control'], 'no-cache');

    const spaRouteRes = await httpRequest(port, '/some-spa-route');
    assert.strictEqual(spaRouteRes.status, 200);
    assert.strictEqual(spaRouteRes.headers['cache-control'], 'no-cache');

    for (const apiPath of ['/api/health', '/api/network-info', '/api/does-not-exist']) {
      const apiRes = await httpRequest(port, apiPath);
      assert.strictEqual(apiRes.headers['cache-control'], 'no-store', `${apiPath} must send no-store`);
      assert.strictEqual(apiRes.headers['x-powered-by'], undefined);
    }

    for (const file of [jsAsset, cssAsset]) {
      const assetPath = `/assets/${file}`;
      const raw = await httpRequest(port, assetPath);
      const br = await httpRequest(port, assetPath, { headers: { 'Accept-Encoding': 'gzip, br' } });
      const gz = await httpRequest(port, assetPath, { headers: { 'Accept-Encoding': 'gzip, br;q=0' } });
      assert.strictEqual(raw.headers['cache-control'], 'public, max-age=31536000, immutable');
      assert.strictEqual(br.headers['content-encoding'], 'br');
      assert.strictEqual(gz.headers['content-encoding'], 'gzip');
      assert.ok(String(br.headers.vary || '').toLowerCase().includes('accept-encoding'));
      assert.ok(zlib.brotliDecompressSync(br.body).equals(raw.body));
      assert.ok(zlib.gunzipSync(gz.body).equals(raw.body));
    }
    console.log('✅ HTTP security, Cache-Control, and brotli/gzip compression headers verified');

    // 3. Launch headless browser and connect via raw RFC 6455 CDP WebSocket
    const browserArgs = [
      '--headless=new',
      '--disable-gpu',
      '--remote-debugging-port=0',
      `--user-data-dir=${browserProfileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-extensions',
      '--window-size=1280,900'
    ];
    if (process.platform === 'linux') {
      browserArgs.push('--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage');
    }
    browserArgs.push('about:blank');

    browserProc = spawn(browserPath, browserArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
    let browserErr = '';
    const debugWsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Browser CDP startup timeout. stderr=${browserErr}`)),
        15000
      );
      browserProc.stderr.on('data', (d) => {
        browserErr += d.toString();
        const m = browserErr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      browserProc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Browser exited early (${code}). stderr=${browserErr}`));
      });
    });

    const debugPort = Number(new URL(debugWsUrl).port);
    browserCdp = new CdpSession(await MinimalWsClient.connect(debugWsUrl));

    const targets = await httpGetJson(`http://127.0.0.1:${debugPort}/json/list`);
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    assert.ok(pageTarget && pageTarget.webSocketDebuggerUrl, 'No CDP page target found');
    hostCdp = new CdpSession(await MinimalWsClient.connect(pageTarget.webSocketDebuggerUrl));
    await attachErrorCollectors(hostCdp, 'host', collector);
    await hostCdp.send('Page.navigate', { url: baseUrl });
    await hostCdp.waitFor(
      `document.body && /Host Game/i.test(document.body.innerText)`,
      'Home screen load'
    );

    // Verify Join form field order (#lobby-room-code below nickname and avatar)
    const joinOrder = await hostCdp.eval(`(() => {
      const nameTop = document.querySelector('#lobby-player-name')?.getBoundingClientRect().top ?? -1;
      const avatarTop = document.querySelector('#lobby-avatar-label')?.getBoundingClientRect().top ?? -1;
      const codeTop = document.querySelector('#lobby-room-code')?.getBoundingClientRect().top ?? -1;
      return { nameTop, avatarTop, codeTop };
    })()`);
    assert.ok(
      joinOrder.nameTop > 0 && joinOrder.avatarTop > joinOrder.nameTop && joinOrder.codeTop > joinOrder.avatarTop,
      `Expected Join field order name < avatar < roomCode, got ${JSON.stringify(joinOrder)}`
    );

    // 4. Create room as browser Host
    await clickButtonByText(hostCdp, 'Host Game', true);
    await setInputValue(hostCdp, 'input[placeholder="Enter your name"]', 'BrowserHost');
    await clickButtonByText(hostCdp, 'Create Room', true);
    const roomCode = await hostCdp.waitFor(`(() => {
      if (!document.querySelector('button[aria-label="Show QR code"]')) return null;
      const raw = sessionStorage.getItem('imposter_session');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && /^[A-Z]{4}$/.test(parsed.roomCode) ? parsed.roomCode : null;
    })()`, 'Lobby room code');
    assert.match(roomCode, /^[A-Z]{4}$/);
    console.log(`✅ Browser host created room ${roomCode}`);

    // 5. Connect 23 socket.io-client bots (24 players total)
    const botStates = new Map();
    const createBot = () =>
      new Promise((resolve, reject) => {
        const client = ClientIO(baseUrl, { transports: ['websocket'] });
        botSockets.push(client);
        client.on('room_state', (s) => botStates.set(client, s));
        const timer = setTimeout(() => reject(new Error('Bot connect timeout')), 5000);
        client.once('connect', () => {
          clearTimeout(timer);
          resolve(client);
        });
      });

    for (let i = 1; i <= 23; i += 1) {
      const bot = await createBot();
      const jr = await emitAck(bot, 'join_room', {
        roomCode,
        playerName: `Bot${i}`,
        avatar: '🐶'
      });
      assert.ok(jr && jr.success, `Bot${i} join failed: ${JSON.stringify(jr)}`);
      botStates.set(bot, jr.state);
    }

    await hostCdp.waitFor(
      `/Joined Players \\(24\\)/i.test(document.body.innerText)`,
      'All 24 players in Lobby DOM'
    );
    await hostCdp.eval(`(() => {
      const btn = document.querySelector('button[aria-label="4 imposters"]');
      if (!btn) throw new Error('Missing 4 imposters button');
      btn.click();
    })()`);
    await sleep(100);

    // 6. Verify QRCodeModal canvas, ARIA, focus trap & Escape focus restoration
    await verifyModalFocusTrap(
      hostCdp,
      'button[aria-label="Show QR code"]',
      'button[aria-label="Close QR code modal"]',
      'QRCodeModal'
    );
    // Re-open briefly to verify canvas dimensions
    await hostCdp.eval(`document.querySelector('button[aria-label="Show QR code"]').click()`);
    const qrCanvas = await hostCdp.waitFor(`(() => {
      const c = document.querySelector('[role="dialog"] canvas');
      return c && c.width > 0 && c.height > 0 ? { w: c.width, h: c.height } : null;
    })()`, 'QRCodeModal canvas render');
    assert.ok(qrCanvas.w > 0 && qrCanvas.h > 0);
    await hostCdp.pressKey('Escape', 'Escape', 27, 0);
    await hostCdp.waitFor(
      `!document.querySelector('[role="dialog"][aria-modal="true"]')`,
      'QRCodeModal close'
    );
    console.log(`✅ QRCodeModal canvas (${qrCanvas.w}×${qrCanvas.h}), ARIA, focus trap & Escape restore verified`);

    // 7. Verify Lobby zoom reflow (375×812 & 320×568 at 150% / 200%)
    for (const [w, h, px] of [
      [375, 812, 16],
      [375, 812, 24],
      [320, 568, 24],
      [320, 568, 32]
    ]) {
      await setViewportAndZoom(hostCdp, w, h, px);
      await assertNoHorizontalOverflow(hostCdp, `Lobby ${w}x${h} @ ${px}px`, [
        'button[aria-label="Show QR code"]',
        'button[aria-label="Leave room"]'
      ]);
    }
    await setViewportAndZoom(hostCdp, 1280, 900, 16);

    // 8. Classic Mode 24p / 4-imposter hybrid E2E
    // Verify Imposter Clue Hint slider + Lobby avatar editing + (You) pinned at index 0
    await hostCdp.waitFor(`Boolean(document.querySelector('#lobby-imposter-hint'))`, 'Imposter Clue Hint slider visible');
    const youFirstInLobby = await hostCdp.eval(`(() => {
      const heading = Array.from(document.querySelectorAll('h2')).find(h => /Joined Players/i.test(h.innerText));
      const firstCard = heading?.nextElementSibling?.firstElementChild;
      return firstCard ? firstCard.innerText : '';
    })()`);
    assert.match(youFirstInLobby, /BrowserHost/, '(You) must be pinned at index 0 in Lobby player list');

    // Multi-select Word Categories checkboxes: All = all checked, uncheck/recheck, Clear -> 0 checked & Start disabled, 320@200% zoom check
    const getWordCheckboxStates = () => hostCdp.eval(`(() => {
      const fs = Array.from(document.querySelectorAll('fieldset')).find(f => /Word Categories/i.test(f.innerText || ''));
      const out = {};
      for (const lbl of fs.querySelectorAll('label')) {
        const key = (lbl.innerText || '').trim().replace(/^\\S+\\s*/, '');
        out[key] = Boolean(lbl.querySelector('input[type="checkbox"]')?.checked);
      }
      return out;
    })()`);
    const toggleWordCheckbox = async (labelText) => {
      await hostCdp.eval(`(() => {
        const fs = Array.from(document.querySelectorAll('fieldset')).find(f => /Word Categories/i.test(f.innerText || ''));
        const lbl = Array.from(fs.querySelectorAll('label')).find(l => (l.innerText || '').includes(${JSON.stringify(labelText)}));
        if (!lbl) throw new Error('Word category label not found: ' + ${JSON.stringify(labelText)});
        const input = lbl.querySelector('input[type="checkbox"]');
        if (!input) throw new Error('Checkbox missing for: ' + ${JSON.stringify(labelText)});
        input.click();
      })()`);
    };
    const clickWordHeaderButton = async (labelRegexSource) => {
      await hostCdp.eval(`(() => {
        const fs = Array.from(document.querySelectorAll('fieldset')).find(f => /Word Categories/i.test(f.innerText || ''));
        const re = new RegExp(${JSON.stringify(labelRegexSource)}, 'i');
        const btn = Array.from(fs.querySelectorAll('button')).find(b => re.test(b.innerText || ''));
        if (!btn) throw new Error('Word Categories button not found: ' + ${JSON.stringify(labelRegexSource)});
        btn.click();
      })()`);
    };
    // Default All (10) must show ALL 10 checkboxes checked
    const initialWordStates = await getWordCheckboxStates();
    assert.strictEqual(Object.keys(initialWordStates).length, 10, `Expected 10 word categories, got ${JSON.stringify(initialWordStates)}`);
    assert.ok(Object.values(initialWordStates).every(Boolean), `All 10 word categories must be checked in All mode: ${JSON.stringify(initialWordStates)}`);

    // Unchecking one shows 9 of 10 selected, re-checking keeps ALL 10 checked
    await toggleWordCheckbox('Jobs & Occupations');
    await hostCdp.waitFor(`/9 of 10 selected/i.test(document.body.innerText)`, 'Word category badge shows 9 of 10 selected');
    const afterUncheckOne = await getWordCheckboxStates();
    assert.strictEqual(Object.values(afterUncheckOne).filter(Boolean).length, 9, '9 of 10 word categories must remain checked');
    await toggleWordCheckbox('Jobs & Occupations');
    await hostCdp.waitFor(`/All \\(10\\)/i.test(document.body.innerText)`, 'Word category badge returns to All (10)');
    const afterRecheckAll = await getWordCheckboxStates();
    assert.ok(Object.values(afterRecheckAll).every(Boolean), `Re-checking last word category must keep ALL 10 checked: ${JSON.stringify(afterRecheckAll)}`);

    // Clear -> 0 of 10 selected & Start Game disabled
    await clickWordHeaderButton('^Clear$');
    await hostCdp.waitFor(`/0 of 10 selected/i.test(document.body.innerText)`, 'Word category badge shows 0 of 10 selected');
    const startDisabledWhenCleared = await hostCdp.eval(`Boolean(Array.from(document.querySelectorAll('button')).find(b => /Start Game/i.test(b.innerText || ''))?.disabled)`);
    assert.strictEqual(startDisabledWhenCleared, true, 'Start Game must be disabled when 0 word categories are selected');
    assert.strictEqual(Object.values(await getWordCheckboxStates()).filter(Boolean).length, 0, '0 word categories must be checked after Clear');

    await toggleWordCheckbox('Food & Drinks');
    await toggleWordCheckbox('Animals');
    await hostCdp.waitFor(
      `/2 of 10 selected/i.test(document.body.innerText)`,
      'Word category count badge shows 2 of 10 selected'
    );
    const bothWordsChecked = await hostCdp.eval(`(() => {
      const checked = (txt) => Boolean(Array.from(document.querySelectorAll('fieldset label')).find(l => (l.innerText || '').includes(txt))?.querySelector('input')?.checked);
      return { food: checked('Food & Drinks'), animals: checked('Animals') };
    })()`);
    assert.deepStrictEqual(bothWordsChecked, { food: true, animals: true }, 'Both Food & Drinks and Animals must stay checked');
    await setViewportAndZoom(hostCdp, 320, 568, 32);
    await assertNoHorizontalOverflow(hostCdp, 'Lobby Word Categories 320x568 @ 32px', [
      'button[aria-label="Leave room"]'
    ]);
    await setViewportAndZoom(hostCdp, 1280, 900, 16);
    await clickWordHeaderButton('Select All');
    await hostCdp.waitFor(
      `/All \\(10\\)/i.test(document.body.innerText)`,
      'Word category count badge reset to All (10)'
    );
    assert.ok(Object.values(await getWordCheckboxStates()).every(Boolean), 'Select All must check all 6 word categories');

    // Customize Host avatar in Lobby (test #4 precision, #2 live room_state draft safety, #7a/b capture & ink cap, #1 320@200% modal scroll)
    await hostCdp.eval(`document.querySelector('button[aria-label="Customize avatar"]').click()`);
    await hostCdp.waitFor(`Boolean(document.querySelector('[data-testid="avatar-draw-stage"]'))`, 'AvatarCustomizerModal open');

    // #4: Pointer down at exact inner avatar box top-left must paint near (0,0) with no border/padding drift
    await hostCdp.eval(`(() => {
      const stage = document.querySelector('[data-testid="avatar-draw-stage"]');
      const inner = document.querySelector('[data-testid="avatar-draw-inner"]');
      const ir = inner.getBoundingClientRect();
      const mk = (type, x, y) => new PointerEvent(type, { bubbles: true, pointerId: 4, button: 0, clientX: x, clientY: y });
      stage.dispatchEvent(mk('pointerdown', ir.left, ir.top));
      stage.dispatchEvent(mk('pointerup', ir.left, ir.top));
    })()`);
    const topLeftAlpha = await hostCdp.waitFor(`(() => {
      const canvas = document.querySelector('[data-testid="avatar-draw-canvas"]');
      if (!canvas) return null;
      const ctx = canvas.getContext('2d');
      const data = ctx.getImageData(0, 0, 6, 6).data;
      let maxA = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > maxA) maxA = data[i];
      const farA = ctx.getImageData(12, 12, 1, 1).data[3];
      return maxA > 0 ? { maxA, farA } : null;
    })()`, 'Top-left tap pixels rendered on canvas');
    assert.ok(
      topLeftAlpha.maxA > 0 && topLeftAlpha.farA === 0,
      `Expected inner-box mapped top-left tap near (0,0) and empty at (12,12), got ${JSON.stringify(topLeftAlpha)}`
    );
    await clickButtonByText(hostCdp, 'Clear', true);

    // #7a: lostpointercapture + mouse buttons===0 must not keep drawing
    await hostCdp.eval(`(() => {
      const stage = document.querySelector('[data-testid="avatar-draw-stage"]');
      const inner = document.querySelector('[data-testid="avatar-draw-inner"]');
      const ir = inner.getBoundingClientRect();
      stage.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 9, button: 0, pointerType: 'mouse', buttons: 1, clientX: ir.left + ir.width * 0.2, clientY: ir.top + ir.height * 0.2 }));
      stage.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 9 }));
      stage.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 9, pointerType: 'mouse', buttons: 0, clientX: ir.left + ir.width * 0.8, clientY: ir.top + ir.height * 0.8 }));
    })()`);
    await sleep(60);
    const stickyAlpha = await hostCdp.eval(`(() => {
      const ctx = document.querySelector('[data-testid="avatar-draw-canvas"]').getContext('2d');
      return { mid: ctx.getImageData(64, 64, 1, 1).data[3], end: ctx.getImageData(102, 102, 1, 1).data[3] };
    })()`);
    assert.deepStrictEqual(
      stickyAlpha,
      { mid: 0, end: 0 },
      `lostpointercapture must end active stroke so subsequent mouse moves with buttons=0 do not draw: ${JSON.stringify(stickyAlpha)}`
    );
    await clickButtonByText(hostCdp, 'Clear', true);

    // Unlimited strokes & points: 30 strokes + 80-step drag with zero cap alerts, working Undo & Clear
    const countNonEmptyPixels = () => hostCdp.eval(`(() => {
      const c = document.querySelector('[data-testid="avatar-draw-canvas"]');
      if (!c) return 0;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let count = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) count += 1;
      return count;
    })()`);
    await hostCdp.eval(`(() => {
      const stage = document.querySelector('[data-testid="avatar-draw-stage"]');
      const inner = document.querySelector('[data-testid="avatar-draw-inner"]');
      const ir = inner.getBoundingClientRect();
      // 80-step drag across the middle
      stage.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 12, button: 0, clientX: ir.left + ir.width * 0.05, clientY: ir.top + ir.height * 0.48 }));
      for (let i = 1; i <= 80; i += 1) {
        const frac = 0.05 + (i / 80) * 0.9;
        stage.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 12, clientX: ir.left + ir.width * frac, clientY: ir.top + ir.height * 0.48 }));
      }
      stage.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 12 }));
      // 30 additional distinct strokes (with last stroke isolated near bottom for Undo assertion)
      for (let s = 0; s < 30; s += 1) {
        const pid = 20 + s;
        const yFrac = s === 29 ? 0.92 : (0.08 + ((s % 5) * 0.07));
        const xFrac = s === 29 ? 0.15 : (0.1 + (Math.floor(s / 5) * 0.13));
        const sx = ir.left + ir.width * xFrac;
        const sy = ir.top + ir.height * yFrac;
        const ex = s === 29 ? ir.left + ir.width * 0.85 : sx + ir.width * 0.06;
        stage.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: pid, button: 0, clientX: sx, clientY: sy }));
        stage.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: pid, clientX: ex, clientY: sy }));
        stage.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: pid }));
      }
    })()`);
    const unlimitedCheck = await hostCdp.eval(`(() => {
      const alertEl = document.querySelector('[role="dialog"] [role="alert"]');
      const txt = document.querySelector('[role="dialog"]')?.innerText || '';
      const ctx = document.querySelector('[data-testid="avatar-draw-canvas"]').getContext('2d');
      return {
        alert: alertEl ? alertEl.innerText : null,
        hasUnlimitedCopy: /Unlimited strokes/i.test(txt),
        dragMidAlpha: ctx.getImageData(64, Math.round(128 * 0.48), 1, 1).data[3],
        dragEndAlpha: ctx.getImageData(Math.round(128 * 0.92), Math.round(128 * 0.48), 1, 1).data[3]
      };
    })()`);
    assert.strictEqual(unlimitedCheck.alert, null, `Unlimited drawing must show no cap alert, got ${JSON.stringify(unlimitedCheck)}`);
    assert.ok(unlimitedCheck.hasUnlimitedCopy, 'Modal helper copy must say Unlimited strokes');
    assert.ok(unlimitedCheck.dragMidAlpha > 0 && unlimitedCheck.dragEndAlpha > 0, `80-step drag must paint across canvas: ${JSON.stringify(unlimitedCheck)}`);
    const pixelsBeforeUndo = await countNonEmptyPixels();
    await clickButtonByText(hostCdp, 'Undo', true);
    const pixelsAfterUndo = await countNonEmptyPixels();
    assert.ok(
      pixelsAfterUndo > 0 && pixelsAfterUndo < pixelsBeforeUndo,
      `Undo must remove only the last stroke: before=${pixelsBeforeUndo}, after=${pixelsAfterUndo}`
    );
    await clickButtonByText(hostCdp, 'Clear', true);
    assert.strictEqual(await countNonEmptyPixels(), 0, 'Clear must wipe all canvas pixels to transparent');

    // Pen-size slider replaces S/M/L buttons and scales painted stroke diameter
    const brushSliderMeta = await hostCdp.eval(`(() => {
      const s = document.querySelector('#avatar-brush-size');
      return s
        ? {
            type: s.type,
            min: s.min,
            max: s.max,
            value: s.value,
            hasLegacyS: Boolean(document.querySelector('[aria-label="Brush size S"]'))
          }
        : null;
    })()`);
    assert.deepStrictEqual(
      brushSliderMeta,
      { type: 'range', min: '1', max: '16', value: '4', hasLegacyS: false },
      `Unexpected pen-size slider state: ${JSON.stringify(brushSliderMeta)}`
    );
    const setBrushSize = async (size) => {
      await hostCdp.eval(`(() => {
        const s = document.querySelector('#avatar-brush-size');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(s, ${JSON.stringify(String(size))});
        s.dispatchEvent(new Event('input', { bubbles: true }));
        s.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await hostCdp.waitFor(
        `document.querySelector('#avatar-brush-size')?.value === ${JSON.stringify(String(size))}`,
        `Brush size slider updated to ${size}`
      );
    };
    const tapCanvasCenter = async (pid) => {
      await hostCdp.eval(`(() => {
        const stage = document.querySelector('[data-testid="avatar-draw-stage"]');
        const inner = document.querySelector('[data-testid="avatar-draw-inner"]');
        const ir = inner.getBoundingClientRect();
        const cx = ir.left + ir.width * 0.5;
        const cy = ir.top + ir.height * 0.5;
        stage.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: ${pid}, button: 0, clientX: cx, clientY: cy }));
        stage.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: ${pid}, clientX: cx, clientY: cy }));
      })()`);
    };
    await setBrushSize(2);
    await tapCanvasCenter(60);
    const smallPx = await countNonEmptyPixels();
    await clickButtonByText(hostCdp, 'Clear', true);
    await setBrushSize(14);
    await tapCanvasCenter(61);
    const largePx = await countNonEmptyPixels();
    assert.ok(
      smallPx > 0 && largePx > smallPx * 4,
      `Expected size 14 dot (${largePx}px) to be >4x larger than size 2 dot (${smallPx}px)`
    );
    await setBrushSize(4);
    await clickButtonByText(hostCdp, 'Clear', true);

    // #2: Unsaved hat & canvas drawing draft must survive live Lobby room_state updates
    await hostCdp.eval(`document.querySelector('button[aria-label="Horns accessory"]').click()`);
    await hostCdp.eval(`(() => {
      const stage = document.querySelector('[data-testid="avatar-draw-stage"]');
      const r = stage.getBoundingClientRect();
      const mk = (type, x, y) => new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, clientX: r.left + r.width * x, clientY: r.top + r.height * y });
      stage.dispatchEvent(mk('pointerdown', 0.25, 0.3));
      stage.dispatchEvent(mk('pointermove', 0.5, 0.6));
      stage.dispatchEvent(mk('pointermove', 0.75, 0.3));
      stage.dispatchEvent(mk('pointerup', 0.75, 0.3));
    })()`);
    const liveUpdateRes = await emitAck(botSockets[0], 'update_avatar', {
      avatar: '🐱',
      avatarCustom: { hat: 'crown', drawing: null }
    });
    assert.ok(liveUpdateRes && liveUpdateRes.success, 'Bot live avatar update must succeed');
    await sleep(250);
    const draftSurvived = await hostCdp.eval(`(() => {
      const hornsPressed = document.querySelector('button[aria-label="Horns accessory"]')?.getAttribute('aria-pressed') === 'true';
      const c = document.querySelector('[data-testid="avatar-draw-canvas"]');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let nonEmpty = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) nonEmpty += 1;
      return { hornsPressed, nonEmpty };
    })()`);
    assert.ok(
      draftSurvived.hornsPressed && draftSurvived.nonEmpty > 0,
      `Draft must survive live Lobby room_state, got ${JSON.stringify(draftSurvived)}`
    );

    // #1: AvatarCustomizerModal 320x568@200% reflow — no dialog overflow, no stage/Clear clip, no footer overlap
    await setViewportAndZoom(hostCdp, 320, 568, 32);
    await assertNoHorizontalOverflow(hostCdp, 'AvatarCustomizerModal 320x568 @ 32px', [
      'button[aria-label="Close customize avatar modal"]'
    ]);
    const modalLayout320 = await hostCdp.eval(`(() => {
      const dlg = document.querySelector('[role="dialog"][aria-modal="true"]');
      const stage = document.querySelector('[data-testid="avatar-draw-stage"]');
      const clearBtn = Array.from(dlg.querySelectorAll('button')).find(b => /Clear/i.test(b.innerText || ''));
      const saveBtn = Array.from(dlg.querySelectorAll('button')).find(b => /Save Avatar/i.test(b.innerText || ''));
      const dr = dlg.getBoundingClientRect();
      const sr = stage.getBoundingClientRect();
      const cr = clearBtn.getBoundingClientRect();
      const fr = saveBtn.closest('div').getBoundingClientRect();
      return {
        dlgOverflow: Math.round(dlg.scrollWidth - dlg.clientWidth),
        stageRightOverflow: Math.round(sr.right - dr.right),
        clearRightOverflow: Math.round(cr.right - dr.right),
        footerOverlapsStage: Math.round(sr.bottom - fr.top)
      };
    })()`);
    assert.ok(modalLayout320.dlgOverflow <= 1, `AvatarCustomizerModal overflowed horizontally: ${JSON.stringify(modalLayout320)}`);
    assert.ok(modalLayout320.stageRightOverflow <= 1, `Drawing stage overflowed dialog: ${JSON.stringify(modalLayout320)}`);
    assert.ok(modalLayout320.clearRightOverflow <= 1, `Clear button overflowed dialog: ${JSON.stringify(modalLayout320)}`);
    assert.ok(modalLayout320.footerOverlapsStage <= 1, `Footer overlapped drawing stage: ${JSON.stringify(modalLayout320)}`);
    await setViewportAndZoom(hostCdp, 1280, 900, 16);

    // R24 regression #2: Save + immediate reopen (before 20ms coalesced room_state) must show fresh saved hat & raster drawing, including null clear
    await hostCdp.eval(`document.querySelector('button[aria-label="Wizard accessory"]').click()`);
    await hostCdp.eval(`(() => {
      window.__r24ReopenDone = false;
      const obs = new MutationObserver(() => {
        if (!document.querySelector('[role="dialog"][aria-modal="true"]')) {
          obs.disconnect();
          window.__r24ReopenDone = true;
          document.querySelector('button[aria-label="Customize avatar"]')?.click();
        }
      });
      obs.observe(document.body, { childList: true, subtree: true });
    })()`);
    await clickButtonByText(hostCdp, 'Save Avatar');
    await hostCdp.waitFor(
      `window.__r24ReopenDone && Boolean(document.querySelector('[data-testid="avatar-draw-stage"]'))`,
      'AvatarCustomizerModal immediate reopen after Wizard save'
    );
    const wizardFresh = await hostCdp.waitFor(`(() => {
      const wizardPressed = document.querySelector('button[aria-label="Wizard accessory"]')?.getAttribute('aria-pressed') === 'true';
      const c = document.querySelector('[data-testid="avatar-draw-canvas"]');
      if (!c) return null;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let nonEmpty = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) nonEmpty += 1;
      return wizardPressed && nonEmpty > 0 ? { wizardPressed, nonEmpty } : null;
    })()`, 'Saved Wizard hat and drawing reloaded on immediate reopen');
    assert.ok(wizardFresh.wizardPressed && wizardFresh.nonEmpty > 0);

    // Also test clearing hat + drawing to null -> immediate reopen -> must stay None / 0 painted pixels
    await clickButtonByText(hostCdp, 'Clear', true);
    await hostCdp.eval(`document.querySelector('button[aria-label="None accessory"]').click()`);
    await hostCdp.eval(`(() => {
      window.__r24ReopenDone = false;
      const obs = new MutationObserver(() => {
        if (!document.querySelector('[role="dialog"][aria-modal="true"]')) {
          obs.disconnect();
          window.__r24ReopenDone = true;
          document.querySelector('button[aria-label="Customize avatar"]')?.click();
        }
      });
      obs.observe(document.body, { childList: true, subtree: true });
    })()`);
    await clickButtonByText(hostCdp, 'Save Avatar');
    await hostCdp.waitFor(
      `window.__r24ReopenDone && Boolean(document.querySelector('[data-testid="avatar-draw-stage"]'))`,
      'AvatarCustomizerModal immediate reopen after None clear'
    );
    await sleep(250);
    const clearedFresh = await hostCdp.eval(`(() => {
      const nonePressed = document.querySelector('button[aria-label="None accessory"]')?.getAttribute('aria-pressed') === 'true';
      const c = document.querySelector('[data-testid="avatar-draw-canvas"]');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let nonEmpty = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) nonEmpty += 1;
      return { nonePressed, nonEmpty };
    })()`);
    assert.deepStrictEqual(
      clearedFresh,
      { nonePressed: true, nonEmpty: 0 },
      `Clear+Save+Reopen must preserve null avatarCustom: ${JSON.stringify(clearedFresh)}`
    );

    // Re-apply Wizard hat + drawing for downstream #3 non-clipping header & Lobby raster image checks
    await hostCdp.eval(`(() => {
      document.querySelector('button[aria-label="Wizard accessory"]').click();
      const stage = document.querySelector('[data-testid="avatar-draw-stage"]');
      const r = stage.getBoundingClientRect();
      const mk = (type, x, y) => new PointerEvent(type, { bubbles: true, pointerId: 2, button: 0, clientX: r.left + r.width * x, clientY: r.top + r.height * y });
      stage.dispatchEvent(mk('pointerdown', 0.25, 0.3));
      stage.dispatchEvent(mk('pointermove', 0.5, 0.6));
      stage.dispatchEvent(mk('pointermove', 0.75, 0.3));
      stage.dispatchEvent(mk('pointerup', 0.75, 0.3));
    })()`);
    await clickButtonByText(hostCdp, 'Save Avatar');
    await hostCdp.waitFor(`!document.querySelector('[role="dialog"][aria-modal="true"]')`, 'AvatarCustomizerModal closed after save');
    const lobbyAvatarImg = await hostCdp.waitFor(`(() => {
      const img = document.querySelector('img[src^="data:image/"]');
      if (!img || !img.complete || img.naturalWidth <= 0) return null;
      return { srcPrefix: img.getAttribute('src').slice(0, 22), naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, len: img.getAttribute('src').length };
    })()`, 'Custom raster avatar image rendered in Lobby');
    assert.ok(
      lobbyAvatarImg.naturalWidth > 0 && lobbyAvatarImg.naturalWidth <= 128 && lobbyAvatarImg.naturalHeight <= 128,
      `Lobby avatar drawing dimensions out of bounds: ${JSON.stringify(lobbyAvatarImg)}`
    );

    // R24 regression #1: offline/rejoining alert bar (z-40) must stay strictly beneath z-50 modals and never block Close X
    await setViewportAndZoom(hostCdp, 320, 568, 32);
    await hostCdp.eval(`document.querySelector('button[aria-label="Customize avatar"]').click()`);
    await hostCdp.waitFor(`Boolean(document.querySelector('button[aria-label="Close customize avatar modal"]'))`, 'AvatarCustomizerModal open for offline z-index check');
    await hostCdp.send('Network.enable');
    await hostCdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0
    });
    try {
      await hostCdp.waitFor(
        `(() => {
          const s = document.querySelector('[role="status"]');
          return Boolean(s && /Connecting to game server|Disconnected from room|Rejoining room/i.test(s.innerText || ''));
        })()`,
        'Offline/rejoining banner visible'
      );
      const layerCheck = await hostCdp.eval(`(() => {
        const banner = Array.from(document.querySelectorAll('[role="status"]'))
          .find(el => /Connecting to game server|Disconnected from room|Rejoining room/i.test(el.innerText || ''));
        const closeBtn = document.querySelector('button[aria-label="Close customize avatar modal"]');
        const overlay = closeBtn?.closest('.fixed.inset-0');
        const cr = closeBtn?.getBoundingClientRect();
        const hit = cr ? document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2) : null;
        return {
          bannerZ: banner ? Number(getComputedStyle(banner).zIndex) : NaN,
          overlayZ: overlay ? Number(getComputedStyle(overlay).zIndex) : NaN,
          closeHitOk: Boolean(closeBtn && hit && (hit === closeBtn || closeBtn.contains(hit))),
          cx: cr ? cr.left + cr.width / 2 : 0,
          cy: cr ? cr.top + cr.height / 2 : 0
        };
      })()`);
      assert.ok(
        layerCheck.bannerZ < layerCheck.overlayZ,
        `Offline banner z-index must be below modal overlay: ${JSON.stringify(layerCheck)}`
      );
      assert.strictEqual(
        layerCheck.closeHitOk,
        true,
        `Offline banner must not intercept Close X hit target: ${JSON.stringify(layerCheck)}`
      );
      await hostCdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: layerCheck.cx, y: layerCheck.cy, button: 'left', clickCount: 1 });
      await hostCdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: layerCheck.cx, y: layerCheck.cy, button: 'left', clickCount: 1 });
      await hostCdp.waitFor(
        `!document.querySelector('[role="dialog"][aria-modal="true"]')`,
        'AvatarCustomizerModal Close X clicked while offline'
      );
    } finally {
      await hostCdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1
      });
    }
    await hostCdp.waitFor(
      `!Array.from(document.querySelectorAll('[role="status"]')).some(el => /Connecting to game server|Disconnected from room|Rejoining room/i.test(el.innerText || '')) && /Joined Players \\(24\\)/i.test(document.body.innerText)`,
      'Reconnect and return to 24-player Lobby after offline z-index check',
      15000
    );
    await setViewportAndZoom(hostCdp, 1280, 900, 16);

    // Check scroll fade bar present, compact 2-col grid, and #9 (You) Edit button layout at 375x812@100%
    await setViewportAndZoom(hostCdp, 375, 812, 16);
    const mobileLobbyInfo = await hostCdp.eval(`(() => {
      const heading = Array.from(document.querySelectorAll('h2')).find(h => /Joined Players/i.test(h.innerText));
      const grid = heading?.nextElementSibling;
      const cards = grid ? Array.from(grid.children).map(c => c.getBoundingClientRect()) : [];
      const twoCol = cards.length >= 2 && Math.abs(cards[0].top - cards[1].top) < 8 && cards[1].left > cards[0].left;
      const fade = document.querySelector('[data-scroll-fade="sticky"]');
      const myCard = grid?.firstElementChild;
      const bdi = myCard?.querySelector('bdi');
      const nameCol = bdi?.closest('.flex-1.min-w-0');
      const editBtn = myCard?.querySelector('button[aria-label="Customize avatar"]');
      const br = bdi?.getBoundingClientRect();
      const ncr = nameCol?.getBoundingClientRect();
      const er = editBtn?.getBoundingClientRect();
      const range = document.createRange();
      if (bdi) range.selectNodeContents(bdi);
      const bdiLines = bdi ? range.getClientRects().length : 0;
      return {
        twoCol,
        hasFade: Boolean(fade),
        fadeMore: fade?.getAttribute('data-has-more'),
        bdiW: br ? Math.round(br.width) : 0,
        bdiLines,
        nameColW: ncr ? Math.round(ncr.width) : 0,
        editW: er ? Math.round(er.width) : 0,
        editH: er ? Math.round(er.height) : 0,
        editBelowName: Boolean(br && er && er.top >= br.bottom - 1)
      };
    })()`);
    assert.strictEqual(mobileLobbyInfo.twoCol, true, `Expected 2-col compact Lobby grid at 375x812, got ${JSON.stringify(mobileLobbyInfo)}`);
    assert.strictEqual(mobileLobbyInfo.hasFade, true, 'ScrollFadeBar must exist in Lobby sticky footer');
    assert.ok(mobileLobbyInfo.editBelowName, `(You) Edit button must sit below name row so names do not wrap mid-word: ${JSON.stringify(mobileLobbyInfo)}`);
    assert.ok(mobileLobbyInfo.editW >= 18 && mobileLobbyInfo.editH >= 18, `(You) Edit button hit target must be >=18px: ${JSON.stringify(mobileLobbyInfo)}`);
    assert.ok(mobileLobbyInfo.nameColW >= 80 && mobileLobbyInfo.bdiLines === 1, `(You) name must get full card width on 1 line: ${JSON.stringify(mobileLobbyInfo)}`);
    await setViewportAndZoom(hostCdp, 1280, 900, 16);

    await clickButtonByText(hostCdp, 'Start Game');
    await hostCdp.waitFor(
      `/Role Is Hidden/i.test(document.body.innerText)`,
      'Classic role_reveal screen'
    );
    const roleFooterHasDupReveal = await hostCdp.eval(`(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      return btns.some(b => /Hide My Role|Tap to Reveal Role|Hide My Word|Tap to Reveal Word/i.test(b.innerText || ''));
    })()`);
    assert.strictEqual(roleFooterHasDupReveal, false, 'Duplicate reveal/hide footer button must be removed');
    const initialClassicReady = await hostCdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => /Reveal Role First/i.test(b.innerText || ''));
      return { found: Boolean(btn), disabled: Boolean(btn?.disabled) };
    })()`);
    assert.deepStrictEqual(initialClassicReady, { found: true, disabled: true }, 'Classic Ready button must be disabled as Reveal Role First until revealed');
    await hostCdp.eval(`document.querySelector('[role="button"][aria-label*="Reveal secret"]')?.click()`);
    await hostCdp.waitFor(
      `Array.from(document.querySelectorAll('button')).some(b => /^Ready$/i.test((b.innerText || '').trim()) && !b.disabled)`,
      'Classic Ready button enabled after reveal'
    );
    await hostCdp.eval(`document.querySelector('[role="button"][aria-label*="Hide secret"]')?.click()`);
    await hostCdp.waitFor(
      `/Role Is Hidden/i.test(document.body.innerText)`,
      'Classic role card re-hidden'
    );
    const readyAfterRehide = await hostCdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => /^Ready$/i.test((b.innerText || '').trim()));
      return { found: Boolean(btn), disabled: Boolean(btn?.disabled) };
    })()`);
    assert.deepStrictEqual(readyAfterRehide, { found: true, disabled: false }, 'Ready button must remain enabled after re-hiding role card');
    await clickButtonByText(hostCdp, 'Ready', true);
    await Promise.all(botSockets.map((bot) => emitAck(bot, 'player_ready', {})));
    await hostCdp.waitFor(
      `/Skip Directly to Discussion & Voting|Finish Clues & Start Voting/i.test(document.body.innerText)`,
      'Classic clue_round screen'
    );
    const clueRoundText = await hostCdp.eval(`document.body.innerText`);
    assert.ok(!/Clue Hint/i.test(clueRoundText), 'Clue Hint must NOT appear on ClueRound');

    // #3: Mid-game top bar must not clip tall Wizard hat SVG or truncate room code + ClueRound zoom reflow
    await setViewportAndZoom(hostCdp, 320, 568, 32);
    await assertNoHorizontalOverflow(hostCdp, 'ClueRound 320x568 @ 32px');
    const headerCheck = await hostCdp.eval(`(() => {
      const header = document.querySelector('header');
      const strong = header?.querySelector('strong');
      const svg = header?.querySelector('svg');
      let clippedAncestor = null;
      let node = svg?.parentElement;
      while (node && node !== header) {
        const cs = getComputedStyle(node);
        if (cs.overflow === 'hidden' || cs.overflowY === 'hidden' || cs.overflow === 'clip') {
          clippedAncestor = node.tagName + '.' + node.className;
          break;
        }
        node = node.parentElement;
      }
      const headerCs = header ? getComputedStyle(header) : null;
      const strongCs = strong ? getComputedStyle(strong) : null;
      return {
        clippedAncestor,
        headerZ: headerCs ? headerCs.zIndex : 'auto',
        strongOverflow: strongCs ? strongCs.overflow : ''
      };
    })()`);
    assert.strictEqual(headerCheck.clippedAncestor, null, `Mid-game header must not clip avatar SVG hat: ${JSON.stringify(headerCheck)}`);
    assert.ok(Number(headerCheck.headerZ) >= 25, `Header z-index must be >=25 above sticky fade: ${JSON.stringify(headerCheck)}`);
    assert.notStrictEqual(headerCheck.strongOverflow, 'hidden', 'Room code must not have overflow:hidden truncation');
    await setViewportAndZoom(hostCdp, 1280, 900, 16);

    await clickButtonByText(hostCdp, 'Skip Directly to Discussion & Voting|Finish Clues & Start Voting');
    await hostCdp.waitFor(
      `/Confirm Vote|Select 4 Suspects/i.test(document.body.innerText)`,
      'Classic voting screen'
    );

    // #10: ScrollFadeBar px-capped height and Leave button unobstructed at scrollY=0 on 320x568@200%
    await setViewportAndZoom(hostCdp, 320, 568, 32);
    await hostCdp.eval(`window.scrollTo(0, 0)`);
    await sleep(100);
    const fadeHeaderCheck = await hostCdp.eval(`(() => {
      const fade = document.querySelector('[data-scroll-fade="sticky"]');
      const leaveBtn = Array.from(document.querySelectorAll('header button')).find(b => /Leave/i.test(b.innerText || ''));
      const fr = fade?.getBoundingClientRect();
      const lr = leaveBtn?.getBoundingClientRect();
      const hit = lr ? document.elementFromPoint(lr.left + lr.width / 2, lr.top + lr.height / 2) : null;
      return {
        fadeH: fr ? Math.round(fr.height) : 0,
        leaveHitOk: Boolean(leaveBtn && hit && (hit === leaveBtn || leaveBtn.contains(hit)))
      };
    })()`);
    assert.ok(fadeHeaderCheck.fadeH > 0 && fadeHeaderCheck.fadeH <= 46, `Sticky ScrollFadeBar must stay px-capped <=46px at 200%, got ${JSON.stringify(fadeHeaderCheck)}`);
    assert.strictEqual(fadeHeaderCheck.leaveHitOk, true, `Header Leave button must stay unobstructed at scrollY=0: ${JSON.stringify(fadeHeaderCheck)}`);
    await setViewportAndZoom(hostCdp, 1280, 900, 16);

    // Identify the 4 imposters from bot states (host is also a player; if <4 found in bots, host is one!)
    const imposterBotIds = [];
    let sampleBotState = null;
    for (const bot of botSockets) {
      const s = botStates.get(bot);
      if (s) sampleBotState = s;
      if (s?.roleInfo?.role === 'imposter') imposterBotIds.push(s.myPlayerId);
    }
    const hostPlayerId = sampleBotState.players.find((p) => p.name === 'BrowserHost').id;
    const allImposterIds =
      imposterBotIds.length === 4 ? imposterBotIds : [...imposterBotIds, hostPlayerId];
    assert.strictEqual(allImposterIds.length, 4, 'Must resolve all 4 imposter IDs');

    const hostIsImposter = allImposterIds.includes(hostPlayerId);
    // Have bots vote out the 4 imposters (imposters vote innocents so innocents definitely catch all 4)
    const innocentIds = sampleBotState.players
      .map((p) => p.id)
      .filter((id) => !allImposterIds.includes(id));

    await Promise.all(
      botSockets.map((bot) => {
        const s = botStates.get(bot);
        const isImp = allImposterIds.includes(s.myPlayerId);
        const targets = isImp ? innocentIds.slice(0, 4) : allImposterIds;
        return emitAck(bot, 'submit_vote', { targetIds: targets });
      })
    );

    // Host submits 4 votes via UI buttons
    const hostVoteTargets = hostIsImposter ? innocentIds.slice(0, 4) : allImposterIds;
    const hostTargetNames = hostVoteTargets.map(
      (id) => sampleBotState.players.find((p) => p.id === id).name
    );
    await hostCdp.eval(`(() => {
      const want = new Set(${JSON.stringify(hostTargetNames)});
      const btns = Array.from(document.querySelectorAll('button'));
      let clicked = 0;
      for (const b of btns) {
        const lines = (b.innerText || '').split('\\n').map(x => x.trim()).filter(Boolean);
        if (lines.some(line => want.has(line))) {
          b.click();
          clicked += 1;
        }
      }
      if (clicked < 4) throw new Error('Only clicked ' + clicked + ' suspect buttons');
    })()`);
    await clickButtonByText(hostCdp, 'Confirm Vote for 4 Suspects');
    await hostCdp.waitFor(
      `/Last Stand|Imposter.*Guess|Skip Imposter Guess/i.test(document.body.innerText)`,
      'Classic imposter_guess screen'
    );

    // Open a 2nd browser tab as one of the caught imposters (if host is not imposter) to test ImposterGuess zoom reflow!
    let guessCdp = hostCdp;
    let imposterBotToReplace = null;
    if (!hostIsImposter) {
      imposterBotToReplace = botSockets.find((b) => allImposterIds.includes(botStates.get(b).myPlayerId));
      const impState = botStates.get(imposterBotToReplace);
      const impName = impState.players.find((p) => p.id === impState.myPlayerId).name;
      const impToken = impState.myReconnectToken;
      const targetRes = await browserCdp.send('Target.createTarget', { url: 'about:blank' });
      const impTargetList = await httpGetJson(`http://127.0.0.1:${debugPort}/json/list`);
      const impTarget = impTargetList.find((t) => t.id === targetRes.targetId);
      assert.ok(impTarget, 'Failed to locate 2nd CDP tab for caught imposter');
      imposterCdp = new CdpSession(await MinimalWsClient.connect(impTarget.webSocketDebuggerUrl));
      await attachErrorCollectors(imposterCdp, 'imposter', collector);
      await imposterCdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `sessionStorage.setItem('imposter_session', ${JSON.stringify(JSON.stringify({
          roomCode,
          playerName: impName,
          avatar: '🐶',
          reconnectToken: impToken
        }))});`
      });
      await imposterCdp.send('Page.navigate', { url: baseUrl });
      await imposterCdp.waitFor(
        `Boolean(document.querySelector('button[aria-label="Submit guess"]'))`,
        'Imposter tab ImposterGuess form'
      );
      guessCdp = imposterCdp;
    }

    const hasNoChoiceOptions = await guessCdp.eval(`!document.querySelector('#imposter-pick-word-label')`);
    assert.strictEqual(hasNoChoiceOptions, true, 'ImposterGuess must be typed-only with no multiple-choice options');

    for (const [w, h, px] of [
      [375, 812, 24],
      [320, 568, 24],
      [320, 568, 32]
    ]) {
      await setViewportAndZoom(guessCdp, w, h, px);
      await assertNoHorizontalOverflow(guessCdp, `ImposterGuess ${w}x${h} @ ${px}px`, [
        'button[aria-label="Submit guess"]'
      ]);
    }
    await setViewportAndZoom(guessCdp, 1280, 900, 16);

    // Submit wrong free-text guess to reach Results (triggers confetti!)
    await setInputValue(guessCdp, '#imposter-guess-input', 'DefinitelyWrongWordXYZ');
    await guessCdp.eval(`document.querySelector('button[aria-label="Submit guess"]').click()`);
    await hostCdp.waitFor(
      `/Play Again \\(Same Room\\)/i.test(document.body.innerText)`,
      'Classic Results screen'
    );
    const winnerAvatarsCount = await hostCdp.eval(`document.querySelectorAll('[data-testid="results-winner-avatars"] > div').length`);
    assert.ok(winnerAvatarsCount >= 1, 'Results screen must render winning group avatars at top');
    const heroHintText = await hostCdp.eval(`document.querySelector('[data-testid="results-hero-imposter-hint"]')?.innerText || ''`);
    assert.match(heroHintText, /Imposters’ Clue Hint \(Balanced\)/i, 'Classic Results hero must show Imposters’ Clue Hint (Balanced)');
    const playerHintCount = await hostCdp.eval(`document.querySelectorAll('[data-testid="results-player-imposter-hint"]').length`);
    assert.strictEqual(playerHintCount, 4, 'Classic 4-imposter Results must show Clue Hint on all 4 imposter cards only');
    const firstResultCard = await hostCdp.eval(`(() => {
      const h = Array.from(document.querySelectorAll('h2')).find(el => /Players, Roles/i.test(el.innerText));
      return h?.nextElementSibling?.firstElementChild?.innerText || '';
    })()`);
    assert.match(firstResultCard, /BrowserHost/, '(You) must be pinned at index 0 in Results breakdown');
    for (const [w, h, px] of [
      [360, 740, 16],
      [390, 844, 32]
    ]) {
      await setViewportAndZoom(hostCdp, w, h, px);
      await assertNoHorizontalOverflow(hostCdp, `Classic Results ${w}x${h} @ ${px}px`, [
        '[data-testid="results-hero-imposter-hint"]'
      ]);
    }
    await setViewportAndZoom(hostCdp, 1280, 900, 16);
    await sleep(300); // Allow confetti canvas animation to run under CSP
    if (imposterCdp) {
      const impCsp = await imposterCdp.eval(`window.__cspViolations || []`);
      assert.deepStrictEqual(impCsp, [], `Imposter tab CSP violations: ${JSON.stringify(impCsp)}`);
      const impSessionRaw = await imposterCdp.eval(`sessionStorage.getItem('imposter_session')`);
      const impSession = impSessionRaw ? JSON.parse(impSessionRaw) : null;
      imposterCdp.close();
      imposterCdp = null;
      if (impSession && impSession.reconnectToken) {
        const rejoinedBot = await createBot();
        const rj = await emitAck(rejoinedBot, 'join_room', {
          roomCode: impSession.roomCode,
          playerName: impSession.playerName,
          avatar: impSession.avatar || '🐶',
          reconnectToken: impSession.reconnectToken
        });
        assert.ok(rj && rj.success, 'Replaced imposter bot must rejoin for Question Mode 24p test');
        botStates.set(rejoinedBot, rj.state);
        const oldIdx = botSockets.indexOf(imposterBotToReplace);
        if (oldIdx !== -1) botSockets.splice(oldIdx, 1);
        try { imposterBotToReplace.disconnect(); } catch { /* ignore */ }
      }
    }
    console.log('✅ Classic 24p/4-imposter E2E, ImposterGuess zoom reflow & Results confetti verified');

    // Return to Lobby
    await clickButtonByText(hostCdp, 'Play Again');
    await hostCdp.waitFor(
      `/Joined Players \\(24\\)/i.test(document.body.innerText)`,
      'Return to Lobby after Classic'
    );

    // 9. Switch to Question Mode, test CustomQuestionModal ARIA/focus-trap/Escape & zoom reflow
    await clickButtonByText(hostCdp, 'Question Imposter');
    await hostCdp.waitFor(
      `/Submit Questions/i.test(document.body.innerText)`,
      'Custom questions banner'
    );
    await verifyModalFocusTrap(
      hostCdp,
      'button.bg-amber-500',
      'button[aria-label="Close custom questions modal"]',
      'CustomQuestionModal'
    );

    // Open CustomQuestionModal, check zoom reflow on Close X, and add a custom question pair
    await hostCdp.eval(`document.querySelector('button.bg-amber-500').click()`);
    await hostCdp.waitFor(
      `Boolean(document.querySelector('button[aria-label="Close custom questions modal"]'))`,
      'CustomQuestionModal open'
    );
    for (const [w, h, px] of [
      [320, 568, 24],
      [320, 568, 32]
    ]) {
      await setViewportAndZoom(hostCdp, w, h, px);
      await assertNoHorizontalOverflow(hostCdp, `CustomQuestionModal ${w}x${h} @ ${px}px`, [
        'button[aria-label="Close custom questions modal"]'
      ]);
    }
    await setViewportAndZoom(hostCdp, 1280, 900, 16);

    await setInputValue(
      hostCdp,
      'textarea[placeholder*="catchphrase"]',
      'Best snack for movie night?'
    );
    await setInputValue(
      hostCdp,
      'textarea[placeholder*="supervillain"]',
      'Best snack for a long road trip?'
    );
    await clickButtonByText(hostCdp, 'Add Question to Room');
    await hostCdp.waitFor(
      `/Added to room|1 custom question/i.test(document.body.innerText)`,
      'Custom question added feedback'
    );
    await hostCdp.pressKey('Escape', 'Escape', 27, 0);
    await hostCdp.waitFor(
      `!document.querySelector('[role="dialog"][aria-modal="true"]')`,
      'CustomQuestionModal close'
    );
    console.log('✅ CustomQuestionModal ARIA, focus trap, Escape restore, zoom reflow & add verified');

    // Open multi-select Question Categories picker, verify All checkmarks, test Clear/filter/multi-select + 320@200% reflow, then select Custom Questions
    await hostCdp.eval(`document.querySelector('#lobby-question-categories-toggle').click()`);
    await hostCdp.waitFor(
      `Boolean(document.querySelector('#lobby-question-categories-panel'))`,
      'Question Categories panel expanded'
    );
    await hostCdp.waitFor(
      `Array.from(document.querySelectorAll('#lobby-question-categories-panel label')).some(l => (l.innerText || '').includes('Custom Questions'))`,
      'Custom Questions category visible in panel'
    );
    const initialQChecks = await hostCdp.eval(`(() => {
      const checked = (txt) => Boolean(Array.from(document.querySelectorAll('#lobby-question-categories-panel label')).find(l => (l.innerText || '').includes(txt))?.querySelector('input')?.checked);
      return {
        custom: checked('Custom Questions'),
        food: checked('Food & Dining'),
        adult: checked('After Dark (18+)')
      };
    })()`);
    assert.deepStrictEqual(
      initialQChecks,
      { custom: true, food: true, adult: false },
      `Default All Topics must check SFW+Custom and leave 18+ unchecked: ${JSON.stringify(initialQChecks)}`
    );
    await hostCdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('#lobby-question-categories-panel button')).find(b => /^Clear$/i.test((b.innerText || '').trim()));
      if (!btn) throw new Error('Clear button missing in question panel');
      btn.click();
    })()`);
    await hostCdp.waitFor(
      `/0 of \\d+ selected/i.test(document.body.innerText) && document.querySelectorAll('#lobby-question-categories-panel input[type="checkbox"]:checked').length === 0`,
      'Question categories cleared to 0 selected'
    );
    await setInputValue(hostCdp, 'input[aria-label="Filter question categories"]', 'Food');
    await hostCdp.waitFor(
      `document.querySelectorAll('#lobby-question-categories-panel input[type="checkbox"]').length === 1`,
      'Filter narrows question categories to Food & Dining'
    );
    await hostCdp.eval(`(() => {
      const lbl = Array.from(document.querySelectorAll('#lobby-question-categories-panel label')).find(l => (l.innerText || '').includes('Food & Dining'));
      if (!lbl) throw new Error('Food & Dining checkbox missing');
      lbl.querySelector('input[type="checkbox"]').click();
    })()`);
    await hostCdp.eval(`document.querySelector('button[aria-label="Clear topic filter"]').click()`);
    await hostCdp.waitFor(
      `document.querySelectorAll('#lobby-question-categories-panel input[type="checkbox"]').length > 5`,
      'Question category filter cleared'
    );
    await hostCdp.eval(`(() => {
      const lbl = Array.from(document.querySelectorAll('#lobby-question-categories-panel label')).find(l => (l.innerText || '').includes('Travel'));
      if (!lbl) throw new Error('Travel checkbox missing');
      lbl.querySelector('input[type="checkbox"]').click();
    })()`);
    await hostCdp.waitFor(
      `/2 of \\d+ selected/i.test(document.body.innerText)`,
      'Question category count shows 2 selected'
    );
    await setViewportAndZoom(hostCdp, 320, 568, 32);
    await assertNoHorizontalOverflow(hostCdp, 'Lobby Question Categories panel 320x568 @ 32px', [
      '#lobby-question-categories-toggle'
    ]);
    await setViewportAndZoom(hostCdp, 1280, 900, 16);
    // Clear, then select ONLY Custom Questions so our custom prompt is guaranteed to play!
    await hostCdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('#lobby-question-categories-panel button')).find(b => /^Clear$/i.test((b.innerText || '').trim()));
      if (!btn) throw new Error('Clear button missing in panel');
      btn.click();
    })()`);
    await hostCdp.waitFor(
      `document.querySelectorAll('#lobby-question-categories-panel input[type="checkbox"]:checked').length === 0`,
      'Question categories cleared before selecting Custom Questions'
    );
    await hostCdp.eval(`(() => {
      const lbl = Array.from(document.querySelectorAll('#lobby-question-categories-panel label')).find(l => (l.innerText || '').includes('Custom Questions'));
      if (!lbl) throw new Error('Custom Questions checkbox missing in panel');
      lbl.querySelector('input[type="checkbox"]').click();
    })()`);
    await hostCdp.waitFor(
      `Boolean(document.querySelector('button[aria-label="Remove Custom Questions category"]'))`,
      'Custom Questions selected chip visible'
    );
    await sleep(100);

    // 10. Question Mode 24p / 4-imposter E2E
    await clickButtonByText(hostCdp, 'Start Game');
    await hostCdp.waitFor(
      `Boolean(document.querySelector('input[placeholder="Type a short answer..."]'))`,
      'Question answering phase'
    );
    await setInputValue(hostCdp, 'input[placeholder="Type a short answer..."]', 'Popcorn');
    await clickButtonByText(hostCdp, 'Submit Answer');
    const ansAcks = await Promise.all(
      botSockets.map((bot, idx) => emitAck(bot, 'submit_answer', { answer: `Snack${idx + 1}` }))
    );
    assert.ok(ansAcks.every((a) => a && a.success), `Bot submit_answer failed: ${JSON.stringify(ansAcks.find((a) => !a || !a.success))}`);
    await hostCdp.waitFor(
      `/Start Imposter Voting/i.test(document.body.innerText)`,
      'Question reveal phase'
    );
    // Author must NOT be revealed during discussion
    const revealText = await hostCdp.eval(`document.body.innerText`);
    assert.ok(
      !/Prompt written by BrowserHost/i.test(revealText),
      'Question author must remain hidden during discussion'
    );

    await clickButtonByText(hostCdp, 'Start Imposter Voting');
    await hostCdp.waitFor(
      `/Confirm Vote|Select 4 Suspects/i.test(document.body.innerText)`,
      'Question voting phase'
    );
    const qImpBotIds = [];
    let qSample = null;
    for (const bot of botSockets) {
      const s = botStates.get(bot);
      if (s) qSample = s;
      if (s?.roleInfo?.role === 'imposter') qImpBotIds.push(s.myPlayerId);
    }
    const qHostId = qSample.players.find((p) => p.name === 'BrowserHost').id;
    const qAllImpIds = qImpBotIds.length === 4 ? qImpBotIds : [...qImpBotIds, qHostId];
    assert.strictEqual(qAllImpIds.length, 4, 'Must resolve 4 Question Mode imposters');
    const qInnIds = qSample.players.map((p) => p.id).filter((id) => !qAllImpIds.includes(id));

    await Promise.all(
      botSockets.map((bot) => {
        const s = botStates.get(bot);
        const isImp = qAllImpIds.includes(s.myPlayerId);
        return emitAck(bot, 'submit_vote', { targetIds: isImp ? qInnIds.slice(0, 4) : qAllImpIds });
      })
    );
    const qHostTargets = (qAllImpIds.includes(qHostId) ? qInnIds.slice(0, 4) : qAllImpIds).map(
      (id) => qSample.players.find((p) => p.id === id).name
    );
    await hostCdp.eval(`(() => {
      const want = new Set(${JSON.stringify(qHostTargets)});
      const btns = Array.from(document.querySelectorAll('button'));
      let clicked = 0;
      for (const b of btns) {
        const lines = (b.innerText || '').split('\\n').map(x => x.trim()).filter(Boolean);
        if (lines.some(line => want.has(line))) {
          b.click();
          clicked += 1;
        }
      }
      if (clicked < 4) throw new Error('Only clicked ' + clicked + ' Question Mode suspect buttons');
    })()`);
    await clickButtonByText(hostCdp, 'Confirm Vote for 4 Suspects');
    await hostCdp.waitFor(
      `/Play Again \\(Same Room\\)/i.test(document.body.innerText)`,
      'Question Mode Results screen'
    );
    const resultsText = await hostCdp.eval(`document.body.innerText`);
    assert.match(resultsText, /Prompt written by BrowserHost/i, 'Results must reveal custom prompt author');
    await sleep(300);

    await clickButtonByText(hostCdp, 'Play Again');
    await hostCdp.waitFor(
      `/Joined Players \\(24\\)/i.test(document.body.innerText)`,
      'Return to Lobby after Question Mode'
    );
    console.log('✅ Question Mode 24p/4-imposter E2E, author privacy/reveal & Play Again verified');

    // 11. Double Blind Mode browser E2E (Classic decoy words + Question hidden discussion + 320@200% reflow)
    await clickButtonByText(hostCdp, 'Classic Word');
    await hostCdp.waitFor(
      `Boolean(document.querySelector('#lobby-double-blind'))`,
      'Double Blind checkbox visible'
    );
    await hostCdp.eval(`document.querySelector('#lobby-double-blind').click()`);
    await hostCdp.waitFor(
      `/Decoy Word Closeness/i.test(document.body.innerText)`,
      'Unified Double Blind Decoy Word Closeness slider visible'
    );
    const dbLobbyText = await hostCdp.eval(`document.body.innerText`);
    assert.ok(!/Decoy Word Pairing/i.test(dbLobbyText), 'Legacy Decoy Word Pairing heading must be removed');
    assert.ok(!/Close Pairs/i.test(dbLobbyText), 'Legacy Close Pairs toggle button must be removed');
    assert.ok(!/Random Category/i.test(dbLobbyText), 'Legacy Random Category toggle button must be removed');
    const dbStopLabels = await hostCdp.eval(`Array.from(document.querySelectorAll('[aria-label="Decoy word closeness"] button')).map(b => b.innerText.trim())`);
    assert.deepStrictEqual(dbStopLabels, ['Random', 'Vague', 'Balanced', 'Close'], `Expected 4 Double Blind slider stops, got ${JSON.stringify(dbStopLabels)}`);
    for (const [label, expectedVal] of [['Random', '0'], ['Vague', '1'], ['Balanced', '2'], ['Close', '3']]) {
      await hostCdp.eval(`(() => {
        const btn = Array.from(document.querySelectorAll('[aria-label="Decoy word closeness"] button'))
          .find(b => b.innerText.trim() === ${JSON.stringify(label)});
        if (!btn) throw new Error('Missing slider stop button: ' + ${JSON.stringify(label)});
        if (btn.disabled) throw new Error('Slider stop button must stay enabled during rapid updates: ' + ${JSON.stringify(label)});
        btn.click();
      })()`);
      await hostCdp.waitFor(
        `document.querySelector('#lobby-imposter-hint')?.value === ${JSON.stringify(expectedVal)}`,
        `Double Blind slider value ${expectedVal} (${label})`
      );
    }
    await sleep(100);

    // R24 regression #3: 4-stop slider grid must stay symmetric (1x4, 2x2, or 4x1 — never 3+1)
    for (const [w, h, px] of [
      [375, 812, 16],
      [375, 812, 24],
      [320, 568, 16],
      [320, 568, 32]
    ]) {
      await setViewportAndZoom(hostCdp, w, h, px);
      await assertNoHorizontalOverflow(hostCdp, `Lobby Double Blind ${w}x${h} @ ${px}px`, [
        '#lobby-double-blind',
        '#lobby-imposter-hint'
      ]);
      const sliderRows = await hostCdp.eval(`(() => {
        const btns = Array.from(document.querySelectorAll('[aria-label="Decoy word closeness"] button'));
        const rows = [];
        for (const b of btns) {
          const top = b.getBoundingClientRect().top;
          const row = rows.find(r => Math.abs(r.top - top) < 4);
          if (row) row.count += 1;
          else rows.push({ top, count: 1 });
        }
        return rows.map(r => r.count);
      })()`);
      assert.ok(
        sliderRows.reduce((a, b) => a + b, 0) === 4 && new Set(sliderRows).size === 1,
        `Slider stop grid must be symmetric (never 3+1) at ${w}x${h}@${px}px, got rows=${JSON.stringify(sliderRows)}`
      );
    }
    const sliderStopWrap320 = await hostCdp.eval(`Array.from(document.querySelectorAll('[aria-label="Decoy word closeness"] button')).map(b => {
      const range = document.createRange();
      range.selectNodeContents(b);
      return { label: b.innerText.trim(), lines: range.getClientRects().length };
    })`);
    assert.ok(
      sliderStopWrap320.every((s) => s.lines === 1),
      `All 4 slider stop labels must stay on 1 unbroken line at 320x568@200%, got ${JSON.stringify(sliderStopWrap320)}`
    );
    const dbCheckRect = await hostCdp.eval(`(() => {
      const r = document.querySelector('#lobby-double-blind').getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    })()`);
    assert.strictEqual(dbCheckRect.w, dbCheckRect.h, `Double Blind checkbox must stay square at 200%, got ${JSON.stringify(dbCheckRect)}`);
    await setViewportAndZoom(hostCdp, 1280, 900, 16);

    // Classic Double Blind round: neutral RoleCard + Peek Word for all + dual-word Results
    await clickButtonByText(hostCdp, 'Start Game');
    await hostCdp.waitFor(
      `/Word Is Hidden/i.test(document.body.innerText)`,
      'Double Blind neutral hidden RoleCard'
    );
    const initialDbReady = await hostCdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => /Reveal Word First/i.test(b.innerText || ''));
      return { found: Boolean(btn), disabled: Boolean(btn?.disabled) };
    })()`);
    assert.deepStrictEqual(initialDbReady, { found: true, disabled: true }, 'Double Blind Ready button must be disabled as Reveal Word First until revealed');
    await hostCdp.eval(`document.querySelector('[role="button"][aria-label*="Reveal secret"]')?.click()`);
    await hostCdp.waitFor(
      `Array.from(document.querySelectorAll('button')).some(b => /^Ready$/i.test((b.innerText || '').trim()) && !b.disabled)`,
      'Double Blind Ready button enabled after reveal'
    );
    await hostCdp.waitFor(
      `/Double Blind — Secret Word/i.test(document.body.innerText)`,
      'Double Blind revealed neutral RoleCard'
    );
    const dbCardText = await hostCdp.eval(`document.body.innerText`);
    assert.ok(!/You are the Imposter|You are an Imposter|You are Innocent/i.test(dbCardText), 'Double Blind RoleCard must not reveal role');
    await setViewportAndZoom(hostCdp, 320, 568, 32);
    await assertNoHorizontalOverflow(hostCdp, 'RoleCard Double Blind 320x568 @ 32px');
    await setViewportAndZoom(hostCdp, 1280, 900, 16);

    await clickButtonByText(hostCdp, 'Ready', true);
    const dbReadyAcks = await Promise.all(botSockets.map((bot) => emitAck(bot, 'player_ready', {})));
    assert.ok(dbReadyAcks.every((a) => a && a.success), `Bot player_ready failed: ${JSON.stringify(dbReadyAcks.find((a) => !a || !a.success))} count=${dbReadyAcks.length}`);
    try {
      await hostCdp.waitFor(
        `/Phase 2: Clue Round/i.test(document.body.innerText)`,
        'Double Blind ClueRound'
      );
    } catch (e) {
      const txt = await hostCdp.eval(`document.body.innerText`);
      throw new Error(`${e.message}; page=${JSON.stringify(txt.slice(0, 400))}`);
    }
    const dbClueText = await hostCdp.eval(`document.body.innerText`);
    assert.match(dbClueText, /Peek Word/i, 'All players must see Peek Word in Double Blind ClueRound');
    await clickButtonByText(hostCdp, 'Host: Skip Directly to Discussion & Voting');
    await hostCdp.waitFor(
      `/Double Blind — Roles stay hidden until results/i.test(document.body.innerText)`,
      'Double Blind Voting'
    );
    await hostCdp.eval(`(() => {
      const btns = Array.from(document.querySelectorAll('button')).filter(b => /\\nSuspect$/i.test((b.innerText || '').trim()));
      if (btns.length < 4) throw new Error('Expected >=4 suspect buttons, got ' + btns.length);
      for (let i = 0; i < 4; i++) btns[i].click();
    })()`);
    await clickButtonByText(hostCdp, 'Confirm Vote for 4 Suspects');
    // Have bots finish voting (either imposter_guess or results)
    let dbSample = null;
    for (const bot of botSockets) {
      const s = botStates.get(bot);
      if (s) dbSample = s;
    }
    const dbAllIds = dbSample.players.map((p) => p.id);
    await Promise.all(
      botSockets.map((bot) => {
        const s = botStates.get(bot);
        const targets = dbAllIds.filter((id) => id !== s.myPlayerId).slice(0, 4);
        return emitAck(bot, 'submit_vote', { targetIds: targets });
      })
    );
    await hostCdp.waitFor(
      `/Play Again \\(Same Room\\)|Skip Disconnected|Host: Skip Imposters|Plot Twist/i.test(document.body.innerText)`,
      'Double Blind post-vote phase'
    );
    const postVoteTxt = await hostCdp.eval(`document.body.innerText`);
    if (!/Play Again \(Same Room\)/i.test(postVoteTxt)) {
      if (/Plot Twist/i.test(postVoteTxt)) {
        await hostCdp.eval(`document.querySelector('[role="group"] button')?.click()`);
      } else {
        await hostCdp.eval(`Array.from(document.querySelectorAll('button')).find(b => /Skip.*Guess/i.test(b.innerText || ''))?.click()`);
        await sleep(100);
        await clickButtonByText(hostCdp, 'Tap Again to Confirm Skip');
      }
      await hostCdp.waitFor(`/Play Again \\(Same Room\\)/i.test(document.body.innerText)`, 'Double Blind Results');
    }
    const dbResultsTxt = await hostCdp.eval(`document.body.innerText`);
    assert.match(dbResultsTxt, /Innocent Word/i, 'Double Blind Results must show Innocent Word');
    assert.match(dbResultsTxt, /Imposter Decoy Word/i, 'Double Blind Results must show Imposter Decoy Word');
    await setViewportAndZoom(hostCdp, 320, 568, 32);
    await assertNoHorizontalOverflow(hostCdp, 'Results Double Blind Classic 320x568 @ 32px');
    await setViewportAndZoom(hostCdp, 1280, 900, 16);

    // Question Double Blind round: hidden majority question + Peek Question
    await clickButtonByText(hostCdp, 'Play Again');
    await hostCdp.waitFor(`/Joined Players \\(24\\)/i.test(document.body.innerText)`, 'Back to Lobby for Question Double Blind');
    await clickButtonByText(hostCdp, 'Question Imposter');
    await hostCdp.waitFor(`/Your Secret Question|Start Game/i.test(document.body.innerText)`, 'Question mode selected');
    await sleep(100);
    await clickButtonByText(hostCdp, 'Start Game');
    await hostCdp.waitFor(`Boolean(document.querySelector('input[placeholder="Type a short answer..."]'))`, 'Double Blind Question answering');
    await setInputValue(hostCdp, 'input[placeholder="Type a short answer..."]', 'Tacos');
    await clickButtonByText(hostCdp, 'Submit Answer');
    await Promise.all(
      botSockets.map((bot, idx) => emitAck(bot, 'submit_answer', { answer: `DBSnack${idx + 1}` }))
    );
    await hostCdp.waitFor(`/Who Had the Odd Question\\?/i.test(document.body.innerText)`, 'DB QuestionReveal');
    await clickButtonByText(hostCdp, 'Peek Question');
    await hostCdp.waitFor(`/Hide Question/i.test(document.body.innerText)`, 'Double Blind Peek Question toggled');
    await setViewportAndZoom(hostCdp, 320, 568, 32);
    await assertNoHorizontalOverflow(hostCdp, 'QuestionReveal Double Blind 320x568 @ 32px');
    await setViewportAndZoom(hostCdp, 1280, 900, 16);
    console.log('✅ Double Blind Classic & Question Mode browser E2E and 320@200% reflow verified');

    // 12. Assert ZERO CSP violations, runtime exceptions, or console errors
    const cspViolations = await hostCdp.eval(`window.__cspViolations || []`);
    assert.deepStrictEqual(cspViolations, [], `CSP violations detected: ${JSON.stringify(cspViolations)}`);
    assert.deepStrictEqual(collector.exceptions, [], `Runtime exceptions: ${JSON.stringify(collector.exceptions)}`);
    assert.deepStrictEqual(collector.consoleErrors, [], `Console errors: ${JSON.stringify(collector.consoleErrors)}`);

    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
    console.log(`\n🎉 HEADLESS BROWSER E2E/CSP/A11Y/ZOOM SUITE PASSED in ${elapsedSec}s (0 CSP violations, 0 errors)!`);
  } finally {
    for (const bot of botSockets) {
      try { bot.disconnect(); } catch { /* ignore */ }
    }
    if (imposterCdp) { try { imposterCdp.close(); } catch { /* ignore */ } }
    if (hostCdp) { try { hostCdp.close(); } catch { /* ignore */ } }
    if (browserCdp) {
      try { await browserCdp.send('Browser.close', {}, 2000); } catch { /* ignore */ }
      try { browserCdp.close(); } catch { /* ignore */ }
    }
    if (browserProc && browserProc.exitCode === null) {
      await new Promise((resolve) => {
        const killTimer = setTimeout(() => {
          try { browserProc.kill('SIGKILL'); } catch { /* ignore */ }
          resolve();
        }, 2500);
        browserProc.once('exit', () => { clearTimeout(killTimer); resolve(); });
        try { browserProc.kill('SIGTERM'); } catch { clearTimeout(killTimer); resolve(); }
      });
    }
    if (serverProc && serverProc.exitCode === null) {
      await new Promise((resolve) => {
        const killTimer = setTimeout(() => {
          try { serverProc.kill('SIGKILL'); } catch { /* ignore */ }
          resolve();
        }, 2500);
        serverProc.once('exit', () => { clearTimeout(killTimer); resolve(); });
        try { serverProc.kill('SIGTERM'); } catch { clearTimeout(killTimer); resolve(); }
      });
    }
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore Windows transient profile lock cleanup errors
    }
  }
}

main().catch((err) => {
  console.error('❌ Browser E2E Suite Failed:', err);
  process.exit(1);
});
