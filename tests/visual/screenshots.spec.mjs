import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const socketIoClientPath = require.resolve('socket.io-client', {
  paths: [path.resolve(__dirname, '../../client/node_modules'), __dirname]
});
const { io: ClientIO } = require(socketIoClientPath);

const APP_URL = 'http://127.0.0.1:3107';
const CONTROL_URL = 'http://127.0.0.1:3108';
const FULLPAGE_CSS = path.join(__dirname, 'fullpage.css');

const BOT_PROFILES = [
  { name: 'Alex', avatar: '🐱', avatarCustom: { hat: 'crown', drawing: null }, answer: 'Pretzels' },
  { name: 'Bella', avatar: '🐶', avatarCustom: { hat: 'halo', drawing: null }, answer: 'Nachos' },
  { name: 'Chris', avatar: '🐼', avatarCustom: { hat: 'sunglasses', drawing: null }, answer: 'Candy' },
  { name: 'Dana', avatar: '🦁', avatarCustom: { hat: 'party', drawing: null }, answer: 'Chips' },
  { name: 'Eli', avatar: '🐨', avatarCustom: { hat: 'cowboy', drawing: null }, answer: 'Cookies' },
  { name: 'Faye', avatar: '🦄', avatarCustom: { hat: 'cap', drawing: null }, answer: 'Gummies' },
  { name: 'Gabe', avatar: '🐸', avatarCustom: { hat: 'bow', drawing: null }, answer: 'Jerky' },
  { name: 'Hana', avatar: '🐵', avatarCustom: { hat: 'headphones', drawing: null }, answer: 'Brownies' },
  { name: 'Ivan', avatar: '🐙', avatarCustom: { hat: 'horns', drawing: null }, answer: 'Peanuts' },
  { name: 'Jade', avatar: '🦉', avatarCustom: { hat: 'grad', drawing: null }, answer: 'Salsa' },
  { name: 'Kai', avatar: '🐯', avatarCustom: { hat: 'santa', drawing: null }, answer: 'Donuts' }
];

const CUSTOM_NORMAL = 'Best snack for movie night?';
const CUSTOM_IMPOSTER = 'Best snack for a long road trip?';

let activeBots = [];

function emitAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for ack: ${event}`)), 8000);
    socket.emit(event, payload, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

async function resetServer(seed) {
  const res = await fetch(`${CONTROL_URL}/reset?seed=${seed}`, { method: 'POST' });
  if (!res.ok) {
    throw new Error(`Visual server reset failed: ${res.status}`);
  }
}

async function waitStable(page) {
  await page.evaluate(async () => {
    if (document.fonts?.ready) {
      await document.fonts.ready;
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
}

async function snap(page, file, { fullPage = true } = {}) {
  await waitStable(page);
  if (fullPage) {
    await expect(page).toHaveScreenshot(file, { fullPage: true, stylePath: FULLPAGE_CSS });
  } else {
    await expect(page).toHaveScreenshot(file, { fullPage: false });
  }
}

async function connectBot(profile, ipIndex) {
  const socket = ClientIO(APP_URL, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    extraHeaders: { 'x-forwarded-for': `198.51.100.${ipIndex}` }
  });
  activeBots.push(socket);
  const stateRef = { current: null };
  socket.on('room_state', (state) => {
    stateRef.current = state;
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Bot ${profile.name} connect timeout`)), 8000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  return { socket, profile, stateRef };
}

async function connectBotsAndJoin(roomCode, count = 3, startIndex = 0) {
  const bots = [];
  for (let i = 0; i < count; i += 1) {
    const profile = BOT_PROFILES[startIndex + i];
    const bot = await connectBot(profile, 10 + startIndex + i);
    const joinRes = await emitAck(bot.socket, 'join_room', {
      roomCode,
      playerName: profile.name,
      avatar: profile.avatar,
      avatarCustom: profile.avatarCustom
    });
    if (!joinRes?.success) {
      throw new Error(`Bot ${profile.name} failed to join ${roomCode}: ${JSON.stringify(joinRes)}`);
    }
    bots.push(bot);
  }
  return bots;
}

