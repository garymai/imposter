---
name: imposter-dev-qa
description: >-
  Development, testing, data-integrity, and LAN restart workflow for the Imposter party
  game repository. Use when editing, testing, auditing, or running the Imposter app.
---

# Imposter Repo Dev & QA Runbook

## Data Preservation & Alignment

- **Preserve live custom questions:** Never clear, reset, or overwrite `server/custom_questions.json` (it stores live user-submitted custom questions from real play sessions). Always isolate tests and ad-hoc scripts by setting `CUSTOM_QUESTIONS_PATH` to a temporary file.
- **Keep word datasets in sync:** Whenever editing `server/words.json` (10 categories, 410 words), update both:
  - `server/word_hints.json` (every word mapped to non-empty 1–2 word `vague`, `balanced`, and `close` hints, never containing the target word case-insensitively)
  - `server/double_blind_words.json` (matching category IDs with curated close word pairs)

## Mode Secrecy Invariants

- **Classic Word:** Imposters receive `word: null` until `results`; `hint` / `hintLevel` are attached ONLY when `!doubleBlind && isImposter && imposterHintLevel > 0` (never for Innocents or Double Blind).
- **Double Blind Classic:** Innocents and Imposters receive identical `role: 'player'` state shape (no `fellowImposters`, no `hint`) until `imposter_guess`/`results`; `guessOptions` contains 5 unique words excluding both the secret word and decoy word.
- **Double Blind Question:** `revealedQuestion` remains `null` and roles stay hidden (`role: 'player'`) until `results`.

## Verification & Local LAN Restart

Use Windows PowerShell 5.1 with refreshed `Path` and `npm.cmd`:

1. Build client: `Set-Location "client"; npm.cmd run build` (verify lazy chunks split cleanly, e.g. `AvatarCustomizerModal`, `QRCodeModal`, `CustomQuestionModal`).
2. Run unit + Socket.IO E2E tests: `npm.cmd test` (covers `test_room.js` and `test_e2e_simulation.js` with isolated temp `CUSTOM_QUESTIONS_PATH`).
3. Run browser E2E/CSP/a11y/zoom suite: `npm.cmd run test:browser` (asserts `0` CSP violations and `0` console errors).
4. Restart the live server daemon (`node server/index.js`) on port `3000`, then verify:
   - `http://localhost:3000/api/health` returns HTTP `200`
   - `http://localhost:3000/` serves the newly built client JS/CSS bundle hash
   - Share both `http://localhost:3000` and the current LAN URL printed at startup.
