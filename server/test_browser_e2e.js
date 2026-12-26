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
      env: { ...process.env, PORT: '0', CUSTOM_QUESTIONS_PATH: customQuestionsPath },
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
    await clickButtonByText(hostCdp, 'Start Game');
    await hostCdp.waitFor(
      `/Memorized My Role|Ready! Waiting/i.test(document.body.innerText)`,
      'Classic role_reveal screen'
    );
    await clickButtonByText(hostCdp, "I've Memorized My Role");
    await Promise.all(botSockets.map((bot) => emitAck(bot, 'player_ready', {})));
    await hostCdp.waitFor(
      `/Skip Directly to Discussion & Voting|Finish Clues & Start Voting/i.test(document.body.innerText)`,
      'Classic clue_round screen'
    );

    // Check mid-game top bar Leave button + ClueRound zoom reflow
    await setViewportAndZoom(hostCdp, 320, 568, 32);
    await assertNoHorizontalOverflow(hostCdp, 'ClueRound 320x568 @ 32px');
    await setViewportAndZoom(hostCdp, 1280, 900, 16);

    await clickButtonByText(hostCdp, 'Skip Directly to Discussion & Voting|Finish Clues & Start Voting');
    await hostCdp.waitFor(
      `/Confirm Vote|Select 4 Suspects/i.test(document.body.innerText)`,
      'Classic voting screen'
    );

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
    await setInputValue(guessCdp, 'input[placeholder="Type word..."]', 'DefinitelyWrongWordXYZ');
    await guessCdp.eval(`document.querySelector('button[aria-label="Submit guess"]').click()`);
    await hostCdp.waitFor(
      `/Play Again \\(Same Room\\)/i.test(document.body.innerText)`,
      'Classic Results screen'
    );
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

    // Select Custom Questions category so our custom prompt is guaranteed to play!
    await hostCdp.eval(`(() => {
      const sel = Array.from(document.querySelectorAll('select')).find(s =>
        Array.from(s.options).some(o => o.value === 'Custom Questions')
      );
      if (!sel) throw new Error('Custom Questions option missing in category select');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
      setter.call(sel, 'Custom Questions');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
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

    // 11. Assert ZERO CSP violations, runtime exceptions, or console errors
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