async function createHostRoom(page, hostName = 'Maya') {
  await page.goto('/');
  await page.evaluate(() => { try { window.sessionStorage.clear(); } catch {} });
  await page.reload();
  await page.getByRole('button', { name: 'Enter Room' }).waitFor({ state: 'visible' });
  await page.getByRole('tab', { name: 'Host Game' }).click();
  await page.locator('#lobby-player-name').fill(hostName);
  await page.getByRole('button', { name: 'Create Room' }).click();
  const codeHeading = page.locator('h1').first();
  await expect(codeHeading).toHaveText(/^[A-Z]{4}$/);
  return (await codeHeading.innerText()).trim();
}

async function readyAllBots(bots) {
  await Promise.all(bots.map((b) => emitAck(b.socket, 'player_ready', {})));
}

async function advanceHostToVoting(page) {
  const skipBtn = page.getByRole('button', { name: /Skip Directly to Discussion & Voting|Finish Clues & Start Voting/i });
  await skipBtn.waitFor({ state: 'visible' });
  await skipBtn.click();
  await page.getByRole('button', { name: /Select \d+ More Suspect|Confirm Vote/i }).waitFor({ state: 'visible' });
}

async function selectVotingCard(page, playerName) {
  await page.locator('button', { hasText: playerName }).first().click();
}

async function scrollModal(page, pos) {
  await page.evaluate((where) => {
    const dlg = document.querySelector('[role="dialog"][aria-modal="true"]');
    if (!dlg) return;
    const targets = [dlg, ...dlg.querySelectorAll('div')];
    for (const el of targets) {
      if (el.scrollHeight > el.clientHeight + 2) {
        el.scrollTop = where === 'bottom' ? el.scrollHeight : 0;
      }
    }
  }, pos);
}

async function drawDeterministicStroke(page) {
  await page.evaluate(() => {
    const stage = document.querySelector('[data-testid="avatar-draw-stage"]');
    const inner = document.querySelector('[data-testid="avatar-draw-inner"]');
    if (!stage || !inner) throw new Error('Avatar draw stage missing');
    const r = inner.getBoundingClientRect();
    const pts = [
      [0.2, 0.72],
      [0.35, 0.8],
      [0.5, 0.82],
      [0.65, 0.8],
      [0.8, 0.72]
    ];
    stage.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 1,
        button: 0,
        clientX: r.left + r.width * pts[0][0],
        clientY: r.top + r.height * pts[0][1]
      })
    );
    for (let i = 1; i < pts.length; i += 1) {
      stage.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          pointerId: 1,
          clientX: r.left + r.width * pts[i][0],
          clientY: r.top + r.height * pts[i][1]
        })
      );
    }
    stage.dispatchEvent(
      new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 1,
        clientX: r.left + r.width * pts[pts.length - 1][0],
        clientY: r.top + r.height * pts[pts.length - 1][1]
      })
    );
  });
}

async function openAndAddCustomQuestion(page, { captureModalFile = null } = {}) {
  await page.locator('button.bg-amber-500').click();
  await page.locator('button[aria-label="Close custom questions modal"]').waitFor({ state: 'visible' });
  await page.locator('textarea[placeholder*="catchphrase"]').fill(CUSTOM_NORMAL);
  await page.locator('textarea[placeholder*="supervillain"]').fill(CUSTOM_IMPOSTER);
  await page.getByRole('button', { name: 'Add Question to Room' }).click();
  await expect(page.getByText(/Added to room|1 custom question/i).first()).toBeVisible();
  if (captureModalFile) {
    await scrollModal(page, 'top');
    await snap(page, captureModalFile, { fullPage: false });
  }
  await page.keyboard.press('Escape');
  await page.locator('[role="dialog"][aria-modal="true"]').waitFor({ state: 'detached' });
}

