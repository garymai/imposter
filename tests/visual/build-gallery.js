'use strict';

const fs = require('fs');
const path = require('path');
const { DEVICES, SCREENS, GROUPS } = require('./gallery-manifest');

const SNAP_DIR = path.join(__dirname, 'screenshots.spec.mjs-snapshots');
const OUT_HTML = path.join(__dirname, 'visual-gallery.html');

function readPngDimensions(buf) {
  try {
    if (
      buf.length >= 24 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf.toString('ascii', 12, 16) === 'IHDR'
    ) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
  } catch {
    // Missing or unreadable PNG
  }
  return null;
}

const enrichedScreens = SCREENS.map((screen) => {
  const baseName = screen.file.replace(/\.png$/i, '');
  const shots = DEVICES.map((device) => {
    const fileName = `${baseName}-${device.id}-${process.platform}.png`;
    const fullPath = path.join(SNAP_DIR, fileName);
    const exists = fs.existsSync(fullPath);
    let dims = null;
    let src = '';
    if (exists) {
      const buf = fs.readFileSync(fullPath);
      dims = readPngDimensions(buf);
      src = `data:image/png;base64,${buf.toString('base64')}`;
    }
    return {
      deviceId: device.id,
      deviceLabel: device.label,
      deviceMeta: device.meta,
      fileName,
      src,
      exists,
      dims
    };
  });
  return { ...screen, shots };
});

const totalExisting = enrichedScreens.reduce(
  (sum, s) => sum + s.shots.filter((sh) => sh.exists).length,
  0
);
const totalExpected = enrichedScreens.length * DEVICES.length;
const generatedAt = new Date().toISOString();

const dataJson = JSON.stringify({
  devices: DEVICES,
  groups: GROUPS,
  screens: enrichedScreens,
  generatedAt,
  totalExisting,
  totalExpected
}).replace(/</g, '\\u003c');

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>The Imposter — Visual Review Gallery (${totalExisting}/${totalExpected})</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #020617;
      --surface: #0f172a;
      --surface-2: #1e293b;
      --border: #334155;
      --text: #f8fafc;
      --muted: #94a3b8;
      --accent: #f43f5e;
      --indigo: #818cf8;
      --emerald: #34d399;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    header {
      position: sticky;
      top: 0;
      z-index: 40;
      background: rgba(2, 6, 23, 0.94);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
      padding: 14px 20px;
    }
    .header-top {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 12px;
    }
    h1 {
      margin: 0;
      font-size: 18px;
      font-weight: 800;
      letter-spacing: -0.01em;
    }
    .subtitle {
      font-size: 12px;
      color: var(--muted);
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    button, input[type="search"] {
      font: inherit;
      color: var(--text);
    }
    .btn {
      padding: 7px 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--surface);
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
    }
    .btn:hover { background: var(--surface-2); }
    .btn-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #fff;
    }
    .btn-primary:hover { filter: brightness(1.08); }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px 16px;
    }
    .pills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .pill {
      padding: 5px 11px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--muted);
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
    }
    .pill.active {
      background: rgba(129, 140, 248, 0.2);
      border-color: var(--indigo);
      color: #fff;
    }
    .device-toggles {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      font-size: 12px;
      color: var(--text);
    }
    .device-toggles label {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      cursor: pointer;
    }
    .search-input {
      padding: 6px 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--surface);
      min-width: 210px;
      font-size: 13px;
    }
    main {
      max-width: 1680px;
      margin: 0 auto;
      padding: 20px;
      display: flex;
      flex-direction: column;
      gap: 20px;
    }
    .screen-card {
      background: var(--surface);
      border: 1px solid #1e293b;
      border-radius: 18px;
      padding: 16px;
    }
    .screen-head {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 12px;
    }
    .screen-title {
      margin: 0;
      font-size: 16px;
      font-weight: 800;
    }
    .badges {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      font-size: 11px;
      font-weight: 700;
    }
    .badge {
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--muted);
    }
    .badge-group { border-color: rgba(129, 140, 248, 0.45); color: #c7d2fe; }
    .badge-mode { border-color: rgba(52, 211, 153, 0.4); color: var(--emerald); }
    .shot-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 14px;
      align-items: start;
    }
    .shot-col {
      background: var(--bg);
      border: 1px solid #1e293b;
      border-radius: 12px;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .shot-meta {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
    }
    .shot-device { font-weight: 700; }
    .shot-dims { color: var(--muted); font-size: 11px; font-family: ui-monospace, monospace; }
    .shot-btn {
      padding: 0;
      border: 1px solid #1e293b;
      border-radius: 8px;
      background: #020617;
      overflow: hidden;
      cursor: zoom-in;
      display: block;
      width: 100%;
    }
    .shot-btn:hover { border-color: var(--indigo); }
    .shot-btn img {
      display: block;
      width: 100%;
      height: auto;
      max-height: 760px;
      object-fit: contain;
      object-position: top center;
    }
    .missing {
      padding: 36px 12px;
      text-align: center;
      color: #fca5a5;
      font-size: 12px;
      border: 1px dashed #7f1d1d;
      border-radius: 8px;
    }
    .note-box {
      margin-top: 12px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .note-box label {
      font-size: 11px;
      font-weight: 700;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .note-box textarea {
      width: 100%;
      min-height: 44px;
      resize: vertical;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      padding: 8px 10px;
      font: inherit;
      font-size: 13px;
    }
    .note-box textarea:focus {
      outline: 2px solid var(--indigo);
      border-color: var(--indigo);
    }
    .toast {
      font-size: 12px;
      color: var(--emerald);
      font-weight: 700;
    }
    .empty {
      text-align: center;
      padding: 48px 16px;
      color: var(--muted);
    }
    dialog#lightbox {
      max-width: 96vw;
      max-height: 96vh;
      width: 96vw;
      height: 96vh;
      border: 1px solid var(--border);
      border-radius: 16px;
      background: #020617;
      color: var(--text);
      padding: 0;
    }
    dialog#lightbox::backdrop {
      background: rgba(2, 6, 23, 0.9);
    }
    .lb-wrap {
      display: flex;
      flex-direction: column;
      height: 100%;
    }
    .lb-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
      background: var(--surface);
    }
    .lb-stage {
      flex: 1;
      overflow: auto;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding: 16px;
    }
    .lb-stage img.fit {
      max-width: 100%;
      max-height: 100%;
      width: auto;
      height: auto;
      object-fit: contain;
    }
    .lb-stage img.actual {
      max-width: none;
      max-height: none;
      width: auto;
      height: auto;
    }
  </style>
