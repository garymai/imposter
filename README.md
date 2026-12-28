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
- **Content Pool**: **10 categories** containing **410 words** (`server/words.json`) with **3 curated clue hints per word** (`server/word_hints.json`: *Vague*, *Balanced*, and *Close*). Hosts can play **All Categories** or **multi-select** any combination of word categories.
- **Secret Roles**: Innocents see the Secret Word (e.g., *Pizza*); Imposter(s) see only the category — plus an optional **Imposter Clue Hint** controlled by the host's 4-position slider (`Off` / `Vague` / `Balanced` [default] / `Close`, shown on the Imposter's `RoleCard` only and revealed on **Results**).
- **Clue Round**: Players take turns giving a 1-word or short clue aloud (kept in speaking order).
- **Discussion & Voting**: Vote out who you believe is the Imposter (in multi-imposter rounds, every player selects `requiredVotes` distinct non-self suspects).
- **Shared Last Stand**: If all imposters are caught, they share **1 final typed guess** (no multiple-choice options; forgiving matching ignores case, punctuation, leading articles, and spaces) to steal the win. The host can also skip the guess (`Skip Imposter Guess` / `skip_imposter_guess`) if the caught imposter(s) are AFK.

### 2. ❓ Question Imposter Mode
- **Content Pool**: **400 curated question pairs** across **36 categories** (`server/questions.json`). Hosts can play **All Topics** or filter and **multi-select** any combination of categories (including **Custom Questions**). The **After Dark (18+)** category (50 pairs) is **excluded by default** when playing *All Topics* unless explicitly selected or opted in via `includeAdultQuestions`.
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

### 3. 🙈 Double Blind Mode (Modifier Toggle)
The host can enable **Double Blind Mode** (`doubleBlind`) on top of **either** Classic Word or Question Imposter so Imposters don't know they're Imposters:
- **Classic Word + Double Blind**:
  - Instead of seeing `??? HIDDEN ???`, Imposter(s) receive a **decoy word** on a neutral card — nobody sees their role or teammate imposters during `role_reveal`, `clue_round`, or `voting`, and every player has **Peek Word**.
  - **Decoy Word Closeness** (`imposterHintLevel`): uses the unified 4-stop slider (**Random** / **Vague** / **Balanced** [default] / **Close**) backed by **300 multi-tier sets** across all 10 categories in `server/double_blind_words.json` (`close`, `balanced`, and `vague` decoys with per-room anti-repeat and 50/50 direction swap, or two random words from the same category at `Random`).
  - **Last Stand Plot Twist**: When all Imposters are caught, their roles are revealed in `imposter_guess` along with their decoy word — they share **1 final typed guess** (no multiple-choice options) to try to steal the win.
  - **Results**: Reveals both the **Innocent Word** and **Imposter Decoy Word** side-by-side.
- **Question Imposter + Double Blind**:
  - Roles and the **majority/normal question stay hidden** through `question_answering`, `question_reveal`, and `voting` (`Who Had the Odd Question?`, with a private **Peek Question** toggle).
  - **Results**: Reveals the roles and both questions side-by-side.

---

## 🎨 Custom Avatars & Mobile UX

- **Custom Avatars (Hats & Freehand Drawing)**: Open **Customize Avatar** on the Home screen or in the **Lobby** (nickname stays locked after joining; avatars lock once a round starts). Choose a base emoji, add one of **13 inline SVG hats/accessories**, and freehand draw **unlimited strokes** with **10 colors**, **adjustable pen size slider**, **Undo** (per stroke while editing), and **Clear** — saved as a compact **128×128** WebP/PNG overlay validated on the server (`img-src 'self' data:` CSP compliant).
- **Results Winner Showcase**: The top hero on **Results** displays the winning group's customized avatars.
- **Join Flow & Player Lists**: Room code sits at the bottom of the Join form so Nickname and Avatar customization stay grouped; **`(You)` is pinned at index 0** in Lobby, Answers Submitted, Submitted Answers, Votes Submitted, and Results (Clue Round keeps actual speaking order); compact 2-column mobile grids auto-reflow to 1 column at 200% zoom.
- **Scroll Indicator**: A clear bottom gradient fade appears whenever content extends below the fold.
- **Streamlined Role Reveal**: Tap anywhere on the card to reveal/hide (no duplicate footer button); the high-contrast emerald **Ready** button stays disabled (**Reveal Role First** / **Reveal Word First**) until you reveal your card at least once.

---

## 🛡️ Host AFK Recovery & Session Lifecycle

- **Host Recovery Controls**:
  - **Kick** (`kick_player`) — remove inactive or disruptive players in the lobby or mid-game.
  - **Force Advance** (`force_advance`) — unstick `role_reveal`, `question_answering`, or `voting` when someone is AFK.
  - **Skip Imposter Guess** (`skip_imposter_guess`) — resolve the round if the caught imposter(s) cannot submit a Last Stand guess.
  - **End Round** (`play_again`) — return all connected players to the lobby cleanly.
- **Lock-Screen Resilience & Session Lifecycle**:
  - Players are **never** marked "Offline", auto-removed, auto-skipped, or stripped of Host status on transient phone lock-screen or app-switch disconnects — players leave only via explicit **Leave** or Host **Kick**.
  - Automatic client rejoin retries up to **5 attempts** with exponential backoff (**1s–8s**), and wakes/retries automatically on `visibilitychange`, `online`, and `pageshow`.
  - **30-minute** empty-room cleanup timer after all players disconnect or leave.
  - **Mid-voting ballot clear**: If a voted target leaves or is kicked mid-voting (or `requiredVotes` shrinks), affected ballots are cleared safely so players can re-vote.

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
| `npm run test:e2e` | Run the **27-section** full-stack Socket.IO simulation (`server/test_e2e_simulation.js`, incl. 12p/4-imposter, 24p LAN join, 24p burst coalescing, Question Mode + custom questions, Double Blind Classic & Question Mode, custom avatar sync/lock, Imposter clue hints, AFK recovery, `TRUST_PROXY`, rate limits, and `player_ready` suppression). |
| `npm test` | Run `test:unit` followed by `test:e2e`. |
| `npm run test:browser` | Run the zero-dep headless browser E2E, CSP, a11y, focus-trap & 150–200% zoom suite (`server/test_browser_e2e.js`). Requires `client/dist` to be built and a Chromium/Chrome/Edge binary (auto-detected or set via `BROWSER_PATH`). |
| `npm run test:visual` | Run local Playwright visual screenshot tests across **26 screens × 3 devices** (`Mobile Safari` WebKit, `Mobile Chrome`, `Desktop Chrome` = 78 baselines in `tests/visual/screenshots.spec.mjs`). Not CI-enforced (font/emoji rendering differs between Windows and Linux). |
| `npm run test:visual:update` | Capture/update all 78 local screenshot baselines and rebuild `tests/visual/visual-gallery.html`. |
| `npm run test:visual:gallery` | Rebuild the self-contained interactive side-by-side HTML review board (`tests/visual/visual-gallery.html`) with inlined PNGs. |
| `npm run test:visual:serve` | Serve `tests/visual/visual-gallery.html` locally at `http://localhost:3109/`. |
| `npm run test:visual:report` | Open the generated Playwright HTML diff report. |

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