test.describe('Visual review gallery (26 screens × 3 devices)', () => {
  let pageErrors = [];
  let consoleErrors = [];

  test.beforeEach(async ({ page }) => {
    pageErrors = [];
    consoleErrors = [];
    activeBots = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
  });

  test.afterEach(async () => {
    for (const s of activeBots) {
      try {
        s.disconnect();
      } catch {
        // Ignore disconnect cleanup errors
      }
    }
    activeBots = [];
    expect(pageErrors, `Unexpected page errors: ${pageErrors.join(' | ')}`).toEqual([]);
    expect(consoleErrors, `Unexpected console errors: ${consoleErrors.join(' | ')}`).toEqual([]);
  });

  test('01-04 Home & Avatar Customizer', async ({ page }) => {
    await resetServer(100);
    await page.goto('/');
    await page.getByRole('button', { name: 'Enter Room' }).waitFor({ state: 'visible' });
    await snap(page, '01-home-join.png');

    await page.getByRole('tab', { name: 'Host Game' }).click();
    await page.getByRole('button', { name: 'Create Room' }).waitFor({ state: 'visible' });
    await snap(page, '02-home-create.png');

    await page.locator('#lobby-player-name').fill('Maya');
    await page.locator('button[aria-label="Customize avatar"]').click();
    await page.locator('[data-testid="avatar-draw-stage"]').waitFor({ state: 'visible' });
    await page.locator('button[aria-label="Wizard accessory"]').click();
    await page.locator('#avatar-brush-size').fill('8');
    await drawDeterministicStroke(page);

    await scrollModal(page, 'top');
    await snap(page, '03-avatar-customizer-top.png', { fullPage: false });

    await scrollModal(page, 'bottom');
    await snap(page, '04-avatar-customizer-hats.png', { fullPage: false });
  });

  test('05, 07, 08, 10, 11 Lobby Host Modes & Modals', async ({ page }) => {
    await resetServer(101);
    await page.goto('/');
    await page.getByRole('button', { name: 'Enter Room' }).waitFor({ state: 'visible' });
    await page.getByRole('tab', { name: 'Host Game' }).click();
    await page.locator('#lobby-player-name').fill('Maya');

    await page.locator('button[aria-label="Customize avatar"]').click();
    await page.locator('[data-testid="avatar-draw-stage"]').waitFor({ state: 'visible' });
    await page.locator('button[aria-label="Wizard accessory"]').click();
    await page.locator('#avatar-brush-size').fill('8');
    await drawDeterministicStroke(page);
    await page.getByRole('button', { name: 'Save Avatar' }).click();
    await page.locator('[role="dialog"][aria-modal="true"]').waitFor({ state: 'detached' });

    await page.getByRole('button', { name: 'Create Room' }).click();
    const codeHeading = page.locator('h1').first();
    await expect(codeHeading).toHaveText(/^[A-Z]{4}$/);
    const roomCode = (await codeHeading.innerText()).trim();
    await connectBotsAndJoin(roomCode, 3);
    await expect(page.getByText('4 Players')).toBeVisible();

    // 05: Classic Host Lobby
    const wordFieldset = page.locator('fieldset', { hasText: 'Word Categories' });
    await wordFieldset.getByRole('button', { name: 'Clear' }).click();
    await wordFieldset.locator('label', { hasText: 'Food & Drinks' }).click();
    await wordFieldset.locator('label', { hasText: 'Animals' }).click();
    await expect(page.getByText('2 of 10 selected')).toBeVisible();
    await snap(page, '05-lobby-classic-host.png');

    // 10: QR Code modal (deterministic LAN IP 192.168.1.50)
    await page.locator('button[aria-label="Show QR code"]').click();
    await page.locator('canvas').waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const c = document.querySelector('[role="dialog"] canvas');
      if (!c || !c.width || !c.height) return false;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4) if (d[i] < 100) return true;
      return false;
    });
    await snap(page, '10-modal-qr-code.png', { fullPage: false });
    await page.keyboard.press('Escape');
    await page.locator('[role="dialog"][aria-modal="true"]').waitFor({ state: 'detached' });

    // 07: Double Blind Classic Lobby
    await page.locator('#lobby-double-blind').check();
    await page.getByRole('group', { name: 'Decoy word closeness' }).getByRole('button', { name: 'Close' }).click();
    await expect(page.getByText('Decoy Word Closeness')).toBeVisible();
    await snap(page, '07-lobby-double-blind.png');

    // 11: Custom Questions modal + 08: Question Mode expanded multi-select
    await page.getByRole('button', { name: /Question Imposter/i }).click();
    await openAndAddCustomQuestion(page, { captureModalFile: '11-modal-custom-questions.png' });
    await page.locator('#lobby-question-categories-toggle').click();
    const qPanel = page.locator('#lobby-question-categories-panel');
    await qPanel.waitFor({ state: 'visible' });
    await expect(qPanel.locator('label', { hasText: 'Custom Questions' })).toBeVisible();
    await qPanel.getByRole('button', { name: 'Clear' }).click();
    await qPanel.locator('label', { hasText: 'Food & Dining' }).click();
    await qPanel.locator('label', { hasText: 'Travel' }).click();
    await expect(page.getByText(/2 of \d+ selected/)).toBeVisible();
    await snap(page, '08-lobby-questions-picker.png');
  });

  test('06, 09, 21 Guest Lobby, 12p Live Viewport & 4-Imposter Voting', async ({ page }) => {
    // 06: Guest view of Lobby (read-only settings summary, (You) pinned first)
    await resetServer(102);
    const hostBot = await connectBot(BOT_PROFILES[0], 50);
    const createRes = await emitAck(hostBot.socket, 'create_room', {
      playerName: BOT_PROFILES[0].name,
      avatar: BOT_PROFILES[0].avatar,
      avatarCustom: BOT_PROFILES[0].avatarCustom
    });
    if (!createRes?.success) throw new Error(`Bot create_room failed: ${JSON.stringify(createRes)}`);
    const guestRoomCode = createRes.roomCode;
    await emitAck(hostBot.socket, 'update_settings', {
      newSettings: { categoryIds: ['food', 'animals'], imposterHintLevel: 2 }
    });
    await connectBotsAndJoin(guestRoomCode, 2, 1);

    await page.goto('/');
    await page.getByRole('button', { name: 'Enter Room' }).waitFor({ state: 'visible' });
    await page.locator('#lobby-player-name').fill('Maya');
    await page.locator('#lobby-room-code').fill(guestRoomCode);
    await page.getByRole('button', { name: 'Enter Room' }).click();
    await expect(page.getByText('4 Players')).toBeVisible();
    await expect(page.getByText('Waiting for the host to start the game...')).toBeVisible();
    await snap(page, '06-lobby-classic-guest.png');

    // 09 & 21: 12-player Lobby (live sticky footer + scroll fade) & 4-imposter Voting
    await resetServer(103);
    const room12Code = await createHostRoom(page, 'Maya');
    const bots11 = await connectBotsAndJoin(room12Code, 11, 0);
    await expect(page.getByText('12 Players')).toBeVisible();
    await page.getByRole('button', { name: '3 imposters' }).click();
    await expect(page.getByRole('button', { name: '3 imposters' })).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => window.scrollTo(0, 0));
    await snap(page, '09-lobby-12p-viewport.png', { fullPage: false });

    await page.getByRole('button', { name: '4 imposters' }).click();
    await expect(page.getByRole('button', { name: '4 imposters' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Start Game' }).click();
    await page.getByRole('button', { name: /Reveal secret/i }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: /Reveal secret/i }).click();
    await page.getByRole('button', { name: /^Ready$/i }).click();
    await readyAllBots(bots11);
    await advanceHostToVoting(page);
    await selectVotingCard(page, 'Alex');
    await selectVotingCard(page, 'Bella');
    await expect(page.getByRole('button', { name: /Select 2 More Suspects/i })).toBeVisible();
    await snap(page, '21-voting-multi-4imp.png');
  });

  test('12, 13, 16, 23, 24, 26 Classic Innocent Flow, Clue Hint Results & Double Blind Results', async ({ page }) => {
    // Seed 1: Host (Maya) is Innocent, Bella (b2) is Imposter
    await resetServer(1);
    const roomCode = await createHostRoom(page, 'Maya');
    const bots = await connectBotsAndJoin(roomCode, 3);
    await expect(page.getByText('4 Players')).toBeVisible();
    await page.getByRole('button', { name: 'Start Game' }).click();

    // 12: RoleCard Hidden
    const revealBtn = page.getByRole('button', { name: 'Reveal secret role' });
    await expect(revealBtn).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reveal Role First' })).toBeDisabled();
    await snap(page, '12-role-card-hidden.png');

    // 13: RoleCard Innocent Revealed
    await revealBtn.click();
    await expect(page.getByText('The Secret Word Is')).toBeVisible();
    await snap(page, '13-role-card-innocent.png');

    // 16: Clue Round
    await page.getByRole('button', { name: /^Ready$/i }).click();
    await readyAllBots(bots);
    await expect(page.getByText('Turn Order')).toBeVisible();
    await snap(page, '16-clue-round.png');

    // 26: Standard Classic Results (seed 1: Bella is deterministically Imposter, Clue Hint = Balanced)
    await advanceHostToVoting(page);
    const classicImpBot = bots[1];
    const classicInnBot = bots[0];
    if (classicImpBot.stateRef.current?.roleInfo?.role !== 'imposter') {
      throw new Error(`Expected bots[1] (${classicImpBot.profile.name}) to be Imposter under seed 1`);
    }
    await selectVotingCard(page, classicImpBot.profile.name);
    for (const b of bots) {
      const target = b === classicImpBot
        ? classicInnBot.stateRef.current.myPlayerId
        : classicImpBot.stateRef.current.myPlayerId;
      await emitAck(b.socket, 'submit_vote', { targetIds: [target] });
    }
    await page.getByRole('button', { name: /Confirm Vote for 1 Suspect/i }).click();
    await expect(page.getByText(/Imposter Was Caught!/i)).toBeVisible();
    const classicGuessAck = await emitAck(classicImpBot.socket, 'submit_imposter_guess', { guessedWord: 'ZZZZ_NOT_THE_WORD' });
    if (!classicGuessAck?.success) throw new Error(`Bot submit_imposter_guess failed: ${JSON.stringify(classicGuessAck)}`);
    await page.getByRole('button', { name: /Play Again/i }).waitFor({ state: 'visible' });
    await expect(page.locator('[data-testid="results-hero-imposter-hint"]')).toBeVisible();
    await snap(page, '26-results-classic-hint.png');

    // 23 & 24: Double Blind Classic (seed 1: Host Innocent, bot Imposter caught -> wrong guess -> Innocents Win)
    await resetServer(1);
    const dbRoomCode = await createHostRoom(page, 'Maya');
    const dbBots = await connectBotsAndJoin(dbRoomCode, 3);
    await expect(page.getByText('4 Players')).toBeVisible();
    await page.locator('#lobby-double-blind').check();
    await expect(page.getByText('Decoy Word Closeness')).toBeVisible();
    await page.getByRole('button', { name: 'Start Game' }).click();
    await page.getByRole('button', { name: /Reveal secret/i }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: /Reveal secret/i }).click();
    await page.getByRole('button', { name: /^Ready$/i }).click();
    await readyAllBots(dbBots);
    await advanceHostToVoting(page);

    // Under seed 1 in Double Blind Classic, roleInfo.role is hidden ('player'); Bella (dbBots[1]) is deterministically Imposter
    const impBot = dbBots[1];
    const innBot = dbBots[0];
    await selectVotingCard(page, impBot.profile.name);
    for (const b of dbBots) {
      const target = b === impBot
        ? innBot.stateRef.current.myPlayerId
        : impBot.stateRef.current.myPlayerId;
      await emitAck(b.socket, 'submit_vote', { targetIds: [target] });
    }
    await page.getByRole('button', { name: /Confirm Vote for 1 Suspect/i }).click();

    // 23: Innocent Waiting + Host Skip AFK
    await expect(page.getByText(/Imposter Was Caught!/i)).toBeVisible();
    await snap(page, '23-imposter-guess-innocent.png');

    // 24: Double Blind Classic Results (Innocents Win + decoy word)
    const guessAck = await emitAck(impBot.socket, 'submit_imposter_guess', { guessedWord: 'ZZZZ_NOT_THE_WORD' });
    if (!guessAck?.success) throw new Error(`Bot submit_imposter_guess failed: ${JSON.stringify(guessAck)}`);
    await page.getByRole('button', { name: /Play Again/i }).waitFor({ state: 'visible' });
    await expect(page.getByText('Innocents Win!')).toBeVisible();
    await snap(page, '24-results-classic-db.png');
  });

  test('14, 15, 22 Imposter Hint & Double Blind Plot Twist', async ({ page }) => {
    // Seed 8: Host (Maya) is Imposter (Classic with Clue Hint = Balanced)
    await resetServer(8);
    const room8Code = await createHostRoom(page, 'Maya');
    await connectBotsAndJoin(room8Code, 3);
    await expect(page.getByText('4 Players')).toBeVisible();
    await page.getByRole('button', { name: 'Start Game' }).click();
    const reveal8 = page.getByRole('button', { name: 'Reveal secret role' });
    await expect(reveal8).toBeVisible();
    await reveal8.click();
    await expect(page.getByText('??? HIDDEN ???')).toBeVisible();
    await expect(page.getByText(/Clue Hint/i)).toBeVisible();
    await snap(page, '14-role-card-imposter-hint.png');

    // Seed 18: Host (Maya) is Imposter (Double Blind Classic -> neutral decoy word -> Plot Twist)
    await resetServer(18);
    const room18Code = await createHostRoom(page, 'Maya');
    const bots18 = await connectBotsAndJoin(room18Code, 3);
    await expect(page.getByText('4 Players')).toBeVisible();
    await page.locator('#lobby-double-blind').check();
    await expect(page.getByText('Decoy Word Closeness')).toBeVisible();
    await page.getByRole('button', { name: 'Start Game' }).click();
    const reveal18 = page.getByRole('button', { name: /Reveal secret/i });
    await expect(reveal18).toBeVisible();
    await reveal18.click();
    await expect(page.getByText('Your Assigned Word')).toBeVisible();
    await snap(page, '15-role-card-double-blind.png');

    await page.getByRole('button', { name: /^Ready$/i }).click();
    await readyAllBots(bots18);
    await advanceHostToVoting(page);

    const sample18 = bots18[0].stateRef.current;
    const hostPlayer18 = sample18.players.find((p) => p.name === 'Maya');
    await selectVotingCard(page, 'Alex');
    for (const b of bots18) {
      await emitAck(b.socket, 'submit_vote', { targetIds: [hostPlayer18.id] });
    }
    await page.getByRole('button', { name: /Confirm Vote for 1 Suspect/i }).click();
    await expect(page.getByText(/Plot Twist/i)).toBeVisible();
    await expect(page.getByText(/Your decoy word was:/i)).toBeVisible();
    await snap(page, '22-imposter-guess-imposter.png');
  });

  test('17, 18, 19, 20, 25 Question Mode, Double Blind Reveal, Voting & Imposters Win', async ({ page }) => {
    await resetServer(303);
    const roomCode = await createHostRoom(page, 'Maya');
    const bots = await connectBotsAndJoin(roomCode, 3);
    await expect(page.getByText('4 Players')).toBeVisible();

    await page.getByRole('button', { name: /Question Imposter/i }).click();
    await openAndAddCustomQuestion(page);
    await page.locator('#lobby-question-categories-toggle').click();
    const qPanel = page.locator('#lobby-question-categories-panel');
    await qPanel.waitFor({ state: 'visible' });
    await expect(qPanel.locator('label', { hasText: 'Custom Questions' })).toBeVisible();
    await qPanel.getByRole('button', { name: 'Clear' }).click();
    await qPanel.locator('label', { hasText: 'Custom Questions' }).click();
    await expect(page.locator('button[aria-label="Remove Custom Questions category"]')).toBeVisible();

    // 17: Question Answering
    await page.getByRole('button', { name: 'Start Game' }).click();
    const answerInput = page.locator('input[placeholder="Type a short answer..."]');
    await answerInput.waitFor({ state: 'visible' });
    await snap(page, '17-question-answering.png');

    // 18: Question Reveal (Standard)
    await answerInput.fill('Popcorn');
    await page.getByRole('button', { name: 'Submit Answer' }).click();
    for (const b of bots) {
      await emitAck(b.socket, 'submit_answer', { answer: b.profile.answer });
    }
    await page.getByRole('button', { name: /Start Imposter Voting/i }).waitFor({ state: 'visible' });
    await snap(page, '18-question-reveal.png');

    // 20: Voting (1 Imposter, Alex selected)
    await page.getByRole('button', { name: /Start Imposter Voting/i }).click();
    await page.getByRole('button', { name: /Confirm Vote|Select 1 More Suspect/i }).waitFor({ state: 'visible' });
    await selectVotingCard(page, 'Alex');
    await expect(page.getByRole('button', { name: /Confirm Vote for 1 Suspect/i })).toBeVisible();
    await snap(page, '20-voting-single.png');

    // 25: Results (Question Mode — vote out an Innocent bot so Imposters Win!)
    const impBot = bots.find((b) => b.stateRef.current?.roleInfo?.role === 'imposter');
    const victimBot = bots.find((b) => b !== impBot);
    const otherBot = bots.find((b) => b !== victimBot);
    const victimId = victimBot.stateRef.current.myPlayerId;
    const otherId = otherBot.stateRef.current.myPlayerId;
    if (victimBot.profile.name !== 'Alex') {
      await selectVotingCard(page, 'Alex');
      await selectVotingCard(page, victimBot.profile.name);
    }
    for (const b of bots) {
      const target = b === victimBot ? otherId : victimId;
      const vAck = await emitAck(b.socket, 'submit_vote', { targetIds: [target] });
      if (!vAck?.success) throw new Error(`Bot vote failed: ${JSON.stringify(vAck)}`);
    }
    await page.getByRole('button', { name: /Confirm Vote for 1 Suspect/i }).click();
    await page.getByRole('button', { name: /Play Again/i }).waitFor({ state: 'visible' });
    await expect(page.getByText(/Imposter.*Win/i)).toBeVisible();
    await snap(page, '25-results-questions-imposter-win.png');

    // 19: Question Reveal (Double Blind with Peek Question expanded)
    await resetServer(304);
    const dbQCode = await createHostRoom(page, 'Maya');
    const dbQBots = await connectBotsAndJoin(dbQCode, 3);
    await expect(page.getByText('4 Players')).toBeVisible();
    await page.getByRole('button', { name: /Question Imposter/i }).click();
    await page.locator('#lobby-double-blind').check();
    await openAndAddCustomQuestion(page);
    await page.locator('#lobby-question-categories-toggle').click();
    const dbQPanel = page.locator('#lobby-question-categories-panel');
    await dbQPanel.waitFor({ state: 'visible' });
    await expect(dbQPanel.locator('label', { hasText: 'Custom Questions' })).toBeVisible();
    await dbQPanel.getByRole('button', { name: 'Clear' }).click();
    await dbQPanel.locator('label', { hasText: 'Custom Questions' }).click();
    await page.getByRole('button', { name: 'Start Game' }).click();
    const dbInput = page.locator('input[placeholder="Type a short answer..."]');
    await dbInput.waitFor({ state: 'visible' });
    await dbInput.fill('Popcorn');
    await page.getByRole('button', { name: 'Submit Answer' }).click();
    for (const b of dbQBots) {
      await emitAck(b.socket, 'submit_answer', { answer: b.profile.answer });
    }
    await page.getByRole('button', { name: /Start Imposter Voting/i }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: /Peek Question/i }).click();
    await expect(page.getByRole('button', { name: /Hide Question/i })).toBeVisible();
    await snap(page, '19-question-reveal-double-blind.png');
  });
});
