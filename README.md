# 🕵️‍♂️ The Imposter — Online Room-Code Word Party Game

A real-time, multi-device social deduction party game built with **Node.js, Express, Socket.IO, React, and Tailwind CSS**.

Up to **24 players** join on their own smartphones via a 4-letter room code (Jackbox-style) or by scanning the QR code on the host's screen.

---

## 🎮 Game Modes & Rules

- **Player Limits**: **3–24 players** (`MAX_PLAYERS = 24`) with **1–4 imposters**. Minimum players per imposter count:
  - `1` imposter: `3+` players
  - `2` imposters: `5+` players
  - `3` imposters: `9+` players
  - `4` imposters: `12+` players
- **Imposter Teammates**: In multi-imposter games, the host can toggle `allowImposterTeammateReveal` to control whether imposters can see their teammates.

### 1. 🕵️ Classic Word Mode
- **Content Pool**: **6 categories** containing **124 words** (`server/words.json`).
- **Secret Roles**: Innocents see the Secret Word (e.g., *Pizza*); Imposter(s) see only the category.
- **Clue Round**: Players take turns giving a 1-word or short clue aloud (disconnected speakers are automatically skipped after a 15-second grace period).
- **Discussion & Voting**: Vote out who you believe is the Imposter (in multi-imposter rounds, every player selects `requiredVotes` distinct non-self suspects).
- **Shared Last Stand**: If all imposters are caught, they share **1 final guess** with **5 multiple-choice options** (the secret word + 4 same-category distractors) or free-text entry to steal the win. The host can also skip the guess (`Skip Imposter Guess` / `skip_imposter_guess`) if the caught imposter(s) are AFK or disconnected.

### 2. ❓ Question Imposter Mode
- **Content Pool**: **120 curated question pairs** across **34 categories** (`server/questions.json`). The **After Dark (18+)** category (19 pairs) is **excluded by default** when playing *All Topics* unless explicitly selected or opted in via `includeAdultQuestions`.
- **Secret Questions**: Everyone receives a secret prompt and types in an answer:
  - Innocents receive the **Normal Question** (e.g., *"What is an essential item you always pack for an overnight trip?"*).
  - Imposter(s) receive a subtly different **Imposter Question** (e.g., *"What is an essential item you always bring for a full day at the beach?"*).
  - **Blind Imposter**: Nobody knows who the Imposter is while answering!
- **Reveal & Discussion**: The Normal Question is revealed alongside every player's answer for group discussion and cross-examination.
- **Results**: Reveals the Imposter(s) and unveils both the Normal Question and the secret Imposter Question side-by-side.
- **✍️ Player-Submitted Questions**: Any player can submit custom question pairs (Normal + Imposter) from the lobby:
  - **Conditional Author Fairness**: When a player's custom question is selected, the author (matched strictly by `authorId` / `authorTokenHash`) is excluded from being chosen as Imposter **when** there are enough other active players (`nonAuthors.length >= imposterCount`).
  - **Author Privacy & Attribution**: The author is **hidden during discussion** (`question_reveal`) and revealed on the **Results** screen as *"Prompt written by [PlayerName]"*.
  - **Limits & Persistence**:
    - Max **150 graphemes** per prompt, **50 custom questions per room**, and **200 globally persisted** custom questions.
    - Saved templates are stored locally in browser `localStorage` (up to **30** templates).
    - > **Warning:** By default, persisted custom questions are written to the git-tracked file `server/custom_questions.json`. Set the `CUSTOM_QUESTIONS_PATH` environment variable to a path outside the repo (or a temp file during testing) to avoid dirtying your working tree.

---

## 🛡️ Host AFK Recovery & Session Lifecycle

- **Host Recovery Controls**:
  - **Kick** (`kick_player`) — remove inactive or disruptive players in the lobby or mid-game.
  - **Force Advance** (`force_advance`) — unstick `role_reveal`, `question_answering`, or `voting` when someone is AFK.
  - **Skip Imposter Guess** (`skip_imposter_guess`) — resolve the round if the caught imposter(s) cannot submit a Last Stand guess.
  - **End Round** (`play_again`) — return all connected players to the lobby cleanly.
- **Reconnection & Grace Timers**:
  - Automatic client rejoin retries up to **5 attempts** with exponential backoff (**1s–8s**).
  - **30-second** lobby disconnect grace window before removing a transiently disconnected player.
  - **15-second** clue-round speaker disconnect grace window before automatically advancing the turn.
  - **5-minute** empty-room cleanup timer after all players disconnect or leave.
  - **Mid-voting ballot clear**: If a voted target disconnects/leaves or is kicked mid-voting (or `requiredVotes` shrinks), affected ballots are cleared safely so players can re-vote.

---

## 🚀 Quick Start

**Requirements:** Node.js **20** or **22** (CI matrix runs both).

