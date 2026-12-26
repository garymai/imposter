const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getLocalIpAddress } = require('./networkUtils');

// Load curated words & questions
const categoriesData = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'words.json'), 'utf-8')
);
const wordHintsData = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'word_hints.json'), 'utf-8')
);
const IMPOSTER_HINT_KEYS = { 1: 'vague', 2: 'balanced', 3: 'close' };
const ALLOWED_AVATAR_HATS = new Set([
  'crown', 'tophat', 'cap', 'party', 'cowboy', 'wizard',
  'grad', 'santa', 'halo', 'horns', 'sunglasses', 'bow', 'headphones'
]);
const MAX_AVATAR_DRAWING_BYTES = 16 * 1024;
const MAX_AVATAR_DRAWING_CHARS = 22000;
const MAX_AVATAR_IMAGE_DIM = 128;
const AVATAR_DRAWING_DATA_URL_RE = /^data:image\/(webp|png);base64,([A-Za-z0-9+/]+=*)$/;

function validateAvatarDrawingDataUrl(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_AVATAR_DRAWING_CHARS) {
    return null;
  }
  const match = raw.match(AVATAR_DRAWING_DATA_URL_RE);
  if (!match) return null;
  const format = match[1];
  const b64 = match[2];
  if (b64.length === 0 || b64.length % 4 !== 0) return null;

  const buf = Buffer.from(b64, 'base64');
  if (buf.length === 0 || buf.length > MAX_AVATAR_DRAWING_BYTES) return null;
  if (buf.toString('base64') !== b64) return null;

  let width = 0;
  let height = 0;

  if (format === 'png') {
    if (
      buf.length < 24 ||
      buf[0] !== 0x89 ||
      buf[1] !== 0x50 ||
      buf[2] !== 0x4e ||
      buf[3] !== 0x47 ||
      buf[4] !== 0x0d ||
      buf[5] !== 0x0a ||
      buf[6] !== 0x1a ||
      buf[7] !== 0x0a ||
      buf.toString('ascii', 12, 16) !== 'IHDR'
    ) {
      return null;
    }
    width = buf.readUInt32BE(16);
    height = buf.readUInt32BE(20);
  } else {
    if (
      buf.length < 25 ||
      buf.toString('ascii', 0, 4) !== 'RIFF' ||
      buf.toString('ascii', 8, 12) !== 'WEBP'
    ) {
      return null;
    }
    const riffSize = buf.readUInt32LE(4);
    if (riffSize < 12 || riffSize + 8 > buf.length || buf.length - (riffSize + 8) > 1) {
      return null;
    }
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8 ') {
      if (
        buf.length < 30 ||
        (buf[20] & 0x01) !== 0 ||
        buf[23] !== 0x9d ||
        buf[24] !== 0x01 ||
        buf[25] !== 0x2a
      ) {
        return null;
      }
      width = buf.readUInt16LE(26) & 0x3fff;
      height = buf.readUInt16LE(28) & 0x3fff;
    } else if (chunk === 'VP8L') {
      if (buf.length < 25 || buf[20] !== 0x2f) return null;
      const bits = buf.readUInt32LE(21);
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
    } else if (chunk === 'VP8X') {
      if (buf.length < 30 || buf.readUInt32LE(16) !== 10 || (buf[20] & 0x02) !== 0) {
        return null;
      }
      width = (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1;
      height = (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1;
    } else {
      return null;
    }
  }

  if (
    width < 1 ||
    width > MAX_AVATAR_IMAGE_DIM ||
    height < 1 ||
    height > MAX_AVATAR_IMAGE_DIM
  ) {
    return null;
  }

  return raw;
}

function sanitizeAvatarCustom(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const hat =
    typeof raw.hat === 'string' && ALLOWED_AVATAR_HATS.has(raw.hat) ? raw.hat : null;
  const drawing = validateAvatarDrawingDataUrl(raw.drawing);

  if (!hat && !drawing) return null;
  return { hat, drawing };
}

const doubleBlindWordsData = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'double_blind_words.json'), 'utf-8')
);
const doubleBlindPairsByCategoryId = new Map(
  doubleBlindWordsData.map(c => [c.id, c.pairs])
);
const doubleBlindWordPoolByCategoryId = new Map(
  doubleBlindWordsData.map(c => {
    const seen = new Set();
    const unique = [];
    for (const entry of c.pairs) {
      for (const key of ['word', 'close', 'balanced', 'vague']) {
        const w = entry && entry[key];
        if (typeof w !== 'string') continue;
        const trimmed = w.trim();
        const lower = trimmed.toLowerCase();
        if (!trimmed || seen.has(lower)) continue;
        seen.add(lower);
        unique.push(trimmed);
      }
    }
    return [c.id, unique];
  })
);
const questionsData = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf-8')
);
const questionCategories = Array.from(new Set(questionsData.map(q => q.category)));

// Path to persistent custom questions storage
const CUSTOM_QUESTIONS_PATH =
  process.env.CUSTOM_QUESTIONS_PATH || path.join(__dirname, 'custom_questions.json');
const MAX_ROOMS = Number(process.env.MAX_ROOMS) > 0 ? Number(process.env.MAX_ROOMS) : 100;
const MAX_PLAYERS = 24;
const MIN_PLAYERS_BY_IMPOSTERS = { 1: 3, 2: 5, 3: 9, 4: 12 };

// Serialized async persistence queue for custom_questions.json
let persistQueue = Promise.resolve();
let latestPendingQuestionsJson = null;

async function writeFileAtomic(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.promises.writeFile(tmpPath, content, 'utf-8');
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    try {
      await fs.promises.unlink(tmpPath);
    } catch {
      // Ignore cleanup failure for temp file
    }
    throw err;
  }
}

function writeFileAtomicSync(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure for temp file
    }
    throw err;
  }
}

async function runPersistAttempt() {
  if (latestPendingQuestionsJson === null) return;
  const payload = latestPendingQuestionsJson;
  try {
    await writeFileAtomic(CUSTOM_QUESTIONS_PATH, payload);
    if (latestPendingQuestionsJson === payload) {
      latestPendingQuestionsJson = null;
    }
  } catch (err) {
    console.error('Could not save custom_questions.json:', err.message);
  }
}

function saveCustomQuestions(questions) {
  let serialized;
  try {
    serialized = JSON.stringify(questions, null, 2);
  } catch (err) {
    console.error('Could not serialize custom_questions.json:', err.message);
    return persistQueue;
  }
  latestPendingQuestionsJson = serialized;
  persistQueue = persistQueue.then(runPersistAttempt);
  return persistQueue;
}

function flushCustomQuestions() {
  if (latestPendingQuestionsJson !== null) {
    persistQueue = persistQueue.then(runPersistAttempt);
  }
  return persistQueue;
}

function flushCustomQuestionsSync() {
  if (latestPendingQuestionsJson === null) return;
  const payload = latestPendingQuestionsJson;
  try {
    writeFileAtomicSync(CUSTOM_QUESTIONS_PATH, payload);
    if (latestPendingQuestionsJson === payload) {
      latestPendingQuestionsJson = null;
    }
  } catch (err) {
    console.error('Could not flush custom_questions.json:', err.message);
  }
}

process.once('beforeExit', flushCustomQuestionsSync);

function hashToken(token) {
  if (typeof token !== 'string' || !token) return null;
  return crypto.createHash('sha256').update(token).digest('hex');
}

function isQuestionAuthor(q, player, socketId) {
  if (!q) return false;
  if (!q.inherited && q.authorId && q.authorId === socketId) return true;
  if (q.authorTokenHash && player && player.reconnectToken) {
    return hashToken(player.reconnectToken) === q.authorTokenHash;
  }
  return false;
}

function toPublicCustomPair(q) {
  if (!q) return null;
  const { authorTokenHash, originRoomCode, ...publicFields } = q;
  return publicFields;
}

const MAX_CUSTOM_QUESTION_GRAPHEMES = 150;
function maxCodeUnitsForLen(maxLen) {
  return Math.max(maxLen * 4, maxLen + 32);
}
const MAX_CUSTOM_QUESTION_CODE_UNITS = maxCodeUnitsForLen(MAX_CUSTOM_QUESTION_GRAPHEMES);