</head>
<body>
  <header>
    <div class="header-top">
      <div>
        <h1>The Imposter — Visual Review Gallery</h1>
        <div class="subtitle" id="summary"></div>
      </div>
      <div class="actions">
        <span class="toast" id="toast" role="status" aria-live="polite"></span>
        <button type="button" class="btn btn-primary" id="copy-notes">Copy UX Notes</button>
        <button type="button" class="btn" id="clear-notes">Clear Notes</button>
      </div>
    </div>
    <div class="controls">
      <div class="pills" id="group-pills"></div>
      <div class="device-toggles" id="device-toggles"></div>
      <input type="search" class="search-input" id="search-input" placeholder="Search screen or config..." aria-label="Search screens" />
    </div>
  </header>
  <main id="gallery"></main>

  <dialog id="lightbox">
    <div class="lb-wrap">
      <div class="lb-bar">
        <div>
          <strong id="lb-title"></strong>
          <span class="subtitle" id="lb-meta" style="margin-left:8px;"></span>
        </div>
        <div class="actions">
          <button type="button" class="btn" id="lb-prev">← Prev</button>
          <button type="button" class="btn" id="lb-next">Next →</button>
          <button type="button" class="btn" id="lb-zoom">Actual Size</button>
          <button type="button" class="btn btn-primary" id="lb-close">Close (Esc)</button>
        </div>
      </div>
      <div class="lb-stage">
        <img id="lb-img" class="fit" alt="" />
      </div>
    </div>
  </dialog>

  <script>
    const DATA = ${dataJson};
    const STORAGE_KEY = 'imposter_visual_review_notes';
    let activeGroup = 'All';
    let activeDevices = new Set(DATA.devices.map((d) => d.id));
    let searchTerm = '';
    let notes = {};
    try {
      notes = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {};
    } catch {
      notes = {};
    }

    let flatVisibleShots = [];
    let currentShotIndex = 0;
    let isActualSize = false;

    const summaryEl = document.getElementById('summary');
    const pillsEl = document.getElementById('group-pills');
    const togglesEl = document.getElementById('device-toggles');
    const searchEl = document.getElementById('search-input');
    const galleryEl = document.getElementById('gallery');
    const toastEl = document.getElementById('toast');
    const lightboxEl = document.getElementById('lightbox');
    const lbImg = document.getElementById('lb-img');
    const lbTitle = document.getElementById('lb-title');
    const lbMeta = document.getElementById('lb-meta');
    const lbZoom = document.getElementById('lb-zoom');

    function showToast(msg) {
      toastEl.textContent = msg;
      setTimeout(() => { if (toastEl.textContent === msg) toastEl.textContent = ''; }, 2400);
    }

    function saveNotes() {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(notes)); } catch {}
    }

    function renderFilters() {
      pillsEl.innerHTML = '';
      for (const g of ['All', ...DATA.groups]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'pill' + (activeGroup === g ? ' active' : '');
        b.textContent = g;
        b.onclick = () => { activeGroup = g; renderFilters(); renderGallery(); };
        pillsEl.appendChild(b);
      }

      togglesEl.innerHTML = '';
      for (const d of DATA.devices) {
        const lbl = document.createElement('label');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = activeDevices.has(d.id);
        cb.onchange = () => {
          if (cb.checked) activeDevices.add(d.id);
          else if (activeDevices.size > 1) activeDevices.delete(d.id);
          else cb.checked = true;
          renderGallery();
        };
        lbl.append(cb, document.createTextNode(d.label));
        togglesEl.appendChild(lbl);
      }
    }

    function openLightbox(idx) {
      if (!flatVisibleShots.length) return;
      currentShotIndex = (idx + flatVisibleShots.length) % flatVisibleShots.length;
      const item = flatVisibleShots[currentShotIndex];
      lbImg.src = item.src;
      lbImg.alt = item.screenTitle + ' — ' + item.deviceLabel;
      lbTitle.textContent = item.screenTitle;
      lbMeta.textContent = item.deviceLabel + (item.dims ? ' (' + item.dims.width + '×' + item.dims.height + ')' : '') + ' · ' + (currentShotIndex + 1) + '/' + flatVisibleShots.length;
      isActualSize = false;
      lbImg.className = 'fit';
      lbZoom.textContent = 'Actual Size';
      if (!lightboxEl.open) lightboxEl.showModal();
    }

    function renderGallery() {
      const q = searchTerm.trim().toLowerCase();
      const visibleScreens = DATA.screens.filter((s) => {
        if (activeGroup !== 'All' && s.group !== activeGroup) return false;
        if (!q) return true;
        return (s.id + ' ' + s.title + ' ' + s.group + ' ' + s.config).toLowerCase().includes(q);
      });

      const noteCount = Object.values(notes).filter((v) => String(v || '').trim()).length;
      summaryEl.textContent = visibleScreens.length + ' of ' + DATA.screens.length + ' screens · ' + DATA.totalExisting + '/' + DATA.totalExpected + ' PNGs · ' + noteCount + ' UX notes · Generated ' + new Date(DATA.generatedAt).toLocaleString();

      galleryEl.innerHTML = '';
      flatVisibleShots = [];

      if (visibleScreens.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = 'No screens match your current filters.';
        galleryEl.appendChild(empty);
        return;
      }

      for (const s of visibleScreens) {
        const card = document.createElement('section');
        card.className = 'screen-card';
        card.id = 'screen-' + s.id;

        const head = document.createElement('div');
        head.className = 'screen-head';
        const title = document.createElement('h2');
        title.className = 'screen-title';
        title.textContent = s.title;
        const badges = document.createElement('div');
        badges.className = 'badges';
        const bg = document.createElement('span');
        bg.className = 'badge badge-group';
        bg.textContent = s.group;
        const bm = document.createElement('span');
        bm.className = 'badge badge-mode';
        bm.textContent = s.captureMode === 'fullPage' ? 'Full Page' : 'Viewport';
        const bc = document.createElement('span');
        bc.className = 'badge';
        bc.textContent = s.config;
        badges.append(bg, bm, bc);
        head.append(title, badges);
        card.appendChild(head);

        const grid = document.createElement('div');
        grid.className = 'shot-grid';

        for (const sh of s.shots) {
          if (!activeDevices.has(sh.deviceId)) continue;
          const col = document.createElement('div');
          col.className = 'shot-col';
          const meta = document.createElement('div');
          meta.className = 'shot-meta';
          const dev = document.createElement('span');
          dev.className = 'shot-device';
          dev.textContent = sh.deviceLabel;
          const dims = document.createElement('span');
          dims.className = 'shot-dims';
          dims.textContent = sh.dims ? sh.dims.width + '×' + sh.dims.height : 'missing';
          meta.append(dev, dims);
          col.appendChild(meta);

          if (sh.exists) {
            const shotIndex = flatVisibleShots.length;
            flatVisibleShots.push({ ...sh, screenId: s.id, screenTitle: s.title });
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'shot-btn';
            btn.title = 'Click to zoom';
            const img = document.createElement('img');
            img.src = sh.src;
            img.alt = s.title + ' on ' + sh.deviceLabel;
            btn.appendChild(img);
            btn.onclick = () => openLightbox(shotIndex);
            col.appendChild(btn);
          } else {
            const miss = document.createElement('div');
            miss.className = 'missing';
            miss.textContent = 'Missing: ' + sh.fileName;
            col.appendChild(miss);
          }
          grid.appendChild(col);
        }
        card.appendChild(grid);

        const noteBox = document.createElement('div');
        noteBox.className = 'note-box';
        const nl = document.createElement('label');
        nl.setAttribute('for', 'note-' + s.id);
        nl.textContent = 'UX Notes — ' + s.id;
        const ta = document.createElement('textarea');
        ta.id = 'note-' + s.id;
        ta.placeholder = 'Log spacing, contrast, wrapping, or UX tweaks for this screen...';
        ta.value = notes[s.id] || '';
        ta.oninput = () => {
          notes[s.id] = ta.value;
          saveNotes();
          const nc = Object.values(notes).filter((v) => String(v || '').trim()).length;
          summaryEl.textContent = visibleScreens.length + ' of ' + DATA.screens.length + ' screens · ' + DATA.totalExisting + '/' + DATA.totalExpected + ' PNGs · ' + nc + ' UX notes · Generated ' + new Date(DATA.generatedAt).toLocaleString();
        };
        noteBox.append(nl, ta);
        card.appendChild(noteBox);

        galleryEl.appendChild(card);
      }
    }

    searchEl.oninput = () => { searchTerm = searchEl.value; renderGallery(); };
    document.getElementById('lb-prev').onclick = () => openLightbox(currentShotIndex - 1);
    document.getElementById('lb-next').onclick = () => openLightbox(currentShotIndex + 1);
    document.getElementById('lb-close').onclick = () => lightboxEl.close();
    lbZoom.onclick = () => {
      isActualSize = !isActualSize;
      lbImg.className = isActualSize ? 'actual' : 'fit';
      lbZoom.textContent = isActualSize ? 'Fit Screen' : 'Actual Size';
    };
    lightboxEl.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') openLightbox(currentShotIndex - 1);
      if (e.key === 'ArrowRight') openLightbox(currentShotIndex + 1);
    });
    lightboxEl.addEventListener('click', (e) => {
      if (e.target === lightboxEl) lightboxEl.close();
    });

    document.getElementById('copy-notes').onclick = async () => {
      const lines = ['# Imposter Visual UX Review Notes', ''];
      for (const s of DATA.screens) {
        const text = String(notes[s.id] || '').trim();
        if (text) lines.push('- **' + s.id + ' (' + s.title + '):** ' + text);
      }
      if (lines.length === 2) {
        showToast('No UX notes to copy yet.');
        return;
      }
      const md = lines.join('\\n');
      try {
        await navigator.clipboard.writeText(md);
        showToast('Copied ' + (lines.length - 2) + ' note(s)!');
      } catch {
        prompt('Copy UX Notes:', md);
      }
    };

    document.getElementById('clear-notes').onclick = () => {
      if (!confirm('Clear all saved UX review notes?')) return;
      notes = {};
      saveNotes();
      renderGallery();
      showToast('Cleared notes.');
    };

    renderFilters();
    renderGallery();
  </script>
</body>
</html>
`;

fs.writeFileSync(OUT_HTML, html, 'utf-8');
console.log(`Generated ${OUT_HTML} (${totalExisting}/${totalExpected} screenshots found)`);