> **Windows PowerShell note:** If script execution policy blocks `npm`, use `npm.cmd` instead (e.g., `npm.cmd install`, `npm.cmd run build`, `npm.cmd test`).

### 1. Install & Build
```bash
# Install root dependencies
npm install

# Install client dependencies
npm --prefix client install

# Build frontend production bundle
npm run build
```

### 2. Run the App
```bash
npm start
```
Then open [http://localhost:3000](http://localhost:3000) in your browser. On startup, the server logs both URLs:
```text
🎮 Imposter Game Server running at:
   - Local:   http://localhost:3000
   - Network: http://<localIp>:3000
```

### 3. Playing with Friends on the Same Wi-Fi (LAN)
You can scan the QR code on the host's screen (**Show QR code** auto-detects your LAN IP via `/api/network-info` and also supports a **manual IP / custom URL override**), or share `http://<localIp>:3000` directly.

To look up your local IP manually:
- **Windows:** `ipconfig` → *IPv4 Address* (e.g., `192.168.1.50`)
- **macOS:** *System Settings → Wi-Fi → Details → IP address* (or `ipconfig getifaddr en0`)
- **Linux:** `hostname -I` or `ip addr`

---

## 📜 Available Scripts

| Script | Description |
| :--- | :--- |
| `npm start` / `npm run server` | Run the production Express + Socket.IO server (`server/index.js`). |
| `npm run dev` | Run server and Vite client dev server concurrently. |
| `npm run dev:client` | Run only the Vite React dev server (`client/`). |
| `npm run build` / `npm run build:client` | Build the production frontend bundle into `client/dist`. |
| `npm run test:unit` | Run unit & regression tests (`server/test_room.js`). |
| `npm run test:e2e` | Run the **24-section** full-stack Socket.IO simulation (`server/test_e2e_simulation.js`, incl. 12p/4-imposter, 24p LAN join, 24p burst coalescing, Question Mode + custom questions, AFK recovery, `TRUST_PROXY`, rate limits, and `player_ready` suppression). |
| `npm test` | Run `test:unit` followed by `test:e2e`. |
| `npm run test:browser` | Run the zero-dep headless browser E2E, CSP, a11y, focus-trap & 150–200% zoom suite (`server/test_browser_e2e.js`). Requires `client/dist` to be built and a Chromium/Chrome/Edge binary (auto-detected or set via `BROWSER_PATH`). |

---

## ⚙️ Production Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | TCP port the HTTP/Socket.IO server binds to (`0.0.0.0`). |
| `TRUST_PROXY` | `false` | Express/Socket.IO reverse-proxy trust setting (`false`, `true`, hop count integer, or comma-separated IP/CIDR list validated with `proxy-addr`). |
| `CORS_ORIGIN` | Localhost & private LAN | Comma-separated origin allowlist (or `*`) for HTTP CORS and Socket.IO connections. |
| `MAX_ROOMS` | `100` | Maximum concurrent active rooms allowed in memory. |
| `CREATE_ROOM_MAX_PER_MINUTE` | `15` | Per-IP `create_room` rate limit per minute. |
| `JOIN_ROOM_MAX_PER_MINUTE` | `60` | Per-IP `join_room` rate limit per minute. |
| `JOIN_ROOM_FAIL_MAX_PER_MINUTE` | `20` | Per-IP failed `join_room` (non-existent room code) throttle per minute. |
| `SOCKET_EVENT_MAX_PER_5S` | `20` | Per-socket gameplay mutation event limit per 5 seconds. |
| `CUSTOM_QUESTIONS_PATH` | `server/custom_questions.json` | File path for persisted custom questions (override in production/tests to keep git clean). |

---

## 🔒 Security, Performance & Accessibility

- **Security**: Strict `Content-Security-Policy` (no `blob:` workers), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, disabled `X-Powered-By`, CORS/Socket.IO origin allowlisting, `16 KB` JSON / `32 KB` WebSocket payload limits, bounded per-IP/per-socket rate limiting with `proxy-addr`-validated `TRUST_PROXY`, Unicode NFC & grapheme sanitization, token-backed reconnects/rotation, and server-side spoiler gating.
- **Performance**: Zero-dep Node `zlib` HTTP compression (`br` preferred over `gzip`, `Vary: Accept-Encoding`), explicit `Cache-Control` (`immutable` hashed `/assets/*`, `no-cache` HTML shell/SPA fallback, `no-store` `/api/*`), and 20ms trailing coalescing for rapid same-phase `room_state` broadcasts (immediate flush on phase changes and structural events).
- **Accessibility**: Modal dialogs (`QRCodeModal`, `CustomQuestionModal`) implement `role="dialog"`, `aria-modal="true"`, `Tab`/`Shift+Tab` focus trapping, and `Escape` focus restoration; `prefers-reduced-motion` disables confetti; layout reflows cleanly at `320×568` and `375×812` up to 200% zoom.