function loadCustomQuestions() {
  try {
    if (fs.existsSync(CUSTOM_QUESTIONS_PATH)) {
      const content = fs.readFileSync(CUSTOM_QUESTIONS_PATH, 'utf-8');
      const data = JSON.parse(content);
      if (Array.isArray(data)) {
        const seenIds = new Set();
        return data
          .filter(
            q =>
              q &&
              typeof q === 'object' &&
              typeof q.normalQuestion === 'string' &&
              typeof q.imposterQuestion === 'string'
          )
          .map((q, idx) => {
            const normalQuestion = cleanString(q.normalQuestion, MAX_CUSTOM_QUESTION_GRAPHEMES);
            const imposterQuestion = cleanString(q.imposterQuestion, MAX_CUSTOM_QUESTION_GRAPHEMES);
            if (
              !normalQuestion ||
              !imposterQuestion ||
              normalQuestion.toLowerCase() === imposterQuestion.toLowerCase()
            ) {
              return null;
            }
            const id = cleanString(q.id, 100) || `custom_loaded_${Date.now()}_${idx}`;
            if (seenIds.has(id)) {
              return null;
            }
            seenIds.add(id);
            return {
              id,
              authorId: null,
              authorTokenHash: typeof q.authorTokenHash === 'string' ? q.authorTokenHash : null,
              originRoomCode: typeof q.originRoomCode === 'string' ? q.originRoomCode : null,
              authorName: cleanString(q.authorName, 30) || 'A Player',
              category: 'Custom Questions',
              icon: cleanString(q.icon, 10) || '⭐',
              normalQuestion,
              imposterQuestion,
              isCustom: true,
              createdAt: typeof q.createdAt === 'string' ? q.createdAt : new Date().toISOString()
            };
          })
          .filter(Boolean)
          .slice(-200);
      }
    }
  } catch (err) {
    console.warn('Could not load custom_questions.json:', err.message);
  }
  return [];
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const INVISIBLE_CHAR_RE = /(?:\p{Cf}|\p{Cc}|[\u034F\u17B4\u17B5\u180B-\u180F\u2800\u3164\u115F\u1160\uFFA0])/gu;
const COMBINING_MARK_RE = /\p{M}/u;
const VARIATION_SELECTOR_RE = /[\uFE00-\uFE0F]/u;
const EMOJI_VS_BASE_RE = /(?:\p{Extended_Pictographic}|[#*0-9])/u;
const VISIBLE_CHECK_STRIP_RE = /(?:\s|\p{M}|[\uFE00-\uFE0F\u180B-\u180F]|\p{Cf}|\p{Cc})/gu;

const MAX_COMBINING_MARKS_PER_GRAPHEME = 3;
const MAX_ZWJ_JOINS_PER_GRAPHEME = 4;
const MAX_CODE_UNITS_PER_GRAPHEME = 20;
const DEFAULT_MAX_RAW_CODE_UNITS = 2400;

function sliceSafeCodeUnits(str, maxUnits) {
  if (str.length <= maxUnits) return str;
  let end = maxUnits;
  const prev = str.charCodeAt(end - 1);
  if (prev >= 0xD800 && prev <= 0xDBFF) {
    end -= 1;
  }
  return str.slice(0, end);
}

function getGraphemes(str) {
  return Array.from(graphemeSegmenter.segment(str), s => s.segment);
}

function sanitizeGrapheme(grapheme) {
  const parts = grapheme.split('\u200D');
  const keptParts = [];
  let totalLen = 0;
  let zwjCount = 0;

  for (let i = 0; i < parts.length; i++) {
    if (i > 0 && zwjCount >= MAX_ZWJ_JOINS_PER_GRAPHEME) break;
    const part = parts[i];
    if (!part) continue;

    let partOut = '';
    let combiningCount = 0;
    for (const ch of part) {
      if (COMBINING_MARK_RE.test(ch)) {
        if (combiningCount >= MAX_COMBINING_MARKS_PER_GRAPHEME) continue;
        combiningCount += 1;
      } else if (!VARIATION_SELECTOR_RE.test(ch)) {
        combiningCount = 0;
      }
      if (partOut.length + ch.length > MAX_CODE_UNITS_PER_GRAPHEME) break;
      partOut += ch;
    }
    if (!partOut) continue;

    const addedLen = (keptParts.length > 0 ? 1 : 0) + partOut.length;
    if (totalLen + addedLen > MAX_CODE_UNITS_PER_GRAPHEME) break;

    if (keptParts.length > 0) zwjCount += 1;
    keptParts.push(partOut);
    totalLen += addedLen;
  }

  return keptParts.join('\u200D');
}

function cleanString(val, maxLen) {
  if (typeof val !== 'string') return '';
  // Pre-cap absurd raw input before regexes / Intl.Segmenter to prevent CPU DoS
  const rawCap =
    typeof maxLen === 'number'
      ? Math.max(maxLen * 16, 64)
      : DEFAULT_MAX_RAW_CODE_UNITS;
  const preCapped = sliceSafeCodeUnits(val, rawCap);

  // Strip invisible format/control/blank filler chars and Mongolian free variation selectors
  // while temporarily keeping ZWJ (\u200D) for emoji sequences
  const stripped = preCapped
    .replace(INVISIBLE_CHAR_RE, ch => (ch === '\u200D' ? '\u200D' : ''))
    .replace(/\s+/g, ' ');

  // Strip orphan/leading combining marks and variation selectors in a single pass
  let filtered = '';
  let lastChar = '';
  let hasBase = false;
  let lastWasVs = false;
  for (const ch of stripped) {
    if (ch === ' ') {
      filtered += ch;
      lastChar = ch;
      hasBase = false;
      lastWasVs = false;
      continue;
    }
    if (ch === '\u200D') {
      filtered += ch;
      lastChar = ch;
      lastWasVs = false;
      continue;
    }
    if (VARIATION_SELECTOR_RE.test(ch)) {
      const code = ch.codePointAt(0);
      const isEmojiVs = code === 0xFE0E || code === 0xFE0F;
      const canAttach =
        hasBase &&
        !lastWasVs &&
        lastChar !== ' ' &&
        lastChar !== '\u200D' &&
        (isEmojiVs ? EMOJI_VS_BASE_RE.test(lastChar) : true);
      if (!canAttach) continue;
      filtered += ch;
      lastChar = ch;
      lastWasVs = true;
      continue;
    }
    if (COMBINING_MARK_RE.test(ch)) {
      if (!hasBase || lastChar === ' ' || lastChar === '\u200D') continue;
      filtered += ch;
      lastChar = ch;
      lastWasVs = false;
      continue;
    }
    filtered += ch;
    lastChar = ch;
    hasBase = true;
    lastWasVs = false;
  }

  const normalized = filtered
    .replace(/\u200D+/g, '\u200D')
    .replace(/(^|\s)\u200D+|\u200D+(\s|$)/g, '$1$2')
    .replace(/\u200D/g, (_m, offset, str) => {
      const prev = str.slice(0, offset);
      const next = str.slice(offset + 1);
      return /(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F)$/u.test(prev) &&
        /^\p{Extended_Pictographic}/u.test(next)
        ? '\u200D'
        : '';
    })
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return '';

  // Canonicalize to Unicode NFC before bounding combining marks so canonically
  // equivalent NFC/NFD inputs (including bases with 4+ decomposed marks) cap identically.
  const nfcNormalized = normalized.normalize('NFC').trim();
  if (!nfcNormalized) return '';

  // Sanitize each grapheme cluster to bound combining marks and ZWJ chains
  const sanitizedGraphemes = getGraphemes(nfcNormalized)
    .map(sanitizeGrapheme)
    .filter(Boolean);

  if (sanitizedGraphemes.length === 0) return '';

  // Re-normalize to Unicode NFC after bounding combining marks so output stays canonical
  const nfcSanitized = sanitizedGraphemes.join('').normalize('NFC').trim();
  if (!nfcSanitized) return '';

  let finalGraphemes = getGraphemes(nfcSanitized);
  if (typeof maxLen === 'number') {
    if (finalGraphemes.length > maxLen) {
      finalGraphemes = finalGraphemes.slice(0, maxLen);
    }
    const maxCodeUnits = maxCodeUnitsForLen(maxLen);
    let totalUnits = finalGraphemes.reduce((sum, g) => sum + g.length, 0);
    while (finalGraphemes.length > 0 && totalUnits > maxCodeUnits) {
      totalUnits -= finalGraphemes.pop().length;
    }
  }

  const result = finalGraphemes.join('').trim();
  if (!result.replace(VISIBLE_CHECK_STRIP_RE, '')) return '';
  return result;
}

function normalizeGuess(str) {
  if (typeof str !== 'string') return '';
  return str
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`-]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isImposterGuessMatch(guess, actual) {
  const normGuess = normalizeGuess(guess);
  const normActual = normalizeGuess(actual);
  if (!normGuess || !normActual) return false;
  if (normGuess === normActual) return true;
  const noArtGuess = normGuess.replace(/^(the|a|an)\s+/, '').trim();
  const noArtActual = normActual.replace(/^(the|a|an)\s+/, '').trim();
  if (noArtGuess && noArtGuess === noArtActual) return true;
  return noArtGuess.replace(/\s+/g, '') === noArtActual.replace(/\s+/g, '');
}

class RoomManager {
  constructor() {
    this.rooms = new Map(); // roomCode -> roomData
    this.socketToRoom = new Map(); // socketId -> roomCode
    this.roomCleanupTimers = new Map(); // roomCode -> Timeout
    this.lobbyDisconnectTimers = new Map(); // `${roomCode}:${lowerName}` -> Timeout
    this.clueDisconnectTimers = new Map(); // roomCode -> { timer, speakerId }
    this.onRoomUpdated = null;
    this.onRoomDeletedListeners = new Set();
    this.lobbyGraceMs = 30000;
    this.clueDisconnectGraceMs = 15000;
    this.clueAdvanceGuardMs = 500;
    this.roomCleanupMs = 30 * 60 * 1000;
    this.maxRooms = MAX_ROOMS;
    this.persistentCustomQuestions = loadCustomQuestions();
  }

  flushCustomQuestions() {
    return flushCustomQuestions();
  }

  setOnRoomUpdated(fn) {
    this.onRoomUpdated = typeof fn === 'function' ? fn : null;
  }

  onRoomDeleted(fn) {
    if (typeof fn !== 'function') return () => {};
    this.onRoomDeletedListeners.add(fn);
    return () => {
      this.onRoomDeletedListeners.delete(fn);
    };
  }

  deleteRoom(code) {
    const existed = this.rooms.delete(code);
    if (existed) {
      for (const listener of this.onRoomDeletedListeners) {
        listener(code);
      }
    }
    return existed;
  }

  generateReconnectToken() {
    return crypto.randomBytes(16).toString('hex');
  }

  clearClueDisconnectTimer(code) {
    const existing = this.clueDisconnectTimers.get(code);
    if (existing) {
      clearTimeout(existing.timer);
      this.clueDisconnectTimers.delete(code);
    }
  }

  scheduleClueDisconnectSkip(room, expectedSpeakerId) {
    const code = room.code;
    const existing = this.clueDisconnectTimers.get(code);
    if (existing && existing.speakerId === expectedSpeakerId) {
      return;
    }
    this.clearClueDisconnectTimer(code);
    const timer = setTimeout(() => {
      this.clueDisconnectTimers.delete(code);
      const currentRoom = this.rooms.get(code);
      if (!currentRoom || currentRoom.phase !== 'clue_round') return;
      if (!currentRoom.players.some(p => p.isConnected && !p.hasLeft)) return;
      if (currentRoom.clueOrder[currentRoom.currentClueIndex] !== expectedSpeakerId) return;
      const speaker = currentRoom.players.find(p => p.id === expectedSpeakerId);
      if (speaker && speaker.isConnected) return;
      currentRoom.currentClueIndex += 1;
      if (currentRoom.currentClueIndex >= currentRoom.clueOrder.length) {
        currentRoom.phase = 'voting';
        currentRoom.votes = {};
      } else {
        this.advancePastDisconnectedSpeakers(currentRoom, { immediate: false });
      }
      if (this.onRoomUpdated) {
        this.onRoomUpdated(currentRoom);
      }
    }, this.clueDisconnectGraceMs);
    if (timer.unref) timer.unref();
    this.clueDisconnectTimers.set(code, { timer, speakerId: expectedSpeakerId });
  }

  scheduleLobbyDisconnectTimer(room, player) {
    const code = room.code;
    const timerKey = `${code}:${player.name.toLowerCase()}`;
    this.clearLobbyDisconnectTimer(timerKey);
    const timer = setTimeout(() => {
      this.lobbyDisconnectTimers.delete(timerKey);
      const currentRoom = this.rooms.get(code);
      if (!currentRoom || currentRoom.phase !== 'lobby') return;
      const idx = currentRoom.players.findIndex(p => p === player && !p.isConnected);
      if (idx === -1) return;
      if (currentRoom.previousHostId === player.id) {
        currentRoom.previousHostId = null;
      }
      currentRoom.players.splice(idx, 1);
      const remainingConnected = currentRoom.players.filter(p => p.isConnected);
      if (currentRoom.players.length === 0) {
        this.cancelRoomCleanup(code);
        this.clearRoomLobbyTimers(code);
        this.deleteRoom(code);
        return;
      }
      if (remainingConnected.length === 0) {
        const hasPendingGrace = currentRoom.players.some(p =>
          this.lobbyDisconnectTimers.has(`${code}:${p.name.toLowerCase()}`)
        );
        if (!hasPendingGrace) {
          this.cancelRoomCleanup(code);
          this.clearRoomLobbyTimers(code);
          this.deleteRoom(code);
        }
        return;
      }
      if (!remainingConnected.some(p => p.id === currentRoom.hostId)) {
        currentRoom.previousHostId = null;
        currentRoom.players.forEach(p => {
          p.isHost = false;
        });
        remainingConnected[0].isHost = true;
        currentRoom.hostId = remainingConnected[0].id;
      }
      if (this.onRoomUpdated) {
        this.onRoomUpdated(currentRoom);
      }
    }, this.lobbyGraceMs);
    if (timer.unref) timer.unref();
    this.lobbyDisconnectTimers.set(timerKey, timer);
  }

  clearRoomLobbyTimers(code) {
    this.clearClueDisconnectTimer(code);
    const prefix = `${code}:`;
    for (const [key, timer] of this.lobbyDisconnectTimers.entries()) {
      if (key.startsWith(prefix)) {
        clearTimeout(timer);
        this.lobbyDisconnectTimers.delete(key);
      }
    }
  }

  scheduleRoomCleanup(code, delayMs = this.roomCleanupMs) {
    this.cancelRoomCleanup(code);
    const timer = setTimeout(() => {
      this.roomCleanupTimers.delete(code);
      const room = this.rooms.get(code);
      if (room && !room.players.some(p => p.isConnected)) {
        this.clearRoomLobbyTimers(code);
        this.deleteRoom(code);
      }
    }, delayMs);
    if (timer.unref) timer.unref();
    this.roomCleanupTimers.set(code, timer);
  }

  cancelRoomCleanup(code) {
    const existing = this.roomCleanupTimers.get(code);
    if (existing) {
      clearTimeout(existing);
      this.roomCleanupTimers.delete(code);
    }
  }

  clearLobbyDisconnectTimer(key) {
    const existing = this.lobbyDisconnectTimers.get(key);
    if (existing) {
      clearTimeout(existing);
      this.lobbyDisconnectTimers.delete(key);
    }
  }

  clearVotesTargeting(room, targetId) {
    if (!room || !room.votes || !targetId) return;
    const requiredVotes = this.getRequiredVotes(room);
    const aliasMatch = tid => {
      if (tid === targetId) return true;
      return Boolean(
        room.idAliases &&
          Object.prototype.hasOwnProperty.call(room.idAliases, tid) &&
          room.idAliases[tid] === targetId
      );
    };
    for (const voterId of Object.keys(room.votes)) {
      const ballot = room.votes[voterId];
      if (
        Array.isArray(ballot) &&
        (ballot.some(aliasMatch) || ballot.length > requiredVotes)
      ) {
        delete room.votes[voterId];
      }
    }
  }

  migratePlayerId(room, oldId, newId) {
    if (!oldId || !newId || oldId === newId) return;

    if (!room.idAliases) room.idAliases = {};
    for (const key of Object.keys(room.idAliases)) {
      if (room.idAliases[key] === oldId) {
        room.idAliases[key] = newId;
      }
    }
    room.idAliases[oldId] = newId;

    const targetPlayer = room.players.find(p => p.id === oldId);
    if (targetPlayer) {
      targetPlayer.id = newId;
    }

    if (room.hostId === oldId) {
      room.hostId = newId;
    }
    if (room.previousHostId === oldId) {
      room.previousHostId = newId;
    }

    room.imposterIds = room.imposterIds.map(id => (id === oldId ? newId : id));
    room.clueOrder = room.clueOrder.map(id => (id === oldId ? newId : id));

    if (room.readyPlayers && room.readyPlayers.has(oldId)) {
      room.readyPlayers.delete(oldId);
      room.readyPlayers.add(newId);
    }

    if (Object.prototype.hasOwnProperty.call(room.answers, oldId)) {
      room.answers[newId] = room.answers[oldId];
      delete room.answers[oldId];
    }

    if (Object.prototype.hasOwnProperty.call(room.votes, oldId)) {
      room.votes[newId] = room.votes[oldId];
      delete room.votes[oldId];
    }
    for (const voterId of Object.keys(room.votes)) {
      room.votes[voterId] = room.votes[voterId].map(tid => (tid === oldId ? newId : tid));
    }

    if (room.voteResults) {
      if (Array.isArray(room.voteResults.accusedIds)) {
        room.voteResults.accusedIds = room.voteResults.accusedIds.map(id =>
          id === oldId ? newId : id
        );
      }
      if (Array.isArray(room.voteResults.tiedIds)) {
        room.voteResults.tiedIds = room.voteResults.tiedIds.map(id =>
          id === oldId ? newId : id
        );
      }
      if (
        room.voteResults.voteCounts &&
        Object.prototype.hasOwnProperty.call(room.voteResults.voteCounts, oldId)
      ) {
        room.voteResults.voteCounts[newId] = room.voteResults.voteCounts[oldId];
        delete room.voteResults.voteCounts[oldId];
      }
    }

    if (Array.isArray(room.customQuestions)) {
      room.customQuestions.forEach(q => {
        if (!q.inherited && q.authorId === oldId) {
          q.authorId = newId;
        }
      });
    }
  }

  checkUnviableRound(room) {
    if (!room || room.phase === 'lobby' || room.phase === 'results') return false;
    const activePlayers = room.players.filter(p => !p.hasLeft);
    const activeImposters = activePlayers.filter(p => room.imposterIds.includes(p.id));
    const activeInnocents = activePlayers.filter(p => !room.imposterIds.includes(p.id));

    if (activeImposters.length === 0) {
      this.clearClueDisconnectTimer(room.code);
      room.phase = 'results';
      room.winner = 'innocents';
      room.winReason =
        room.imposterIds.length > 1
          ? 'All Imposters left the game!'
          : 'The Imposter left the game!';
      return true;
    }

    if (activeInnocents.length === 0) {
      this.clearClueDisconnectTimer(room.code);
      room.phase = 'results';
      room.winner = 'imposters';
      room.winReason =
        room.imposterIds.length > 1
          ? 'All Innocents left the game!'
          : 'All Innocents left the game!';
      return true;
    }

    if (activePlayers.length < 3) {
      this.clearClueDisconnectTimer(room.code);
      room.phase = 'results';
      if (activeImposters.length >= activeInnocents.length) {
        room.winner = 'imposters';
        room.winReason = 'Not enough active players remain to catch the Imposter!';
      } else {
        room.winner = 'innocents';
        room.winReason = 'Not enough active players remain to continue the round!';
      }
      return true;
    }

    if (
      room.phase !== 'imposter_guess' &&
      activeImposters.length >= activeInnocents.length
    ) {
      this.clearClueDisconnectTimer(room.code);
      room.phase = 'results';
      room.winner = 'imposters';
      room.winReason =
        activeImposters.length > 1
          ? 'The Imposters equaled or outnumbered the Innocents!'
          : 'The Imposter equaled or outnumbered the Innocents!';
      return true;
    }

    return false;
  }

  getRequiredVotes(room) {
    if (!room) return 1;
    const activePlayers = room.players.filter(p => !p.hasLeft);
    return Math.max(
      1,
      Math.min(room.settings.imposterCount, Math.max(1, activePlayers.length - 2))
    );
  }

  sanitizeAvatarCustom(raw) {
    return sanitizeAvatarCustom(raw);
  }

  checkPhaseAutoAdvance(code) {
    const room = this.rooms.get(code);
    if (!room) return;

    if (this.checkUnviableRound(room)) {
      return;
    }

    const activePlayers = room.players.filter(p => !p.hasLeft);
    if (activePlayers.length === 0) return;

    if (room.phase === 'role_reveal') {
      const allReady = activePlayers.every(p => room.readyPlayers.has(p.id));
      if (allReady) {
        room.phase = 'clue_round';
        room.currentClueIndex = 0;
        this.advancePastDisconnectedSpeakers(room);
      }
    } else if (room.phase === 'question_answering') {
      const allAnswered = activePlayers.every(p => !!room.answers[p.id]);
      if (allAnswered) {
        room.phase = 'question_reveal';
      }
    } else if (room.phase === 'clue_round') {
      this.advancePastDisconnectedSpeakers(room);
    } else if (room.phase === 'voting') {
      const allVoted = activePlayers.every(p => room.votes[p.id]);
      if (allVoted) {
        this.tallyVotes(code);
      }
    } else if (room.phase === 'imposter_guess') {
      const anyImposterCanReturn = room.players.some(
        p => !p.hasLeft && room.imposterIds.includes(p.id) && (p.isConnected || p.reconnectToken)
      );
      if (!anyImposterCanReturn) {
        room.phase = 'results';
        room.winner = 'innocents';
        room.winReason =
          room.imposterIds.length > 1
            ? 'The caught Imposters left the game before guessing the secret word!'
            : 'The caught Imposter left the game before guessing the secret word!';
      }
    }
  }

  generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // Excluded I, O to avoid confusion
    const maxAttempts = 500;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      let code = '';
      for (let i = 0; i < 4; i++) {
        code += chars.charAt(Math.floor(Math.random() * chars.length));
      }
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    throw new Error('Unable to allocate a unique room code. Please try again later.');
  }

  evictRoom(code) {
    const room = this.rooms.get(code);
    this.cancelRoomCleanup(code);
    this.clearRoomLobbyTimers(code);
    this.clearClueDisconnectTimer(code);
    if (room) {
      room.players.forEach(p => {
        if (this.socketToRoom.get(p.id) === code) {
          this.socketToRoom.delete(p.id);
        }
      });
    }
    for (const [sid, rCode] of this.socketToRoom.entries()) {
      if (rCode === code) {
        this.socketToRoom.delete(sid);
      }
    }
    this.deleteRoom(code);
  }

  createRoom(hostSocketId, playerName, avatar = '🦊', avatarCustom = null) {
    const existingOwnCode = this.socketToRoom.get(hostSocketId);
    const existingOwnRoom = existingOwnCode ? this.rooms.get(existingOwnCode) : null;
    const existingPlayerIdx = existingOwnRoom
      ? existingOwnRoom.players.findIndex(p => p.id === hostSocketId)
      : -1;
    let willFreeOwnRoom = false;
    if (existingOwnRoom && existingPlayerIdx !== -1) {
      const remainingPlayers = existingOwnRoom.players.filter((_, idx) => idx !== existingPlayerIdx);
      if (existingOwnRoom.phase === 'lobby') {
        willFreeOwnRoom = remainingPlayers.length === 0;
      } else {
        willFreeOwnRoom = !remainingPlayers.some(p => !p.hasLeft && p.reconnectToken);
      }
    }

    const effectiveRooms = this.rooms.size - (willFreeOwnRoom ? 1 : 0);
    if (effectiveRooms >= this.maxRooms) {
      // Evict the oldest 0-connected room (Map preserves insertion order) before rejecting
      let evictedCode = null;
      for (const [existingCode, existingRoom] of this.rooms.entries()) {
        if (!existingRoom.players.some(p => p.isConnected)) {
          evictedCode = existingCode;
          break;
        }
      }
      if (evictedCode) {
        this.evictRoom(evictedCode);
      } else {
        throw new Error('Server room limit reached. Please try again later.');
      }
    }

    const roomCode = this.generateRoomCode();

    if (this.socketToRoom.has(hostSocketId)) {
      this.leaveRoom(hostSocketId, { explicit: true });
    }
    const hostPlayer = {
      id: hostSocketId,
      name: cleanString(playerName, 30) || 'Host',
      avatar: cleanString(avatar, 10) || '🦊',
      avatarCustom: sanitizeAvatarCustom(avatarCustom),
      isHost: true,
      isConnected: true,
      ready: false,
      reconnectToken: this.generateReconnectToken()
    };

    const room = {
      code: roomCode,
      hostId: hostSocketId,
      previousHostId: null,
      players: [hostPlayer],
      settings: {
        gameMode: 'classic', // 'classic' | 'questions'
        doubleBlind: false, // imposters don't know they are imposters
        doubleBlindWordPairing: 'curated', // legacy alias synced with imposterHintLevel (0='random', 1..3='curated')
        imposterHintLevel: 2, // Classic: 0=Off, 1=Vague, 2=Balanced, 3=Close; Double Blind: 0=Random, 1=Vague, 2=Balanced, 3=Close
        imposterCount: 1, // 1 to 4
        categoryId: 'all', // 'all', single category id, or 'multi'
        categoryIds: [], // [] = all word categories
        questionCategoryId: 'all', // 'all', single category name, or 'multi'
        questionCategoryIds: [], // [] = all question categories
        includeAdultQuestions: false, // whether 'After Dark (18+)' is included in 'all'
        discussionTime: 90, // seconds
        allowImposterTeammateReveal: true // whether multiple imposters know each other
      },
      phase: 'lobby', // 'lobby' | 'role_reveal' | 'clue_round' | 'question_answering' | 'question_reveal' | 'voting' | 'imposter_guess' | 'results'
      currentCategory: null,
      currentWord: null,
      imposterWord: null,
      currentQuestionPair: null,
      answers: {}, // playerId -> string
      customQuestions: (this.persistentCustomQuestions || [])
        .slice(-50)
        .map(q => ({ ...q, authorId: null, inherited: true })), // array of { id, authorId, authorTokenHash, originRoomCode, authorName, category, icon, normalQuestion, imposterQuestion, isCustom }
      imposterIds: [],
      clueOrder: [],
      currentClueIndex: 0,
      lastClueAdvanceAt: 0,
      lastClueAdvanceBy: null,
      readyPlayers: new Set(),
      votes: {}, // voterId -> [targetId1, ...]
      voteResults: null, // { accusedIds, voteCounts, tied }
      idAliases: {}, // oldSocketId -> currentId
      usedWords: new Set(),
      usedDoubleBlindPairs: new Set(),
      usedQuestions: new Set(),
      guessOptions: [],
      winner: null,
      winReason: null
    };

    this.rooms.set(roomCode, room);
    this.socketToRoom.set(hostSocketId, roomCode);
    return room;
  }

  joinRoom(roomCode, socketId, playerName, avatar = '🐱', reconnectToken = null, avatarCustom = undefined) {
    const code = cleanString(roomCode, 10).toUpperCase();
    const cleanName = cleanString(playerName, 30);
    const cleanAvatar = cleanString(avatar, 10) || '🐱';
    const room = this.rooms.get(code);

    if (!room) {
      return { error: 'Room not found. Check the 4-letter code!' };
    }

    // Prevent same socket from cloning a second player in the same room
    const sameSocketPlayer = room.players.find(p => p.id === socketId);
    if (sameSocketPlayer) {
      if (!cleanName || sameSocketPlayer.name.toLowerCase() === cleanName.toLowerCase()) {
        if (this.socketToRoom.has(socketId) && this.socketToRoom.get(socketId) !== code) {
          this.leaveRoom(socketId, { explicit: true });
        }
        sameSocketPlayer.isConnected = true;
        if (!sameSocketPlayer.reconnectToken) {
          sameSocketPlayer.reconnectToken = this.generateReconnectToken();
        }
        this.clearLobbyDisconnectTimer(`${code}:${sameSocketPlayer.name.toLowerCase()}`);
        this.cancelRoomCleanup(code);
        if (!room.players.some(p => p.id === room.hostId && !p.hasLeft)) {
          room.players.forEach(p => {
            p.isHost = false;
          });
          sameSocketPlayer.isHost = true;
          room.hostId = socketId;
          room.previousHostId = null;
        }
        this.socketToRoom.set(socketId, code);
        if (room.phase !== 'lobby') {
          this.checkPhaseAutoAdvance(code);
        }
        return {
          room,
          reconnected: true,
          reconnectToken: sameSocketPlayer.reconnectToken
        };
      }
      return { error: 'You are already in this room!' };
    }

    // Look up existing player by reconnectToken first, then by name
    const validTokenInput =
      typeof reconnectToken === 'string' && reconnectToken.length > 0 ? reconnectToken : null;
    let existingPlayer = null;
    if (validTokenInput) {
      existingPlayer = room.players.find(
        p => p.reconnectToken && p.reconnectToken === validTokenInput
      );
    }
    if (!existingPlayer && cleanName) {
      existingPlayer = room.players.find(
        p => p.name.toLowerCase() === cleanName.toLowerCase()
      );
    }

    if (existingPlayer) {
      const hasExplicitlyLeft =
        Boolean(existingPlayer.hasLeft) ||
        (typeof existingPlayer.id === 'string' && existingPlayer.id.startsWith('left_')) ||
        !existingPlayer.reconnectToken;
      const tokenMatched = Boolean(
        !hasExplicitlyLeft &&
          validTokenInput &&
          existingPlayer.reconnectToken === validTokenInput
      );

      if (!tokenMatched) {
        return { error: 'That name is already taken in this room! Please pick another name.' };
      }

      if (this.socketToRoom.has(socketId) && this.socketToRoom.get(socketId) !== code) {
        this.leaveRoom(socketId, { explicit: true });
      }

      const oldId = existingPlayer.id;
      const replacedSocketId = existingPlayer.isConnected && oldId !== socketId ? oldId : null;

      this.socketToRoom.delete(oldId);
      this.clearLobbyDisconnectTimer(`${code}:${existingPlayer.name.toLowerCase()}`);
      this.cancelRoomCleanup(code);

      this.migratePlayerId(room, oldId, socketId);
      existingPlayer.isConnected = true;
      // Rotate reconnectToken on valid multi-tab takeover so superseded tabs cannot re-takeover
      if (replacedSocketId) {
        const oldTokenHash = hashToken(existingPlayer.reconnectToken);
        existingPlayer.reconnectToken = this.generateReconnectToken();
        const newTokenHash = hashToken(existingPlayer.reconnectToken);
        if (Array.isArray(room.customQuestions)) {
          room.customQuestions.forEach(q => {
            if (
              (!q.inherited && q.authorId === socketId) ||
              (oldTokenHash && q.authorTokenHash === oldTokenHash)
            ) {
              q.authorTokenHash = newTokenHash;
            }
          });
        }
        if (oldTokenHash && newTokenHash && Array.isArray(this.persistentCustomQuestions)) {
          let updatedPersistent = false;
          this.persistentCustomQuestions.forEach(q => {
            if (q.authorTokenHash === oldTokenHash) {
              q.authorTokenHash = newTokenHash;
              updatedPersistent = true;
            }
          });
          if (updatedPersistent) {
            saveCustomQuestions(this.persistentCustomQuestions);
          }
        }
      }

      // Recover host only if no active (non-left) player is currently host
      if (!room.players.some(p => p.id === room.hostId && !p.hasLeft)) {
        room.players.forEach(p => {
          p.isHost = false;
        });
        existingPlayer.isHost = true;
        room.hostId = socketId;
        room.previousHostId = null;
      }

      this.socketToRoom.set(socketId, code);

      if (room.phase === 'clue_round' && room.clueOrder[room.currentClueIndex] === socketId) {
        this.clearClueDisconnectTimer(code);
      }

      if (room.phase !== 'lobby') {
        this.checkPhaseAutoAdvance(code);
      }

      return {
        room,
        reconnected: true,
        reconnectToken: existingPlayer.reconnectToken,
        replacedSocketId
      };
    }

    if (room.phase !== 'lobby') {
      return { error: 'Game is already in progress in this room!' };
    }

    if (room.players.length >= MAX_PLAYERS) {
      return { error: `Room is full (maximum ${MAX_PLAYERS} players)!` };
    }

    let finalName = cleanName || `Player ${room.players.length + 1}`;
    if (!cleanName) {
      let suffix = room.players.length + 1;
      while (room.players.some(p => p.name.toLowerCase() === finalName.toLowerCase())) {
        suffix += 1;
        finalName = `Player ${suffix}`;
      }
    }

    if (this.socketToRoom.has(socketId) && this.socketToRoom.get(socketId) !== code) {
      this.leaveRoom(socketId, { explicit: true });
    }

    this.cancelRoomCleanup(code);

    const hasActiveHost = room.players.some(p => p.id === room.hostId && !p.hasLeft);
    if (!hasActiveHost) {
      room.previousHostId = null;
      room.players.forEach(p => {
        p.isHost = false;
      });
    }

    const newPlayer = {
      id: socketId,
      name: finalName,
      avatar: cleanAvatar,
      avatarCustom: sanitizeAvatarCustom(avatarCustom),
      isHost: !hasActiveHost,
      isConnected: true,
      ready: false,
      reconnectToken: this.generateReconnectToken()
    };

    room.players.push(newPlayer);
    if (!hasActiveHost) {
      room.hostId = socketId;
    }
    this.socketToRoom.set(socketId, code);
    return { room, reconnected: false, reconnectToken: newPlayer.reconnectToken };
  }

  leaveRoom(socketId, { explicit = false } = {}) {
    const code = this.socketToRoom.get(socketId);
    if (!code) return null;

    const room = this.rooms.get(code);
    if (!room) {
      this.socketToRoom.delete(socketId);
      return null;
    }

    const playerIndex = room.players.findIndex(p => p.id === socketId);
    if (playerIndex === -1) {
      this.socketToRoom.delete(socketId);
      return null;
    }

    const player = room.players[playerIndex];
    this.socketToRoom.delete(socketId);

    if (room.phase === 'lobby') {
      const timerKey = `${code}:${player.name.toLowerCase()}`;
      if (explicit) {
        if (room.previousHostId === socketId) {
          room.previousHostId = null;
        }
        this.clearLobbyDisconnectTimer(timerKey);
        room.players.splice(playerIndex, 1);

        if (room.players.length === 0) {
          this.cancelRoomCleanup(code);
          this.clearRoomLobbyTimers(code);
          this.deleteRoom(code);
          return { roomCode: code, deleted: true };
        }

        if (!room.players.some(p => p.id === room.hostId)) {
          room.previousHostId = null;
          const nextHost = room.players.find(p => p.isConnected) || room.players[0];
          room.players.forEach(p => {
            p.isHost = false;
          });
          nextHost.isHost = true;
          room.hostId = nextHost.id;
        }

        if (!room.players.some(p => p.isConnected)) {
          this.scheduleRoomCleanup(code, this.roomCleanupMs);
        }
      } else {
        // Transient disconnect in lobby (e.g. phone lock / app switch): keep player active and preserve Host
        player.isConnected = false;
        if (!room.players.some(p => p.isConnected)) {
          this.scheduleRoomCleanup(code, this.roomCleanupMs);
        }
      }
    } else {
      // In-game: mark connection lost; only detach/skip/transfer host on explicit leave
      player.isConnected = false;

      if (explicit) {
        if (room.previousHostId === socketId) {
          room.previousHostId = null;
        }
        const detachedId = `left_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        player.hasLeft = true;
        player.reconnectToken = null;
        delete room.votes[socketId];
        if (room.phase === 'voting') {
          this.clearVotesTargeting(room, socketId);
        }
        this.migratePlayerId(room, socketId, detachedId);

        const activePlayers = room.players.filter(p => !p.hasLeft);
        if (activePlayers.length > 0 && !activePlayers.some(p => p.id === room.hostId)) {
          room.previousHostId = null;
          const nextHost = activePlayers.find(p => p.isConnected) || activePlayers[0];
          room.players.forEach(p => {
            p.isHost = false;
          });
          nextHost.isHost = true;
          room.hostId = nextHost.id;
        }

        if (!room.players.some(p => !p.hasLeft && p.reconnectToken)) {
          this.cancelRoomCleanup(code);
          this.clearRoomLobbyTimers(code);
          this.deleteRoom(code);
          return { roomCode: code, deleted: true };
        }

        if (activePlayers.some(p => p.isConnected)) {
          this.checkPhaseAutoAdvance(code);
        } else {
          this.clearClueDisconnectTimer(code);
          this.scheduleRoomCleanup(code, this.roomCleanupMs);
        }
      } else {
        // Transient disconnect mid-game: keep player active, preserve host, do NOT auto-skip or auto-advance
        const connectedPlayers = room.players.filter(p => p.isConnected && !p.hasLeft);
        if (connectedPlayers.length === 0) {
          this.clearClueDisconnectTimer(code);
          this.scheduleRoomCleanup(code, this.roomCleanupMs);
        }
      }
    }

    return { roomCode: code, room, deleted: false };
  }

  updatePlayerAvatar(roomCode, socketId, avatar, avatarCustom) {
    const room = this.rooms.get(roomCode);
    if (!room) return { error: 'Room not found' };
    if (room.phase !== 'lobby') {
      return { error: 'Avatars can only be changed in the lobby' };
    }
    const player = room.players.find(p => p.id === socketId && p.isConnected && !p.hasLeft);
    if (!player) {
      return { error: 'You are not an active player in this room' };
    }
    const prevAvatar = player.avatar;
    const prevCustomJson = JSON.stringify(player.avatarCustom || null);
    if (avatar !== undefined) {
      const cleanAvatar = cleanString(avatar, 10);
      if (cleanAvatar) {
        player.avatar = cleanAvatar;
      }
    }
    if (avatarCustom !== undefined) {
      player.avatarCustom = sanitizeAvatarCustom(avatarCustom);
    }
    const changed =
      player.avatar !== prevAvatar ||
      JSON.stringify(player.avatarCustom || null) !== prevCustomJson;
    return { room, player, changed };
  }

  updateSettings(roomCode, requesterId, newSettings) {
    const room = this.rooms.get(roomCode);
    if (!room) return { error: 'Room not found' };
    const requester = room.players.find(p => p.id === requesterId && p.isConnected);
    if (!requester) return { error: 'You are not an active player in this room' };
    if (room.hostId !== requesterId) return { error: 'Only the host can modify settings' };
    if (room.phase !== 'lobby') return { error: 'Settings can only be changed in the lobby' };
    if (!newSettings || typeof newSettings !== 'object' || Array.isArray(newSettings)) {
      return { error: 'Invalid settings' };
    }

    const next = {};

    if (newSettings.gameMode !== undefined) {
      if (newSettings.gameMode !== 'classic' && newSettings.gameMode !== 'questions') {
        return { error: 'Invalid game mode. Must be "classic" or "questions".' };
      }
      next.gameMode = newSettings.gameMode;
    }

    if (newSettings.imposterCount !== undefined) {
      if (
        !Number.isInteger(newSettings.imposterCount) ||
        newSettings.imposterCount < 1 ||
        newSettings.imposterCount > 4
      ) {
        return { error: 'Invalid imposter count. Must be between 1 and 4.' };
      }
      next.imposterCount = newSettings.imposterCount;
    }

    if (newSettings.categoryIds !== undefined) {
      if (!Array.isArray(newSettings.categoryIds)) {
        return { error: 'Invalid word category.' };
      }
      const validWordIds = new Set(categoriesData.map(c => c.id));
      const selectedSet = new Set();
      for (const rawId of newSettings.categoryIds) {
        if (typeof rawId !== 'string' || !validWordIds.has(rawId)) {
          return { error: 'Invalid word category.' };
        }
        selectedSet.add(rawId);
      }
      const deduped = categoriesData.map(c => c.id).filter(id => selectedSet.has(id));
      if (deduped.length === 0 || deduped.length === categoriesData.length) {
        next.categoryIds = [];
        next.categoryId = 'all';
      } else {
        next.categoryIds = deduped;
        next.categoryId = deduped.length === 1 ? deduped[0] : 'multi';
      }
    } else if (newSettings.categoryId !== undefined) {
      if (
        typeof newSettings.categoryId !== 'string' ||
        (newSettings.categoryId !== 'all' &&
          !categoriesData.some(c => c.id === newSettings.categoryId))
      ) {
        return { error: 'Invalid word category.' };
      }
      next.categoryId = newSettings.categoryId;
      next.categoryIds = newSettings.categoryId === 'all' ? [] : [newSettings.categoryId];
    }

    if (newSettings.questionCategoryIds !== undefined) {
      if (!Array.isArray(newSettings.questionCategoryIds)) {
        return { error: 'Invalid question category.' };
      }
      const hasCustom = (room.customQuestions || []).length > 0;
      const selectedSet = new Set();
      for (const rawName of newSettings.questionCategoryIds) {
        const isValidCustom = rawName === 'Custom Questions' && hasCustom;
        if (
          typeof rawName !== 'string' ||
          (!isValidCustom && !questionCategories.includes(rawName))
        ) {
          return { error: 'Invalid question category.' };
        }
        selectedSet.add(rawName);
      }
      const canonicalOrder = hasCustom
        ? ['Custom Questions', ...questionCategories]
        : questionCategories;
      const deduped = canonicalOrder.filter(name => selectedSet.has(name));
      next.questionCategoryIds = deduped;
      next.questionCategoryId =
        deduped.length === 0 ? 'all' : deduped.length === 1 ? deduped[0] : 'multi';
    } else if (newSettings.questionCategoryId !== undefined) {
      const validCustom =
        newSettings.questionCategoryId === 'Custom Questions' &&
        (room.customQuestions || []).length > 0;
      if (
        typeof newSettings.questionCategoryId !== 'string' ||
        (newSettings.questionCategoryId !== 'all' &&
          !validCustom &&
          !questionCategories.includes(newSettings.questionCategoryId))
      ) {
        return { error: 'Invalid question category.' };
      }
      next.questionCategoryId = newSettings.questionCategoryId;
      next.questionCategoryIds =
        newSettings.questionCategoryId === 'all' ? [] : [newSettings.questionCategoryId];
    }

    if (newSettings.discussionTime !== undefined) {
      if (
        typeof newSettings.discussionTime !== 'number' ||
        !Number.isFinite(newSettings.discussionTime) ||
        newSettings.discussionTime < 30 ||
        newSettings.discussionTime > 300
      ) {
        return { error: 'Discussion time must be between 30 and 300 seconds.' };
      }
      next.discussionTime = Math.round(newSettings.discussionTime);
    }

    if (newSettings.allowImposterTeammateReveal !== undefined) {
      if (typeof newSettings.allowImposterTeammateReveal !== 'boolean') {
        return { error: 'allowImposterTeammateReveal must be a boolean.' };
      }
      next.allowImposterTeammateReveal = newSettings.allowImposterTeammateReveal;
    }

    if (newSettings.includeAdultQuestions !== undefined) {
      if (typeof newSettings.includeAdultQuestions !== 'boolean') {
        return { error: 'includeAdultQuestions must be a boolean.' };
      }
      next.includeAdultQuestions = newSettings.includeAdultQuestions;
    }

    if (newSettings.doubleBlind !== undefined) {
      if (typeof newSettings.doubleBlind !== 'boolean') {
        return { error: 'doubleBlind must be a boolean.' };
      }
      next.doubleBlind = newSettings.doubleBlind;
    }

    if (newSettings.doubleBlindWordPairing !== undefined) {
      if (
        newSettings.doubleBlindWordPairing !== 'curated' &&
        newSettings.doubleBlindWordPairing !== 'random'
      ) {
        return { error: 'Invalid double blind word pairing. Must be "curated" or "random".' };
      }
      next.doubleBlindWordPairing = newSettings.doubleBlindWordPairing;
      if (newSettings.imposterHintLevel === undefined) {
        next.imposterHintLevel = newSettings.doubleBlindWordPairing === 'random' ? 0 : 3;
      }
    }

    if (newSettings.imposterHintLevel !== undefined) {
      if (
        !Number.isInteger(newSettings.imposterHintLevel) ||
        newSettings.imposterHintLevel < 0 ||
        newSettings.imposterHintLevel > 3
      ) {
        return { error: 'Invalid imposter hint level. Must be between 0 and 3.' };
      }
      next.imposterHintLevel = newSettings.imposterHintLevel;
      next.doubleBlindWordPairing = newSettings.imposterHintLevel === 0 ? 'random' : 'curated';
    }

    Object.assign(room.settings, next);
    return { room };
  }

  addCustomQuestion(roomCode, socketId, payload = {}) {
    const room = this.rooms.get(roomCode);
    if (!room) return { error: 'Room not found' };
    if (room.phase !== 'lobby') return { error: 'Custom questions can only be added in the lobby' };

    const player = room.players.find(p => p.id === socketId && p.isConnected);
    if (!player) {
      return { error: 'You are not an active player in this room' };
    }

    const { normalQuestion, imposterQuestion } =
      payload && typeof payload === 'object' ? payload : {};
    const cleanNormal = cleanString(normalQuestion);
    const cleanImposter = cleanString(imposterQuestion);

    if (!cleanNormal || !cleanImposter) {
      return { error: 'Both Normal Question and Imposter Question are required!' };
    }

    if (
      getGraphemes(cleanNormal).length > MAX_CUSTOM_QUESTION_GRAPHEMES ||
      getGraphemes(cleanImposter).length > MAX_CUSTOM_QUESTION_GRAPHEMES
    ) {
      return { error: 'Questions must be 150 characters or less' };
    }

    if (
      cleanNormal.length > MAX_CUSTOM_QUESTION_CODE_UNITS ||
      cleanImposter.length > MAX_CUSTOM_QUESTION_CODE_UNITS
    ) {
      return { error: `Questions are too long (maximum ${MAX_CUSTOM_QUESTION_CODE_UNITS} code units)` };
    }

    if (cleanNormal.toLowerCase() === cleanImposter.toLowerCase()) {
      return { error: 'Normal Question and Imposter Question must be different!' };
    }

    if (!room.customQuestions) {
      room.customQuestions = [];
    }

    const existsInRoom = room.customQuestions.some(
      q =>
        q.normalQuestion.toLowerCase() === cleanNormal.toLowerCase() &&
        q.imposterQuestion.toLowerCase() === cleanImposter.toLowerCase()
    );
    if (existsInRoom) {
      return { error: 'This question pair is already in the room!' };
    }

    if (room.customQuestions.length >= 50) {
      const inheritedIdx = room.customQuestions.findIndex(q => q.inherited);
      if (inheritedIdx !== -1) {
        room.customQuestions.splice(inheritedIdx, 1);
      } else {
        return { error: 'Maximum of 50 custom questions per room reached!' };
      }
    }

    if (!this.persistentCustomQuestions) {
      this.persistentCustomQuestions = [];
    }
    const existingPersistent = this.persistentCustomQuestions.find(
      q =>
        q.normalQuestion.toLowerCase() === cleanNormal.toLowerCase() &&
        q.imposterQuestion.toLowerCase() === cleanImposter.toLowerCase()
    );

    const authorTokenHash = hashToken(player.reconnectToken);
    const createdAt = new Date().toISOString();
    const isOriginalPersistentOwner = Boolean(
      existingPersistent &&
        existingPersistent.authorTokenHash &&
        authorTokenHash &&
        existingPersistent.authorTokenHash === authorTokenHash
    );
    const customPair = existingPersistent
      ? {
          id: existingPersistent.id,
          authorId: isOriginalPersistentOwner ? socketId : null,
          authorTokenHash: existingPersistent.authorTokenHash,
          originRoomCode: existingPersistent.originRoomCode,
          authorName: existingPersistent.authorName,
          category: 'Custom Questions',
          icon: existingPersistent.icon || '⭐',
          normalQuestion: cleanNormal,
          imposterQuestion: cleanImposter,
          isCustom: true,
          inherited: !isOriginalPersistentOwner,
          createdAt: existingPersistent.createdAt || createdAt
        }
      : {
          id: `custom_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          authorId: socketId,
          authorTokenHash,
          originRoomCode: roomCode,
          authorName: player.name || 'A Player',
          category: 'Custom Questions',
          icon: '⭐',
          normalQuestion: cleanNormal,
          imposterQuestion: cleanImposter,
          isCustom: true,
          inherited: false,
          createdAt
        };

    room.customQuestions.push(customPair);

    // Persist new custom questions without overwriting existing owners on re-add
    if (!existingPersistent) {
      this.persistentCustomQuestions.push({ ...customPair, authorId: null, inherited: false });
      if (this.persistentCustomQuestions.length > 200) {
        this.persistentCustomQuestions = this.persistentCustomQuestions.slice(-200);
      }
      saveCustomQuestions(this.persistentCustomQuestions);
    }

    return { room, customPair: toPublicCustomPair(customPair) };
  }

  removeCustomQuestion(roomCode, socketId, questionId) {
    const room = this.rooms.get(roomCode);
    if (!room) return { error: 'Room not found' };
    if (room.phase !== 'lobby') return { error: 'Custom questions can only be removed in the lobby' };

    const requester = room.players.find(p => p.id === socketId && p.isConnected);
    if (!requester) {
      return { error: 'You are not an active player in this room' };
    }

    const cleanId = cleanString(questionId, 100);
    if (!cleanId) return { error: 'Question not found' };

    if (!room.customQuestions) return { room };

    const index = room.customQuestions.findIndex(q => q.id === cleanId);
    if (index === -1) return { error: 'Question not found' };

    const q = room.customQuestions[index];
    const player = room.players.find(p => p.id === socketId);
    const isAuthor = isQuestionAuthor(q, player, socketId);

    if (!isAuthor && room.hostId !== socketId) {
      return { error: 'You can only remove your own submitted questions' };
    }

    room.customQuestions.splice(index, 1);
    if (room.usedQuestions) {
      room.usedQuestions.delete(cleanId);
    }

    if (room.customQuestions.length === 0) {
      if (Array.isArray(room.settings.questionCategoryIds)) {
        const remaining = room.settings.questionCategoryIds.filter(
          name => name !== 'Custom Questions'
        );
        room.settings.questionCategoryIds = remaining;
        room.settings.questionCategoryId =
          remaining.length === 0 ? 'all' : remaining.length === 1 ? remaining[0] : 'multi';
      } else if (room.settings.questionCategoryId === 'Custom Questions') {
        room.settings.questionCategoryIds = [];
        room.settings.questionCategoryId = 'all';
      }
    }

    // Only delete from global persistence when removed by its owner/origin room (not unrelated hosts removing inherited items)
    const shouldDeleteGlobally = !q.inherited || isAuthor;
    if (shouldDeleteGlobally && this.persistentCustomQuestions) {
      this.persistentCustomQuestions = this.persistentCustomQuestions.filter(
        item =>
          item.id !== cleanId &&
          !(
            item.normalQuestion.toLowerCase() === q.normalQuestion.toLowerCase() &&
            item.imposterQuestion.toLowerCase() === q.imposterQuestion.toLowerCase()
          )
      );
      saveCustomQuestions(this.persistentCustomQuestions);
    }

    return { room };
  }

  clearCustomQuestions(roomCode, requesterId) {
    const room = this.rooms.get(roomCode);
    if (!room) return { error: 'Room not found' };
    const requester = room.players.find(p => p.id === requesterId && p.isConnected);
    if (!requester) return { error: 'You are not an active player in this room' };
    if (room.hostId !== requesterId) return { error: 'Only the host can clear custom questions' };
    if (room.phase !== 'lobby') return { error: 'Custom questions can only be cleared in the lobby' };

    if (room.usedQuestions && Array.isArray(room.customQuestions)) {
      room.customQuestions.forEach(q => {
        if (q && q.id) room.usedQuestions.delete(q.id);
      });
    }
    room.customQuestions = [];
    if (Array.isArray(room.settings.questionCategoryIds)) {
      const remaining = room.settings.questionCategoryIds.filter(
        name => name !== 'Custom Questions'
      );
      room.settings.questionCategoryIds = remaining;
      room.settings.questionCategoryId =
        remaining.length === 0 ? 'all' : remaining.length === 1 ? remaining[0] : 'multi';
    } else if (room.settings.questionCategoryId === 'Custom Questions') {
      room.settings.questionCategoryIds = [];
      room.settings.questionCategoryId = 'all';
    }
    return { room };
  }

  startGame(roomCode, requesterId) {
    const room = this.rooms.get(roomCode);
    if (!room) return { error: 'Room not found' };
    if (room.hostId !== requesterId) return { error: 'Only the host can start the game' };
    const requester = room.players.find(p => p.id === requesterId && p.isConnected);
    if (!requester) return { error: 'You are not an active player in this room' };
    if (room.phase !== 'lobby') return { error: 'Game is already in progress' };

    const minPlayers = MIN_PLAYERS_BY_IMPOSTERS[room.settings.imposterCount] || 3;
    const activePlayers = room.players.filter(p => !p.hasLeft);

    if (activePlayers.length < minPlayers) {
      return {
        error: `Need at least ${minPlayers} players to start with ${room.settings.imposterCount} imposter(s)!`
      };
    }

    let qPool = null;
    if (room.settings.gameMode === 'questions') {
      const customQuestions = room.customQuestions || [];
      const curatedPool = room.settings.includeAdultQuestions
        ? questionsData
        : questionsData.filter(q => q.category !== 'After Dark (18+)');
      qPool = curatedPool;

      const selectedQuestionCats = Array.isArray(room.settings.questionCategoryIds)
        ? room.settings.questionCategoryIds
        : room.settings.questionCategoryId &&
          room.settings.questionCategoryId !== 'all' &&
          room.settings.questionCategoryId !== 'multi'
        ? [room.settings.questionCategoryId]
        : [];

      if (selectedQuestionCats.length === 0) {
        // 'all' topics: include custom questions + curated (excluding 18+ unless enabled)
        qPool = [...customQuestions, ...curatedPool];
      } else {
        const selectedSet = new Set(selectedQuestionCats);
        const includeCustom = selectedSet.has('Custom Questions');
        if (includeCustom && selectedSet.size === 1 && customQuestions.length === 0) {
          return { error: 'No custom questions submitted yet! Submit one first or choose another topic.' };
        }
        const matchedCurated = questionsData.filter(q => selectedSet.has(q.category));
        const combined = includeCustom ? [...customQuestions, ...matchedCurated] : matchedCurated;
        qPool = combined.length > 0 ? combined : [...customQuestions, ...curatedPool];
      }
    }

    // Keep all non-left lobby players (including lock-screened players)
    room.players = activePlayers;
    room.previousHostId = null;
    this.clearRoomLobbyTimers(roomCode);

    const playerIds = activePlayers.map(p => p.id);

    if (room.settings.gameMode === 'questions') {
      if (!room.usedQuestions) room.usedQuestions = new Set();
      let availableQuestions = qPool.filter(q => !room.usedQuestions.has(q.id));
      if (availableQuestions.length === 0) {
        qPool.forEach(q => room.usedQuestions.delete(q.id));
        availableQuestions = qPool;
      }
      const chosenPair =
        availableQuestions[Math.floor(Math.random() * availableQuestions.length)];
      room.usedQuestions.add(chosenPair.id);

      // Author Cannot Be Imposter Rule:
      // If a custom question is chosen, the player who wrote it is guaranteed to be Innocent!
      // Matched strictly by authorId/authorTokenHash (never blind global authorName collision).
      let eligibleImposters = activePlayers;
      if (chosenPair.isCustom) {
        const nonAuthors = activePlayers.filter(p => !isQuestionAuthor(chosenPair, p, p.id));
        if (nonAuthors.length >= room.settings.imposterCount) {
          eligibleImposters = nonAuthors;
        }
      }

      const eligibleIds = eligibleImposters.map(p => p.id);
      const shuffledEligible = shuffleArray(eligibleIds);
      const imposterIds = shuffledEligible.slice(0, room.settings.imposterCount);

      room.phase = 'question_answering';
      room.currentCategory = { id: chosenPair.category, name: chosenPair.category, icon: chosenPair.icon };
      room.currentQuestionPair = chosenPair;
      room.currentWord = null;
      room.imposterWord = null;
      room.answers = {};
      room.imposterIds = imposterIds;
      room.clueOrder = [];
      room.currentClueIndex = 0;
      room.lastClueAdvanceAt = 0;
      room.lastClueAdvanceBy = null;
      room.readyPlayers = new Set();
      room.votes = {};
      room.voteResults = null;
      room.idAliases = {};
      room.guessOptions = [];
      room.winner = null;
      room.winReason = null;

      return { room };
    }

    // Select Imposters (Classic mode)
    const shuffledIds = shuffleArray(playerIds);
    const imposterIds = shuffledIds.slice(0, room.settings.imposterCount);

    // Select category & word(s) uniformly across the pool with per-room anti-repeat history (Classic mode)
    const selectedWordCats = Array.isArray(room.settings.categoryIds)
      ? room.settings.categoryIds
      : room.settings.categoryId &&
        room.settings.categoryId !== 'all' &&
        room.settings.categoryId !== 'multi'
      ? [room.settings.categoryId]
      : [];
    let categoryPool = categoriesData;
    if (selectedWordCats.length > 0) {
      const selectedWordSet = new Set(selectedWordCats);
      const matched = categoriesData.filter(c => selectedWordSet.has(c.id));
      if (matched.length > 0) categoryPool = matched;
    }

    const isDoubleBlind = Boolean(room.settings.doubleBlind);
    let chosenCat = null;
    let chosenWord = null;
    let imposterWord = null;
    let guessOptions = [];

    if (isDoubleBlind) {
      const hintLevel = Number.isInteger(room.settings.imposterHintLevel)
        ? room.settings.imposterHintLevel
        : 2;
      if (hintLevel === 0) {
        // Random: draw unused word from the category's Double Blind unique word pool
        const wordPool = categoryPool.flatMap(cat => {
          const dbWords = doubleBlindWordPoolByCategoryId.get(cat.id) || [];
          return dbWords.map(word => ({ category: cat, word, key: `db:${cat.id}:${word.toLowerCase()}` }));
        });
        if (!room.usedWords) room.usedWords = new Set();
        let availableWords = wordPool.filter(entry => !room.usedWords.has(entry.key));
        if (availableWords.length === 0) {
          wordPool.forEach(entry => room.usedWords.delete(entry.key));
          availableWords = wordPool;
        }
        const chosenEntry = availableWords[Math.floor(Math.random() * availableWords.length)];
        room.usedWords.add(chosenEntry.key);
        chosenCat = chosenEntry.category;
        chosenWord = chosenEntry.word;

        const chosenLower = chosenWord.toLowerCase();
        const decoyCandidates = (doubleBlindWordPoolByCategoryId.get(chosenCat.id) || []).filter(
          w => w.toLowerCase() !== chosenLower
        );
        imposterWord =
          decoyCandidates[Math.floor(Math.random() * decoyCandidates.length)] || chosenWord;
      } else {
        // Curated tiered decoy sets: 1 = Vague, 2 = Balanced (default), 3 = Close
        const tierKey = IMPOSTER_HINT_KEYS[hintLevel] || 'balanced';
        const pairPool = categoryPool.flatMap(cat => {
          const pairs = doubleBlindPairsByCategoryId.get(cat.id) || [];
          return pairs.map((pair, idx) => ({ category: cat, pair, key: `${cat.id}:${idx}` }));
        });
        if (!room.usedDoubleBlindPairs) room.usedDoubleBlindPairs = new Set();
        let availablePairs = pairPool.filter(entry => !room.usedDoubleBlindPairs.has(entry.key));
        if (availablePairs.length === 0) {
          pairPool.forEach(entry => room.usedDoubleBlindPairs.delete(entry.key));
          availablePairs = pairPool;
        }
        const chosenEntry = availablePairs[Math.floor(Math.random() * availablePairs.length)];
        room.usedDoubleBlindPairs.add(chosenEntry.key);
        chosenCat = chosenEntry.category;
        const w1 = chosenEntry.pair.word;
        const w2 = chosenEntry.pair[tierKey] || chosenEntry.pair.balanced;
        [chosenWord, imposterWord] = Math.random() < 0.5 ? [w1, w2] : [w2, w1];
      }

      // Build 5 unique guess options combining Double Blind category pool + words.json, excluding both real & decoy words
      const chosenLower = chosenWord.toLowerCase();
      const imposterLower = imposterWord.toLowerCase();
      const seenLower = new Set();
      const distractorPool = [];
      const dbCategoryWords = doubleBlindWordPoolByCategoryId.get(chosenCat.id) || [];
      for (const candidate of [...dbCategoryWords, ...chosenCat.words]) {
        const lower = candidate.toLowerCase();
        if (lower === chosenLower || lower === imposterLower || seenLower.has(lower)) continue;
        seenLower.add(lower);
        distractorPool.push(candidate);
      }
      const distractors = shuffleArray(distractorPool).slice(0, 4);
      guessOptions = shuffleArray([chosenWord, ...distractors]);
    } else {
      const wordPool = categoryPool.flatMap(cat =>
        cat.words.map(word => ({ category: cat, word, key: `${cat.id}:${word}` }))
      );
      if (!room.usedWords) room.usedWords = new Set();
      let availableWords = wordPool.filter(entry => !room.usedWords.has(entry.key));
      if (availableWords.length === 0) {
        wordPool.forEach(entry => room.usedWords.delete(entry.key));
        availableWords = wordPool;
      }
      const chosenEntry = availableWords[Math.floor(Math.random() * availableWords.length)];
      room.usedWords.add(chosenEntry.key);
      chosenCat = chosenEntry.category;
      chosenWord = chosenEntry.word;

      // Generate Multiple Choice Guess Options for Imposters (Real word + 4 distractors from same category)
      const otherWords = chosenCat.words.filter(w => w !== chosenWord);
      const distractors = shuffleArray(otherWords).slice(0, 4);
      guessOptions = shuffleArray([chosenWord, ...distractors]);
    }

    // Randomize Clue Turn Order
    const clueOrder = shuffleArray(playerIds);

    room.phase = 'role_reveal';
    room.currentCategory = { id: chosenCat.id, name: chosenCat.name, icon: chosenCat.icon };
    room.currentWord = chosenWord;
    room.imposterWord = imposterWord;
    room.currentQuestionPair = null;
    room.answers = {};
    room.imposterIds = imposterIds;
    room.clueOrder = clueOrder;
    room.currentClueIndex = 0;
    room.lastClueAdvanceAt = 0;
    room.lastClueAdvanceBy = null;
    room.readyPlayers = new Set();
    room.votes = {};
    room.voteResults = null;
    room.idAliases = {};
    room.guessOptions = guessOptions;
    room.winner = null;
    room.winReason = null;

    return { room };
  }

  advancePastDisconnectedSpeakers(room) {
    this.clearClueDisconnectTimer(room.code);
    while (room.phase === 'clue_round' && room.currentClueIndex < room.clueOrder.length) {
      const speakerId = room.clueOrder[room.currentClueIndex];
      const speaker = room.players.find(p => p.id === speakerId);
      if (speaker && !speaker.hasLeft) {
        break;
      }
      room.currentClueIndex += 1;
    }

    if (room.phase === 'clue_round' && room.currentClueIndex >= room.clueOrder.length) {
      room.phase = 'voting';
      room.votes = {};
    }
  }

  playerReady(roomCode, socketId) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== 'role_reveal') return null;

    const player = room.players.find(p => p.id === socketId && p.isConnected && !p.hasLeft);
    if (!player) return null;

    room.readyPlayers.add(socketId);
    const activePlayers = room.players.filter(p => !p.hasLeft);
    const allReady =
      activePlayers.length > 0 && activePlayers.every(p => room.readyPlayers.has(p.id));

    // Advance to clue round if everyone active is ready
    if (allReady) {
      room.phase = 'clue_round';
      room.currentClueIndex = 0;
      this.advancePastDisconnectedSpeakers(room);
    }

    return room;
  }

  submitAnswer(roomCode, socketId, answer) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== 'question_answering') {
      return { error: 'Not in question answering phase' };
    }

    const player = room.players.find(p => p.id === socketId && p.isConnected && !p.hasLeft);
    if (!player) {
      return { error: 'You are not an active player in this room' };
    }

    if (room.answers[socketId]) {
      return { error: 'You have already submitted your answer!' };
    }

    const cleanAnswer = cleanString(answer);
    if (!cleanAnswer) {
      return { error: 'Answer cannot be empty' };
    }

    if (getGraphemes(cleanAnswer).length > 100) {
      return { error: 'Answer must be 100 characters or less' };
    }

    room.answers[socketId] = cleanAnswer;

    // Advance to question reveal / discussion if everyone active has answered
    const activePlayers = room.players.filter(p => !p.hasLeft);
    const allAnswered =
      activePlayers.length > 0 && activePlayers.every(p => !!room.answers[p.id]);

    if (allAnswered) {
      room.phase = 'question_reveal';
    }

    return { room, allAnswered };
  }

  nextClue(roomCode, requesterId, expectedIndex) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== 'clue_round') return null;

    const requester = room.players.find(p => p.id === requesterId && p.isConnected);
    if (!requester) return null;

    const currentSpeakerId = room.clueOrder[room.currentClueIndex];
    if (requesterId !== room.hostId && requesterId !== currentSpeakerId) {
      return null;
    }

    const hasValidExpectedIndex = typeof expectedIndex === 'number' && Number.isFinite(expectedIndex);
    if (hasValidExpectedIndex && expectedIndex !== room.currentClueIndex) {
      return null;
    }
    // Guard against simultaneous double-advance when callers omit expectedIndex
    if (
      !hasValidExpectedIndex &&
      room.lastClueAdvanceAt &&
      room.lastClueAdvanceBy &&
      requesterId !== room.lastClueAdvanceBy &&
      Date.now() - room.lastClueAdvanceAt < this.clueAdvanceGuardMs
    ) {
      return null;
    }

    room.lastClueAdvanceAt = Date.now();
    room.lastClueAdvanceBy = requesterId;
    this.clearClueDisconnectTimer(roomCode);
    room.currentClueIndex += 1;
    this.advancePastDisconnectedSpeakers(room, { immediate: true });
    return room;
  }

  startVoting(roomCode, requesterId) {
    const room = this.rooms.get(roomCode);
    if (!room) return null;
    const requester = room.players.find(p => p.id === requesterId && p.isConnected);
    if (!requester) return null;
    if (room.hostId !== requesterId) return null;
    if (room.phase !== 'clue_round' && room.phase !== 'question_reveal') return null;

    this.clearClueDisconnectTimer(roomCode);
    room.phase = 'voting';
    room.votes = {};
    return room;
  }

  submitVote(roomCode, voterId, targetIds) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== 'voting') {
      return { error: 'Voting is not active' };
    }

    const voter = room.players.find(p => p.id === voterId && p.isConnected && !p.hasLeft);
    if (!voter) {
      return { error: 'You are not an active player in this room' };
    }

    if (room.votes[voterId]) {
      return { error: 'You have already submitted your vote!' };
    }

    if (!Array.isArray(targetIds)) {
      return { error: 'Invalid vote format' };
    }

    const activePlayers = room.players.filter(p => !p.hasLeft);
    // Use shared helper bounded by activePlayers.length - 2 so Voting.jsx stays in sync,
    // departing imposters never leak their role, and forced unanimous all-target ties cannot occur.
    const requiredVotes = this.getRequiredVotes(room);
    // Validate array length before reading/mapping elements
    if (targetIds.length !== requiredVotes) {
      return { error: `You must vote for exactly ${requiredVotes} suspect(s)!` };
    }

    const resolvedTargets = targetIds.map(tid =>
      typeof tid === 'string' &&
      room.idAliases &&
      Object.prototype.hasOwnProperty.call(room.idAliases, tid)
        ? room.idAliases[tid]
        : tid
    );

    // Disallow duplicates in the same ballot
    const uniqueTargets = new Set(resolvedTargets);
    if (uniqueTargets.size !== requiredVotes) {
      return { error: 'You cannot vote for the same suspect twice!' };
    }

    // Verify all targets are active (non-left) round participants and not the voter
    const validPlayerIds = new Set(activePlayers.map(p => p.id));
    for (const tid of resolvedTargets) {
      if (!validPlayerIds.has(tid)) {
        return { error: 'Voted for an invalid or departed player!' };
      }
      if (tid === voterId) {
        return { error: 'You cannot vote for yourself!' };
      }
    }

    room.votes[voterId] = resolvedTargets;

    // Check if all active (non-left) players have voted
    const allVoted = activePlayers.length > 0 && activePlayers.every(p => room.votes[p.id]);

    if (allVoted) {
      this.tallyVotes(roomCode);
    }

    return { room, allVoted };
  }

  tallyVotes(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return null;

    const activePlayers = room.players.filter(p => !p.hasLeft);
    const activeImposterIds = room.imposterIds.filter(id =>
      activePlayers.some(p => p.id === id)
    );

    const voteCounts = {};
    // Initialize count for all active (non-left) players
    activePlayers.forEach(p => {
      voteCounts[p.id] = 0;
    });

    // Count all votes cast by active (non-left) players for active targets
    const activePlayerIds = new Set(activePlayers.map(p => p.id));
    Object.entries(room.votes).forEach(([voterId, targets]) => {
      if (!activePlayerIds.has(voterId)) return;
      targets.forEach(tid => {
        if (voteCounts[tid] !== undefined) {
          voteCounts[tid] += 1;
        }
      });
    });

    // Sort players descending by votes
    const sorted = Object.entries(voteCounts)
      .map(([id, count]) => ({ id, count }))
      .sort((a, b) => b.count - a.count);

    const requiredAccusedCount = this.getRequiredVotes(room);
    let accusedIds = [];
    let tied = false;
    let tiedIds = [];

    // Group positive-vote candidates into descending tiers by vote count
    const tiers = [];
    for (const entry of sorted) {
      if (entry.count <= 0) break;
      if (tiers.length === 0 || tiers[tiers.length - 1].count !== entry.count) {
        tiers.push({ count: entry.count, ids: [entry.id] });
      } else {
        tiers[tiers.length - 1].ids.push(entry.id);
      }
    }

    for (const tier of tiers) {
      if (accusedIds.length >= requiredAccusedCount) break;
      if (accusedIds.length + tier.ids.length <= requiredAccusedCount) {
        accusedIds.push(...tier.ids);
      } else {
        tied = true;
        tiedIds = tier.ids;
        break;
      }
    }

    // Check if all active (non-left) imposters are unambiguously in accusedIds
    const allImpostersCaught =
      activeImposterIds.length > 0 &&
      activeImposterIds.every(impId => accusedIds.includes(impId));

    // When every active imposter is already caught, a tie for leftover accusation slots is irrelevant
    if (allImpostersCaught) {
      tied = false;
      tiedIds = [];
    }

    room.voteResults = {
      accusedIds,
      voteCounts,
      allImpostersCaught,
      tied,
      tiedIds
    };

    if (room.settings.gameMode === 'questions') {
      room.phase = 'results';
      if (allImpostersCaught) {
        room.winner = 'innocents';
        room.winReason =
          room.settings.imposterCount > 1
            ? 'The Innocents caught all Imposters!'
            : 'The Innocents identified the Imposter who had the secret question!';
      } else if (tied) {
        room.winner = 'imposters';
        room.winReason =
          room.settings.imposterCount > 1
            ? 'The vote ended in a tie! Not all imposters were clearly voted out.'
            : 'The vote ended in a tie! The Imposter blended in and escaped!';
      } else if (accusedIds.length === 0) {
        room.winner = 'imposters';
        room.winReason =
          room.settings.imposterCount > 1
            ? 'Voting ended with no votes cast — the Imposters escaped!'
            : 'Voting ended with no votes cast — the Imposter escaped!';
      } else {
        room.winner = 'imposters';
        room.winReason =
          room.settings.imposterCount > 1
            ? 'The Imposters blended in! Not all imposters were voted out.'
            : 'The Imposter successfully blended in and fooled everyone!';
      }
      return room;
    }

    if (allImpostersCaught) {
      // Imposters are caught! They get one final chance to guess the secret word
      room.phase = 'imposter_guess';
      this.checkPhaseAutoAdvance(roomCode);
    } else {
      // Imposters win because at least one evaded accusation (or vote tied)
      room.phase = 'results';
      room.winner = 'imposters';
      if (tied) {
        room.winReason =
          room.settings.imposterCount > 1
            ? 'The vote ended in a tie! Not all imposters were clearly voted out.'
            : 'The vote ended in a tie! The Imposter escaped detection!';
      } else if (accusedIds.length === 0) {
        room.winReason =
          room.settings.imposterCount > 1
            ? 'Voting ended with no votes cast — the Imposters escaped!'
            : 'Voting ended with no votes cast — the Imposter escaped!';
      } else {
        room.winReason =
          room.settings.imposterCount > 1
            ? 'The Imposters escaped detection! Not all imposters were voted out.'
            : 'The Imposter escaped detection! The innocents voted out an innocent!';
      }
    }

    return room;
  }

  submitImposterGuess(roomCode, guesserId, guessedWord) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== 'imposter_guess') {
      return { error: 'Not in imposter guess phase' };
    }

    const guesser = room.players.find(p => p.id === guesserId && p.isConnected);
    if (!guesser) {
      return { error: 'You are not an active player in this room' };
    }

    if (!room.imposterIds.includes(guesserId)) {
      return { error: 'Only a caught imposter can submit the guess' };
    }

    const rawTrimmed = cleanString(guessedWord);
    if (!rawTrimmed) {
      return { error: 'Guess cannot be empty' };
    }
    if (getGraphemes(rawTrimmed).length > 100) {
      return { error: 'Guess must be 100 characters or less' };
    }

    const isCorrect = isImposterGuessMatch(rawTrimmed, room.currentWord);
    const isMultiImposter = room.imposterIds.length > 1;

    room.phase = 'results';

    if (isCorrect) {
      room.winner = 'imposters';
      room.winReason = isMultiImposter
        ? `The Imposters guessed the secret word ("${room.currentWord}") correctly and stole the victory!`
        : `The Imposter guessed the secret word ("${room.currentWord}") correctly and stole the victory!`;
    } else {
      room.winner = 'innocents';
      room.winReason = isMultiImposter
        ? `The Imposters were caught and failed their secret word guess! (Guessed: "${rawTrimmed}", Actual: "${room.currentWord}").`
        : `The Imposter was caught and failed their secret word guess! (Guessed: "${rawTrimmed}", Actual: "${room.currentWord}").`;
    }

    return { room, isCorrect };
  }

  skipImposterGuess(roomCode, requesterId) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== 'imposter_guess') {
      return { error: 'Not in imposter guess phase' };
    }
    const requester = room.players.find(p => p.id === requesterId && p.isConnected && !p.hasLeft);
    if (!requester) {
      return { error: 'You are not an active player in this room' };
    }
    if (room.hostId !== requesterId) {
      return { error: 'Only the host can skip the imposter guess' };
    }

    room.phase = 'results';
    room.winner = 'innocents';
    room.winReason =
      room.imposterIds.length > 1
        ? 'The Host skipped the Imposters’ guess!'
        : 'The Host skipped the Imposter’s guess!';
    return { room };
  }

  kickPlayer(roomCode, requesterId, targetPlayerId) {
    const room = this.rooms.get(roomCode);
    if (!room) return { error: 'Room not found' };
    const requester = room.players.find(p => p.id === requesterId && p.isConnected && !p.hasLeft);
    if (!requester) return { error: 'You are not an active player in this room' };
    if (room.hostId !== requesterId) return { error: 'Only the host can kick players' };
    if (typeof targetPlayerId !== 'string' || !targetPlayerId.trim()) {
      return { error: 'Invalid player ID' };
    }

    const resolvedTargetId =
      room.idAliases && Object.prototype.hasOwnProperty.call(room.idAliases, targetPlayerId)
        ? room.idAliases[targetPlayerId]
        : targetPlayerId;

    if (resolvedTargetId === requesterId) {
      return { error: 'Host cannot kick themselves' };
    }

    const targetIndex = room.players.findIndex(p => p.id === resolvedTargetId && !p.hasLeft);
    if (targetIndex === -1) {
      return { error: 'Player not found in this room' };
    }

    const targetPlayer = room.players[targetIndex];
    const kickedSocketId = targetPlayer.isConnected ? targetPlayer.id : null;
    const kickedPlayerName = targetPlayer.name;
    const targetId = targetPlayer.id;

    // Detach socket mapping and clear any reconnect token
    this.socketToRoom.delete(targetId);
    targetPlayer.isConnected = false;
    targetPlayer.reconnectToken = null;

    if (room.phase === 'lobby') {
      if (room.previousHostId === targetId) {
        room.previousHostId = null;
      }
      this.clearLobbyDisconnectTimer(`${roomCode}:${targetPlayer.name.toLowerCase()}`);
      room.players.splice(targetIndex, 1);
    } else {
      if (room.previousHostId === targetId) {
        room.previousHostId = null;
      }
      const detachedId = `left_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      targetPlayer.hasLeft = true;
      delete room.votes[targetId];
      if (room.phase === 'voting') {
        this.clearVotesTargeting(room, targetId);
      }
      this.migratePlayerId(room, targetId, detachedId);
      this.checkPhaseAutoAdvance(roomCode);
    }

    return { room, kickedSocketId, kickedPlayerName };
  }

  forceAdvancePhase(roomCode, requesterId) {
    const room = this.rooms.get(roomCode);
    if (!room) return { error: 'Room not found' };
    const requester = room.players.find(p => p.id === requesterId && p.isConnected && !p.hasLeft);
    if (!requester) return { error: 'You are not an active player in this room' };
    if (room.hostId !== requesterId) return { error: 'Only the host can force-advance the phase' };

    if (room.phase === 'role_reveal') {
      room.phase = 'clue_round';
      room.currentClueIndex = 0;
      this.advancePastDisconnectedSpeakers(room);
      return { room };
    }
    if (room.phase === 'question_answering') {
      room.phase = 'question_reveal';
      return { room };
    }
    if (room.phase === 'voting') {
      this.tallyVotes(roomCode);
      return { room };
    }

    return { error: 'Cannot force-advance from this phase' };
  }

  playAgain(roomCode, requesterId) {
    const room = this.rooms.get(roomCode);
    if (!room) return { error: 'Room not found' };
    const requester = room.players.find(p => p.id === requesterId && p.isConnected);
    if (!requester) return { error: 'You are not an active player in this room' };
    if (room.hostId !== requesterId) return { error: 'Only the host can reset the game' };
    if (room.phase === 'lobby') return { error: 'Room is already in the lobby' };

    this.clearClueDisconnectTimer(roomCode);
    // Keep transiently disconnected players (not explicitly left) with a lobby grace timer
    room.players = room.players.filter(p => !p.hasLeft);
    room.previousHostId = null;
    room.phase = 'lobby';
    room.currentCategory = null;
    room.currentWord = null;
    room.imposterWord = null;
    room.currentQuestionPair = null;
    room.answers = {};
    room.imposterIds = [];
    room.clueOrder = [];
    room.currentClueIndex = 0;
    room.lastClueAdvanceAt = 0;
    room.lastClueAdvanceBy = null;
    room.readyPlayers.clear();
    room.votes = {};
    room.voteResults = null;
    room.idAliases = {};
    room.guessOptions = [];
    room.winner = null;
    room.winReason = null;

    room.players.forEach(p => {
      p.ready = false;
    });

    return { room };
  }

  // Security: Sanitize room state so players only see what their role allows
  getClientState(room, socketId) {
    if (!room) return null;

    const player = room.players.find(p => p.id === socketId);
    const isImposter = room.imposterIds.includes(socketId);
    const isHost = room.hostId === socketId;
    const isQuestionsMode = room.settings.gameMode === 'questions';
    const isDoubleBlind = Boolean(room.settings.doubleBlind);

    // In lobby or after game ends (results), full transparency is allowed
    const showAllSecrets = room.phase === 'results';

    let roleInfo = null;
    if (room.phase !== 'lobby') {
      if (isQuestionsMode) {
        if (room.phase === 'question_answering') {
          // Blind Imposter: nobody knows their role during answering
          roleInfo = {
            role: 'player',
            question: isImposter
              ? room.currentQuestionPair?.imposterQuestion
              : room.currentQuestionPair?.normalQuestion,
            category: room.currentCategory,
            myAnswer: room.answers[socketId] || ''
          };
        } else if (isDoubleBlind && !showAllSecrets) {
          // Double Blind Question Mode: hide roles & majority question during discussion and voting
          roleInfo = {
            role: 'player',
            myQuestion: isImposter
              ? room.currentQuestionPair?.imposterQuestion
              : room.currentQuestionPair?.normalQuestion,
            category: room.currentCategory,
            myAnswer: room.answers[socketId] || ''
          };
        } else {
          // Question reveal, voting, or results
          const fellowImposters =
            isImposter &&
            room.settings.imposterCount > 1 &&
            room.settings.allowImposterTeammateReveal
              ? room.players
                  .filter(p => room.imposterIds.includes(p.id) && p.id !== socketId)
                  .map(p => p.name)
              : [];

          roleInfo = {
            role: isImposter ? 'imposter' : 'innocent',
            myQuestion: isImposter
              ? room.currentQuestionPair?.imposterQuestion
              : room.currentQuestionPair?.normalQuestion,
            category: room.currentCategory,
            myAnswer: room.answers[socketId] || '',
            fellowImposters
          };
        }
      } else {
        // Classic mode
        if (isDoubleBlind && !showAllSecrets && room.phase !== 'imposter_guess') {
          // Double Blind Classic Mode: identical shape for Innocents & Imposters until imposter_guess/results
          roleInfo = {
            role: 'player',
            word: isImposter ? room.imposterWord : room.currentWord,
            category: room.currentCategory
          };
        } else if (isImposter) {
          const fellowImposters =
            room.settings.imposterCount > 1 && room.settings.allowImposterTeammateReveal
              ? room.players
                  .filter(p => room.imposterIds.includes(p.id) && p.id !== socketId)
                  .map(p => p.name)
              : [];

          roleInfo = {
            role: 'imposter',
            word: showAllSecrets ? room.currentWord : null,
            category: room.currentCategory,
            fellowImposters
          };
          if (isDoubleBlind) {
            roleInfo.decoyWord = room.imposterWord;
          } else {
            const hintLevel = Number.isInteger(room.settings.imposterHintLevel)
              ? room.settings.imposterHintLevel
              : 2;
            if (hintLevel > 0) {
              const hintKey = IMPOSTER_HINT_KEYS[hintLevel];
              const hintEntry = wordHintsData[room.currentWord];
              if (hintKey && hintEntry && hintEntry[hintKey]) {
                roleInfo.hint = hintEntry[hintKey];
                roleInfo.hintLevel = hintLevel;
              }
            }
          }
        } else {
          roleInfo = {
            role: 'innocent',
            word: room.currentWord,
            category: room.currentCategory
          };
        }
      }
    }

    // Map who has voted without leaking target votes
    const votedPlayerIds = Object.keys(room.votes);

    const customQuestionsCount = (room.customQuestions || []).length;
    const myCustomQuestions = (room.customQuestions || [])
      .filter(q => isQuestionAuthor(q, player, socketId))
      .map(q => ({
        id: q.id,
        normalQuestion: q.normalQuestion,
        imposterQuestion: q.imposterQuestion
      }));

    const questionAuthor =
      room.currentQuestionPair && room.currentQuestionPair.isCustom
        ? room.currentQuestionPair.authorName
        : null;

    const dynamicQuestionCategories =
      customQuestionsCount > 0
        ? ['Custom Questions', ...questionCategories]
        : questionCategories;

    const showAnswers =
      isQuestionsMode &&
      (room.phase === 'question_reveal' || room.phase === 'voting' || showAllSecrets);

    return {
      code: room.code,
      phase: room.phase,
      isHost,
      myPlayerId: socketId,
      myReconnectToken: player && !player.hasLeft ? (player.reconnectToken || null) : null,
      players: room.players.map(p => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        avatarCustom: p.avatarCustom || null,
        isHost: p.isHost,
        isConnected: p.isConnected,
        hasLeft: Boolean(p.hasLeft),
        ready: room.readyPlayers ? room.readyPlayers.has(p.id) : false,
        hasVoted: votedPlayerIds.includes(p.id),
        hasAnswered: !!room.answers[p.id],
        answer: showAnswers ? (room.answers[p.id] || '') : undefined,
        // Reveal imposter role only during results phase
        role: showAllSecrets
          ? room.imposterIds.includes(p.id)
            ? 'imposter'
            : 'innocent'
          : undefined
      })),
      settings: room.settings,
      requiredVotes: this.getRequiredVotes(room),
      roleInfo,
      clueOrder: room.clueOrder,
      currentClueIndex: room.currentClueIndex,
      currentCluePlayerId: room.clueOrder[room.currentClueIndex] || null,
      guessOptions:
        (room.phase === 'imposter_guess' && isImposter) || showAllSecrets
          ? room.guessOptions
          : [],
      imposterDisconnected: false,
      voteResults: room.voteResults,
      secretWord: showAllSecrets ? room.currentWord : null,
      imposterWord: showAllSecrets ? (room.imposterWord || null) : null,
      revealedQuestion:
        isQuestionsMode && (showAllSecrets || (!isDoubleBlind && showAnswers)) && room.currentQuestionPair
          ? room.currentQuestionPair.normalQuestion
          : null,
      imposterQuestion: showAllSecrets && room.currentQuestionPair ? room.currentQuestionPair.imposterQuestion : null,
      questionAuthor: showAllSecrets ? questionAuthor : null,
      customQuestionsCount,
      myCustomQuestions,
      answers: showAnswers
        ? room.players.map(p => ({
            playerId: p.id,
            name: p.name,
            avatar: p.avatar,
            avatarCustom: p.avatarCustom || null,
            answer: room.answers[p.id] || '',
            isImposter: showAllSecrets ? room.imposterIds.includes(p.id) : undefined
          }))
        : [],
      winner: room.winner,
      winReason: room.winReason,
      serverIp: getLocalIpAddress(),
      categories: categoriesData.map(c => ({ id: c.id, name: c.name, icon: c.icon })),
      questionCategories: dynamicQuestionCategories
    };
  }
}

module.exports = new RoomManager();
