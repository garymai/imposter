const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const customQuestionsTestFile = path.join(
  os.tmpdir(),
  `imposter_test_custom_${process.pid}.json`
);
process.env.CUSTOM_QUESTIONS_PATH = customQuestionsTestFile;
fs.writeFileSync(customQuestionsTestFile, '[]', 'utf-8');

const roomManager = require('./roomManager');
roomManager.persistentCustomQuestions = [];
roomManager.maxRooms = 1000; // Allow unit suite to create 100+ isolated test rooms; cap is explicitly tested below

(async () => {
try {
console.log('🧪 Starting Imposter Game RoomManager tests...\n');

// 1. Create room
const host = roomManager.createRoom('socket_host', 'Host Alice', '👑');
assert.strictEqual(host.players.length, 1);
assert.strictEqual(host.hostId, 'socket_host');
assert.strictEqual(host.code.length, 4);
const code = host.code;
console.log(`✅ Room created with code: ${code}`);

// 2. Join players (total 6 players: Alice, Bob, Charlie, Dave, Eve, Frank)
const p2 = roomManager.joinRoom(code, 'socket_bob', 'Bob', '🐶');
const p3 = roomManager.joinRoom(code, 'socket_charlie', 'Charlie', '🐱');
const p4 = roomManager.joinRoom(code, 'socket_dave', 'Dave', '🦁');
const p5 = roomManager.joinRoom(code, 'socket_eve', 'Eve', '🐼');
const p6 = roomManager.joinRoom(code, 'socket_frank', 'Frank', '🦊');
assert.strictEqual(host.players.length, 6);
console.log('✅ 5 additional players joined (total 6)');

// 3. Update settings for 2 imposters
const updateRes = roomManager.updateSettings(code, 'socket_host', { imposterCount: 2 });
assert.strictEqual(updateRes.room.settings.imposterCount, 2);
console.log('✅ Settings updated to 2 imposters');

// 4. Start game
const startRes = roomManager.startGame(code, 'socket_host');
assert.ifError(startRes.error);
assert.strictEqual(startRes.room.phase, 'role_reveal');
assert.strictEqual(startRes.room.imposterIds.length, 2);
assert.ok(startRes.room.currentWord, 'Secret word is set');
console.log(`✅ Game started. Word: "${startRes.room.currentWord}". Imposters: ${startRes.room.imposterIds.join(', ')}`);

// 5. Verify security / sanitized client state
const imposterSocketId = startRes.room.imposterIds[0];
const innocentPlayer = startRes.room.players.find(p => !startRes.room.imposterIds.includes(p.id));

const imposterState = roomManager.getClientState(startRes.room, imposterSocketId);
assert.strictEqual(imposterState.roleInfo.role, 'imposter');
assert.strictEqual(imposterState.roleInfo.word, null, 'Imposter MUST NOT see secret word');
assert.ok(imposterState.roleInfo.category, 'Imposter sees category');
assert.strictEqual(imposterState.secretWord, null, 'Public secret word is hidden');

const innocentState = roomManager.getClientState(startRes.room, innocentPlayer.id);
assert.strictEqual(innocentState.roleInfo.role, 'innocent');
assert.strictEqual(innocentState.roleInfo.word, startRes.room.currentWord, 'Innocent sees secret word');
console.log('✅ Security verified: Imposters do not receive secret word, innocents receive secret word');

// 6. Players view role & ready up
startRes.room.players.forEach(p => {
  roomManager.playerReady(code, p.id);
});
assert.strictEqual(startRes.room.phase, 'clue_round');
console.log('✅ All players ready -> transitioned to clue_round');

// 7. Advance clues or host starts voting
roomManager.startVoting(code, 'socket_host');
assert.strictEqual(startRes.room.phase, 'voting');
console.log('✅ Transitioned to voting phase');

// 8. Test vote validation (must vote for exactly 2 suspects in 2-imposter mode)
const invalidVote1 = roomManager.submitVote(code, 'socket_bob', ['socket_charlie']);
assert.ok(invalidVote1.error, 'Should reject 1 vote when 2 are required');

const invalidVote2 = roomManager.submitVote(code, 'socket_bob', ['socket_charlie', 'socket_charlie']);
assert.ok(invalidVote2.error, 'Should reject duplicate suspect in same ballot');

const invalidVoteSelf = roomManager.submitVote(code, 'socket_bob', ['socket_bob', 'socket_charlie']);
assert.ok(invalidVoteSelf.error, 'Should reject self-voting');
console.log('✅ Voting validation passed: requires 2 distinct non-self suspects');

// 9. All 6 players cast valid 2-suspect votes targeting the two actual imposters!
const [imp1, imp2] = startRes.room.imposterIds;
const voters = startRes.room.players;

// Let voters vote for [imp1, imp2] (except imposters who vote for someone else)
voters.forEach(v => {
  if (v.id === imp1) {
    const targets = voters.filter(p => p.id !== imp1 && p.id !== imp2).slice(0, 2).map(p => p.id);
    roomManager.submitVote(code, v.id, targets);
  } else if (v.id === imp2) {
    const targets = voters.filter(p => p.id !== imp1 && p.id !== imp2).slice(0, 2).map(p => p.id);
    roomManager.submitVote(code, v.id, targets);
  } else {
    // Innocents vote for the two imposters!
    roomManager.submitVote(code, v.id, [imp1, imp2]);
  }
});

// 10. Verify tally: both imposters received the most votes (4 votes each)
assert.strictEqual(startRes.room.phase, 'imposter_guess');
assert.ok(startRes.room.voteResults.allImpostersCaught);
console.log('✅ 2-Imposter vote tally passed: top 2 vote getters caught, transitioned to imposter_guess');

// 11. Test Imposter Word Guess
// Test wrong guess
const wrongGuess = roomManager.submitImposterGuess(code, imp1, 'TotallyWrongWordXYZ');
assert.strictEqual(wrongGuess.room.winner, 'innocents');
assert.strictEqual(wrongGuess.room.phase, 'results');
console.log('✅ Wrong guess test: Innocents win');

// 12. Test Play Again
const resetRes = roomManager.playAgain(code, 'socket_host');
assert.strictEqual(resetRes.room.phase, 'lobby');
assert.strictEqual(resetRes.room.players.length, 6);
console.log('✅ Play Again reset to lobby successfully with all 6 players preserved');

console.log('\n--- Starting Question Imposter Mode Tests ---');

// 13. Update settings to Question Mode
const qSettingsRes = roomManager.updateSettings(code, 'socket_host', {
  gameMode: 'questions',
  imposterCount: 1
});
assert.strictEqual(qSettingsRes.room.settings.gameMode, 'questions');
assert.strictEqual(qSettingsRes.room.settings.imposterCount, 1);
console.log('✅ Updated settings to Question Mode (1 imposter)');

// 14. Start Question Mode Game
const qStartRes = roomManager.startGame(code, 'socket_host');
assert.ifError(qStartRes.error);
assert.strictEqual(qStartRes.room.phase, 'question_answering');
assert.strictEqual(qStartRes.room.imposterIds.length, 1);
assert.ok(qStartRes.room.currentQuestionPair.normalQuestion);
assert.ok(qStartRes.room.currentQuestionPair.imposterQuestion);
const qImposterId = qStartRes.room.imposterIds[0];
const qInnocentId = qStartRes.room.players.find(p => p.id !== qImposterId).id;

// 15. Verify Blind Imposter security in question_answering
const qImpClientState = roomManager.getClientState(qStartRes.room, qImposterId);
const qInnClientState = roomManager.getClientState(qStartRes.room, qInnocentId);

assert.strictEqual(qImpClientState.roleInfo.role, 'player', 'Blind imposter: role is player');
assert.strictEqual(qInnClientState.roleInfo.role, 'player', 'Blind innocent: role is player');
assert.strictEqual(qImpClientState.roleInfo.question, qStartRes.room.currentQuestionPair.imposterQuestion);
assert.strictEqual(qInnClientState.roleInfo.question, qStartRes.room.currentQuestionPair.normalQuestion);
assert.strictEqual(qImpClientState.revealedQuestion, null, 'Normal question is hidden during answering');
assert.strictEqual(qImpClientState.imposterQuestion, null, 'Imposter question is hidden from public');
assert.strictEqual(qImpClientState.answers.length, 0, 'Answers are hidden during answering');
console.log('✅ Security verified: Blind imposter receives imposterQuestion, innocents receive normalQuestion');

// 16. Answer submissions
const emptyAnsRes = roomManager.submitAnswer(code, qImposterId, '   ');
assert.ok(emptyAnsRes.error, 'Empty answer must be rejected');

const sampleAnswers = {
  socket_host: 'Coffee maker',
  socket_bob: 'Toothbrush',
  socket_charlie: 'My smartphone',
  socket_dave: 'Glass of water',
  socket_eve: 'Alarm clock',
  socket_frank: 'Cozy blanket'
};

// 5 players submit answers
const playerIds = qStartRes.room.players.map(p => p.id);
for (let i = 0; i < playerIds.length - 1; i++) {
  const pid = playerIds[i];
  const ansRes = roomManager.submitAnswer(code, pid, sampleAnswers[pid] || 'My answer');
  assert.strictEqual(ansRes.allAnswered, false);
  assert.strictEqual(ansRes.room.phase, 'question_answering');
}
console.log('✅ 5 players submitted answers, still in question_answering');

// 6th player submits answer -> automatic advance to question_reveal!
const lastPid = playerIds[playerIds.length - 1];
const lastAnsRes = roomManager.submitAnswer(code, lastPid, sampleAnswers[lastPid] || 'Final answer');
assert.strictEqual(lastAnsRes.allAnswered, true);
assert.strictEqual(lastAnsRes.room.phase, 'question_reveal');
console.log('✅ All answers submitted -> auto-transitioned to question_reveal (discussion phase)');

// 17. Verify Discussion (question_reveal) State
const revealState = roomManager.getClientState(lastAnsRes.room, qInnocentId);
assert.strictEqual(revealState.revealedQuestion, lastAnsRes.room.currentQuestionPair.normalQuestion);
assert.strictEqual(revealState.answers.length, 6);
assert.strictEqual(revealState.imposterQuestion, null, 'Imposter question still hidden from innocents');
assert.strictEqual(revealState.players[0].answer, sampleAnswers[revealState.players[0].id]);
console.log('✅ Discussion state verified: normalQuestion revealed and all 6 player answers shown');

// 18. Transition from question_reveal to voting
const voteTransitionRes = roomManager.startVoting(code, 'socket_host');
assert.strictEqual(voteTransitionRes.phase, 'voting');
console.log('✅ Transitioned from discussion to voting');

// 19. All players vote (Innocents vote for imposter, imposter votes for someone else)
qStartRes.room.players.forEach(p => {
  if (p.id === qImposterId) {
    const target = qStartRes.room.players.find(x => x.id !== qImposterId).id;
    roomManager.submitVote(code, p.id, [target]);
  } else {
    roomManager.submitVote(code, p.id, [qImposterId]);
  }
});

// 20. Verify results in Question Mode: directly transitions to results, NO imposter_guess phase!
assert.strictEqual(qStartRes.room.phase, 'results');
assert.strictEqual(qStartRes.room.winner, 'innocents');
assert.strictEqual(qStartRes.room.voteResults.allImpostersCaught, true);

const finalResultsState = roomManager.getClientState(qStartRes.room, qInnocentId);
assert.strictEqual(finalResultsState.winner, 'innocents');
assert.strictEqual(finalResultsState.revealedQuestion, qStartRes.room.currentQuestionPair.normalQuestion);
assert.strictEqual(finalResultsState.imposterQuestion, qStartRes.room.currentQuestionPair.imposterQuestion);
const impAnswerEntry = finalResultsState.answers.find(a => a.playerId === qImposterId);
assert.strictEqual(impAnswerEntry.isImposter, true);
console.log(`✅ Results verified: Innocents won, imposter was caught, both normal and imposter questions revealed!`);

// 21. Test Play Again in Question Mode
const finalReset = roomManager.playAgain(code, 'socket_host');
assert.strictEqual(finalReset.room.phase, 'lobby');
assert.strictEqual(finalReset.room.answers && Object.keys(finalReset.room.answers).length, 0);
assert.strictEqual(finalReset.room.currentQuestionPair, null);
console.log('✅ Play Again reset cleanly after Question Mode');

console.log('\n--- Starting Custom Question Submission Tests ---');

// 22. Player Bob submits a custom question pair
const customRes = roomManager.addCustomQuestion(code, 'socket_bob', {
  normalQuestion: "What is Gary's most iconic catchphrase?",
  imposterQuestion: "What is a famous movie quote from a supervillain?"
});
assert.ifError(customRes.error);
assert.ok(customRes.customPair.id);
assert.strictEqual(customRes.customPair.authorName, 'Bob');
assert.strictEqual(customRes.room.customQuestions.length, 1);
console.log('✅ Player Bob successfully submitted a custom question pair');

// 23. Verify client state: Bob sees his question, Alice only sees count
const bobClientState = roomManager.getClientState(customRes.room, 'socket_bob');
const hostClientState = roomManager.getClientState(customRes.room, 'socket_host');

assert.strictEqual(bobClientState.customQuestionsCount, 1);
assert.strictEqual(bobClientState.myCustomQuestions.length, 1);
assert.strictEqual(bobClientState.myCustomQuestions[0].normalQuestion, "What is Gary's most iconic catchphrase?");

assert.strictEqual(hostClientState.customQuestionsCount, 1);
assert.strictEqual(hostClientState.myCustomQuestions.length, 0, "Other players must not see Bob's questions in lobby (spoiler prevention)");
assert.ok(hostClientState.questionCategories.includes('Custom Questions'), "Dynamic category 'Custom Questions' appears when custom questions exist");
console.log('✅ Custom questions privacy verified: Bob sees his submitted question, other players only see count');

// 24. Start game with Custom Questions category
roomManager.updateSettings(code, 'socket_host', { questionCategoryId: 'Custom Questions' });
const customGameRes = roomManager.startGame(code, 'socket_host');
assert.ifError(customGameRes.error);
assert.strictEqual(customGameRes.room.currentQuestionPair.id, customRes.customPair.id);

// 25. VERIFY AUTHOR CANNOT BE IMPOSTER RULE!
// Run 20 iterations of imposter selection to mathematically prove Bob is NEVER the imposter
const savedPersistentForTrials = roomManager.persistentCustomQuestions;
roomManager.persistentCustomQuestions = [];
for (let trial = 0; trial < 20; trial++) {
  const trialRoom = roomManager.createRoom(`trial_host_${trial}`, 'Host', '👑');
  const tCode = trialRoom.code;
  roomManager.joinRoom(tCode, `bob_${trial}`, 'Bob', '🐶');
  roomManager.joinRoom(tCode, `charlie_${trial}`, 'Charlie', '🐱');
  roomManager.joinRoom(tCode, `dave_${trial}`, 'Dave', '🦁');
  const tAdd = roomManager.addCustomQuestion(tCode, `bob_${trial}`, {
    normalQuestion: `Question A ${trial}`,
    imposterQuestion: `Question B ${trial}`
  });
  assert.ifError(tAdd.error);
  trialRoom.customQuestions = trialRoom.customQuestions.filter(q => q.id === tAdd.customPair.id);
  roomManager.updateSettings(tCode, `trial_host_${trial}`, { gameMode: 'questions', questionCategoryId: 'Custom Questions' });
  const tStart = roomManager.startGame(tCode, `trial_host_${trial}`);
  assert.ifError(tStart.error);
  assert.strictEqual(tStart.room.currentQuestionPair.id, tAdd.customPair.id);
  assert.strictEqual(tStart.room.imposterIds.includes(`bob_${trial}`), false, `Trial ${trial}: Bob was author and MUST NOT be imposter`);
}
roomManager.persistentCustomQuestions = savedPersistentForTrials;
console.log('✅ Author Cannot Be Imposter Rule verified: Bob (the author) was excluded from imposter selection across 20 trials');

// 26. Submit answers and check questionAuthor attribution is hidden in discussion and revealed at results
customGameRes.room.players.forEach(p => {
  roomManager.submitAnswer(code, p.id, 'I am inevitable!');
});
const customRevealState = roomManager.getClientState(customGameRes.room, 'socket_host');
assert.strictEqual(customRevealState.questionAuthor, null, 'Author must remain hidden during discussion to preserve deduction fairness');

// Transition to voting and results
roomManager.startVoting(code, 'socket_host');
customGameRes.room.players.forEach(p => {
  const other = customGameRes.room.players.find(x => x.id !== p.id).id;
  roomManager.submitVote(code, p.id, [other]);
});
const customResultsState = roomManager.getClientState(customGameRes.room, 'socket_host');
assert.strictEqual(customResultsState.questionAuthor, 'Bob', 'Author is revealed on the results screen');
console.log('✅ Custom prompt author privacy verified: hidden during discussion, revealed at results ("Bob")');

// 27. Test deleting custom question
roomManager.playAgain(code, 'socket_host');
const deleteRes = roomManager.removeCustomQuestion(code, 'socket_bob', customRes.customPair.id);
assert.ifError(deleteRes.error);
assert.strictEqual(deleteRes.room.customQuestions.length, 0);
roomManager.persistentCustomQuestions = [];
fs.writeFileSync(customQuestionsTestFile, '[]', 'utf-8');
console.log('✅ Custom question successfully removed by its author');

console.log('\n--- Starting Custom Questions File Persistence Tests ---');

// 28. Add a custom question and verify it is written to custom_questions.json
const persistentQuestion = roomManager.addCustomQuestion(code, 'socket_bob', {
  normalQuestion: "What is Gary's favorite drink?",
  imposterQuestion: "What beverage would you order at a tropical resort?"
});
assert.ifError(persistentQuestion.error);
await roomManager.flushCustomQuestions();

const fileContents = JSON.parse(fs.readFileSync(customQuestionsTestFile, 'utf-8'));
assert.ok(Array.isArray(fileContents), 'custom_questions.json must contain an array');
const savedItem = fileContents.find(q => q.id === persistentQuestion.customPair.id);
assert.ok(savedItem, 'Submitted question must be present in custom_questions.json');
assert.strictEqual(savedItem.normalQuestion, "What is Gary's favorite drink?");
assert.strictEqual(savedItem.authorName, 'Bob');
console.log('✅ File persistence verified: custom question was saved to server/custom_questions.json');

// 29. Verify a newly created room inherits saved custom questions
const newRoom = roomManager.createRoom('host_new', 'Alice 2', '👑');
assert.ok(newRoom.customQuestions.some(q => q.id === persistentQuestion.customPair.id),
  'New room must automatically inherit questions from custom_questions.json');
console.log('✅ Room inheritance verified: new room loaded saved custom question');

// 30. Simulate server restart by creating a new RoomManager instance
const freshManager = new roomManager.constructor();
assert.ok(
  freshManager.persistentCustomQuestions.some(q => q.id === persistentQuestion.customPair.id),
  'Fresh RoomManager instance after simulated reboot must load custom_questions.json'
);
console.log('✅ Server reboot persistence verified: new manager loaded custom_questions.json on startup');

// 31. Verify name-colliding player in a new room does NOT gain spoiler access, global delete, or imposter immunity after reboot
const rebootRoom = freshManager.createRoom('host_reb', 'Host', '👑');
freshManager.joinRoom(rebootRoom.code, 'bob_collider_socket', 'Bob', '🐶');
freshManager.joinRoom(rebootRoom.code, 'charlie_new_socket', 'Charlie', '🐱');
const colliderState = freshManager.getClientState(rebootRoom, 'bob_collider_socket');
assert.strictEqual(
  colliderState.myCustomQuestions.length,
  0,
  'Unrelated player with same authorName MUST NOT see inherited custom questions'
);
const colliderDel = freshManager.removeCustomQuestion(
  rebootRoom.code,
  'bob_collider_socket',
  persistentQuestion.customPair.id
);
assert.ok(colliderDel.error, 'Name-collider non-host cannot delete inherited question');
let bobColliderPickedAsImposter = false;
for (let trial = 0; trial < 30; trial++) {
  const r = freshManager.createRoom(`col_h_${trial}`, 'Host', '👑');
  freshManager.joinRoom(r.code, `col_b_${trial}`, 'Bob', '🐶');
  freshManager.joinRoom(r.code, `col_c_${trial}`, 'Charlie', '🐱');
  freshManager.updateSettings(r.code, `col_h_${trial}`, {
    gameMode: 'questions',
    questionCategoryId: 'Custom Questions'
  });
  const s = freshManager.startGame(r.code, `col_h_${trial}`);
  assert.ifError(s.error);
  if (s.room.imposterIds.includes(`col_b_${trial}`)) {
    bobColliderPickedAsImposter = true;
    break;
  }
}
assert.strictEqual(
  bobColliderPickedAsImposter,
  true,
  'Name-collider in another room MUST NOT receive imposter immunity'
);
// Unrelated host removing an inherited question only removes it from their room, NOT global disk
const hostDelInherited = freshManager.removeCustomQuestion(
  rebootRoom.code,
  'host_reb',
  persistentQuestion.customPair.id
);
assert.ifError(hostDelInherited.error);
assert.strictEqual(rebootRoom.customQuestions.length, 0, 'Inherited question removed from room');
await freshManager.flushCustomQuestions();
const stillOnDisk = JSON.parse(fs.readFileSync(customQuestionsTestFile, 'utf-8'));
assert.ok(
  stillOnDisk.some(q => q.id === persistentQuestion.customPair.id),
  'Unrelated host removing inherited question MUST NOT delete it from global disk'
);
console.log('✅ Cross-room custom question isolation verified: no leak, no collider immunity, no global wipe by unrelated host');

// 32. Verify real author (with matching token) is protected after reboot and removal updates custom_questions.json
const bobOrigPlayer = roomManager.rooms.get(code).players.find(p => p.id === 'socket_bob');
const tokenProtectedRoom = freshManager.createRoom('tp_h', 'HostTP', '👑');
freshManager.joinRoom(tokenProtectedRoom.code, 'tp_bob', 'Bob', '🐶');
freshManager.joinRoom(tokenProtectedRoom.code, 'tp_charlie', 'Charlie', '🐱');
// Assign Bob's original token to simulate the real returning author
tokenProtectedRoom.players.find(p => p.id === 'tp_bob').reconnectToken = bobOrigPlayer.reconnectToken;
assert.strictEqual(
  freshManager.getClientState(tokenProtectedRoom, 'tp_bob').myCustomQuestions.length,
  1,
  'Matching authorToken sees own persisted question'
);
const remRes = freshManager.removeCustomQuestion(tokenProtectedRoom.code, 'tp_bob', persistentQuestion.customPair.id);
assert.ifError(remRes.error);
await freshManager.flushCustomQuestions();
const updatedFileContents = JSON.parse(fs.readFileSync(customQuestionsTestFile, 'utf-8'));
assert.strictEqual(
  updatedFileContents.some(q => q.id === persistentQuestion.customPair.id),
  false,
  'Removed question must be deleted from custom_questions.json by its real author'
);
console.log('✅ Token-backed author ownership & file deletion verified');

console.log('\n--- Starting Bug Fix Regression Tests ---');

// 33. Duplicate nickname for already-connected player must be rejected (no hijacking)
const hijackedRoom = roomManager.createRoom('hijack_host', 'Alice', '👑');
const hCode = hijackedRoom.code;
roomManager.joinRoom(hCode, 'hijack_bob', 'Bob', '🐶');
roomManager.joinRoom(hCode, 'hijack_charlie', 'Charlie', '🐱');
const dupJoin = roomManager.joinRoom(hCode, 'attacker_socket', 'Bob', '🦊');
assert.ok(dupJoin.error, 'Should reject joining with an already-connected player name');
assert.strictEqual(hijackedRoom.players.find(p => p.name === 'Bob').id, 'hijack_bob');
console.log('✅ Active player hijack prevented: duplicate connected name rejected');

// 34. Mid-game reconnect migrates imposterIds, clueOrder, readyPlayers, answers, votes, and voteResults
const recGame = roomManager.startGame(hCode, 'hijack_host');
assert.ifError(recGame.error);
const origImpId = recGame.room.imposterIds[0];
const origImpPlayer = recGame.room.players.find(p => p.id === origImpId);
const origClueIdx = recGame.room.clueOrder.indexOf(origImpId);

// Mark imposter ready, then disconnect and reconnect with a new socket ID
roomManager.playerReady(hCode, origImpId);
roomManager.leaveRoom(origImpId);
assert.strictEqual(origImpPlayer.isConnected, false);

const newImpId = 'reconnected_imp_socket';
const impToken = origImpPlayer.reconnectToken;
// Unauthenticated mid-game takeover must be rejected (Commit 1 regression)
assert.ok(
  roomManager.joinRoom(hCode, 'attacker_mid', origImpPlayer.name, origImpPlayer.avatar).error,
  'Omitted token cannot hijack disconnected mid-game slot'
);
assert.ok(
  roomManager.joinRoom(hCode, 'attacker_mid2', origImpPlayer.name, origImpPlayer.avatar, '').error,
  'Empty token cannot hijack disconnected mid-game slot'
);
assert.ok(
  roomManager.joinRoom(hCode, 'attacker_mid3', origImpPlayer.name, origImpPlayer.avatar, 'wrong-token').error,
  'Wrong token cannot hijack disconnected mid-game slot'
);
const reJoinRes = roomManager.joinRoom(hCode, newImpId, origImpPlayer.name, origImpPlayer.avatar, impToken);
assert.ifError(reJoinRes.error);
assert.strictEqual(reJoinRes.reconnected, true);
assert.strictEqual(recGame.room.imposterIds.includes(newImpId), true, 'imposterIds migrated');
assert.strictEqual(recGame.room.imposterIds.includes(origImpId), false, 'old imposterId removed');
assert.strictEqual(recGame.room.clueOrder[origClueIdx], newImpId, 'clueOrder migrated');
assert.strictEqual(recGame.room.readyPlayers.has(newImpId), true, 'readyPlayers migrated');
assert.strictEqual(recGame.room.readyPlayers.has(origImpId), false, 'old readyPlayers removed');

const reImpState = roomManager.getClientState(recGame.room, newImpId);
assert.strictEqual(reImpState.roleInfo.role, 'imposter', 'Reconnected imposter still has imposter role');
assert.strictEqual(reImpState.roleInfo.word, null, 'Reconnected imposter still does not see secret word');

// Also verify votes (voter + target) & voteResults migrate on reconnect in voting/results
const otherPlayers = recGame.room.players.filter(p => p.id !== newImpId);
otherPlayers.forEach(p => roomManager.playerReady(hCode, p.id));
assert.strictEqual(recGame.room.phase, 'clue_round');

// Guard check: startGame while not in lobby must fail
const doubleStart = roomManager.startGame(hCode, recGame.room.hostId);
assert.ok(doubleStart.error, 'startGame must fail when not in lobby');

// Guard check: startVoting rejects non-host, nextClue rejects non-speaker/non-host & stale index
const nonHostId = recGame.room.players.find(p => p.id !== recGame.room.hostId).id;
assert.strictEqual(roomManager.startVoting(hCode, nonHostId), null, 'Non-host cannot startVoting');
const curSpeakerId = recGame.room.clueOrder[0];
const neitherHostNorSpeaker = recGame.room.players.find(
  p => p.id !== recGame.room.hostId && p.id !== curSpeakerId
).id;
assert.strictEqual(roomManager.nextClue(hCode, neitherHostNorSpeaker, 0), null, 'Non-speaker non-host cannot advance clue');
assert.strictEqual(roomManager.nextClue(hCode, recGame.room.hostId, 99), null, 'Stale expectedIndex must be rejected');

// Host advances voting, players vote, one target disconnects & reconnects mid-voting
roomManager.startVoting(hCode, recGame.room.hostId);
assert.strictEqual(recGame.room.phase, 'voting');
roomManager.submitVote(hCode, otherPlayers[0].id, [newImpId]);
roomManager.leaveRoom(newImpId);
const newImpId2 = 'reconnected_imp_socket_2';
roomManager.joinRoom(hCode, newImpId2, origImpPlayer.name, origImpPlayer.avatar, origImpPlayer.reconnectToken);
assert.strictEqual(recGame.room.votes[otherPlayers[0].id][0], newImpId2, 'Vote target migrated on reconnect');
roomManager.submitVote(hCode, otherPlayers[1].id, [newImpId2]);
roomManager.submitVote(hCode, newImpId2, [otherPlayers[0].id]);
assert.strictEqual(recGame.room.phase, 'imposter_guess', 'Caught reconnected imposter enters imposter_guess');

// 35. skipImposterGuess is host-only and allowed even when imposter is connected (AFK recovery)
const nonHostSkip = roomManager.skipImposterGuess(
  hCode,
  recGame.room.players.find(p => p.id !== recGame.room.hostId).id
);
assert.ok(nonHostSkip.error, 'Non-host cannot skip imposter guess');
const okSkipConnected = roomManager.skipImposterGuess(hCode, recGame.room.hostId);
assert.ifError(okSkipConnected.error);
assert.strictEqual(okSkipConnected.room.phase, 'results');
assert.strictEqual(okSkipConnected.room.winner, 'innocents');
assert.match(okSkipConnected.room.winReason, /skipped/i);
// Ensure a non-host player disconnects transiently before testing playAgain + startGame (#8)
const discNonHost = recGame.room.players.find(p => p.id !== recGame.room.hostId);
roomManager.leaveRoom(discNonHost.id);

// playAgain keeps transiently disconnected players WITHOUT lobby grace timers (#8 lock-screen resilience)
assert.ifError(roomManager.playAgain(hCode, recGame.room.hostId).error);
assert.strictEqual(recGame.room.players.length, 3, 'Transiently disconnected player kept on playAgain without timer');
assert.strictEqual(
  roomManager.lobbyDisconnectTimers.has(`${hCode}:${discNonHost.name.toLowerCase()}`),
  false,
  'No lobby disconnect timer scheduled on playAgain'
);
assert.ifError(roomManager.startGame(hCode, recGame.room.hostId).error);
assert.strictEqual(recGame.room.players.length, 3, 'Disconnected lobby player preserved on startGame');
assert.ifError(roomManager.playAgain(hCode, recGame.room.hostId).error);
console.log('✅ Mid-game reconnect migration, permission guards, skipImposterGuess, and lock-screen playAgain verified');

// 36. Mid-game transient disconnects do NOT transfer host, auto-advance, or auto-skip (#8)
const discRoom = roomManager.createRoom('d_host', 'HostA', '👑');
const dCode = discRoom.code;
roomManager.joinRoom(dCode, 'd_p2', 'Bob', '🐶');
roomManager.joinRoom(dCode, 'd_p3', 'Charlie', '🐱');
roomManager.joinRoom(dCode, 'd_p4', 'Dave', '🦁');
roomManager.startGame(dCode, 'd_host');

// Disconnect host mid-game -> host stays host!
roomManager.leaveRoom('d_host');
assert.strictEqual(discRoom.hostId, 'd_host', 'Host stays host on transient disconnect');
assert.strictEqual(discRoom.players.find(p => p.id === 'd_host').isHost, true);

// Remaining 3 connected players ready up -> still waits for lock-screened HostA
const dConnected = discRoom.players.filter(p => p.isConnected);
roomManager.playerReady(dCode, dConnected[0].id);
roomManager.playerReady(dCode, dConnected[1].id);
roomManager.playerReady(dCode, dConnected[2].id);
assert.strictEqual(discRoom.phase, 'role_reveal', 'Transient disconnect does NOT auto-advance role_reveal');

// Reconnect HostA and ready up -> now advances to clue_round
const dHostToken = discRoom.players.find(p => p.name === 'HostA').reconnectToken;
roomManager.joinRoom(dCode, 'd_host_2', 'HostA', '👑', dHostToken);
roomManager.playerReady(dCode, 'd_host_2');
assert.strictEqual(discRoom.phase, 'clue_round', 'Phase advances once returning player readies up');

roomManager.startVoting(dCode, discRoom.hostId);
// Check voting ties (1 imposter): 4 players vote in a 2-2 tie
const dIds = discRoom.players.map(p => p.id);
roomManager.submitVote(dCode, dIds[0], [dIds[1]]);
roomManager.submitVote(dCode, dIds[1], [dIds[0]]);
roomManager.submitVote(dCode, dIds[2], [dIds[1]]);
roomManager.submitVote(dCode, dIds[3], [dIds[0]]);
assert.strictEqual(discRoom.phase, 'results');
assert.strictEqual(discRoom.voteResults.tied, true, '1-imposter 2-2 vote must be marked as tied');
assert.strictEqual(discRoom.voteResults.accusedIds.length, 0, 'Tie produces no accusedIds');
assert.strictEqual(discRoom.winner, 'imposters', 'Imposter wins on 1-imposter tie');

// Test 2-imposter tie across 2nd place
roomManager.playAgain(dCode, discRoom.hostId);
roomManager.joinRoom(dCode, 'd_p5', 'Eve', '🐼');
roomManager.updateSettings(dCode, discRoom.hostId, { imposterCount: 2, gameMode: 'questions' });

// Verify default 'all' Question Mode excludes After Dark (18+) unless includeAdultQuestions is true
for (let i = 0; i < 30; i++) {
  const qCheckRoom = roomManager.createRoom(`adult_check_${i}`, 'Host', '👑');
  roomManager.joinRoom(qCheckRoom.code, `p2_${i}`, 'B', '🐶');
  roomManager.joinRoom(qCheckRoom.code, `p3_${i}`, 'C', '🐱');
  roomManager.updateSettings(qCheckRoom.code, `adult_check_${i}`, { gameMode: 'questions', questionCategoryId: 'all' });
  const qS = roomManager.startGame(qCheckRoom.code, `adult_check_${i}`);
  assert.notStrictEqual(qS.room.currentQuestionPair.category, 'After Dark (18+)', '18+ must be excluded by default');
}
// Explicit 'After Dark (18+)' selection still works
const adultExplicitRoom = roomManager.createRoom('adult_exp_h', 'Host', '👑');
roomManager.joinRoom(adultExplicitRoom.code, 'adult_exp_2', 'B', '🐶');
roomManager.joinRoom(adultExplicitRoom.code, 'adult_exp_3', 'C', '🐱');
roomManager.updateSettings(adultExplicitRoom.code, 'adult_exp_h', {
  gameMode: 'questions',
  questionCategoryId: 'After Dark (18+)'
});
const adultStart = roomManager.startGame(adultExplicitRoom.code, 'adult_exp_h');
assert.strictEqual(adultStart.room.currentQuestionPair.category, 'After Dark (18+)');

// Opting in (includeAdultQuestions: true) with 'all' includes After Dark (18+)
let sawAdult = false;
for (let i = 0; i < 100 && !sawAdult; i++) {
  const adultOptRoom = roomManager.createRoom(`adult_opt_${i}`, 'Host', '👑');
  roomManager.joinRoom(adultOptRoom.code, `ao2_${i}`, 'B', '🐶');
  roomManager.joinRoom(adultOptRoom.code, `ao3_${i}`, 'C', '🐱');
  roomManager.updateSettings(adultOptRoom.code, `adult_opt_${i}`, {
    gameMode: 'questions',
    questionCategoryId: 'all',
    includeAdultQuestions: true
  });
  const optStart = roomManager.startGame(adultOptRoom.code, `adult_opt_${i}`);
  if (optStart.room.currentQuestionPair.category === 'After Dark (18+)') {
    sawAdult = true;
  }
}
assert.strictEqual(sawAdult, true, 'includeAdultQuestions: true must allow After Dark (18+) in All Topics');
console.log('✅ 18+ filtering verified: excluded from default All Topics, allowed when explicitly selected or opted in');

// Transiently disconnected speaker in clue_round is NOT skipped automatically (#8)
const clueSkipRoom = roomManager.createRoom('cs_0', 'P0', '👑');
roomManager.joinRoom(clueSkipRoom.code, 'cs_1', 'P1', '🐶');
roomManager.joinRoom(clueSkipRoom.code, 'cs_2', 'P2', '🐱');
roomManager.startGame(clueSkipRoom.code, 'cs_0');
clueSkipRoom.players.forEach(p => roomManager.playerReady(clueSkipRoom.code, p.id));
assert.strictEqual(clueSkipRoom.phase, 'clue_round');
clueSkipRoom.clueOrder = ['cs_0', 'cs_1', 'cs_2'];
const secondSpeaker = clueSkipRoom.clueOrder[1];
roomManager.leaveRoom(secondSpeaker);
roomManager.nextClue(clueSkipRoom.code, clueSkipRoom.hostId, 0);
assert.strictEqual(clueSkipRoom.currentClueIndex, 1, 'Transiently disconnected speaker keeps turn');

// Question Mode answering transient disconnect does NOT auto-advance; explicit leave of imposter DOES
const qTieStart = roomManager.startGame(dCode, discRoom.hostId);
assert.ifError(qTieStart.error);
const qPlayers = qTieStart.room.players;
const qImpLeaveId = qTieStart.room.imposterIds[0];
const qImpLeavePlayer = qPlayers.find(p => p.id === qImpLeaveId);
const qImpLeaveTok = qImpLeavePlayer.reconnectToken;
for (const p of qPlayers.filter(x => x.id !== qImpLeaveId)) {
  roomManager.submitAnswer(dCode, p.id, `Ans ${p.name}`);
}
assert.strictEqual(qTieStart.room.phase, 'question_answering');
roomManager.leaveRoom(qImpLeaveId);
assert.strictEqual(qTieStart.room.phase, 'question_answering', 'Transient disconnect does NOT auto-advance question_answering');
roomManager.joinRoom(dCode, 'q_imp_reconn', qImpLeavePlayer.name, qImpLeavePlayer.avatar, qImpLeaveTok);
roomManager.leaveRoom('q_imp_reconn', { explicit: true });
assert.strictEqual(qTieStart.room.phase, 'question_reveal', 'Explicit leave of last unanswered imposter advances question_answering');
console.log('✅ Mid-game disconnect resilience, explicit leave auto-advance, and 1-imposter voting tie verified');

// 37. Clean deterministic 2-imposter tie test
const tie2Room = roomManager.createRoom('t2_0', 'P0', '👑');
for (let i = 1; i <= 4; i++) roomManager.joinRoom(tie2Room.code, `t2_${i}`, `P${i}`, '🐱');
roomManager.updateSettings(tie2Room.code, 't2_0', { imposterCount: 2, gameMode: 'questions' });
roomManager.startGame(tie2Room.code, 't2_0');
tie2Room.players.forEach(p => roomManager.submitAnswer(tie2Room.code, p.id, 'answer'));
roomManager.startVoting(tie2Room.code, 't2_0');
// Votes: P0 gets 4 (P1,P2,P3,P4), and P1, P2, P3 each get 2!
// P0->[P1,P2], P1->[P0,P3], P2->[P0,P1], P3->[P0,P2], P4->[P0,P3] => P0:4, P1:2, P2:2, P3:2, P4:0
roomManager.submitVote(tie2Room.code, 't2_0', ['t2_1', 't2_2']);
roomManager.submitVote(tie2Room.code, 't2_1', ['t2_0', 't2_3']);
roomManager.submitVote(tie2Room.code, 't2_2', ['t2_0', 't2_1']);
roomManager.submitVote(tie2Room.code, 't2_3', ['t2_0', 't2_2']);
roomManager.submitVote(tie2Room.code, 't2_4', ['t2_0', 't2_3']);
assert.strictEqual(tie2Room.phase, 'results');
assert.strictEqual(tie2Room.voteResults.tied, true, '2-imposter tie at 2nd place must set tied=true');
assert.deepStrictEqual(tie2Room.voteResults.accusedIds, ['t2_0'], 'Only strictlyAbove cutoff is accused');
assert.strictEqual(tie2Room.winner, 'imposters', 'Imposters win when 2nd place is tied');
console.log('✅ 2-imposter 2nd-place voting tie verified');

// 38. Duplicate custom question rejected & deleting last custom question resets category to 'all'
roomManager.persistentCustomQuestions = [];
const cqRoom = roomManager.createRoom('cq_host', 'Host', '👑');
const cqAdd1 = roomManager.addCustomQuestion(cqRoom.code, 'cq_host', {
  normalQuestion: 'Favorite pizza topping?',
  imposterQuestion: 'Favorite ice cream flavor?'
});
assert.ifError(cqAdd1.error);
const cqDup = roomManager.addCustomQuestion(cqRoom.code, 'cq_host', {
  normalQuestion: 'favorite pizza topping?',
  imposterQuestion: 'FAVORITE ICE CREAM FLAVOR?'
});
assert.ok(cqDup.error, 'Duplicate custom question pair in same room must be rejected');
roomManager.updateSettings(cqRoom.code, 'cq_host', {
  gameMode: 'questions',
  questionCategoryId: 'Custom Questions'
});
roomManager.removeCustomQuestion(cqRoom.code, 'cq_host', cqAdd1.customPair.id);
assert.strictEqual(cqRoom.settings.questionCategoryId, 'all', 'Removing last custom question resets questionCategoryId to all');
console.log('✅ Duplicate custom question rejection and category reset verified');

// 39. Voting for disconnected imposter, reconnectToken live takeover, explicit leave in results, & total disconnect host recovery
const advRoom = roomManager.createRoom('adv_0', 'Alice', '👑');
const advCode = advRoom.code;
const aliceToken = advRoom.players[0].reconnectToken;
const advB = roomManager.joinRoom(advCode, 'adv_1', 'Bob', '🐶');
const bobToken = advB.reconnectToken;
roomManager.joinRoom(advCode, 'adv_2', 'Charlie', '🐱');

// reconnectToken allows live takeover while old socket is still connected
const takeover = roomManager.joinRoom(advCode, 'adv_1_live', 'Bob', '🐶', bobToken);
assert.ifError(takeover.error);
assert.strictEqual(takeover.replacedSocketId, 'adv_1', 'Live takeover reports stale socket ID');
assert.strictEqual(advRoom.players.find(p => p.name === 'Bob').id, 'adv_1_live');

// Unauthenticated duplicate name while connected is still rejected
const dupFail = roomManager.joinRoom(advCode, 'adv_intruder', 'Bob', '🦊');
assert.ok(dupFail.error, 'Unauthenticated live duplicate name must still be rejected');

// Disconnected non-host imposter remains votable & catchable when host force-advances voting
roomManager.startGame(advCode, 'adv_0');
advRoom.imposterIds = ['adv_1_live'];
const advImpId = advRoom.imposterIds[0];
const advInnocents = advRoom.players.filter(p => p.id !== advImpId);
advRoom.players.forEach(p => roomManager.playerReady(advCode, p.id));
roomManager.startVoting(advCode, 'adv_0');
roomManager.leaveRoom(advImpId);
const voteDisconnectedImp1 = roomManager.submitVote(advCode, advInnocents[0].id, [advImpId]);
assert.ifError(voteDisconnectedImp1.error);
const voteDisconnectedImp2 = roomManager.submitVote(advCode, advInnocents[1].id, [advImpId]);
assert.ifError(voteDisconnectedImp2.error);
assert.strictEqual(advRoom.phase, 'voting', 'Voting waits for lock-screened imposter until host force-advances');
assert.ifError(roomManager.forceAdvancePhase(advCode, 'adv_0').error);
assert.strictEqual(advRoom.phase, 'imposter_guess', 'Disconnecting imposter can still be voted out into imposter_guess');
assert.strictEqual(
  roomManager.getClientState(advRoom, advRoom.hostId).imposterDisconnected,
  false,
  'imposterDisconnected is always false (#8 lock-screen resilience)'
);
const advSkip = roomManager.skipImposterGuess(advCode, advRoom.hostId);
assert.ifError(advSkip.error);
assert.strictEqual(advRoom.phase, 'results');

// Explicit leave in results detaches player ID and deletes room once last connected player leaves
const remainingInResults = advRoom.players.filter(p => p.isConnected).map(p => p.id);
const firstExplicit = roomManager.leaveRoom(remainingInResults[0], { explicit: true });
assert.strictEqual(firstExplicit.deleted, false);
assert.strictEqual(
  advRoom.players.some(p => p.id === remainingInResults[0]),
  false,
  'Explicit leave detaches original socket ID'
);
const lastExplicit = roomManager.leaveRoom(remainingInResults[1], { explicit: true });
assert.strictEqual(
  lastExplicit.deleted,
  false,
  'Leaving results while another player is transiently disconnected schedules cleanup instead of immediate delete'
);
assert.strictEqual(roomManager.rooms.has(advCode), true);
assert.strictEqual(roomManager.roomCleanupTimers.has(advCode), true);
// Clean up advRoom by explicitly leaving once the offline imposter returns
const advImpTok = advRoom.players.find(p => p.id === advImpId).reconnectToken;
const advImpName = advRoom.players.find(p => p.id === advImpId).name;
roomManager.joinRoom(advCode, 'adv_imp_final', advImpName, '🦊', advImpTok);
const finalCleanupLeave = roomManager.leaveRoom('adv_imp_final', { explicit: true });
assert.strictEqual(finalCleanupLeave.deleted, true, 'Deleting room once last non-left player explicitly leaves');
assert.strictEqual(roomManager.rooms.has(advCode), false);

// Total disconnect mid-game preserves host and does NOT auto-advance until others ready up (#8)
const totRoom = roomManager.createRoom('tot_0', 'Alice', '👑');
const totCode = totRoom.code;
const totAliceToken = totRoom.players[0].reconnectToken;
roomManager.joinRoom(totCode, 'tot_1', 'Bob', '🐶');
roomManager.joinRoom(totCode, 'tot_2', 'Charlie', '🐱');
roomManager.startGame(totCode, 'tot_0');
roomManager.playerReady(totCode, 'tot_0');
roomManager.leaveRoom('tot_0');
roomManager.leaveRoom('tot_1');
roomManager.leaveRoom('tot_2');
assert.strictEqual(totRoom.hostId, 'tot_0', 'Host stays host even when everyone disconnects');
assert.strictEqual(totRoom.players.filter(p => p.isConnected).length, 0);
assert.strictEqual(roomManager.roomCleanupTimers.has(totCode), true, 'Empty-room 30m cleanup timer armed');
const totRe = roomManager.joinRoom(totCode, 'tot_0_new', 'Alice', '👑', totAliceToken);
assert.ifError(totRe.error);
assert.strictEqual(totRoom.hostId, 'tot_0_new', 'Returning original host keeps host ID migrated');
assert.strictEqual(totRoom.players.find(p => p.id === 'tot_0_new').isHost, true);
assert.strictEqual(totRoom.phase, 'role_reveal', 'Phase waits for other lock-screened players');

// Lobby transient disconnect preserves player and host without scheduling lobbyDisconnectTimers (#8)
const graceRoom = roomManager.createRoom('g_host', 'HostGrace', '👑');
const gCode = graceRoom.code;
const hostGraceToken = graceRoom.players[0].reconnectToken;
roomManager.leaveRoom('g_host');
assert.strictEqual(roomManager.rooms.has(gCode), true, 'Lobby stays open on transient host disconnect');
assert.strictEqual(roomManager.lobbyDisconnectTimers.size, 0, 'No lobby disconnect timer scheduled');
assert.strictEqual(roomManager.roomCleanupTimers.has(gCode), true, '30m room cleanup timer armed at 0 connected');
const gBob = roomManager.joinRoom(gCode, 'g_bob', 'BobG', '🐶');
assert.strictEqual(graceRoom.hostId, 'g_host', 'New joiner does NOT steal host from lock-screened Host');
assert.strictEqual(gBob.room.players.find(p => p.id === 'g_bob').isHost, false);
assert.strictEqual(roomManager.roomCleanupTimers.has(gCode), false, 'Room cleanup canceled when player joins');
roomManager.joinRoom(gCode, 'g_host_back', 'HostGrace', '👑', hostGraceToken);
assert.strictEqual(graceRoom.hostId, 'g_host_back', 'Returning HostGrace retains host');
assert.strictEqual(graceRoom.players.some(p => p.name === 'HostGrace'), true, 'HostGrace never pruned');

// Explicit leave of only connected player preserves room while another player is lock-screened
const gGraceRoom2 = roomManager.createRoom('g2_host', 'GraceA', '👑');
const g2Code = gGraceRoom2.code;
const graceAToken = gGraceRoom2.players[0].reconnectToken;
roomManager.joinRoom(g2Code, 'g2_bob', 'GraceB', '🐶');
roomManager.leaveRoom('g2_host');
const unauthLobbyHijack = roomManager.joinRoom(g2Code, 'g2_intruder', 'GraceA', '🦊');
assert.ok(unauthLobbyHijack.error, 'Unauthenticated same name rejected while GraceA is lock-screened');
const bobExplicit = roomManager.leaveRoom('g2_bob', { explicit: true });
assert.strictEqual(bobExplicit.deleted, false, 'Room survives while lock-screened player remains');
assert.strictEqual(roomManager.roomCleanupTimers.has(g2Code), true, '30m cleanup timer armed');
const reGraceA = roomManager.joinRoom(g2Code, 'g2_host_back', 'GraceA', '👑', graceAToken);
assert.ifError(reGraceA.error);
assert.strictEqual(gGraceRoom2.hostId, 'g2_host_back', 'Returning GraceA retains host');

// Mismatched stale reconnectToken must not hijack an offline replacement player of same name in lobby
const staleRoom = roomManager.createRoom('st_host', 'HostS', '👑');
const repBob = roomManager.joinRoom(staleRoom.code, 'st_bob2', 'Bob', '🐶');
assert.ifError(repBob.error);
roomManager.leaveRoom('st_bob2'); // Offline replacement Bob holds repBob.reconnectToken
const staleTokenJoin = roomManager.joinRoom(staleRoom.code, 'st_bob1', 'Bob', '🐶', 'stale_old_token_xyz');
assert.ok(staleTokenJoin.error, 'Mismatched reconnectToken must not hijack another offline player by name');

// Stale lobby grace timer after startGame + playAgain + brief offline must NOT delete restarted room
roomManager.joinRoom(g2Code, 'g2_c', 'GraceC', '🐱');
roomManager.joinRoom(g2Code, 'g2_d', 'GraceD', '🦁');
roomManager.leaveRoom('g2_d'); // Schedules 40ms grace timer for GraceD
roomManager.joinRoom(g2Code, 'g2_e', 'GraceE', '🐼');
roomManager.startGame(g2Code, gGraceRoom2.hostId); // Prunes GraceD
roomManager.playAgain(g2Code, gGraceRoom2.hostId); // Back in lobby
roomManager.leaveRoom('g2_host_back');
roomManager.leaveRoom('g2_c');
roomManager.leaveRoom('g2_e');
// After 25ms, only stale g2_d could be older; Wait 60ms? Wait: the new ones also have 40ms!
// Instead verify startGame cleared g2_d's timer before 40ms elapses:
assert.strictEqual(
  roomManager.lobbyDisconnectTimers.has(`${g2Code}:graced`),
  false,
  'startGame clears stale lobbyDisconnectTimers for pruned players'
);
roomManager.lobbyGraceMs = 30000;
roomManager.setOnRoomUpdated(null);

// idAliases resolves in-flight submitVote targeting pre-reconnect socketId
const aliasRoom = roomManager.createRoom('al_0', 'A0', '👑');
roomManager.joinRoom(aliasRoom.code, 'al_1', 'A1', '🐶');
roomManager.joinRoom(aliasRoom.code, 'al_2', 'A2', '🐱');
roomManager.startGame(aliasRoom.code, 'al_0');
aliasRoom.players.forEach(p => roomManager.playerReady(aliasRoom.code, p.id));
roomManager.startVoting(aliasRoom.code, 'al_0');
const a1OldId = 'al_1';
const a1Token = aliasRoom.players.find(p => p.id === a1OldId).reconnectToken;
roomManager.leaveRoom(a1OldId);
roomManager.joinRoom(aliasRoom.code, 'al_1_new', 'A1', '🐶', a1Token);
const staleIdVote = roomManager.submitVote(aliasRoom.code, 'al_0', [a1OldId]);
assert.ifError(staleIdVote.error);
assert.strictEqual(aliasRoom.votes.al_0[0], 'al_1_new', 'idAliases maps pre-reconnect suspect ID to live socketId');

// playAgain returns error when room is already in lobby
const lobbyRoom = roomManager.createRoom('lob_0', 'L0', '👑');
const lobbyPlayAgain = roomManager.playAgain(lobbyRoom.code, 'lob_0');
assert.ok(lobbyPlayAgain.error, 'playAgain rejects calls when already in lobby');

// updateSettings ignores Custom Questions when customQuestions is empty
roomManager.persistentCustomQuestions = [];
const emptyCqRoom = roomManager.createRoom('ecq_0', 'E0', '👑');
roomManager.updateSettings(emptyCqRoom.code, 'ecq_0', {
  gameMode: 'questions',
  questionCategoryId: 'Custom Questions'
});
assert.strictEqual(emptyCqRoom.settings.questionCategoryId, 'all', 'Custom Questions ignored when room has 0 custom questions');

console.log('✅ Disconnected-imposter voting, token takeover, explicit leave cleanup, grace timers, idAliases, and total-disconnect host recovery verified');

// 40. Spoiler gating, non-string input hardening, clearCustomQuestions & cross-room persistent ID sync
const secRoom = roomManager.createRoom('sec_0', 12345, { bad: true });
assert.strictEqual(secRoom.players[0].name, 'Host', 'Non-string playerName falls back safely');
assert.strictEqual(secRoom.players[0].avatar, '🦊', 'Non-string avatar falls back safely');
roomManager.joinRoom(secRoom.code, 'sec_1', 'Bob', '🐶');
roomManager.joinRoom(secRoom.code, 'sec_2', 'Charlie', '🐱');

const badSettings = roomManager.updateSettings(secRoom.code, 'sec_0', null);
assert.ok(badSettings.error, 'Null settings returns error without throwing');
const arrSettings = roomManager.updateSettings(secRoom.code, 'sec_0', ['bad']);
assert.ok(arrSettings.error, 'Array settings rejected cleanly');
roomManager.updateSettings(secRoom.code, 'sec_0', { imposterCount: 1.5, discussionTime: NaN });
assert.strictEqual(secRoom.settings.imposterCount, 1, 'Float imposterCount ignored instead of deadlocking voting');
assert.strictEqual(secRoom.settings.discussionTime, 90, 'NaN discussionTime ignored');

const identicalCustom = roomManager.addCustomQuestion(secRoom.code, 'sec_0', {
  normalQuestion: 'Same prompt?',
  imposterQuestion: 'same prompt?'
});
assert.ok(identicalCustom.error, 'Identical normal and imposter questions rejected');
const nullCustomAdd = roomManager.addCustomQuestion(secRoom.code, 'sec_0', null);
assert.ok(nullCustomAdd.error, 'Null payload on addCustomQuestion rejected safely');
const badCustomRem = roomManager.removeCustomQuestion(secRoom.code, 'sec_0', null);
assert.ok(badCustomRem.error, 'Null questionId on removeCustomQuestion rejected safely');

fs.writeFileSync(
  customQuestionsTestFile,
  JSON.stringify([null, { bad: true }, { id: 'ok1', normalQuestion: 'Q1', imposterQuestion: 'Q2' }]),
  'utf-8'
);
const filteredLoaderMgr = new roomManager.constructor();
assert.strictEqual(filteredLoaderMgr.persistentCustomQuestions.length, 1, 'Malformed disk entries filtered out');
assert.strictEqual(filteredLoaderMgr.persistentCustomQuestions[0].id, 'ok1');
fs.writeFileSync(customQuestionsTestFile, '[]', 'utf-8');
roomManager.persistentCustomQuestions = [];

roomManager.startGame(secRoom.code, 'sec_0');
const secImpId = secRoom.imposterIds[0];
const secInnIds = secRoom.players.filter(p => p.id !== secImpId).map(p => p.id);
const rolePhaseImpState = roomManager.getClientState(secRoom, secImpId);
assert.deepStrictEqual(
  rolePhaseImpState.guessOptions,
  [],
  'guessOptions MUST NOT be leaked to imposter during role_reveal'
);
secRoom.players.forEach(p => roomManager.playerReady(secRoom.code, p.id));
const cluePhaseImpState = roomManager.getClientState(secRoom, secImpId);
assert.deepStrictEqual(
  cluePhaseImpState.guessOptions,
  [],
  'guessOptions MUST NOT be leaked to imposter during clue_round'
);
roomManager.startVoting(secRoom.code, 'sec_0');
roomManager.submitVote(secRoom.code, secInnIds[0], [secImpId]);
roomManager.submitVote(secRoom.code, secInnIds[1], [secImpId]);
roomManager.submitVote(secRoom.code, secImpId, [secInnIds[0]]);
assert.strictEqual(secRoom.phase, 'imposter_guess');
const guessPhaseImpState = roomManager.getClientState(secRoom, secImpId);
assert.deepStrictEqual(
  guessPhaseImpState.guessOptions,
  [],
  'guessOptions stays empty in typed-only imposter_guess'
);
const badGuessRes = roomManager.submitImposterGuess(secRoom.code, secImpId, {});
assert.ok(badGuessRes.error, 'Non-string imposter guess returns error without throwing');
const secImpPlayer = secRoom.players.find(p => p.id === secImpId);
roomManager.leaveRoom(secImpId);
const disconnectedGuessRes = roomManager.submitImposterGuess(secRoom.code, secImpId, 'Anything');
assert.ok(disconnectedGuessRes.error, 'Disconnected imposter cannot submit guess while offline');
roomManager.joinRoom(secRoom.code, secImpId, secImpPlayer.name, secImpPlayer.avatar, secImpPlayer.reconnectToken);
roomManager.submitImposterGuess(secRoom.code, secImpId, 'DefinitelyNotTheWordXYZ');
assert.strictEqual(secRoom.phase, 'results');
assert.deepStrictEqual(
  roomManager.getClientState(secRoom, secInnIds[0]).guessOptions,
  [],
  'guessOptions stays empty in results (typed-only)'
);

// Question mode category ID does not leak chosenPair.id & non-string answer returns error
roomManager.playAgain(secRoom.code, secRoom.hostId);
roomManager.updateSettings(secRoom.code, secRoom.hostId, { gameMode: 'questions', questionCategoryId: 'all' });
roomManager.startGame(secRoom.code, secRoom.hostId);
const qModeState = roomManager.getClientState(secRoom, secRoom.hostId);
assert.strictEqual(
  qModeState.roleInfo.category.id,
  secRoom.currentQuestionPair.category,
  'Question mode category.id must not leak chosenPair.id'
);
const badAnswer = roomManager.submitAnswer(secRoom.code, secRoom.hostId, 456);
assert.ok(badAnswer.error, 'Non-string answer returns error without throwing');

// Cross-room persistent custom question ID reuse + clearCustomQuestions
roomManager.playAgain(secRoom.code, secRoom.hostId);
roomManager.persistentCustomQuestions = [];
const syncRoomA = roomManager.createRoom('sync_a', 'AliceA', '👑');
const syncRoomB = roomManager.createRoom('sync_b', 'AliceB', '👑');
const addA = roomManager.addCustomQuestion(syncRoomA.code, 'sync_a', {
  normalQuestion: 'Synced Q1?',
  imposterQuestion: 'Synced Q2?'
});
const addB = roomManager.addCustomQuestion(syncRoomB.code, 'sync_b', {
  normalQuestion: 'Synced Q1?',
  imposterQuestion: 'Synced Q2?'
});
assert.strictEqual(addA.customPair.id, addB.customPair.id, 'Concurrent rooms reuse persistent question ID');
roomManager.removeCustomQuestion(syncRoomB.code, 'sync_b', addB.customPair.id);
assert.strictEqual(
  roomManager.persistentCustomQuestions.length,
  1,
  'Non-owner room removing re-added question does NOT delete it from persistentCustomQuestions'
);
roomManager.removeCustomQuestion(syncRoomA.code, 'sync_a', addA.customPair.id);
assert.strictEqual(
  roomManager.persistentCustomQuestions.length,
  0,
  'Owner room removing synced question deletes it from persistentCustomQuestions'
);

// Host clearCustomQuestions resets room custom questions & Custom Questions category
roomManager.addCustomQuestion(syncRoomA.code, 'sync_a', {
  normalQuestion: 'Host Clear Normal?',
  imposterQuestion: 'Host Clear Imposter?'
});
roomManager.updateSettings(syncRoomA.code, 'sync_a', {
  gameMode: 'questions',
  questionCategoryId: 'Custom Questions'
});
const clearRes = roomManager.clearCustomQuestions(syncRoomA.code, 'sync_a');
assert.ifError(clearRes.error);
assert.strictEqual(syncRoomA.customQuestions.length, 0);
assert.strictEqual(syncRoomA.settings.questionCategoryId, 'all');

// Trailing-space padded nickname cannot spoof duplicate names or leak myCustomQuestions
roomManager.addCustomQuestion(syncRoomA.code, 'sync_a', {
  normalQuestion: 'Secret host question?',
  imposterQuestion: 'Secret imposter variant?'
});
const paddedJoin = roomManager.joinRoom(syncRoomA.code, 'sync_spoof', `AliceA${' '.repeat(28)}Z`, '🦊');
assert.ifError(paddedJoin.error);
const spoofPlayer = syncRoomA.players.find(p => p.id === 'sync_spoof');
assert.strictEqual(spoofPlayer.name, 'AliceA Z', 'Internal whitespace is collapsed before length slice');
assert.strictEqual(
  roomManager.getClientState(syncRoomA, 'sync_spoof').myCustomQuestions.length,
  0,
  'Padded name cannot match authorName to leak myCustomQuestions'
);
const dupSpaceJoin = roomManager.joinRoom(syncRoomA.code, 'sync_spoof_2', '  AliceA  ', '🦊');
assert.ok(dupSpaceJoin.error, 'Whitespace-padded duplicate nickname is rejected');

// loadCustomQuestions filters identical pairs and populates defaults
fs.writeFileSync(
  customQuestionsTestFile,
  JSON.stringify([
    { normalQuestion: 'Dup', imposterQuestion: 'dup' },
    { normalQuestion: 'Disk Normal?', imposterQuestion: 'Disk Imposter?' }
  ]),
  'utf-8'
);
const normMgr = new roomManager.constructor();
assert.strictEqual(normMgr.persistentCustomQuestions.length, 1, 'Identical disk prompts filtered out');
assert.strictEqual(normMgr.persistentCustomQuestions[0].isCustom, true, 'Default isCustom populated');
assert.strictEqual(normMgr.persistentCustomQuestions[0].category, 'Custom Questions', 'Default category populated');
fs.writeFileSync(customQuestionsTestFile, '[]', 'utf-8');
roomManager.persistentCustomQuestions = [];

// Offline host calling startGame directly is rejected
const offLobby = roomManager.createRoom('off_lob_0', 'OffLobHost', '👑');
roomManager.leaveRoom('off_lob_0');
const offStart = roomManager.startGame(offLobby.code, offLobby.hostId);
assert.strictEqual(
  offStart.error,
  'You are not an active player in this room',
  'Offline host cannot start game via direct startGame'
);

// Offline host calling playAgain directly is rejected
const offRoom = roomManager.createRoom('off_0', 'OffHost', '👑');
roomManager.joinRoom(offRoom.code, 'off_1', 'OffP1', '🐶');
roomManager.joinRoom(offRoom.code, 'off_2', 'OffP2', '🐱');
roomManager.startGame(offRoom.code, 'off_0');
roomManager.leaveRoom('off_0');
roomManager.leaveRoom('off_1');
roomManager.leaveRoom('off_2');
const offPlayAgain = roomManager.playAgain(offRoom.code, offRoom.hostId);
assert.ok(offPlayAgain.error, 'Offline host cannot reset room via direct playAgain');

// Custom questions per-room cap (50) and inherited-question eviction when global persistence > 50
roomManager.persistentCustomQuestions = [];
const capRoom = roomManager.createRoom('cap_0', 'CapHost', '👑');
for (let i = 0; i < 50; i++) {
  const res = roomManager.addCustomQuestion(capRoom.code, 'cap_0', {
    normalQuestion: `Normal cap ${i}?`,
    imposterQuestion: `Imposter cap ${i}?`
  });
  assert.ifError(res.error);
}
const overCapRes = roomManager.addCustomQuestion(capRoom.code, 'cap_0', {
  normalQuestion: 'Normal cap 50?',
  imposterQuestion: 'Imposter cap 50?'
});
assert.ok(overCapRes.error, '51st custom question in same room must be rejected');

const capRoom2 = roomManager.createRoom('cap2_0', 'CapHost2', '👑');
for (let i = 50; i < 60; i++) {
  const res = roomManager.addCustomQuestion(capRoom2.code, 'cap2_0', {
    normalQuestion: `Normal cap ${i}?`,
    imposterQuestion: `Imposter cap ${i}?`
  });
  assert.ifError(res.error);
}
assert.strictEqual(roomManager.persistentCustomQuestions.length, 60);

const inheritCapRoom = roomManager.createRoom('icap_0', 'InheritCapHost', '👑');
assert.strictEqual(
  inheritCapRoom.customQuestions.length,
  50,
  'Newly created room inherits at most 50 persistent custom questions'
);
assert.ok(
  inheritCapRoom.customQuestions.every(q => q.inherited === true),
  'Inherited questions are marked inherited: true'
);
for (let i = 0; i < 50; i++) {
  const res = roomManager.addCustomQuestion(inheritCapRoom.code, 'icap_0', {
    normalQuestion: `Local room Q ${i}?`,
    imposterQuestion: `Local room Imp ${i}?`
  });
  assert.ifError(res.error);
  assert.strictEqual(
    inheritCapRoom.customQuestions.length,
    50,
    'Room custom questions stay capped at 50 while evicting inherited items'
  );
}
const overLocalCap = roomManager.addCustomQuestion(inheritCapRoom.code, 'icap_0', {
  normalQuestion: 'Local room Q 50?',
  imposterQuestion: 'Local room Imp 50?'
});
assert.ok(overLocalCap.error, '51st room-local custom question in inherited room must be rejected');

// Caught/active imposter who explicitly left mid-game immediately auto-resolves round to results (innocents win)
const expLeaveRoom = roomManager.createRoom('exl_0', 'ExlHost', '👑');
roomManager.joinRoom(expLeaveRoom.code, 'exl_1', 'ExlP1', '🐶');
roomManager.joinRoom(expLeaveRoom.code, 'exl_2', 'ExlP2', '🐱');
roomManager.joinRoom(expLeaveRoom.code, 'exl_3', 'ExlP3', '🐸');
roomManager.startGame(expLeaveRoom.code, 'exl_0');
expLeaveRoom.players.forEach(p => roomManager.playerReady(expLeaveRoom.code, p.id));
assert.strictEqual(expLeaveRoom.phase, 'clue_round');
const expLeaveOrigImpId = expLeaveRoom.imposterIds[0];
roomManager.leaveRoom(expLeaveOrigImpId, { explicit: true });
const expLeaveDetachedImpId = expLeaveRoom.imposterIds[0];
assert.strictEqual(
  expLeaveRoom.phase,
  'results',
  'All imposters explicitly leaving mid-game immediately auto-resolves to results'
);
assert.strictEqual(expLeaveRoom.winner, 'innocents');
assert.match(expLeaveRoom.winReason, /left the game/i);
assert.strictEqual(
  roomManager.getClientState(expLeaveRoom, expLeaveRoom.hostId).players.find(p => p.id === expLeaveDetachedImpId).hasLeft,
  true,
  'Departed player exposes hasLeft: true in client state'
);

// Departed player in voting phase cannot be targeted via old socket idAliases
const noGhostVoteRoom = roomManager.createRoom('ngv_0', 'Ngv0', '👑');
for (let i = 1; i <= 4; i++) roomManager.joinRoom(noGhostVoteRoom.code, `ngv_${i}`, `Ngv${i}`, '🐶');
roomManager.updateSettings(noGhostVoteRoom.code, 'ngv_0', { imposterCount: 2 });
roomManager.startGame(noGhostVoteRoom.code, 'ngv_0');
noGhostVoteRoom.players.forEach(p => roomManager.playerReady(noGhostVoteRoom.code, p.id));
roomManager.startVoting(noGhostVoteRoom.code, 'ngv_0');
const ngvImpOldId = noGhostVoteRoom.imposterIds[0];
roomManager.leaveRoom(ngvImpOldId, { explicit: true });
const ngvVoter = noGhostVoteRoom.players.find(p => p.isConnected && !p.hasLeft);
const ghostVoteRes = roomManager.submitVote(noGhostVoteRoom.code, ngvVoter.id, [ngvImpOldId]);
assert.ok(ghostVoteRes.error, 'Voting for explicitly-left player via old idAlias must be rejected');

// Regression: 5p 2-imposter game where 1 imposter leaves still requires 2-target ballots (no soft-lock / role leak)
const ngvRemainingActive = noGhostVoteRoom.players.filter(p => !p.hasLeft);
const ngvRemainingImp = noGhostVoteRoom.imposterIds.find(id =>
  ngvRemainingActive.some(p => p.id === id)
);
const ngvInnocents = ngvRemainingActive.filter(p => p.id !== ngvRemainingImp).map(p => p.id);
const oneTargetRes = roomManager.submitVote(noGhostVoteRoom.code, ngvInnocents[0], [ngvRemainingImp]);
assert.ok(oneTargetRes.error, 'Must still require 2 suspects in 2-imposter mode after 1 imposter leaves');
assert.match(oneTargetRes.error, /2 suspect/);
ngvInnocents.forEach((innId, idx) => {
  const secondTarget = ngvInnocents[(idx + 1) % ngvInnocents.length];
  const twoTargetRes = roomManager.submitVote(noGhostVoteRoom.code, innId, [ngvRemainingImp, secondTarget]);
  assert.ifError(twoTargetRes.error);
});
const impVoteRes = roomManager.submitVote(noGhostVoteRoom.code, ngvRemainingImp, [ngvInnocents[0], ngvInnocents[1]]);
assert.ifError(impVoteRes.error);
assert.strictEqual(
  noGhostVoteRoom.phase,
  'imposter_guess',
  'Catching the remaining active imposter in top 2 accused resolves cleanly to imposter_guess'
);
assert.strictEqual(noGhostVoteRoom.voteResults.allImpostersCaught, true);

// All innocents leaving immediately auto-resolves with winner: imposters
const allInnLeaveRoom = roomManager.createRoom('ail_0', 'Ail0', '👑');
roomManager.joinRoom(allInnLeaveRoom.code, 'ail_1', 'Ail1', '🐶');
roomManager.joinRoom(allInnLeaveRoom.code, 'ail_2', 'Ail2', '🐱');
roomManager.joinRoom(allInnLeaveRoom.code, 'ail_3', 'Ail3', '🐸');
roomManager.startGame(allInnLeaveRoom.code, 'ail_0');
const ailInnocents = allInnLeaveRoom.players.filter(p => !allInnLeaveRoom.imposterIds.includes(p.id)).map(p => p.id);
roomManager.leaveRoom(ailInnocents[0], { explicit: true });
roomManager.leaveRoom(ailInnocents[1], { explicit: true });
assert.strictEqual(allInnLeaveRoom.phase, 'results', 'Unviable remaining count (<3) auto-resolves');
assert.strictEqual(allInnLeaveRoom.winner, 'imposters');

// In results phase, explicit leave while others are transiently disconnected schedules cleanup instead of deleting room
const resKeepRoom = roomManager.createRoom('rk_0', 'Rk0', '👑');
const rk1Tok = roomManager.joinRoom(resKeepRoom.code, 'rk_1', 'Rk1', '🐶').reconnectToken;
roomManager.joinRoom(resKeepRoom.code, 'rk_2', 'Rk2', '🐱');
roomManager.startGame(resKeepRoom.code, 'rk_0');
resKeepRoom.players.forEach(p => roomManager.playerReady(resKeepRoom.code, p.id));
roomManager.startVoting(resKeepRoom.code, 'rk_0');
const rkImp = resKeepRoom.imposterIds[0];
const rkInns = resKeepRoom.players.filter(p => p.id !== rkImp).map(p => p.id);
rkInns.forEach(id => roomManager.submitVote(resKeepRoom.code, id, [rkImp]));
roomManager.submitVote(resKeepRoom.code, rkImp, [rkInns[0]]);
roomManager.submitImposterGuess(resKeepRoom.code, rkImp, 'WrongGuess');
assert.strictEqual(resKeepRoom.phase, 'results');
roomManager.leaveRoom('rk_1'); // transient disconnect
roomManager.leaveRoom('rk_2'); // transient disconnect
const rkHostLeave = roomManager.leaveRoom('rk_0', { explicit: true });
assert.strictEqual(rkHostLeave.deleted, false, 'Results room must survive while transiently disconnected players remain');
assert.strictEqual(roomManager.rooms.has(resKeepRoom.code), true);
const rk1Back = roomManager.joinRoom(resKeepRoom.code, 'rk_1_back', 'Rk1', '🐶', rk1Tok);
assert.ifError(rk1Back.error);

// Multi-hop host transfer via EXPLICIT leave (A->B->C) clears previousHostId
const mhRoom = roomManager.createRoom('mh_a', 'HostA', '👑');
roomManager.joinRoom(mhRoom.code, 'mh_b', 'HostB', '🐶');
roomManager.joinRoom(mhRoom.code, 'mh_c', 'HostC', '🐱');
roomManager.startGame(mhRoom.code, 'mh_a');
roomManager.leaveRoom('mh_a', { explicit: true }); // A->B
assert.strictEqual(mhRoom.hostId, 'mh_b');
roomManager.leaveRoom('mh_b', { explicit: true }); // B->C
assert.strictEqual(mhRoom.hostId, 'mh_c');
assert.strictEqual(mhRoom.previousHostId, null);
roomManager.leaveRoom('mh_c'); // transient disconnect preserves C as host
assert.strictEqual(mhRoom.hostId, 'mh_c');

// 0-connected lobby survival: LA stays host when LC joins while LA is lock-screened
const zRoom = roomManager.createRoom('z_a', 'LA', '👑');
const zATok = zRoom.players[0].reconnectToken;
roomManager.joinRoom(zRoom.code, 'z_b', 'LB', '🐶');
roomManager.leaveRoom('z_a'); // transient
roomManager.leaveRoom('z_b', { explicit: true }); // explicit; 0 connected
const zC = roomManager.joinRoom(zRoom.code, 'z_c', 'LC', '🐱');
assert.ifError(zC.error);
assert.strictEqual(zRoom.hostId, 'z_a', 'LA remains host while lock-screened');
roomManager.joinRoom(zRoom.code, 'z_a_back', 'LA', '👑', zATok);
assert.strictEqual(zRoom.hostId, 'z_a_back', 'LA keeps host after returning');

// Clue-round transient disconnect NEVER auto-skips or arms clueDisconnectTimers (#8)
const cgRoom = roomManager.createRoom('cg_0', 'CG0', '👑');
roomManager.joinRoom(cgRoom.code, 'cg_1', 'CG1', '🐶');
roomManager.joinRoom(cgRoom.code, 'cg_2', 'CG2', '🐱');
roomManager.startGame(cgRoom.code, 'cg_0');
cgRoom.players.forEach(p => roomManager.playerReady(cgRoom.code, p.id));
assert.strictEqual(cgRoom.phase, 'clue_round');
const cgSpeaker0 = cgRoom.clueOrder[0];
const cgSpeaker0Tok = cgRoom.players.find(p => p.id === cgSpeaker0).reconnectToken;
roomManager.leaveRoom(cgSpeaker0);
assert.strictEqual(cgRoom.currentClueIndex, 0, 'Transient disconnect never skips clue speaker');
assert.strictEqual(roomManager.clueDisconnectTimers.has(cgRoom.code), false, 'No clue disconnect timer scheduled');
await new Promise(r => setTimeout(r, 40));
assert.strictEqual(cgRoom.currentClueIndex, 0, 'Speaker still holds turn');
roomManager.joinRoom(cgRoom.code, 'cg_sp0_back', cgRoom.players.find(p => p.id === cgSpeaker0).name, '👑', cgSpeaker0Tok);
assert.strictEqual(cgRoom.currentClueIndex, 0);

roomManager.persistentCustomQuestions = [];
fs.writeFileSync(customQuestionsTestFile, '[]', 'utf-8');

// Transient mid-game Host disconnect keeps Host unchanged; explicit leave transfers Host (#8)
const hrRoom = roomManager.createRoom('hr_0', 'HostRel', '👑');
const hrHostToken = hrRoom.players[0].reconnectToken;
roomManager.joinRoom(hrRoom.code, 'hr_1', 'BobRel', '🐶');
roomManager.joinRoom(hrRoom.code, 'hr_2', 'CharlieRel', '🐱');
roomManager.startGame(hrRoom.code, 'hr_0');
roomManager.leaveRoom('hr_0');
assert.strictEqual(hrRoom.hostId, 'hr_0', 'Original host remains host during lock-screen disconnect');
assert.strictEqual(hrRoom.players.find(p => p.id === 'hr_0').isHost, true);

const hrRejoin = roomManager.joinRoom(hrRoom.code, 'hr_0_reloaded', 'HostRel', '👑', hrHostToken);
assert.ifError(hrRejoin.error);
assert.strictEqual(hrRoom.hostId, 'hr_0_reloaded', 'Original host keeps host crown upon reconnect');
assert.strictEqual(hrRoom.players.find(p => p.id === 'hr_0_reloaded').isHost, true);
assert.strictEqual(hrRoom.players.find(p => p.id === 'hr_1').isHost, false);
assert.strictEqual(hrRoom.previousHostId, null);

// Explicit mid-game leave permanently detaches slot; cannot be taken over even with stale/wrong/empty token
roomManager.leaveRoom('hr_0_reloaded', { explicit: true });
assert.strictEqual(hrRoom.hostId, 'hr_1', 'Explicit host leave permanently transfers host');
assert.strictEqual(hrRoom.players.find(p => p.id === 'hr_1').isHost, true);
assert.strictEqual(hrRoom.previousHostId, null);
assert.ok(
  roomManager.joinRoom(hrRoom.code, 'hr_steal_1', 'HostRel', '👑', null).error,
  'Explicitly left slot cannot be hijacked with null token'
);
assert.ok(
  roomManager.joinRoom(hrRoom.code, 'hr_steal_2', 'HostRel', '👑', 'wrong-stale-token').error,
  'Explicitly left slot cannot be hijacked with wrong/stale token'
);

// Multi-tab takeover rotates reconnectToken so superseded tab cannot re-takeover
const rotRoom = roomManager.createRoom('rot_0', 'RotHost', '👑');
const tok1 = rotRoom.players[0].reconnectToken;
const tab2 = roomManager.joinRoom(rotRoom.code, 'rot_tab2', 'RotHost', '👑', tok1);
assert.ifError(tab2.error);
assert.strictEqual(tab2.replacedSocketId, 'rot_0');
assert.notStrictEqual(tab2.reconnectToken, tok1, 'Multi-tab takeover must rotate reconnectToken');
const tab3OldTok = roomManager.joinRoom(rotRoom.code, 'rot_tab3', 'RotHost', '👑', tok1);
assert.ok(tab3OldTok.error, 'Superseded tab old reconnectToken cannot re-takeover');
const tab3NewTok = roomManager.joinRoom(rotRoom.code, 'rot_tab3', 'RotHost', '👑', tab2.reconnectToken);
assert.ifError(tab3NewTok.error);
assert.notStrictEqual(tab3NewTok.reconnectToken, tab2.reconnectToken, 'Chained takeover rotates token again');

// Re-adding an already-persisted custom question preserves original global ownership (BUG-01)
roomManager.persistentCustomQuestions = [];
const metaRoom = roomManager.createRoom('meta_a1', 'AuthorOne', '👑');
roomManager.joinRoom(metaRoom.code, 'meta_a2', 'AuthorTwo', '🐶');
const metaFirst = roomManager.addCustomQuestion(metaRoom.code, 'meta_a1', {
  normalQuestion: 'Consistent Meta Normal?',
  imposterQuestion: 'Consistent Meta Imposter?'
});
assert.ifError(metaFirst.error);
assert.strictEqual(metaFirst.customPair.authorTokenHash, undefined, 'Public customPair must not expose authorTokenHash');
const metaOrigEntry = roomManager.persistentCustomQuestions.find(q => q.id === metaFirst.customPair.id);
const metaOrigHash = metaOrigEntry.authorTokenHash;
roomManager.clearCustomQuestions(metaRoom.code, 'meta_a1');
const metaSecond = roomManager.addCustomQuestion(metaRoom.code, 'meta_a2', {
  normalQuestion: 'Consistent Meta Normal?',
  imposterQuestion: 'Consistent Meta Imposter?'
});
assert.ifError(metaSecond.error);
const persistentMatch = roomManager.persistentCustomQuestions.find(q => q.id === metaSecond.customPair.id);
assert.ok(persistentMatch);
assert.strictEqual(metaSecond.customPair.authorName, 'AuthorOne', 'Re-added room copy preserves original authorName');
assert.strictEqual(metaSecond.customPair.inherited, true, 'Non-owner re-add is marked inherited');
assert.strictEqual(persistentMatch.authorName, 'AuthorOne', 'persistentCustomQuestions authorName must not be hijacked on re-add');
assert.strictEqual(persistentMatch.authorTokenHash, metaOrigHash, 'persistentCustomQuestions authorTokenHash must not be overwritten');
assert.strictEqual(persistentMatch.originRoomCode, metaRoom.code, 'persistentCustomQuestions originRoomCode must not be overwritten');

// Another room host removing inherited question, re-adding, and deleting cannot wipe it from global persistence
const hijackRoomB = roomManager.createRoom('hij_cq_bob', 'BobHij', '🐱');
assert.ifError(roomManager.removeCustomQuestion(hijackRoomB.code, 'hij_cq_bob', metaFirst.customPair.id).error);
const bobReAdd = roomManager.addCustomQuestion(hijackRoomB.code, 'hij_cq_bob', {
  normalQuestion: 'Consistent Meta Normal?',
  imposterQuestion: 'Consistent Meta Imposter?'
});
assert.ifError(bobReAdd.error);
const bobRm = roomManager.removeCustomQuestion(hijackRoomB.code, 'hij_cq_bob', bobReAdd.customPair.id);
assert.ifError(bobRm.error);
assert.strictEqual(
  roomManager.persistentCustomQuestions.some(q => q.id === metaFirst.customPair.id),
  true,
  'Unrelated host re-adding and removing a persisted question must NOT delete it globally'
);

// Original owner re-adding keeps global ownership & deletion rights
roomManager.clearCustomQuestions(metaRoom.code, 'meta_a1');
const origReAddClean = roomManager.addCustomQuestion(metaRoom.code, 'meta_a1', {
  normalQuestion: 'Consistent Meta Normal?',
  imposterQuestion: 'Consistent Meta Imposter?'
});
assert.ifError(origReAddClean.error);
assert.strictEqual(origReAddClean.customPair.inherited, false, 'Original owner re-add is not marked inherited');
assert.ifError(roomManager.removeCustomQuestion(metaRoom.code, 'meta_a1', origReAddClean.customPair.id).error);
assert.strictEqual(
  roomManager.persistentCustomQuestions.some(q => q.id === metaFirst.customPair.id),
  false,
  'Original owner can still delete their persisted question globally'
);

// Multi-tab takeover token rotation updates and persists authorTokenHash in persistentCustomQuestions (BUG-05)
roomManager.persistentCustomQuestions = [];
const rotCqRoom = roomManager.createRoom('rot_cq_1', 'RotCqAuthor', '🦊');
const rotTok1 = rotCqRoom.players[0].reconnectToken;
const rotCqAdd = roomManager.addCustomQuestion(rotCqRoom.code, 'rot_cq_1', {
  normalQuestion: 'Token Rotation Normal?',
  imposterQuestion: 'Token Rotation Imposter?'
});
assert.ifError(rotCqAdd.error);
await roomManager.flushCustomQuestions();
const rotTakeover = roomManager.joinRoom(rotCqRoom.code, 'rot_cq_2', 'RotCqAuthor', '🦊', rotTok1);
assert.ifError(rotTakeover.error);
const rotTok2 = rotTakeover.reconnectToken;
assert.notStrictEqual(rotTok1, rotTok2);
await roomManager.flushCustomQuestions();
const cryptoMod = require('crypto');
const rotHash1 = cryptoMod.createHash('sha256').update(rotTok1).digest('hex');
const rotHash2 = cryptoMod.createHash('sha256').update(rotTok2).digest('hex');
const rotDisk = JSON.parse(fs.readFileSync(customQuestionsTestFile, 'utf-8'));
const rotDiskEntry = rotDisk.find(q => q.id === rotCqAdd.customPair.id);
assert.ok(rotDiskEntry, 'Persisted question must still exist on disk after token rotation');
assert.strictEqual(rotDiskEntry.authorTokenHash, rotHash2, 'Disk authorTokenHash must update to rotated token hash');
assert.notStrictEqual(rotDiskEntry.authorTokenHash, rotHash1, 'Disk authorTokenHash must not remain stale old token hash');
assert.strictEqual(
  roomManager.getClientState(rotCqRoom, 'rot_cq_2').myCustomQuestions.length,
  1,
  'Author with rotated token retains visibility of own custom question'
);

// Same-room post-leave name collision does NOT leak previous author's custom questions
const postLeaveCqRoom = roomManager.createRoom('plcq_0', 'OrigAuthor', '👑');
roomManager.joinRoom(postLeaveCqRoom.code, 'plcq_1', 'Other1', '🐶');
roomManager.joinRoom(postLeaveCqRoom.code, 'plcq_2', 'Other2', '🐱');
const plcqAdd = roomManager.addCustomQuestion(postLeaveCqRoom.code, 'plcq_0', {
  normalQuestion: 'Post-leave secret Q?',
  imposterQuestion: 'Post-leave imposter Q?'
});
assert.ifError(plcqAdd.error);
roomManager.leaveRoom('plcq_0', { explicit: true });
roomManager.joinRoom(postLeaveCqRoom.code, 'plcq_imp', 'origauthor', '🦊');
assert.strictEqual(
  roomManager.getClientState(postLeaveCqRoom, 'plcq_imp').myCustomQuestions.length,
  0,
  'New joiner reusing departed author name must not see departed author custom questions'
);

// Host AFK recovery controls: kickPlayer (lobby & mid-game) and forceAdvancePhase
const afkRoom = roomManager.createRoom('afk_h', 'AfkHost', '👑');
roomManager.joinRoom(afkRoom.code, 'afk_1', 'Afk1', '🐶');
roomManager.joinRoom(afkRoom.code, 'afk_2', 'Afk2', '🐱');
roomManager.joinRoom(afkRoom.code, 'afk_3', 'Afk3', '🐸');
roomManager.joinRoom(afkRoom.code, 'afk_4', 'Afk4', '🦊');
assert.ok(roomManager.kickPlayer(afkRoom.code, 'afk_1', 'afk_2').error, 'Non-host cannot kick');
assert.ok(roomManager.kickPlayer(afkRoom.code, 'afk_h', 'afk_h').error, 'Host cannot kick self');
const lobbyKick = roomManager.kickPlayer(afkRoom.code, 'afk_h', 'afk_4');
assert.ifError(lobbyKick.error);
assert.strictEqual(lobbyKick.kickedSocketId, 'afk_4');
assert.strictEqual(afkRoom.players.some(p => p.id === 'afk_4'), false, 'Kicked lobby player removed');

// Mid-game kick triggers auto-advance/resolve & clears token
roomManager.startGame(afkRoom.code, 'afk_h');
assert.strictEqual(afkRoom.phase, 'role_reveal');
assert.ok(roomManager.forceAdvancePhase(afkRoom.code, 'afk_1').error, 'Non-host cannot forceAdvance');
const faClue = roomManager.forceAdvancePhase(afkRoom.code, 'afk_h');
assert.ifError(faClue.error);
assert.strictEqual(afkRoom.phase, 'clue_round', 'forceAdvance moves role_reveal -> clue_round');
roomManager.startVoting(afkRoom.code, 'afk_h');
const afkImp = afkRoom.imposterIds[0];
const afkInns = afkRoom.players.filter(p => p.id !== afkImp).map(p => p.id);
// Only one innocent votes -> host force-advances voting
roomManager.submitVote(afkRoom.code, afkInns[0], [afkImp]);
const faVote = roomManager.forceAdvancePhase(afkRoom.code, 'afk_h');
assert.ifError(faVote.error);
assert.strictEqual(afkRoom.phase, 'imposter_guess', 'forceAdvance tallies cast votes');
// Kick a non-host connected player mid-game -> clears token and marks hasLeft (and auto-resolves if imposter)
const afkKickTarget = afkImp !== 'afk_h' ? afkImp : afkInns.find(id => id !== 'afk_h');
const kickImpRes = roomManager.kickPlayer(afkRoom.code, 'afk_h', afkKickTarget);
assert.ifError(kickImpRes.error);
assert.strictEqual(kickImpRes.kickedSocketId, afkKickTarget);
assert.strictEqual(afkRoom.players.some(p => p.id === afkKickTarget), false, 'Kicked player detached');
assert.strictEqual(afkRoom.players.some(p => p.hasLeft), true, 'Kicked mid-game player marked hasLeft');
if (afkKickTarget === afkImp) {
  assert.strictEqual(afkRoom.phase, 'results');
  assert.strictEqual(afkRoom.winner, 'innocents');
} else {
  const skipAfRes = roomManager.skipImposterGuess(afkRoom.code, 'afk_h');
  assert.ifError(skipAfRes.error);
  assert.strictEqual(afkRoom.phase, 'results');
  assert.strictEqual(afkRoom.winner, 'innocents');
}

// Question mode forceAdvance question_answering -> question_reveal
roomManager.playAgain(afkRoom.code, 'afk_h');
roomManager.joinRoom(afkRoom.code, 'afk_5', 'Afk5', '🐼');
roomManager.updateSettings(afkRoom.code, 'afk_h', { gameMode: 'questions' });
roomManager.startGame(afkRoom.code, 'afk_h');
roomManager.submitAnswer(afkRoom.code, 'afk_h', 'Partial answer');
const faQ = roomManager.forceAdvancePhase(afkRoom.code, 'afk_h');
assert.ifError(faQ.error);
assert.strictEqual(afkRoom.phase, 'question_reveal', 'forceAdvance moves question_answering -> question_reveal');

// Unicode sanitization, emoji truncation, settings validation, guess normalization, clue guard, vote length pre-check
const uniRoom = roomManager.createRoom('uni_0', 'Alice\u200B', '🦊'.repeat(20));
assert.strictEqual(uniRoom.players[0].name, 'Alice', 'Zero-width char stripped from nickname');
assert.strictEqual(Array.from(uniRoom.players[0].avatar).length, 10, 'Emoji truncated by code points');
assert.ok(
  !/[\uD800-\uDBFF]$/.test(uniRoom.players[0].avatar),
  'Emoji truncation must not leave a trailing lone high surrogate'
);
assert.ok(
  roomManager.joinRoom(uniRoom.code, 'uni_1', 'Alice\u200C', '🐶').error,
  'Zero-width duplicate nickname must be rejected'
);
const longEmojiJoin = roomManager.joinRoom(uniRoom.code, 'uni_1', 'a' + '🦊'.repeat(40), '🐶');
assert.ifError(longEmojiJoin.error);
const longEmojiName = uniRoom.players.find(p => p.id === 'uni_1').name;
assert.ok(
  !/[\uD800-\uDBFF]$/.test(longEmojiName),
  'Long emoji nickname truncation must not split surrogate pairs'
);
assert.ok(
  roomManager.addCustomQuestion(uniRoom.code, 'uni_0', {
    normalQuestion: '\u200B',
    imposterQuestion: '\u2800'
  }).error,
  'Invisible-only custom questions must be rejected'
);
assert.ifError(
  roomManager.addCustomQuestion(uniRoom.code, 'uni_0', {
    normalQuestion: 'Real Q1?',
    imposterQuestion: 'Real Q2?'
  }).error
);
assert.ok(
  roomManager.addCustomQuestion(uniRoom.code, 'uni_0', {
    normalQuestion: 'Real Q1?\u200B',
    imposterQuestion: 'Real Q2?\u200D'
  }).error,
  'Zero-width duplicate custom question must be rejected'
);

// Strict update_settings validation returns errors instead of silently clamping
assert.ok(roomManager.updateSettings(uniRoom.code, 'uni_0', { imposterCount: 5 }).error);
assert.ok(roomManager.updateSettings(uniRoom.code, 'uni_0', { gameMode: 'battle_royale' }).error);
assert.ok(roomManager.updateSettings(uniRoom.code, 'uni_0', { categoryId: 'nonexistent_cat' }).error);
assert.ok(roomManager.updateSettings(uniRoom.code, 'uni_0', { discussionTime: 99999 }).error);
assert.ok(roomManager.updateSettings(uniRoom.code, 'uni_0', { allowImposterTeammateReveal: 'yes' }).error);
assert.strictEqual(uniRoom.settings.imposterCount, 1, 'Rejected update_settings does not mutate room');

// Invisible-only answer rejected in question mode
roomManager.joinRoom(uniRoom.code, 'uni_2', 'Charlie', '🐱');
roomManager.updateSettings(uniRoom.code, 'uni_0', { gameMode: 'questions' });
roomManager.startGame(uniRoom.code, 'uni_0');
assert.ok(roomManager.submitAnswer(uniRoom.code, 'uni_0', '\u200B\u2800').error, 'Invisible answer rejected');

// Imposter guess normalization (punctuation, hyphens, articles, spaces) & submitVote Proxy length pre-check
const guessRoom = roomManager.createRoom('gr_0', 'G0', '👑');
roomManager.joinRoom(guessRoom.code, 'gr_1', 'G1', '🐶');
roomManager.joinRoom(guessRoom.code, 'gr_2', 'G2', '🐱');
roomManager.startGame(guessRoom.code, 'gr_0');
guessRoom.currentWord = 'Spider-Man';
guessRoom.players.forEach(p => roomManager.playerReady(guessRoom.code, p.id));
roomManager.startVoting(guessRoom.code, 'gr_0');
let proxyReads = 0;
const bigProxy = new Proxy(new Array(50).fill('gr_1'), {
  get(target, prop, receiver) {
    if (typeof prop === 'string' && /^\d+$/.test(prop)) proxyReads += 1;
    return Reflect.get(target, prop, receiver);
  }
});
const proxyVoteRes = roomManager.submitVote(guessRoom.code, 'gr_0', bigProxy);
assert.ok(proxyVoteRes.error);
assert.strictEqual(proxyReads, 0, 'submitVote must check length before reading/mapping array elements');
const gImp = guessRoom.imposterIds[0];
const gInns = guessRoom.players.filter(p => p.id !== gImp).map(p => p.id);
gInns.forEach(id => roomManager.submitVote(guessRoom.code, id, [gImp]));
roomManager.submitVote(guessRoom.code, gImp, [gInns[0]]);
const normGuessRes = roomManager.submitImposterGuess(guessRoom.code, gImp, '  Spiderman!  ');
assert.ifError(normGuessRes.error);
assert.strictEqual(normGuessRes.isCorrect, true, 'Normalized guess matches Spider-Man');
assert.strictEqual(guessRoom.winner, 'imposters');

// Simultaneous next_clue without expectedIndex does not double-advance (speaker 0 + host race)
const ncRoom = roomManager.createRoom('nc_0', 'NC0', '👑');
roomManager.joinRoom(ncRoom.code, 'nc_1', 'NC1', '🐶');
roomManager.joinRoom(ncRoom.code, 'nc_2', 'NC2', '🐱');
roomManager.startGame(ncRoom.code, 'nc_0');
ncRoom.players.forEach(p => roomManager.playerReady(ncRoom.code, p.id));
ncRoom.clueOrder = ['nc_1', 'nc_2', 'nc_0'];
const ncFirst = roomManager.nextClue(ncRoom.code, 'nc_1');
const ncRace = roomManager.nextClue(ncRoom.code, 'nc_0');
assert.ok(ncFirst, 'First next_clue advances 0 -> 1');
assert.strictEqual(ncRace, null, 'Simultaneous next_clue without expectedIndex rejected');
assert.strictEqual(ncRoom.currentClueIndex, 1, 'Did not skip speaker #1');

// Prompt anti-repeat history & expanded question bank invariants (36 categories, 400 pairs)
const loadedWordsJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'words.json'), 'utf-8')
);
const loadedQuestionsJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf-8')
);
const catCounts = new Map();
const seenQIds = new Set();
const seenPromptsLower = new Set();
for (const q of loadedQuestionsJson) {
  assert.ok(!seenQIds.has(q.id), `Duplicate question id: ${q.id}`);
  seenQIds.add(q.id);
  catCounts.set(q.category, (catCounts.get(q.category) || 0) + 1);
  assert.ok(typeof q.normalQuestion === 'string' && q.normalQuestion.trim().length > 0 && q.normalQuestion.length <= 150, `Invalid normalQuestion: ${q.id}`);
  assert.ok(typeof q.imposterQuestion === 'string' && q.imposterQuestion.trim().length > 0 && q.imposterQuestion.length <= 150, `Invalid imposterQuestion: ${q.id}`);
  assert.notStrictEqual(q.normalQuestion.trim().toLowerCase(), q.imposterQuestion.trim().toLowerCase(), `Identical prompts: ${q.id}`);
  const nLow = q.normalQuestion.trim().toLowerCase();
  const iLow = q.imposterQuestion.trim().toLowerCase();
  assert.ok(!seenPromptsLower.has(nLow), `Duplicate normalQuestion prompt: ${q.id}`);
  seenPromptsLower.add(nLow);
  assert.ok(!seenPromptsLower.has(iLow), `Duplicate imposterQuestion prompt: ${q.id}`);
  seenPromptsLower.add(iLow);
}
assert.strictEqual(loadedQuestionsJson.length, 400, 'Expected 400 curated question pairs');
assert.strictEqual(catCounts.size, 36, 'Expected 36 question categories');
assert.strictEqual(catCounts.get('After Dark (18+)'), 50, 'Expected 50 After Dark (18+) question pairs');
for (const [cat, count] of catCounts.entries()) {
  assert.ok(count >= 10, `Category "${cat}" has only ${count} question pair(s), expected >= 10`);
}

// Verify per-room anti-repeat exhausts pool before repeating (Classic mode 'jobs' = 40 words)
const jobsWordCount = loadedWordsJson.find(c => c.id === 'jobs').words.length;
const arRoom = roomManager.createRoom('ar_0', 'AR0', '👑');
roomManager.joinRoom(arRoom.code, 'ar_1', 'AR1', '🐶');
roomManager.joinRoom(arRoom.code, 'ar_2', 'AR2', '🐱');
roomManager.updateSettings(arRoom.code, 'ar_0', { gameMode: 'classic', categoryId: 'jobs' });
const seenWords = new Set();
for (let i = 0; i < jobsWordCount; i++) {
  const s = roomManager.startGame(arRoom.code, 'ar_0');
  assert.ifError(s.error);
  assert.strictEqual(seenWords.has(s.room.currentWord), false, `Repeated word before pool exhausted: ${s.room.currentWord}`);
  seenWords.add(s.room.currentWord);
  roomManager.playAgain(arRoom.code, 'ar_0');
}
// Wraparound round resets cleanly without error
const wrapClassic = roomManager.startGame(arRoom.code, 'ar_0');
assert.ifError(wrapClassic.error);
assert.ok(wrapClassic.room.currentWord);
roomManager.playAgain(arRoom.code, 'ar_0');

// Verify per-room anti-repeat in Question mode ('Daily Habits' = 10 pairs)
const dailyHabitsCount = catCounts.get('Daily Habits');
roomManager.updateSettings(arRoom.code, 'ar_0', { gameMode: 'questions', questionCategoryId: 'Daily Habits' });
const seenQ = new Set();
for (let i = 0; i < dailyHabitsCount; i++) {
  const s = roomManager.startGame(arRoom.code, 'ar_0');
  assert.ifError(s.error);
  assert.strictEqual(seenQ.has(s.room.currentQuestionPair.id), false, 'Repeated question before pool exhausted');
  seenQ.add(s.room.currentQuestionPair.id);
  roomManager.playAgain(arRoom.code, 'ar_0');
}
const wrapQ = roomManager.startGame(arRoom.code, 'ar_0');
assert.ifError(wrapQ.error);
assert.ok(wrapQ.room.currentQuestionPair);

// MAX_ROOMS cap & bounded generateRoomCode retries (when all rooms have connected players)
{
  const savedRoomsCap = new Map(roomManager.rooms);
  const origMaxRooms = roomManager.maxRooms;
  try {
    roomManager.rooms.clear();
    roomManager.maxRooms = 1;
    const capOk = roomManager.createRoom('cap_limit_ok', 'CapOk', '👑');
    assert.ok(capOk.code);
    assert.throws(
      () => roomManager.createRoom('cap_limit_over', 'CapOver', '🐶'),
      /room limit/i,
      'createRoom must reject when MAX_ROOMS is reached and no 0-connected room exists'
    );
    roomManager.evictRoom(capOk.code);
  } finally {
    roomManager.maxRooms = origMaxRooms;
    roomManager.rooms.clear();
    for (const [k, v] of savedRoomsCap.entries()) roomManager.rooms.set(k, v);
  }
}

// Departed voters' ballots are excluded from tallyVotes while transiently disconnected voters' ballots are preserved (BUG-03)
for (const departMode of ['kick', 'leave', 'transient']) {
  const bvRoom = roomManager.createRoom(`bv_${departMode}_0`, 'BV0', '👑');
  for (let i = 1; i <= 3; i++) roomManager.joinRoom(bvRoom.code, `bv_${departMode}_${i}`, `BV${i}`, '🐶');
  roomManager.startGame(bvRoom.code, `bv_${departMode}_0`);
  bvRoom.players.forEach(p => roomManager.playerReady(bvRoom.code, p.id));
  roomManager.startVoting(bvRoom.code, `bv_${departMode}_0`);
  const imp = bvRoom.imposterIds[0];
  const nonHostInnos = bvRoom.players.map(p => p.id).filter(id => id !== imp && id !== `bv_${departMode}_0`);
  const departer = nonHostInnos[0];
  const targetInno = nonHostInnos[1] || `bv_${departMode}_0`;
  const lastVoter = bvRoom.players.map(p => p.id).find(id => id !== imp && id !== departer && id !== targetInno);
  roomManager.submitVote(bvRoom.code, departer, [targetInno]);
  roomManager.submitVote(bvRoom.code, imp, [targetInno]);
  roomManager.submitVote(bvRoom.code, targetInno, [imp]);
  if (departMode === 'kick') {
    assert.ifError(roomManager.kickPlayer(bvRoom.code, `bv_${departMode}_0`, departer).error);
  } else if (departMode === 'leave') {
    roomManager.leaveRoom(departer, { explicit: true });
  } else {
    roomManager.leaveRoom(departer);
  }
  roomManager.submitVote(bvRoom.code, lastVoter, [imp]);
  if (departMode === 'transient') {
    assert.strictEqual(bvRoom.phase, 'results', 'Transient disconnect ballot preserved -> 2-2 tie');
    assert.strictEqual(bvRoom.voteResults.tied, true);
    assert.strictEqual(bvRoom.voteResults.voteCounts[targetInno], 2);
  } else {
    assert.strictEqual(bvRoom.phase, 'imposter_guess', `${departMode}: departed ballot dropped -> imposter caught`);
    assert.strictEqual(bvRoom.voteResults.tied, false);
    assert.strictEqual(bvRoom.voteResults.voteCounts[targetInno], 1);
    assert.strictEqual(bvRoom.voteResults.voteCounts[imp], 2);
  }
}

// forceAdvancePhase with 0 votes cast produces accurate zero-vote winReason (BUG-11)
for (const gm of ['classic', 'questions']) {
  const zvRoom = roomManager.createRoom(`zv_${gm}_0`, 'ZV0', '👑');
  roomManager.joinRoom(zvRoom.code, `zv_${gm}_1`, 'ZV1', '🐶');
  roomManager.joinRoom(zvRoom.code, `zv_${gm}_2`, 'ZV2', '🐱');
  roomManager.updateSettings(zvRoom.code, `zv_${gm}_0`, { gameMode: gm });
  roomManager.startGame(zvRoom.code, `zv_${gm}_0`);
  if (gm === 'classic') {
    zvRoom.players.forEach(p => roomManager.playerReady(zvRoom.code, p.id));
  } else {
    roomManager.forceAdvancePhase(zvRoom.code, `zv_${gm}_0`);
  }
  roomManager.startVoting(zvRoom.code, `zv_${gm}_0`);
  assert.ifError(roomManager.forceAdvancePhase(zvRoom.code, `zv_${gm}_0`).error);
  assert.strictEqual(zvRoom.phase, 'results');
  assert.strictEqual(zvRoom.winner, 'imposters');
  assert.deepStrictEqual(zvRoom.voteResults.accusedIds, []);
  assert.match(zvRoom.winReason, /no votes cast/i, `${gm} zero-vote winReason must mention no votes cast`);
  assert.ok(!/voted out an innocent/i.test(zvRoom.winReason), 'Must not claim innocents voted out an innocent when 0 votes cast');
}

// createRoom rejects MAX_ROOMS overflow WITHOUT evicting caller from previous room (BUG-04)
{
  const savedRoomsKeep = new Map(roomManager.rooms);
  const prevMaxRooms = roomManager.maxRooms;
  try {
    roomManager.rooms.clear();
    roomManager.maxRooms = 1;
    const rKeep = roomManager.createRoom('keep_h', 'KeepH', '👑');
    roomManager.joinRoom(rKeep.code, 'keep_p1', 'KeepP1', '🐶');
    assert.throws(
      () => roomManager.createRoom('keep_p1', 'KeepP1New', '🐱'),
      /room limit/i,
      'createRoom throws when MAX_ROOMS reached and no 0-connected room exists'
    );
    assert.strictEqual(roomManager.socketToRoom.get('keep_p1'), rKeep.code, 'Caller stays mapped to previous room');
    assert.strictEqual(rKeep.players.some(p => p.id === 'keep_p1'), true, 'Caller stays in previous lobby');
    roomManager.evictRoom(rKeep.code);
  } finally {
    roomManager.maxRooms = prevMaxRooms;
    roomManager.rooms.clear();
    for (const [k, v] of savedRoomsKeep.entries()) roomManager.rooms.set(k, v);
  }
}

// Transient disconnects never schedule clueDisconnectTimers or transfer lobby host (#8)
{
  const churnRoom = roomManager.createRoom('ch_0', 'CH0', '👑');
  for (let i = 1; i <= 3; i++) roomManager.joinRoom(churnRoom.code, `ch_${i}`, `CH${i}`, '🐱');
  roomManager.startGame(churnRoom.code, 'ch_0');
  churnRoom.players.forEach(p => roomManager.playerReady(churnRoom.code, p.id));
  const sp0 = churnRoom.clueOrder[0];
  roomManager.leaveRoom(sp0);
  assert.strictEqual(roomManager.clueDisconnectTimers.has(churnRoom.code), false);
  assert.strictEqual(churnRoom.currentClueIndex, 0, 'Disconnected speaker retains turn');
}

// 0-connected clue_round does not auto-advance to voting
{
  const zeroRoom = roomManager.createRoom('zr_0', 'ZR0', '👑');
  roomManager.joinRoom(zeroRoom.code, 'zr_1', 'ZR1', '🐶');
  roomManager.joinRoom(zeroRoom.code, 'zr_2', 'ZR2', '🐱');
  roomManager.startGame(zeroRoom.code, 'zr_0');
  zeroRoom.players.forEach(p => roomManager.playerReady(zeroRoom.code, p.id));
  const zSp0 = zeroRoom.clueOrder[0];
  roomManager.leaveRoom(zSp0);
  for (const p of zeroRoom.players) {
    if (p.id !== zSp0) roomManager.leaveRoom(p.id);
  }
  assert.strictEqual(roomManager.clueDisconnectTimers.has(zeroRoom.code), false);
  assert.strictEqual(zeroRoom.phase, 'clue_round', '0-connected room must not auto-advance to voting');
  assert.strictEqual(zeroRoom.currentClueIndex, 0);
}

// Lobby explicit host handoff transfers host cleanly; transient disconnect keeps host
{
  const lhRoom = roomManager.createRoom('lh_exp_a', 'HostA', '👑');
  const lhATok = lhRoom.players[0].reconnectToken;
  roomManager.joinRoom(lhRoom.code, 'lh_exp_b', 'PlayerB', '🐱');
  roomManager.joinRoom(lhRoom.code, 'lh_exp_c', 'PlayerC', '🐶');
  roomManager.leaveRoom('lh_exp_a');
  assert.strictEqual(lhRoom.hostId, 'lh_exp_a', 'Transient disconnect keeps HostA in lobby');
  roomManager.joinRoom(lhRoom.code, 'lh_exp_a2', 'HostA', '👑', lhATok);
  roomManager.leaveRoom('lh_exp_a2', { explicit: true });
  assert.strictEqual(lhRoom.hostId, 'lh_exp_b', 'Explicit leave transfers host to PlayerB');
  roomManager.leaveRoom('lh_exp_b', { explicit: true });
  assert.strictEqual(lhRoom.hostId, 'lh_exp_c', 'Next explicit leave transfers host to PlayerC');
  assert.strictEqual(lhRoom.previousHostId, null);
}

// startGame/playAgain reset lastClueAdvanceAt and lastClueAdvanceBy (BUG-12)
{
  const rstRoom = roomManager.createRoom('rst_0', 'RST0', '👑');
  roomManager.joinRoom(rstRoom.code, 'rst_1', 'RST1', '🐶');
  roomManager.joinRoom(rstRoom.code, 'rst_2', 'RST2', '🐱');
  roomManager.startGame(rstRoom.code, 'rst_0');
  rstRoom.players.forEach(p => roomManager.playerReady(rstRoom.code, p.id));
  rstRoom.clueOrder = ['rst_1', 'rst_2', 'rst_0'];
  assert.ok(roomManager.nextClue(rstRoom.code, 'rst_1'), 'Round 1 next_clue advances');
  roomManager.playAgain(rstRoom.code, 'rst_0');
  assert.strictEqual(rstRoom.lastClueAdvanceAt, 0);
  assert.strictEqual(rstRoom.lastClueAdvanceBy, null);
  roomManager.startGame(rstRoom.code, 'rst_0');
  rstRoom.players.forEach(p => roomManager.playerReady(rstRoom.code, p.id));
  rstRoom.clueOrder = ['rst_2', 'rst_1', 'rst_0'];
  assert.ok(roomManager.nextClue(rstRoom.code, 'rst_2'), 'Immediate Round 2 next_clue by different speaker must succeed');
  assert.strictEqual(rstRoom.currentClueIndex, 1);
}

// Grapheme-aware cleanString preserves ZWJ emojis, rejects invisible \u034F/\u17B4 names, never splits flags/skin-tones/VS16 (BUG-09)
{
  const gRoom = roomManager.createRoom('grph_0', '\u034F\u034F\u034F', '👨‍👩‍👧‍👦');
  assert.strictEqual(gRoom.players[0].name, 'Host', 'Invisible \\u034F name falls back to Host');
  assert.strictEqual(gRoom.players[0].avatar, '👨‍👩‍👧‍👦', 'ZWJ family emoji must be preserved');

  roomManager.joinRoom(gRoom.code, 'grph_zwj', 'ZWJMore', '👩🏽‍💻❤️‍🔥🏳️‍🌈');
  assert.strictEqual(
    gRoom.players.find(p => p.id === 'grph_zwj').avatar,
    '👩🏽‍💻❤️‍🔥🏳️‍🌈',
    'Skin-tone, VS16, and rainbow flag ZWJ emojis must be preserved'
  );

  roomManager.joinRoom(gRoom.code, 'grph_1', '\u17B4\u17B4', 'a🇺🇸🇺🇸🇺🇸🇺🇸🇺🇸');
  const gp1 = gRoom.players.find(p => p.id === 'grph_1');
  assert.strictEqual(gp1.name, 'Player 3', 'Invisible \\u17B4 name falls back to default');
  assert.strictEqual(gp1.avatar, 'a🇺🇸🇺🇸🇺🇸🇺🇸🇺🇸', 'Flag emojis must not be split');

  roomManager.joinRoom(gRoom.code, 'grph_2', 'SkinTone', 'a👍🏽👍🏽👍🏽👍🏽👍🏽');
  assert.strictEqual(
    gRoom.players.find(p => p.id === 'grph_2').avatar,
    'a👍🏽👍🏽👍🏽👍🏽👍🏽',
    'Skin-tone emojis must not be split'
  );

  roomManager.joinRoom(gRoom.code, 'grph_3', 'HeartVS16', 'a❤️❤️❤️❤️❤️');
  assert.strictEqual(
    gRoom.players.find(p => p.id === 'grph_3').avatar,
    'a❤️❤️❤️❤️❤️',
    'VS16 heart emojis must not be split'
  );

  // Truncation past maxLen=10 still keeps complete grapheme clusters
  roomManager.joinRoom(gRoom.code, 'grph_4', 'FlagTrunc', 'a' + '🇺🇸'.repeat(12));
  assert.strictEqual(
    gRoom.players.find(p => p.id === 'grph_4').avatar,
    'a' + '🇺🇸'.repeat(9),
    'Flag truncation keeps 10 complete graphemes'
  );

  // Standalone / trailing / ASCII-embedded ZWJ stripped so names cannot spoof duplicates
  roomManager.joinRoom(gRoom.code, 'grph_5', 'ZName', '🐱');
  assert.ok(
    roomManager.joinRoom(gRoom.code, 'grph_6', 'Z\u200DName', '🐶').error,
    'Non-emoji embedded ZWJ must be stripped to prevent duplicate spoofing'
  );
  assert.ok(
    roomManager.addCustomQuestion(gRoom.code, 'grph_0', {
      normalQuestion: '\u200D',
      imposterQuestion: '\u17B5'
    }).error,
    'Standalone ZWJ and Khmer blank must be rejected'
  );

  // Legitimate complex emojis remain intact while Mongolian FVS / orphan VS / leading combining marks are rejected (R3 BUG-2, BUG-6)
  roomManager.joinRoom(gRoom.code, 'grph_complex', 'ComplexEmoji', '👨‍👩‍👧‍👦👩🏽‍🔬🏳️‍🌈1️⃣');
  assert.strictEqual(
    gRoom.players.find(p => p.id === 'grph_complex').avatar,
    '👨‍👩‍👧‍👦👩🏽‍🔬🏳️‍🌈1️⃣',
    'Family, skin-tone scientist, rainbow flag, and keycap emojis must remain intact'
  );

  const invRoom = roomManager.createRoom('inv_0', '\u180F', '🦊');
  assert.strictEqual(invRoom.players[0].name, 'Host', 'Mongolian FVS4 \\u180F name falls back to Host');
  const invRoom2 = roomManager.createRoom('inv_1', '\u180B', '🦊');
  assert.strictEqual(invRoom2.players[0].name, 'Host', 'Mongolian FVS1 \\u180B name falls back to Host');
  const invRoom3 = roomManager.createRoom('inv_2', '\uFE0F\uFE0F', '🦊');
  assert.strictEqual(invRoom3.players[0].name, 'Host', 'Orphan variation selector \\uFE0F\\uFE0F name falls back to Host');
  const invRoom4 = roomManager.createRoom('inv_3', ' \u0301\u0302', '🦊');
  assert.strictEqual(invRoom4.players[0].name, 'Host', 'Leading combining marks on space fall back to Host');
  assert.ok(
    roomManager.joinRoom(invRoom.code, 'inv_dup', 'Host\uFE0F', '🐱').error,
    'ASCII name with smuggled VS16 must be stripped and rejected as duplicate'
  );

  // Zalgo & huge ZWJ chains are tightly bounded in UTF-8 bytes
  const zalgoName = ('A' + '\u0301'.repeat(500)).repeat(30);
  const zRoom = roomManager.createRoom('zal_0', zalgoName, '🦊');
  const storedZalgoBytes = Buffer.byteLength(zRoom.players[0].name, 'utf-8');
  assert.ok(storedZalgoBytes > 0 && storedZalgoBytes <= 180, `Zalgo name must be tightly bounded (got ${storedZalgoBytes}B)`);

  const zwjChain = '\u{1F468}\u200D'.repeat(40000) + '\u{1F468}';
  roomManager.joinRoom(zRoom.code, 'zal_1', zwjChain, '🐱');
  const storedZwjName = zRoom.players.find(p => p.id === 'zal_1').name;
  assert.ok(
    Buffer.byteLength(storedZwjName, 'utf-8') <= 64,
    `ZWJ chain name must be tightly bounded (got ${Buffer.byteLength(storedZwjName, 'utf-8')}B)`
  );
  assert.ok(!storedZwjName.endsWith('\u200D'), 'Truncated ZWJ chain must not end with dangling ZWJ');

  const zalgoQNormal = ('Q' + '\u0301'.repeat(200)).repeat(150);
  const zalgoQImp = ('I' + '\u0301'.repeat(200)).repeat(150);
  const zqRes = roomManager.addCustomQuestion(zRoom.code, 'zal_0', {
    normalQuestion: zalgoQNormal,
    imposterQuestion: zalgoQImp
  });
  assert.ifError(zqRes.error);
  assert.ok(
    Buffer.byteLength(zqRes.customPair.normalQuestion, 'utf-8') <= 1050,
    `Zalgo custom question must be bounded (got ${Buffer.byteLength(zqRes.customPair.normalQuestion, 'utf-8')}B)`
  );

  roomManager.joinRoom(zRoom.code, 'zal_2', 'ZPlayer2', '🐶');
  roomManager.updateSettings(zRoom.code, 'zal_0', { gameMode: 'questions' });
  roomManager.startGame(zRoom.code, 'zal_0');
  assert.ok(
    roomManager.submitAnswer(zRoom.code, 'zal_0', '\uFE0F\uFE0F').error,
    'Orphan VS16-only answer must be rejected'
  );
  assert.ok(
    roomManager.submitAnswer(zRoom.code, 'zal_0', ' \u0301\u0302').error,
    'Combining-marks-on-space answer must be rejected'
  );
  assert.ok(
    roomManager.submitAnswer(zRoom.code, 'zal_0', '\u180F').error,
    'Mongolian FVS4-only answer must be rejected'
  );
  const zalgoAns = ('x' + '\u0301'.repeat(500)).repeat(100);
  assert.ifError(roomManager.submitAnswer(zRoom.code, 'zal_0', zalgoAns).error);
  assert.ok(
    Buffer.byteLength(zRoom.answers.zal_0, 'utf-8') <= 700,
    `Zalgo answer must be bounded (got ${Buffer.byteLength(zRoom.answers.zal_0, 'utf-8')}B)`
  );
}

// Grapheme-based length validation for custom questions (150), answers (100), and guesses (100) (BUG-10)
{
  const uLimRoom = roomManager.createRoom('ulim_0', 'ULim0', '👑');
  roomManager.joinRoom(uLimRoom.code, 'ulim_1', 'ULim1', '🐶');
  roomManager.joinRoom(uLimRoom.code, 'ulim_2', 'ULim2', '🐱');
  const emoji80 = '😀'.repeat(80);
  const emoji151 = '😀'.repeat(151);
  assert.ifError(
    roomManager.addCustomQuestion(uLimRoom.code, 'ulim_0', {
      normalQuestion: emoji80,
      imposterQuestion: 'Short Q?'
    }).error,
    '80-emoji custom question (80 graphemes <= 150) must be accepted'
  );
  assert.ok(
    roomManager.addCustomQuestion(uLimRoom.code, 'ulim_0', {
      normalQuestion: emoji151,
      imposterQuestion: 'Short Q2?'
    }).error,
    '151-emoji custom question must be rejected'
  );

  const emoji60 = '😀'.repeat(60);
  const emoji101 = '😀'.repeat(101);
  roomManager.updateSettings(uLimRoom.code, 'ulim_0', { gameMode: 'questions' });
  roomManager.startGame(uLimRoom.code, 'ulim_0');
  assert.ifError(
    roomManager.submitAnswer(uLimRoom.code, 'ulim_0', emoji60).error,
    '60-emoji answer (60 graphemes <= 100) must be accepted'
  );
  assert.ok(
    roomManager.submitAnswer(uLimRoom.code, 'ulim_1', emoji101).error,
    '101-emoji answer must be rejected'
  );

  roomManager.playAgain(uLimRoom.code, 'ulim_0');
  roomManager.updateSettings(uLimRoom.code, 'ulim_0', { gameMode: 'classic' });
  roomManager.startGame(uLimRoom.code, 'ulim_0');
  uLimRoom.players.forEach(p => roomManager.playerReady(uLimRoom.code, p.id));
  roomManager.startVoting(uLimRoom.code, 'ulim_0');
  const uImp = uLimRoom.imposterIds[0];
  const uInns = uLimRoom.players.filter(p => p.id !== uImp).map(p => p.id);
  uInns.forEach(id => roomManager.submitVote(uLimRoom.code, id, [uImp]));
  roomManager.submitVote(uLimRoom.code, uImp, [uInns[0]]);
  assert.ok(
    roomManager.submitImposterGuess(uLimRoom.code, uImp, emoji101).error,
    '101-emoji guess must be rejected'
  );
  assert.ifError(
    roomManager.submitImposterGuess(uLimRoom.code, uImp, emoji60).error,
    '60-emoji guess (60 graphemes <= 100) must be accepted'
  );
}

// IPv6 ULA/link-local CORS, GET /api JSON 404, and >100KB JSON 413 message (BUG-13, BUG-14)
{
  const http = require('http');
  const { spawn } = require('child_process');
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: __dirname,
    env: { ...process.env, PORT: '0', CUSTOM_QUESTIONS_PATH: customQuestionsTestFile },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const reqHttp = (port, { method = 'GET', reqPath = '/', headers = {}, body = null }) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf-8') })
        );
      });
      req.on('error', reject);
      if (body !== null) req.write(body);
      req.end();
    });
  try {
    const port = await new Promise((resolve, reject) => {
      let out = '';
      const t = setTimeout(() => reject(new Error('index.js start timeout')), 5000);
      child.stdout.on('data', chunk => {
        out += chunk.toString();
        const m = out.match(/http:\/\/localhost:(\d+)/);
        if (m) {
          clearTimeout(t);
          resolve(Number(m[1]));
        }
      });
      child.once('exit', code => {
        clearTimeout(t);
        reject(new Error(`index.js exited early with ${code}`));
      });
    });

    const ulaRes = await reqHttp(port, { reqPath: '/api/network-info', headers: { Origin: 'http://[fd00::1]:5173' } });
    const fcRes = await reqHttp(port, { reqPath: '/api/network-info', headers: { Origin: 'http://[fc00::1]:5173' } });
    const llRes = await reqHttp(port, { reqPath: '/api/network-info', headers: { Origin: 'http://[fe80::1]:5173' } });
    const pubV6Res = await reqHttp(port, { reqPath: '/api/network-info', headers: { Origin: 'http://[2001:db8::1]:5173' } });
    assert.strictEqual(ulaRes.status, 200, 'IPv6 ULA fd00::/8 allowed');
    assert.strictEqual(fcRes.status, 200, 'IPv6 ULA fc00::/8 allowed');
    assert.strictEqual(llRes.status, 200, 'IPv6 link-local fe80::/10 allowed');
    assert.strictEqual(pubV6Res.status, 403, 'Public IPv6 origin rejected');

    const apiRoot = await reqHttp(port, { reqPath: '/api' });
    assert.strictEqual(apiRoot.status, 404, 'GET /api returns 404 JSON instead of SPA HTML');
    assert.ok((apiRoot.headers['content-type'] || '').includes('application/json'));
    assert.strictEqual(JSON.parse(apiRoot.body).error, 'API endpoint not found');

    const bigBody = JSON.stringify({ data: 'x'.repeat(150 * 1024) });
    const bigRes = await reqHttp(port, {
      method: 'POST',
      reqPath: '/api/health',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bigBody) },
      body: bigBody
    });
    assert.strictEqual(bigRes.status, 413, 'Oversized JSON returns 413');
    assert.strictEqual(JSON.parse(bigRes.body).error, 'Payload too large');
  } finally {
    await new Promise(resolve => {
      child.once('exit', resolve);
      child.kill();
      setTimeout(resolve, 1000);
    });
  }
}

console.log('✅ Spoiler gating, non-string input hardening, persistent ID sync, whitespace spoofing, caps, and clearCustomQuestions verified');

console.log('\n--- Starting 24-Player & 1-4 Imposter Expansion Tests ---');

// 24-player max capacity (25th rejected)
{
  const bigRoom = roomManager.createRoom('big_0', 'BigP0', '👑');
  for (let i = 1; i < 24; i++) {
    const j = roomManager.joinRoom(bigRoom.code, `big_${i}`, `BigP${i}`, '🐶');
    assert.ifError(j.error);
  }
  assert.strictEqual(bigRoom.players.length, 24, 'Room accepts up to 24 players');
  const overflow = roomManager.joinRoom(bigRoom.code, 'big_24', 'BigP24', '🐱');
  assert.strictEqual(overflow.error, 'Room is full (maximum 24 players)!');

  // imposterCount validation: 1..4 accepted, 0 and 5 rejected
  assert.ok(roomManager.updateSettings(bigRoom.code, 'big_0', { imposterCount: 0 }).error);
  assert.ok(roomManager.updateSettings(bigRoom.code, 'big_0', { imposterCount: 5 }).error);
  assert.match(
    roomManager.updateSettings(bigRoom.code, 'big_0', { imposterCount: 5 }).error,
    /between 1 and 4/
  );
  assert.ifError(roomManager.updateSettings(bigRoom.code, 'big_0', { imposterCount: 3 }).error);
  assert.ifError(roomManager.updateSettings(bigRoom.code, 'big_0', { imposterCount: 4 }).error);
  // 24 players with 4 imposters starts cleanly
  assert.ifError(roomManager.startGame(bigRoom.code, 'big_0').error);
  assert.strictEqual(bigRoom.imposterIds.length, 4);
  const firstImp = bigRoom.imposterIds[0];
  assert.strictEqual(
    roomManager.getClientState(bigRoom, firstImp).roleInfo.fellowImposters.length,
    3,
    '4-imposter Classic mode reveals 3 fellow imposters when enabled'
  );
}

// Min-player thresholds: 1->3, 2->5, 3->9, 4->12
{
  const thRoom = roomManager.createRoom('th_0', 'Th0', '👑');
  for (let i = 1; i < 8; i++) roomManager.joinRoom(thRoom.code, `th_${i}`, `Th${i}`, '🐶');
  assert.ifError(roomManager.updateSettings(thRoom.code, 'th_0', { imposterCount: 3 }).error);
  assert.match(
    roomManager.startGame(thRoom.code, 'th_0').error,
    /at least 9 players/i,
    '3 imposters requires at least 9 players'
  );
  roomManager.joinRoom(thRoom.code, 'th_8', 'Th8', '🐱');
  assert.ifError(roomManager.startGame(thRoom.code, 'th_0').error);
  assert.strictEqual(thRoom.imposterIds.length, 3);
  assert.strictEqual(
    roomManager.getClientState(thRoom, thRoom.imposterIds[0]).roleInfo.fellowImposters.length,
    2,
    '3-imposter Classic mode reveals 2 fellow imposters'
  );
  roomManager.playAgain(thRoom.code, 'th_0');
  assert.ifError(roomManager.updateSettings(thRoom.code, 'th_0', { imposterCount: 4 }).error);
  roomManager.joinRoom(thRoom.code, 'th_9', 'Th9', '🐸');
  roomManager.joinRoom(thRoom.code, 'th_10', 'Th10', '🐼');
  assert.match(
    roomManager.startGame(thRoom.code, 'th_0').error,
    /at least 12 players/i,
    '4 imposters requires at least 12 players'
  );
  roomManager.joinRoom(thRoom.code, 'th_11', 'Th11', '🦊');
  assert.ifError(roomManager.startGame(thRoom.code, 'th_0').error);
  assert.strictEqual(thRoom.imposterIds.length, 4);
}

// 3-imposter Question Mode: fellow imposters reveal (on/off), catch all 3, winReason says "all Imposters"
{
  const q3Room = roomManager.createRoom('q3_0', 'Q3_0', '👑');
  for (let i = 1; i < 9; i++) roomManager.joinRoom(q3Room.code, `q3_${i}`, `Q3_${i}`, '🐶');
  assert.ifError(
    roomManager.updateSettings(q3Room.code, 'q3_0', {
      gameMode: 'questions',
      imposterCount: 3,
      allowImposterTeammateReveal: true
    }).error
  );
  assert.ifError(roomManager.startGame(q3Room.code, 'q3_0').error);
  q3Room.players.forEach(p => roomManager.submitAnswer(q3Room.code, p.id, 'My answer'));
  assert.strictEqual(q3Room.phase, 'question_reveal');
  assert.strictEqual(
    roomManager.getClientState(q3Room, q3Room.imposterIds[0]).roleInfo.fellowImposters.length,
    2,
    '3-imposter Question mode reveals 2 fellow imposters'
  );
  roomManager.startVoting(q3Room.code, 'q3_0');
  const q3Imps = q3Room.imposterIds;
  const q3Inns = q3Room.players.map(p => p.id).filter(id => !q3Imps.includes(id));
  q3Inns.forEach(id => assert.ifError(roomManager.submitVote(q3Room.code, id, q3Imps).error));
  q3Imps.forEach(id => assert.ifError(roomManager.submitVote(q3Room.code, id, q3Inns.slice(0, 3)).error));
  assert.strictEqual(q3Room.phase, 'results');
  assert.strictEqual(q3Room.winner, 'innocents');
  assert.strictEqual(q3Room.voteResults.allImpostersCaught, true);
  assert.match(q3Room.winReason, /all Imposters/i);

  // Disabled teammate reveal hides teammates
  roomManager.playAgain(q3Room.code, 'q3_0');
  roomManager.updateSettings(q3Room.code, 'q3_0', { allowImposterTeammateReveal: false });
  roomManager.startGame(q3Room.code, 'q3_0');
  q3Room.players.forEach(p => roomManager.submitAnswer(q3Room.code, p.id, 'Hidden test'));
  assert.deepStrictEqual(
    roomManager.getClientState(q3Room, q3Room.imposterIds[0]).roleInfo.fellowImposters,
    [],
    'Disabled teammate reveal hides fellow imposters in 3-imposter mode'
  );
}

// 4-imposter Question Mode: catch all 4, winReason says "all Imposters"
{
  const q4Room = roomManager.createRoom('q4_0', 'Q4_0', '👑');
  for (let i = 1; i < 12; i++) roomManager.joinRoom(q4Room.code, `q4_${i}`, `Q4_${i}`, '🐱');
  assert.ifError(
    roomManager.updateSettings(q4Room.code, 'q4_0', {
      gameMode: 'questions',
      imposterCount: 4,
      allowImposterTeammateReveal: true
    }).error
  );
  assert.ifError(roomManager.startGame(q4Room.code, 'q4_0').error);
  q4Room.players.forEach(p => roomManager.submitAnswer(q4Room.code, p.id, 'Q4 answer'));
  assert.strictEqual(
    roomManager.getClientState(q4Room, q4Room.imposterIds[0]).roleInfo.fellowImposters.length,
    3,
    '4-imposter Question mode reveals 3 fellow imposters'
  );
  roomManager.startVoting(q4Room.code, 'q4_0');
  const q4Imps = q4Room.imposterIds;
  const q4Inns = q4Room.players.map(p => p.id).filter(id => !q4Imps.includes(id));
  q4Inns.forEach(id => assert.ifError(roomManager.submitVote(q4Room.code, id, q4Imps).error));
  q4Imps.forEach(id => assert.ifError(roomManager.submitVote(q4Room.code, id, q4Inns.slice(0, 4)).error));
  assert.strictEqual(q4Room.phase, 'results');
  assert.strictEqual(q4Room.winner, 'innocents');
  assert.strictEqual(q4Room.voteResults.allImpostersCaught, true);
  assert.match(q4Room.winReason, /all Imposters/i);
}

// Generalized top-N cutoff ties for 3-imposter (3rd place) and 4-imposter (4th place)
{
  const tie3Room = roomManager.createRoom('t3_0', 'T3_0', '👑');
  for (let i = 1; i < 9; i++) roomManager.joinRoom(tie3Room.code, `t3_${i}`, `T3_${i}`, '🐶');
  roomManager.updateSettings(tie3Room.code, 't3_0', { imposterCount: 3, gameMode: 'classic' });
  roomManager.startGame(tie3Room.code, 't3_0');
  tie3Room.players.forEach(p => roomManager.playerReady(tie3Room.code, p.id));
  roomManager.startVoting(tie3Room.code, 't3_0');
  // Manually craft votes using active voter IDs: t3_0:5, t3_1:4, t3_2:3, t3_3:3 -> 3rd place cutoff tie
  tie3Room.votes = {
    t3_4: ['t3_0', 't3_1', 't3_2'],
    t3_5: ['t3_0', 't3_1', 't3_2'],
    t3_6: ['t3_0', 't3_1', 't3_2'],
    t3_7: ['t3_0', 't3_1', 't3_3'],
    t3_8: ['t3_0', 't3_3', 't3_4'],
    t3_2: ['t3_3']
  };
  roomManager.tallyVotes(tie3Room.code);
  assert.strictEqual(tie3Room.phase, 'results');
  assert.strictEqual(tie3Room.winner, 'imposters');
  assert.strictEqual(tie3Room.voteResults.tied, true, '3rd-place cutoff tie sets tied=true');
  assert.deepStrictEqual(tie3Room.voteResults.accusedIds, ['t3_0', 't3_1']);
  assert.deepStrictEqual(tie3Room.voteResults.tiedIds.sort(), ['t3_2', 't3_3']);
}

{
  const tie4Room = roomManager.createRoom('t4_0', 'T4_0', '👑');
  for (let i = 1; i < 12; i++) roomManager.joinRoom(tie4Room.code, `t4_${i}`, `T4_${i}`, '🐱');
  roomManager.updateSettings(tie4Room.code, 't4_0', { imposterCount: 4, gameMode: 'classic' });
  roomManager.startGame(tie4Room.code, 't4_0');
  tie4Room.players.forEach(p => roomManager.playerReady(tie4Room.code, p.id));
  roomManager.startVoting(tie4Room.code, 't4_0');
  // t4_0:6, t4_1:5, t4_2:4, t4_3:3, t4_4:3 -> 4th place cutoff tie
  tie4Room.votes = {
    t4_5: ['t4_0', 't4_1', 't4_2', 't4_3'],
    t4_6: ['t4_0', 't4_1', 't4_2', 't4_3'],
    t4_7: ['t4_0', 't4_1', 't4_2', 't4_3'],
    t4_8: ['t4_0', 't4_1', 't4_2', 't4_4'],
    t4_9: ['t4_0', 't4_1', 't4_4'],
    t4_10: ['t4_0', 't4_4']
  };
  roomManager.tallyVotes(tie4Room.code);
  assert.strictEqual(tie4Room.phase, 'results');
  assert.strictEqual(tie4Room.winner, 'imposters');
  assert.strictEqual(tie4Room.voteResults.tied, true, '4th-place cutoff tie sets tied=true');
  assert.deepStrictEqual(tie4Room.voteResults.accusedIds, ['t4_0', 't4_1', 't4_2']);
  assert.deepStrictEqual(tie4Room.voteResults.tiedIds.sort(), ['t4_3', 't4_4']);
}

console.log('✅ 24-player capacity, 1-4 imposter thresholds, teammate reveal, and generalized top-N cutoff ties verified');

// myReconnectToken is scoped strictly to its owning socketId and never exposed in players[] (BUG-F1)
{
  const tokRoom = roomManager.createRoom('tok_a', 'TokA', '👑');
  roomManager.joinRoom(tokRoom.code, 'tok_b', 'TokB', '🐱');
  const pA = tokRoom.players.find(p => p.id === 'tok_a');
  const pB = tokRoom.players.find(p => p.id === 'tok_b');
  const stateA = roomManager.getClientState(tokRoom, 'tok_a');
  const stateB = roomManager.getClientState(tokRoom, 'tok_b');
  assert.strictEqual(stateA.myReconnectToken, pA.reconnectToken, 'Owner A receives own myReconnectToken');
  assert.strictEqual(stateB.myReconnectToken, pB.reconnectToken, 'Owner B receives own myReconnectToken');
  assert.notStrictEqual(stateA.myReconnectToken, stateB.myReconnectToken, 'Tokens are distinct per player');
  for (const p of stateA.players) {
    assert.strictEqual('reconnectToken' in p, false, 'players[] must never expose reconnectToken');
  }
  const strangerState = roomManager.getClientState(tokRoom, 'nonexistent_socket');
  assert.strictEqual(strangerState.myReconnectToken, null, 'Unknown socket gets null myReconnectToken');
  roomManager.leaveRoom('tok_b', { explicit: true });
  const leftStateB = roomManager.getClientState(tokRoom, 'tok_b');
  assert.strictEqual(leftStateB.myReconnectToken, null, 'Explicitly left player gets null myReconnectToken');
}
console.log('✅ myReconnectToken scoping verified');

// Round 3 BUG-1, BUG-3, BUG-5: multi-imposter attrition parity, requiredVotes exposure, forced-tie prevention, and clean allImpostersCaught
{
  // BUG-1: 4-imp reduced to 1 imp vs 3 inn (4 active) -> requiredVotes === 2, exposed in room_state
  const r4 = roomManager.createRoom('r3b1_0', 'P0', '👑');
  for (let i = 1; i < 12; i++) roomManager.joinRoom(r4.code, `r3b1_${i}`, `P${i}`, '🐱');
  roomManager.updateSettings(r4.code, 'r3b1_0', { gameMode: 'classic', imposterCount: 4 });
  roomManager.startGame(r4.code, 'r3b1_0');
  const r4Imps = [...r4.imposterIds];
  const r4Inns = r4.players.map(p => p.id).filter(id => !r4Imps.includes(id));
  const r4HostIsImp = r4Imps.includes('r3b1_0');
  const r4Keep = new Set(['r3b1_0']);
  if (r4HostIsImp) {
    r4Inns.slice(0, 3).forEach(id => r4Keep.add(id));
  } else {
    r4Keep.add(r4Imps[0]);
    for (const id of r4Inns) {
      if (r4Keep.size < 4 && !r4Keep.has(id)) r4Keep.add(id);
    }
  }
  const r4KickOrder = r4.players.map(p => p.id).filter(id => !r4Keep.has(id)).sort((a, b) => {
    const aImp = r4Imps.includes(a) ? 0 : 1;
    const bImp = r4Imps.includes(b) ? 0 : 1;
    return aImp - bImp;
  });
  for (const id of r4KickOrder) {
    assert.ifError(roomManager.kickPlayer(r4.code, 'r3b1_0', id).error);
  }
  assert.strictEqual(r4.phase, 'role_reveal', '1 imp vs 3 inn (4 active) remains viable');
  roomManager.forceAdvancePhase(r4.code, 'r3b1_0');
  roomManager.startVoting(r4.code, 'r3b1_0');
  const r4State = roomManager.getClientState(r4, 'r3b1_0');
  assert.strictEqual(r4State.requiredVotes, 2, '4-imp reduced to 4 active exposes requiredVotes=2');
  const r4Others = [...r4Keep].filter(id => id !== 'r3b1_0');
  assert.ok(roomManager.submitVote(r4.code, 'r3b1_0', r4Others).error, 'Rejects 3-target ballot when requiredVotes=2');
  assert.ifError(roomManager.submitVote(r4.code, 'r3b1_0', r4Others.slice(0, 2)).error, 'Accepts 2-target ballot');

  // BUG-3a: 3-imp reduced to 3 imp vs 1 inn (4 active) resolves immediately to imposters win (parity)
  const r3p = roomManager.createRoom('r3b3a_0', 'P0', '👑');
  for (let i = 1; i < 9; i++) roomManager.joinRoom(r3p.code, `r3b3a_${i}`, `P${i}`, '🐶');
  roomManager.updateSettings(r3p.code, 'r3b3a_0', { gameMode: 'classic', imposterCount: 3 });
  roomManager.startGame(r3p.code, 'r3b3a_0');
  const r3pKeep = new Set([...r3p.imposterIds]);
  const r3pInns = r3p.players.map(p => p.id).filter(id => !r3p.imposterIds.includes(id));
  r3pKeep.add(r3pInns.includes('r3b3a_0') ? 'r3b3a_0' : r3pInns[0]);
  const r3pKickHost = !r3pKeep.has('r3b3a_0');
  if (r3pKickHost) {
    // Transfer host by letting host leave explicitly first
    roomManager.leaveRoom('r3b3a_0', { explicit: true });
  }
  const r3pHostId = r3p.hostId;
  for (const p of [...r3p.players]) {
    if (!p.hasLeft && !r3pKeep.has(p.id) && p.id !== r3pHostId) {
      roomManager.kickPlayer(r3p.code, r3pHostId, p.id);
    }
  }
  assert.strictEqual(r3p.phase, 'results', '3 imp vs 1 inn immediately ends in results');
  assert.strictEqual(r3p.winner, 'imposters', 'Imposters win on parity/majority');
  assert.match(r3p.winReason, /equaled or outnumbered/i);

  // BUG-3b: 2-imp reduced to 1 imp vs 2 inn (3 active) requires 1 vote (no forced [2,2,2] tie)
  const r2f = roomManager.createRoom('r3b3c_0', 'P0', '👑');
  for (let i = 1; i < 5; i++) roomManager.joinRoom(r2f.code, `r3b3c_${i}`, `P${i}`, '🐸');
  roomManager.updateSettings(r2f.code, 'r3b3c_0', { gameMode: 'classic', imposterCount: 2 });
  roomManager.startGame(r2f.code, 'r3b3c_0');
  const r2fImps = [...r2f.imposterIds];
  const r2fInns = r2f.players.map(p => p.id).filter(id => !r2fImps.includes(id));
  const r2fKeep = new Set(['r3b3c_0']);
  if (r2fImps.includes('r3b3c_0')) {
    r2fKeep.add(r2fInns[0]);
    r2fKeep.add(r2fInns[1]);
  } else {
    r2fKeep.add(r2fImps[0]);
    for (const id of r2fInns) {
      if (r2fKeep.size < 3 && !r2fKeep.has(id)) r2fKeep.add(id);
    }
  }
  // Kick the departed imposter first so we don't transiently hit 2v2 parity mid-loop
  const r2fKickOrder = r2f.players.map(p => p.id).filter(id => !r2fKeep.has(id)).sort((a, b) => {
    const aImp = r2fImps.includes(a) ? 0 : 1;
    const bImp = r2fImps.includes(b) ? 0 : 1;
    return aImp - bImp;
  });
  for (const id of r2fKickOrder) {
    assert.ifError(roomManager.kickPlayer(r2f.code, 'r3b3c_0', id).error);
  }
  assert.strictEqual(r2f.phase, 'role_reveal', '1 imp vs 2 inn remains viable');
  roomManager.forceAdvancePhase(r2f.code, 'r3b3c_0');
  roomManager.startVoting(r2f.code, 'r3b3c_0');
  assert.strictEqual(roomManager.getClientState(r2f, 'r3b3c_0').requiredVotes, 1, '3 active requires 1 vote');
  const r2fActive = [...r2fKeep];
  const r2fActiveImp = r2f.imposterIds.find(id => r2fKeep.has(id));
  for (const v of r2fActive) {
    const target = v === r2fActiveImp ? r2fActive.find(id => id !== v) : r2fActiveImp;
    assert.ifError(roomManager.submitVote(r2f.code, v, [target]).error);
  }
  assert.strictEqual(r2f.phase, 'imposter_guess', 'Single vote catches imposter cleanly without forced tie');
  assert.strictEqual(r2f.voteResults.allImpostersCaught, true);
  assert.strictEqual(r2f.voteResults.tied, false);

  // Parity guard does NOT rob innocents during imposter_guess (2 imp vs 3 inn -> kick 1 inn -> 2 vs 2)
  const rIg = roomManager.createRoom('r3ig_0', 'P0', '👑');
  for (let i = 1; i < 5; i++) roomManager.joinRoom(rIg.code, `r3ig_${i}`, `P${i}`, '🐼');
  roomManager.updateSettings(rIg.code, 'r3ig_0', { gameMode: 'classic', imposterCount: 2 });
  roomManager.startGame(rIg.code, 'r3ig_0');
  rIg.players.forEach(p => roomManager.playerReady(rIg.code, p.id));
  roomManager.startVoting(rIg.code, 'r3ig_0');
  const rIgImps = [...rIg.imposterIds];
  const rIgInns = rIg.players.map(p => p.id).filter(id => !rIgImps.includes(id));
  rIgInns.forEach(id => roomManager.submitVote(rIg.code, id, rIgImps));
  rIgImps.forEach(id => roomManager.submitVote(rIg.code, id, rIgInns.slice(0, 2)));
  assert.strictEqual(rIg.phase, 'imposter_guess');
  const nonHostInn = rIgInns.find(id => id !== 'r3ig_0');
  roomManager.kickPlayer(rIg.code, 'r3ig_0', nonHostInn);
  assert.strictEqual(rIg.phase, 'imposter_guess', 'Innocent departure during imposter_guess must not hand free win to caught imposters');

  // BUG-5: allImpostersCaught=true must clear tied=false and tiedIds=[]
  for (const gm of ['classic', 'questions']) {
    const b5 = roomManager.createRoom(`r3b5_${gm}_0`, 'P0', '👑');
    for (let i = 1; i < 5; i++) roomManager.joinRoom(b5.code, `r3b5_${gm}_${i}`, `P${i}`, '🐱');
    roomManager.updateSettings(b5.code, `r3b5_${gm}_0`, { gameMode: gm, imposterCount: 2 });
    roomManager.startGame(b5.code, `r3b5_${gm}_0`);
    const impToKick = b5.imposterIds.find(id => id !== `r3b5_${gm}_0`);
    const activeImp = b5.imposterIds.find(id => id !== impToKick);
    const inns = b5.players.map(p => p.id).filter(id => !b5.imposterIds.includes(id));
    assert.ifError(roomManager.kickPlayer(b5.code, `r3b5_${gm}_0`, impToKick).error);
    if (gm === 'classic') {
      roomManager.forceAdvancePhase(b5.code, `r3b5_${gm}_0`);
    } else {
      roomManager.forceAdvancePhase(b5.code, `r3b5_${gm}_0`);
    }
    roomManager.startVoting(b5.code, `r3b5_${gm}_0`);
    // activeImp: 3, inns[0]: 2, inns[1]: 2, inns[2]: 1 -> tie for leftover 2nd slot
    roomManager.submitVote(b5.code, inns[0], [activeImp, inns[1]]);
    roomManager.submitVote(b5.code, inns[1], [activeImp, inns[2]]);
    roomManager.submitVote(b5.code, inns[2], [activeImp, inns[0]]);
    roomManager.submitVote(b5.code, activeImp, [inns[0], inns[1]]);
    assert.strictEqual(b5.voteResults.allImpostersCaught, true, `${gm}: all active imposters caught`);
    assert.strictEqual(b5.voteResults.tied, false, `${gm}: tied must be false when allImpostersCaught is true`);
    assert.deepStrictEqual(b5.voteResults.tiedIds, [], `${gm}: tiedIds must be empty when allImpostersCaught is true`);
    assert.strictEqual(b5.phase, gm === 'classic' ? 'imposter_guess' : 'results');
  }
}
console.log('✅ Multi-imposter attrition parity, requiredVotes exposure, forced-tie prevention, and BUG-5 tie cleanup verified');

// Round 3 BUG-4: clearing invalidated ballots when a voted target departs (kick or explicit leave) mid-voting
{
  for (const departMode of ['kick', 'leave']) {
    const b4 = roomManager.createRoom(`r3b4_${departMode}_0`, 'P0', '👑');
    for (let i = 1; i < 4; i++) roomManager.joinRoom(b4.code, `r3b4_${departMode}_${i}`, `P${i}`, '🐶');
    roomManager.startGame(b4.code, `r3b4_${departMode}_0`);
    b4.players.forEach(p => roomManager.playerReady(b4.code, p.id));
    roomManager.startVoting(b4.code, `r3b4_${departMode}_0`);
    const imp = b4.imposterIds[0];
    const nonHostInns = b4.players.map(p => p.id).filter(id => id !== imp && id !== `r3b4_${departMode}_0`);
    const target = nonHostInns[0];
    const voter = b4.players.map(p => p.id).find(id => id !== imp && id !== target);
    const otherInn = b4.players.map(p => p.id).find(id => id !== imp && id !== target && id !== voter);

    // voter votes for target, otherInn votes for imp, imp votes for otherInn
    assert.ifError(roomManager.submitVote(b4.code, voter, [target]).error);
    assert.ifError(roomManager.submitVote(b4.code, otherInn, [imp]).error);
    assert.ifError(roomManager.submitVote(b4.code, imp, [otherInn]).error);

    if (departMode === 'kick') {
      assert.ifError(roomManager.kickPlayer(b4.code, `r3b4_${departMode}_0`, target).error);
    } else {
      roomManager.leaveRoom(target, { explicit: true });
    }

    // Voting must stay open so voter can re-vote; otherInn & imp ballots remain intact
    assert.strictEqual(b4.phase, 'voting', `${departMode}: voting must not prematurely tally when affected ballot is cleared`);
    const stateAfter = roomManager.getClientState(b4, voter);
    assert.strictEqual(stateAfter.players.find(p => p.id === voter).hasVoted, false, `${departMode}: affected voter hasVoted resets to false`);
    assert.strictEqual(stateAfter.players.find(p => p.id === otherInn).hasVoted, true, `${departMode}: unaffected voter stays voted`);
    assert.strictEqual(stateAfter.players.find(p => p.id === imp).hasVoted, true, `${departMode}: unaffected imposter stays voted`);

    // Voter re-votes for imp -> all 3 active ballots count, imp caught
    assert.ifError(roomManager.submitVote(b4.code, voter, [imp]).error);
    assert.strictEqual(b4.phase, 'imposter_guess', `${departMode}: re-vote tallies all 3 active voters and catches imposter`);
    const totalCounted = Object.values(b4.voteResults.voteCounts).reduce((a, b) => a + b, 0);
    assert.strictEqual(totalCounted, 3, `${departMode}: all 3 active voters counted`);
    assert.strictEqual(b4.voteResults.voteCounts[imp], 2);
    assert.strictEqual(b4.voteResults.tied, false);
  }

  // Also clear stale oversized ballots when requiredVotes shrinks from 2 -> 1 (5p 2-imp -> 1 imp left -> 4 active -> 1 inn kicked -> 3 active)
  const b4s = roomManager.createRoom('r3b4_shrink_0', 'P0', '👑');
  for (let i = 1; i < 5; i++) roomManager.joinRoom(b4s.code, `r3b4_shrink_${i}`, `P${i}`, '🐱');
  roomManager.updateSettings(b4s.code, 'r3b4_shrink_0', { gameMode: 'classic', imposterCount: 2 });
  roomManager.startGame(b4s.code, 'r3b4_shrink_0');
  const impKick = b4s.imposterIds.find(id => id !== 'r3b4_shrink_0');
  const activeImp = b4s.imposterIds.find(id => id !== impKick);
  const inns = b4s.players.map(p => p.id).filter(id => !b4s.imposterIds.includes(id));
  roomManager.kickPlayer(b4s.code, 'r3b4_shrink_0', impKick);
  roomManager.forceAdvancePhase(b4s.code, 'r3b4_shrink_0');
  roomManager.startVoting(b4s.code, 'r3b4_shrink_0');
  assert.strictEqual(roomManager.getRequiredVotes(b4s), 2);
  const hostIsInn = inns.includes('r3b4_shrink_0');
  const innToKick = inns.find(id => id !== 'r3b4_shrink_0');
  const survivingInn = inns.find(id => id !== innToKick);
  // survivingInn votes for [activeImp, host] (NOT innToKick), size 2
  const otherTarget = hostIsInn ? 'r3b4_shrink_0' : survivingInn;
  if (survivingInn !== otherTarget) {
    assert.ifError(roomManager.submitVote(b4s.code, survivingInn, [activeImp, otherTarget]).error);
    roomManager.kickPlayer(b4s.code, 'r3b4_shrink_0', innToKick);
    assert.strictEqual(roomManager.getRequiredVotes(b4s), 1);
    assert.strictEqual(b4s.votes[survivingInn], undefined, 'Oversized 2-target ballot cleared when requiredVotes shrinks to 1');
  }
}
console.log('✅ Invalidated ballot clearing on mid-voting kick/leave and requiredVotes shrink verified');

// Round 4 R4-B1: Preserve valid Devanagari/Hindi conjuncts and 3-mark Arabic/Hebrew clusters while bounding Zalgo
{
  const unicodeCases = [
    ['Hindi Lakshmi', 'लक्ष्मी'],
    ['Hindi International', 'अंतर्राष्ट्रीय'],
    ['Hindi France', 'फ़्रांस'],
    ['Hindi Woman', 'स्त्री'],
    ['Hindi Ministry', 'मन्त्रालय'],
    ['Hindi Series', 'श्रृंखला'],
    ['Arabic Allah', 'ٱللَّٰهِ'],
    ['Hebrew Shalom', 'שָּׁלוֹם']
  ];
  const uHost = roomManager.createRoom('r4b1_0', unicodeCases[0][1], '🦊');
  assert.strictEqual(uHost.players[0].name, unicodeCases[0][1].normalize('NFC'));
  for (const [label, word] of unicodeCases) {
    const res = roomManager.addCustomQuestion(uHost.code, 'r4b1_0', {
      normalQuestion: word,
      imposterQuestion: `${word}?`
    });
    assert.ifError(res.error, `${label} should be accepted`);
    assert.strictEqual(
      res.customPair.normalQuestion,
      word.normalize('NFC'),
      `${label} combining marks must be preserved (NFC-normalized)`
    );
  }
  const zalgoOne = 'a' + '\u0301'.repeat(50);
  const zOneRoom = roomManager.createRoom('r4b1_z', zalgoOne, '🦊');
  assert.ok(
    zOneRoom.players[0].name.length <= 20,
    `Zalgo flood must stay bounded (got len=${zOneRoom.players[0].name.length})`
  );
  // VS must not reset combining-mark counter
  const vsBypass = 'a' + '\u0301'.repeat(3) + '\uFE00' + '\u0301'.repeat(10);
  const vsBypassRoom = roomManager.createRoom('r4b1_vs', vsBypass, '🦊');
  assert.ok(
    vsBypassRoom.players[0].name.length <= 6,
    `VS must not reset combining-mark counter (got len=${vsBypassRoom.players[0].name.length})`
  );
}
console.log('✅ Round 4 R4-B1 Indic/Arabic/Hebrew cluster preservation and Zalgo/VS bounds verified');

// Round 4 R4-B2: addCustomQuestion and loadCustomQuestions enforce identical 150-grapheme / 600-code-unit cap
{
  roomManager.persistentCustomQuestions = [];
  const pRoom = roomManager.createRoom('r4b2_0', 'PersistHost', '🦊');
  const fam = '👨‍👩‍👧‍👦'; // 11 UTF-16 code units, 1 grapheme
  const over1 = roomManager.addCustomQuestion(pRoom.code, 'r4b2_0', {
    normalQuestion: fam.repeat(149) + 'A',
    imposterQuestion: fam.repeat(149) + 'B'
  });
  assert.ok(over1.error, '1640-code-unit family emoji question must be rejected on write to match load cap');

  const over2 = roomManager.addCustomQuestion(pRoom.code, 'r4b2_0', {
    normalQuestion: fam.repeat(150),
    imposterQuestion: 'Simple question?'
  });
  assert.ok(over2.error, '1650-code-unit family emoji question must be rejected on write to match load cap');

  // Exact boundary (600 code units, <= 150 graphemes) persists and reloads losslessly 1-to-1
  const exactNormal = ('Q' + '\u0301'.repeat(3)).repeat(150);
  const exactImposter = ('I' + '\u0301'.repeat(3)).repeat(150);
  const okRes = roomManager.addCustomQuestion(pRoom.code, 'r4b2_0', {
    normalQuestion: exactNormal,
    imposterQuestion: exactImposter
  });
  assert.ifError(okRes.error);
  assert.strictEqual(okRes.customPair.normalQuestion.length, 600);
  await roomManager.flushCustomQuestions();

  const cachedPath = require.resolve('./roomManager');
  const origCache = require.cache[cachedPath];
  delete require.cache[cachedPath];
  const reloadedMgr = require('./roomManager');
  require.cache[cachedPath] = origCache;

  const reloadedMatch = reloadedMgr.persistentCustomQuestions.find(
    q => q.normalQuestion === okRes.customPair.normalQuestion && q.imposterQuestion === okRes.customPair.imposterQuestion
  );
  assert.ok(reloadedMatch, 'Accepted 600-code-unit custom question must reload losslessly 1-to-1');
  roomManager.persistentCustomQuestions = [];
}
console.log('✅ Round 4 R4-B2 aligned custom question write/load cap and lossless reload verified');

// Round 4 R4-B3: NFC canonicalization deduplicates NFC/NFD names, custom questions, and normalizes answers
{
  const nfcRoom = roomManager.createRoom('r4b3_0', 'Jos\u00e9', '🦊');
  assert.strictEqual(nfcRoom.players[0].name, 'Jos\u00e9');
  const nfdJoin = roomManager.joinRoom(nfcRoom.code, 'r4b3_1', 'Jose\u0301', '🐱');
  assert.ok(nfdJoin.error, 'NFD duplicate player name Jose\\u0301 must be rejected against NFC Jos\\u00e9');

  const selfDup = roomManager.addCustomQuestion(nfcRoom.code, 'r4b3_0', {
    normalQuestion: 'Caf\u00e9?',
    imposterQuestion: 'Cafe\u0301?'
  });
  assert.ok(selfDup.error, 'Visually identical NFC/NFD normal/imposter question must be rejected');

  const qA = roomManager.addCustomQuestion(nfcRoom.code, 'r4b3_0', {
    normalQuestion: 'Caf\u00e9?',
    imposterQuestion: 'Tea?'
  });
  assert.ifError(qA.error);
  const qB = roomManager.addCustomQuestion(nfcRoom.code, 'r4b3_0', {
    normalQuestion: 'Cafe\u0301?',
    imposterQuestion: 'Tea?'
  });
  assert.ok(qB.error, 'Duplicate NFD custom question pair must be rejected against NFC pair');

  roomManager.joinRoom(nfcRoom.code, 'r4b3_2', 'PlayerB', '🐶');
  roomManager.joinRoom(nfcRoom.code, 'r4b3_3', 'PlayerC', '🐼');
  roomManager.updateSettings(nfcRoom.code, 'r4b3_0', { gameMode: 'questions' });
  roomManager.startGame(nfcRoom.code, 'r4b3_0');
  assert.ifError(roomManager.submitAnswer(nfcRoom.code, 'r4b3_0', 'Cafe\u0301').error);
  assert.strictEqual(nfcRoom.answers.r4b3_0, 'Caf\u00e9', 'submitAnswer must normalize to NFC');
}
console.log('✅ Round 4 R4-B3 NFC canonicalization verified for names, custom questions, and answers');

// Explicit leave (hasLeft) skips departed speaker immediately in clue_round (#8)
{
  const lastRoom = roomManager.createRoom('r4b4_last_0', 'L0', '🦊');
  roomManager.joinRoom(lastRoom.code, 'r4b4_last_1', 'L1', '🐱');
  roomManager.joinRoom(lastRoom.code, 'r4b4_last_2', 'L2', '🐶');
  roomManager.joinRoom(lastRoom.code, 'r4b4_last_3', 'L3', '🐼');
  roomManager.startGame(lastRoom.code, 'r4b4_last_0');
  lastRoom.players.forEach(p => roomManager.playerReady(lastRoom.code, p.id));
  const innLeave = lastRoom.players.map(p => p.id).find(id => !lastRoom.imposterIds.includes(id));
  const remaining = lastRoom.players.map(p => p.id).filter(id => id !== innLeave);
  lastRoom.clueOrder = [remaining[0], remaining[1], remaining[2], innLeave];
  lastRoom.currentClueIndex = 2;
  roomManager.leaveRoom(innLeave, { explicit: true });
  roomManager.nextClue(lastRoom.code, lastRoom.hostId, 2);
  assert.strictEqual(lastRoom.phase, 'voting', 'Advancing past active speaker when final speaker hasLeft transitions to voting');
}
console.log('✅ Explicit-leave clue skip verified');

// Round 5 R5-B1: NFC normalization before combining-mark capping preserves canonical equivalence for 4+ decomposed marks
{
  const pairs = [
    {
      label: 'Greek polytonic ᾤ̄',
      nfc: '\u1fa4\u0304',
      nfd: '\u1fa4\u0304'.normalize('NFD')
    },
    {
      label: 'Vietnamese ệ́̄',
      nfc: '\u1ec7\u0301\u0304',
      nfd: '\u1ec7\u0301\u0304'.normalize('NFD')
    },
    {
      label: 'Latin é̂̃̄',
      nfc: '\u00e9\u0302\u0303\u0304',
      nfd: '\u00e9\u0302\u0303\u0304'.normalize('NFD')
    },
    {
      label: 'Zalgo on é vs e\\u0301',
      nfc: '\u00e9\u0302\u0302\u0302\u0302\u0302',
      nfd: 'e\u0301\u0302\u0302\u0302\u0302\u0302'
    }
  ];

  for (const { label, nfc, nfd } of pairs) {
    const r = roomManager.createRoom(`r5b1_${label}`, nfc, '🦊');
    const dupJoin = roomManager.joinRoom(r.code, `r5b1_dup_${label}`, nfd, '🐱');
    assert.ok(dupJoin.error, `${label}: NFD duplicate name must be rejected against NFC name`);

    const selfDupQ = roomManager.addCustomQuestion(r.code, `r5b1_${label}`, {
      normalQuestion: `Q ${nfc}?`,
      imposterQuestion: `Q ${nfd}?`
    });
    assert.ok(selfDupQ.error, `${label}: canonically identical NFC/NFD normal/imposter question must be rejected`);

    const q1 = roomManager.addCustomQuestion(r.code, `r5b1_${label}`, {
      normalQuestion: `Ask ${nfc}?`,
      imposterQuestion: `Other ${label}?`
    });
    assert.ifError(q1.error);
    const q2 = roomManager.addCustomQuestion(r.code, `r5b1_${label}`, {
      normalQuestion: `Ask ${nfd}?`,
      imposterQuestion: `Other ${label}?`
    });
    assert.ok(q2.error, `${label}: canonically equivalent duplicate custom question must be rejected`);
  }
  roomManager.persistentCustomQuestions = [];
}
console.log('✅ Round 5 R5-B1 NFC-before-mark-capping canonical equivalence verified');

// Round 6 R6-B1: Re-collapse whitespace after stripping orphan combining marks, variation selectors, and invalid ZWJs
{
  const r6Variants = [
    { label: 'ZWJ', insert: '\u200D' },
    { label: 'orphan combining mark', insert: '\u0301' },
    { label: 'emoji VS16', insert: '\uFE0F' },
    { label: 'text VS15', insert: '\uFE0E' }
  ];

  const r = roomManager.createRoom('r6b1_host', 'Alice Bob', '🦊');
  assert.strictEqual(r.players[0].name, 'Alice Bob');

  for (const { label, insert } of r6Variants) {
    const spacedName = `Alice ${insert} Bob`;
    const dupJoin = roomManager.joinRoom(r.code, `r6b1_dup_${label}`, spacedName, '🐱');
    assert.ok(dupJoin.error, `${label}: "${spacedName}" must collapse to "Alice Bob" and be rejected as duplicate`);

    const selfDup = roomManager.addCustomQuestion(r.code, 'r6b1_host', {
      normalQuestion: 'Favorite food?',
      imposterQuestion: `Favorite ${insert} food?`
    });
    assert.ok(selfDup.error, `${label}: self-identical question pair with stripped mark must be rejected`);
  }

  // Distinct name with orphan mark still collapses cleanly to single space and is idempotent
  const okJoin = roomManager.joinRoom(r.code, 'r6b1_ok', 'Charlie \u200D\u0301\uFE0F Dana', '🐶');
  assert.ifError(okJoin.error);
  const charlie = r.players.find(p => p.id === 'r6b1_ok');
  assert.strictEqual(charlie.name, 'Charlie Dana', 'Stripped orphan marks between spaces must collapse to a single space');
  roomManager.persistentCustomQuestions = [];
}
console.log('✅ Round 6 R6-B1 whitespace re-collapse after stripping orphan Unicode marks verified');

// Round 9 Commit 1: atomic persistence retry retention, duplicate ID dedup, MAX_ROOMS 0-connected eviction, usedQuestions cleanup, graceful shutdown listeners
{
  const { execFileSync } = require('child_process');
  const tmpR9Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r9_c1_test_'));
  try {
    // 1. Atomic persistence + retry retention on ENOENT
    const missingDir = path.join(tmpR9Dir, 'not_yet_created');
    const retryFile = path.join(missingDir, 'custom_questions.json');
    const persistOut = execFileSync(process.execPath, ['-e', `
      const fs = require('fs');
      const path = require('path');
      const assert = require('assert');
      process.env.CUSTOM_QUESTIONS_PATH = ${JSON.stringify(retryFile)};
      const rm = require('./server/roomManager');
      (async () => {
        const r = rm.createRoom('r9p_h', 'R9Host', '👑');
        rm.addCustomQuestion(r.code, 'r9p_h', {
          normalQuestion: 'Favorite mountain hike?',
          imposterQuestion: 'Favorite coastal walk?'
        });
        await rm.flushCustomQuestions();
        assert.strictEqual(fs.existsSync(${JSON.stringify(retryFile)}), false, 'File does not exist while parent dir missing');
        fs.mkdirSync(${JSON.stringify(missingDir)}, { recursive: true });
        await rm.flushCustomQuestions();
        assert.strictEqual(fs.existsSync(${JSON.stringify(retryFile)}), true, 'Retry flush writes retained dirty snapshot');
        const parsed = JSON.parse(fs.readFileSync(${JSON.stringify(retryFile)}, 'utf-8'));
        assert.strictEqual(parsed.length, 1);
        assert.strictEqual(parsed[0].normalQuestion, 'Favorite mountain hike?');
        const leftovers = fs.readdirSync(${JSON.stringify(missingDir)}).filter(f => f.endsWith('.tmp'));
        assert.strictEqual(leftovers.length, 0, 'No leftover .tmp files after atomic rename');
        console.log('OK_PERSIST');
      })().catch(e => { console.error(e); process.exit(1); });
    `], { cwd: path.join(__dirname, '..'), encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.ok(persistOut.includes('OK_PERSIST'), 'Atomic persistence retry test passed');

    // 2. loadCustomQuestions deduplicates duplicate IDs
    const dupFile = path.join(tmpR9Dir, 'dup_custom.json');
    fs.writeFileSync(dupFile, JSON.stringify([
      { id: 'dup', normalQuestion: 'Q1 normal?', imposterQuestion: 'Q1 imposter?' },
      { id: 'dup', normalQuestion: 'Q2 normal?', imposterQuestion: 'Q2 imposter?' },
      { id: 'unique', normalQuestion: 'Q3 normal?', imposterQuestion: 'Q3 imposter?' }
    ]), 'utf-8');
    const dupOut = execFileSync(process.execPath, ['-e', `
      const assert = require('assert');
      process.env.CUSTOM_QUESTIONS_PATH = ${JSON.stringify(dupFile)};
      const rm = require('./server/roomManager');
      assert.strictEqual(rm.persistentCustomQuestions.length, 2, 'Duplicate ID must be skipped on load');
      assert.deepStrictEqual(rm.persistentCustomQuestions.map(q => q.id), ['dup', 'unique']);
      assert.strictEqual(rm.persistentCustomQuestions[0].normalQuestion, 'Q1 normal?');
      console.log('OK_DEDUP');
    `], { cwd: path.join(__dirname, '..'), encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.ok(dupOut.includes('OK_DEDUP'), 'loadCustomQuestions duplicate ID test passed');

    // 3. Evict oldest 0-connected room on MAX_ROOMS capacity
    const savedRooms = new Map(roomManager.rooms);
    const savedMax = roomManager.maxRooms;
    try {
      roomManager.rooms.clear();
      roomManager.maxRooms = 2;
      const evOld = roomManager.createRoom('ev_old_0', 'EvOld0', '👑');
      roomManager.joinRoom(evOld.code, 'ev_old_1', 'EvOld1', '🐶');
      roomManager.joinRoom(evOld.code, 'ev_old_2', 'EvOld2', '🐱');
      roomManager.startGame(evOld.code, 'ev_old_0');
      // Disconnect all players in evOld so it holds a 0-connected slot
      roomManager.leaveRoom('ev_old_0');
      roomManager.leaveRoom('ev_old_1');
      roomManager.leaveRoom('ev_old_2');
      assert.strictEqual(roomManager.rooms.has(evOld.code), true, '0-connected in-game room remains temporarily');

      const evKeep = roomManager.createRoom('ev_keep_0', 'EvKeep', '🦊');
      const evNew = roomManager.createRoom('ev_new_0', 'EvNew', '🐼');
      assert.strictEqual(roomManager.rooms.has(evOld.code), false, 'Oldest 0-connected room evicted to reclaim MAX_ROOMS slot');
      assert.strictEqual(roomManager.roomCleanupTimers.has(evOld.code), false, 'Evicted room cleanup timer cleared');
      assert.strictEqual(roomManager.rooms.has(evKeep.code), true, 'Active connected room preserved');
      assert.strictEqual(roomManager.rooms.has(evNew.code), true, 'New room created in reclaimed slot');
      assert.throws(() => roomManager.createRoom('ev_fail', 'EvFail', '🐱'), /room limit/i, 'Still throws when all rooms have connected players');
      roomManager.evictRoom(evKeep.code);
      roomManager.evictRoom(evNew.code);
    } finally {
      roomManager.maxRooms = savedMax;
      roomManager.rooms.clear();
      for (const [k, v] of savedRooms.entries()) roomManager.rooms.set(k, v);
    }

    // 4. usedQuestions cleaned on removeCustomQuestion and clearCustomQuestions
    const uqRoom = roomManager.createRoom('uq_0', 'UQ0', '👑');
    roomManager.joinRoom(uqRoom.code, 'uq_1', 'UQ1', '🐶');
    roomManager.joinRoom(uqRoom.code, 'uq_2', 'UQ2', '🐱');
    const uq1 = roomManager.addCustomQuestion(uqRoom.code, 'uq_0', {
      normalQuestion: 'UQ normal one?',
      imposterQuestion: 'UQ imposter one?'
    });
    const uq2 = roomManager.addCustomQuestion(uqRoom.code, 'uq_0', {
      normalQuestion: 'UQ normal two?',
      imposterQuestion: 'UQ imposter two?'
    });
    assert.ifError(uq1.error);
    assert.ifError(uq2.error);
    uqRoom.usedQuestions.add(uq1.customPair.id);
    uqRoom.usedQuestions.add(uq2.customPair.id);
    assert.ifError(roomManager.removeCustomQuestion(uqRoom.code, 'uq_0', uq1.customPair.id).error);
    assert.strictEqual(uqRoom.usedQuestions.has(uq1.customPair.id), false, 'removeCustomQuestion removes ID from usedQuestions');
    assert.strictEqual(uqRoom.usedQuestions.has(uq2.customPair.id), true, 'Other ID still in usedQuestions');
    assert.ifError(roomManager.clearCustomQuestions(uqRoom.code, 'uq_0').error);
    assert.strictEqual(uqRoom.usedQuestions.has(uq2.customPair.id), false, 'clearCustomQuestions removes IDs from usedQuestions');
    roomManager.persistentCustomQuestions = [];

    // 5. server/index.js registers SIGTERM and SIGINT listeners
    const sigFile = path.join(tmpR9Dir, 'sig_custom.json');
    fs.writeFileSync(sigFile, '[]', 'utf-8');
    const sigOut = execFileSync(process.execPath, ['-e', `
      process.env.PORT = '0';
      process.env.CUSTOM_QUESTIONS_PATH = ${JSON.stringify(sigFile)};
      require('./server/index.js');
      setTimeout(() => {
        console.log(JSON.stringify({
          SIGTERM: process.listenerCount('SIGTERM'),
          SIGINT: process.listenerCount('SIGINT')
        }));
        process.exit(0);
      }, 150);
    `], { cwd: path.join(__dirname, '..'), encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    const sigCounts = JSON.parse(sigOut.trim().split('\n').pop());
    assert.ok(sigCounts.SIGTERM >= 1, 'SIGTERM listener must be registered');
    assert.ok(sigCounts.SIGINT >= 1, 'SIGINT listener must be registered');
  } finally {
    fs.rmSync(tmpR9Dir, { recursive: true, force: true });
  }
}
console.log('✅ Round 9 Commit 1 persistence, dedup, eviction, usedQuestions & shutdown tests verified');

// Round 9 Commit 3: HTTP security headers and 16KB JSON payload limit on server/index.js
{
  const http = require('http');
  const { spawn } = require('child_process');
  const tmpSecDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r9_c3_test_'));
  const secCustomPath = path.join(tmpSecDir, 'custom_questions.json');
  fs.writeFileSync(secCustomPath, '[]', 'utf-8');
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: '0', CUSTOM_QUESTIONS_PATH: secCustomPath },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  try {
    const port = await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error('server/index.js startup timeout')), 8000);
      child.stdout.on('data', (chunk) => {
        out += chunk.toString();
        const m = out.match(/http:\/\/localhost:(\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`server/index.js exited early with ${code}`));
      });
    });

    const reqHttp = (reqPath, opts = {}) => new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, ...opts }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c.toString(); });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      });
      req.on('error', reject);
      if (opts.body) req.write(opts.body);
      req.end();
    });

    const healthRes = await reqHttp('/api/health');
    assert.strictEqual(healthRes.status, 200);
    assert.strictEqual(healthRes.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(healthRes.headers['x-frame-options'], 'DENY');
    assert.strictEqual(healthRes.headers['referrer-policy'], 'no-referrer');
    assert.ok(
      typeof healthRes.headers['content-security-policy'] === 'string' &&
      healthRes.headers['content-security-policy'].includes("default-src 'self'") &&
      healthRes.headers['content-security-policy'].includes("frame-ancestors 'none'"),
      'CSP header must include default-src self and frame-ancestors none'
    );

    const bigBody = JSON.stringify({ pad: 'a'.repeat(20 * 1024) });
    const tooLargeRes = await reqHttp('/api/health', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bigBody) },
      body: bigBody
    });
    assert.strictEqual(tooLargeRes.status, 413, 'Express JSON payload >16KB must return 413');

    // Round 12 Commit 1: HTTP brotli/gzip compression and Cache-Control headers
    const zlib = require('zlib');
    const reqHttpBuf = (reqPath, opts = {}) => new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, ...opts }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on('error', reject);
      if (opts.body) req.write(opts.body);
      req.end();
    });

    assert.strictEqual(healthRes.headers['cache-control'], 'no-store', '/api/health must set Cache-Control: no-store');
    assert.strictEqual(healthRes.headers['content-encoding'], undefined, 'Small /api/health JSON must not be compressed');
    const api404Res = await reqHttpBuf('/api/does-not-exist', {
      headers: { 'Accept-Encoding': 'br, gzip' }
    });
    assert.strictEqual(api404Res.status, 404);
    assert.strictEqual(api404Res.headers['cache-control'], 'no-store', '/api/* 404 must set Cache-Control: no-store');
    assert.strictEqual(api404Res.headers['content-encoding'], undefined, 'Small /api/* 404 must not be compressed');

    const assetsDir = path.join(__dirname, '../client/dist/assets');
    if (fs.existsSync(assetsDir)) {
      const assetFiles = fs.readdirSync(assetsDir);
      const jsFile = assetFiles.find((f) => /^index-.*\.js$/.test(f));
      const cssFile = assetFiles.find((f) => /^index-.*\.css$/.test(f));
      assert.ok(jsFile && cssFile, 'Built JS and CSS assets must exist in client/dist/assets');

      for (const file of [jsFile, cssFile]) {
        const assetPath = `/assets/${file}`;
        const rawRes = await reqHttpBuf(assetPath);
        assert.strictEqual(rawRes.status, 200);
        assert.strictEqual(rawRes.headers['content-encoding'], undefined);
        assert.strictEqual(
          rawRes.headers['cache-control'],
          'public, max-age=31536000, immutable',
          `${assetPath} must be immutably cached`
        );
        assert.ok(
          String(rawRes.headers.vary || '').toLowerCase().includes('accept-encoding'),
          `${assetPath} must include Vary: Accept-Encoding`
        );

        const brRes = await reqHttpBuf(assetPath, { headers: { 'Accept-Encoding': 'gzip, br' } });
        assert.strictEqual(brRes.status, 200);
        assert.strictEqual(brRes.headers['content-encoding'], 'br', `${assetPath} must prefer br over gzip`);
        assert.ok(String(brRes.headers.vary || '').toLowerCase().includes('accept-encoding'));
        assert.strictEqual(brRes.headers['cache-control'], 'public, max-age=31536000, immutable');
        assert.ok(brRes.body.length < rawRes.body.length * 0.5, `${assetPath} br payload should shrink by >50%`);
        assert.ok(zlib.brotliDecompressSync(brRes.body).equals(rawRes.body), `${assetPath} br payload must decompress identically`);

        const gzRes = await reqHttpBuf(assetPath, { headers: { 'Accept-Encoding': 'gzip, br;q=0' } });
        assert.strictEqual(gzRes.status, 200);
        assert.strictEqual(gzRes.headers['content-encoding'], 'gzip', `${assetPath} must fall back to gzip when br;q=0`);
        assert.ok(gzRes.body.length < rawRes.body.length * 0.5, `${assetPath} gzip payload should shrink by >50%`);
        assert.ok(zlib.gunzipSync(gzRes.body).equals(rawRes.body), `${assetPath} gzip payload must decompress identically`);

        const headRes = await reqHttpBuf(assetPath, { method: 'HEAD', headers: { 'Accept-Encoding': 'br, gzip' } });
        assert.strictEqual(headRes.status, 200);
        assert.strictEqual(headRes.headers['content-encoding'], undefined, 'HEAD must not compress');
        assert.strictEqual(headRes.body.length, 0);

        const rangeRes = await reqHttpBuf(assetPath, { headers: { 'Accept-Encoding': 'br, gzip', Range: 'bytes=0-15' } });
        assert.strictEqual(rangeRes.status, 206);
        assert.strictEqual(rangeRes.headers['content-encoding'], undefined, 'Range response must not compress');
        assert.ok(
          String(rangeRes.headers.vary || '').toLowerCase().includes('accept-encoding'),
          `${assetPath}: Range 206 must include Vary: Accept-Encoding`
        );
        assert.ok(rangeRes.body.equals(rawRes.body.subarray(0, 16)), 'Range bytes must match raw slice');
      }

      const rootRaw = await reqHttpBuf('/');
      const rootBr = await reqHttpBuf('/', { headers: { 'Accept-Encoding': 'br, gzip' } });
      assert.strictEqual(rootRaw.status, 200);
      assert.strictEqual(rootRaw.headers['cache-control'], 'no-cache', '/ must set Cache-Control: no-cache');
      assert.strictEqual(rootBr.headers['cache-control'], 'no-cache');
      if (rootRaw.body.length >= 1024) {
        assert.strictEqual(rootBr.headers['content-encoding'], 'br', '/ >= 1KB must compress with br');
        assert.ok(zlib.brotliDecompressSync(rootBr.body).equals(rootRaw.body));
      }

      const spaRes = await reqHttpBuf('/some-spa-route', { headers: { 'Accept-Encoding': 'gzip' } });
      assert.strictEqual(spaRes.status, 200);
      assert.strictEqual(spaRes.headers['cache-control'], 'no-cache', 'SPA fallback must set Cache-Control: no-cache');
      if (rootRaw.body.length >= 1024) {
        assert.strictEqual(spaRes.headers['content-encoding'], 'gzip', 'SPA fallback >= 1KB must compress with gzip');
        assert.ok(zlib.gunzipSync(spaRes.body).equals(rootRaw.body));
      }
      console.log('✅ Round 12 Commit 1 HTTP brotli/gzip compression and Cache-Control headers verified');
    }
  } finally {
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', () => resolve());
      child.kill('SIGTERM');
      setTimeout(() => resolve(), 3000);
    });
    fs.rmSync(tmpSecDir, { recursive: true, force: true });
  }
}
console.log('✅ Round 9 Commit 3 HTTP security headers and 16KB JSON payload limit verified');

// Round 13 B1: coalesced broadcast state (lastBroadcastPhase & pendingBroadcastTimers) cleared on all room deletion paths
{
  const {
    registerSocketHandlers,
    broadcastRoomState,
    clearPendingBroadcasts
  } = require('./socketHandlers');

  const origLobbyGrace = roomManager.lobbyGraceMs;
  const origRoomCleanup = roomManager.roomCleanupMs;
  const origMaxRooms = roomManager.maxRooms;
  const origOnUpdated = roomManager.onRoomUpdated;

  const makeFakeIo = () => {
    const events = [];
    return {
      events,
      to(id) {
        return {
          emit(event, payload) {
            events.push({ id, event, phase: payload && payload.phase });
          }
        };
      }
    };
  };

  const makeFakeSocket = (id) => ({
    id,
    handlers: new Map(),
    on(event, fn) {
      this.handlers.set(event, fn);
    },
    join() {},
    leave() {},
    disconnect() {},
    handshake: { address: '127.0.0.1', headers: {} }
  });

  const makeProbeRoom = (code, phase) => ({
    code,
    phase,
    players: [{ id: `probe_${code}`, name: 'Probe', avatar: '🦊', isConnected: true, isHost: true }],
    hostId: `probe_${code}`,
    settings: { gameMode: 'classic', imposterCount: 1, categoryId: 'all', questionCategoryId: 'all', includeAdultQuestions: false, discussionTime: 90, allowImposterTeammateReveal: true },
    imposterIds: [],
    clueOrder: [],
    clues: [],
    answers: {},
    votes: {},
    readyPlayers: new Set(),
    customQuestions: [],
    guessOptions: [],
    usedWords: new Set(),
    usedQuestions: new Set()
  });

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const assertBroadcastStateCleared = async (label, runDeletion, expectedPhase) => {
    // 1. Verify lastBroadcastPhase is cleared when no coalescing timer is pending
    const origIo = makeFakeIo();
    const { code } = await runDeletion(origIo, false);
    assert.strictEqual(roomManager.rooms.has(code), false, `${label}: room must be deleted`);
    const probeIo = makeFakeIo();
    const probeRoom = makeProbeRoom(code, expectedPhase);
    roomManager.rooms.set(code, probeRoom);
    broadcastRoomState(probeIo, probeRoom);
    const immediateEmits = probeIo.events.length;
    clearPendingBroadcasts(code);
    roomManager.rooms.delete(code);
    assert.ok(immediateEmits > 0, `${label}: lastBroadcastPhase leaked (non-immediate broadcast was coalesced)`);

    // 2. Verify pendingBroadcastTimers is cleared when a 20ms coalescing timer is armed at deletion time
    const pendingIo = makeFakeIo();
    const deletedCodes = [];
    let reinsertedCode = null;
    const unsub = roomManager.onRoomDeleted((c) => {
      deletedCodes.push(c);
      if (reinsertedCode === null) {
        reinsertedCode = c;
        // Reinsert synchronously on deletion so any leaked pending timer would fire against pendingIo
        roomManager.rooms.set(c, makeProbeRoom(c, expectedPhase));
      }
    });
    let pendingResult;
    try {
      pendingResult = await runDeletion(pendingIo, true);
    } finally {
      unsub();
    }
    const pCode = pendingResult.code;
    assert.ok(deletedCodes.includes(pCode), `${label}: onRoomDeleted hook must fire with deleted code`);
    assert.strictEqual(reinsertedCode, pCode, `${label}: expected first deleted room to match target code`);
    const emitsAtDelete = pendingIo.events.length;
    await wait(45);
    assert.strictEqual(
      pendingIo.events.length,
      emitsAtDelete,
      `${label}: pendingBroadcastTimers leaked and fired stale emit after room deletion`
    );
    const freshIo = makeFakeIo();
    broadcastRoomState(freshIo, roomManager.rooms.get(pCode));
    assert.ok(freshIo.events.length > 0, `${label}: lastBroadcastPhase must also be cleared when deleting with pending timer`);
    clearPendingBroadcasts(pCode);
    roomManager.rooms.delete(pCode);
  };

  try {
    // Idempotent onRoomDeleted listener registration across repeated registerSocketHandlers calls
    const baseListenerCount = roomManager.onRoomDeletedListeners.size;
    assert.ok(baseListenerCount >= 1, 'socketHandlers must register clearPendingBroadcasts via onRoomDeleted on load');
    registerSocketHandlers(makeFakeIo(), makeFakeSocket('r13_idemp_1'));
    registerSocketHandlers(makeFakeIo(), makeFakeSocket('r13_idemp_2'));
    registerSocketHandlers(makeFakeIo(), makeFakeSocket('r13_idemp_3'));
    assert.strictEqual(
      roomManager.onRoomDeletedListeners.size,
      baseListenerCount,
      'Repeated registerSocketHandlers calls must not accumulate duplicate onRoomDeleted listeners'
    );

    const customDeleted = [];
    const unsubCustom = roomManager.onRoomDeleted((c) => customDeleted.push(c));
    const customRoom = roomManager.createRoom('r13_unsub_h', 'UnsubHost', '🦊');
    const customCode = customRoom.code;
    roomManager.leaveRoom('r13_unsub_h', { explicit: true });
    assert.deepStrictEqual(customDeleted, [customCode], 'onRoomDeleted listener must fire on explicit leave deletion');
    unsubCustom();
    const customRoom2 = roomManager.createRoom('r13_unsub_h2', 'UnsubHost2', '🐱');
    roomManager.leaveRoom('r13_unsub_h2', { explicit: true });
    assert.deepStrictEqual(customDeleted, [customCode], 'Unsubscribed onRoomDeleted listener must not fire again');

    // Path 1: scheduleRoomCleanup (30m empty-room expiry in lobby)
    await assertBroadcastStateCleared('scheduleRoomCleanup-lobby', async (io, armPending) => {
      roomManager.roomCleanupMs = 5;
      const r = roomManager.createRoom('r13_lobby_1', 'LobbyHost', '🦊');
      const code = r.code;
      broadcastRoomState(io, r, { immediate: true });
      const leaveRes = roomManager.leaveRoom('r13_lobby_1');
      assert.strictEqual(leaveRes.deleted, false);
      broadcastRoomState(io, leaveRes.room, { immediate: true });
      if (armPending) {
        broadcastRoomState(io, leaveRes.room);
      }
      await wait(40);
      return { code, room: r };
    }, 'lobby');

    // Path 2: scheduleRoomCleanup (5m empty-room expiry in active game)
    await assertBroadcastStateCleared('scheduleRoomCleanup', async (io, armPending) => {
      roomManager.roomCleanupMs = 5;
      const r = roomManager.createRoom('r13_game_1', 'P1', '🦊');
      const code = r.code;
      roomManager.joinRoom(code, 'r13_game_2', 'P2', '🐱');
      roomManager.joinRoom(code, 'r13_game_3', 'P3', '🐶');
      const started = roomManager.startGame(code, 'r13_game_1');
      assert.ifError(started.error);
      broadcastRoomState(io, started.room, { immediate: true });
      roomManager.leaveRoom('r13_game_1');
      roomManager.leaveRoom('r13_game_2');
      roomManager.leaveRoom('r13_game_3');
      if (armPending) {
        broadcastRoomState(io, started.room);
      }
      await wait(40);
      return { code, room: started.room };
    }, 'role_reveal');

    // Path 3: evictRoom (MAX_ROOMS eviction)
    await assertBroadcastStateCleared('evictRoom', async (io, armPending) => {
      const savedRooms = new Map(roomManager.rooms);
      roomManager.rooms.clear();
      try {
        roomManager.maxRooms = 1;
        const r1 = roomManager.createRoom('r13_ev_1', 'Ev1', '🦊');
        const code1 = r1.code;
        roomManager.joinRoom(code1, 'r13_ev_2', 'Ev2', '🐱');
        roomManager.joinRoom(code1, 'r13_ev_3', 'Ev3', '🐶');
        const started = roomManager.startGame(code1, 'r13_ev_1');
        assert.ifError(started.error);
        broadcastRoomState(io, started.room, { immediate: true });
        roomManager.leaveRoom('r13_ev_1');
        roomManager.leaveRoom('r13_ev_2');
        roomManager.leaveRoom('r13_ev_3');
        if (armPending) {
          broadcastRoomState(io, started.room);
        }
        // Creating a second room evicts r1 synchronously via evictRoom(code1)
        const r2 = roomManager.createRoom('r13_ev_new', 'EvNew', '🐼');
        roomManager.leaveRoom('r13_ev_new', { explicit: true });
        clearPendingBroadcasts(r2.code);
        return { code: code1, room: started.room };
      } finally {
        const kept = new Map(roomManager.rooms);
        for (const [k, v] of savedRooms.entries()) {
          if (!kept.has(k)) roomManager.rooms.set(k, v);
        }
      }
    }, 'role_reveal');
  } finally {
    roomManager.lobbyGraceMs = origLobbyGrace;
    roomManager.roomCleanupMs = origRoomCleanup;
    roomManager.maxRooms = origMaxRooms;
    roomManager.setOnRoomUpdated(origOnUpdated);
    clearPendingBroadcasts();
  }
}
console.log('✅ Round 13 B1 coalesced broadcast cleanup on all room deletion paths verified');

// Round 13 B2 & B3: preserve Vary: Accept-Encoding on 304 and guard res.headersSent in httpCompressionMiddleware
{
  const http = require('http');
  const vm = require('vm');
  const zlib = require('zlib');
  const express = require('express');
  const cors = require('cors');

  const indexSrc = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const startIdx = indexSrc.indexOf('const MIN_COMPRESS_BYTES = 1024;');
  const endIdx = indexSrc.indexOf('// Apply HTTP security headers');
  assert.ok(startIdx !== -1 && endIdx !== -1, 'Could not extract httpCompressionMiddleware from server/index.js');
  const snippet = indexSrc.slice(startIdx, endIdx) + '\nmodule.exports = { httpCompressionMiddleware };';
  const sandbox = { zlib, Buffer, module: { exports: {} } };
  vm.runInNewContext(snippet, sandbox);
  const { httpCompressionMiddleware } = sandbox.module.exports;

  const tmpStaticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r13_b2_static_'));
  const htmlBody = '<!doctype html><html><body>' + 'hello '.repeat(300) + '</body></html>';
  const jsBody = 'console.log("' + 'x'.repeat(2048) + '");\n';
  const cssBody = 'body { color: #fff; }\n'.repeat(100);
  // Minimal valid 1x1 PNG bytes
  const pngBytes = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
  );
  const icoBytes = Buffer.alloc(128, 0x00);
  const binBytes = Buffer.alloc(2048, 0xab);
  fs.writeFileSync(path.join(tmpStaticDir, 'index.html'), htmlBody, 'utf8');
  fs.writeFileSync(path.join(tmpStaticDir, 'app.js'), jsBody, 'utf8');
  fs.writeFileSync(path.join(tmpStaticDir, 'style.css'), cssBody, 'utf8');
  fs.writeFileSync(path.join(tmpStaticDir, 'pixel.png'), pngBytes);
  fs.writeFileSync(path.join(tmpStaticDir, 'favicon.ico'), icoBytes);
  fs.writeFileSync(path.join(tmpStaticDir, 'blob.bin'), binBytes);

  const app = express();
  app.use(httpCompressionMiddleware);
  app.use(cors({ origin: true }));

  const bigJson = { data: 'compressible-'.repeat(150) };
  app.get('/json-big', (req, res) => res.json(bigJson));
  app.get('/json-small', (req, res) => res.json({ ok: true }));
  app.get('/bare-304', (req, res) => res.status(304).end());
  app.get('/override-to-png-304', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Type', 'image/png');
    res.removeHeader('Content-Type');
    res.status(304).end();
  });
  app.get('/removed-ct-200', (req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.removeHeader('Content-Type');
    res.statusCode = 200;
    res.end('ok');
  });
  app.get('/no-transform', (req, res) => {
    res.setHeader('Cache-Control', 'no-transform');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('a'.repeat(2048));
  });

  const routeErrors = {};
  app.get('/write-after-writehead', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    try {
      res.write('hello world');
      res.end();
      routeErrors.writeAfterWriteHead = null;
    } catch (err) {
      routeErrors.writeAfterWriteHead = err;
      try { res.socket && res.socket.destroy(); } catch {}
    }
  });
  app.get('/end-after-flush', (req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.flushHeaders();
    try {
      res.end('hello world');
      routeErrors.endAfterFlush = null;
    } catch (err) {
      routeErrors.endAfterFlush = err;
      try { res.socket && res.socket.destroy(); } catch {}
    }
  });
  app.get('/end-304-after-writehead', (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.writeHead(304);
    try {
      res.end();
      routeErrors.end304AfterWriteHead = null;
    } catch (err) {
      routeErrors.end304AfterWriteHead = err;
      try { res.socket && res.socket.destroy(); } catch {}
    }
  });

  app.use(express.static(tmpStaticDir));
  app.get('/spa/*', (req, res) => {
    res.sendFile(path.join(tmpStaticDir, 'index.html'), { cacheControl: false });
  });

  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;

  const reqBuf = (urlPath, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method, agent: false, headers: { Connection: 'close', ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.end();
  });

  const hasVaryToken = (varyHeader, token) =>
    typeof varyHeader === 'string' &&
    varyHeader.split(',').some((t) => t.trim().toLowerCase() === token.toLowerCase());

  try {
    // B2: Compressible static files (with and without Origin, with and without Accept-Encoding)
    for (const staticPath of ['/', '/app.js']) {
      const r200 = await reqBuf(staticPath, { 'Accept-Encoding': 'br', Origin: 'http://localhost:3000' });
      assert.strictEqual(r200.status, 200);
      assert.strictEqual(r200.headers['content-encoding'], 'br');
      assert.ok(String(r200.headers.etag).startsWith('W/'), `${staticPath}: strong ETag must rewrite to weak W/`);
      assert.ok(hasVaryToken(r200.headers.vary, 'Origin') && hasVaryToken(r200.headers.vary, 'Accept-Encoding'));

      const r304 = await reqBuf(staticPath, {
        'Accept-Encoding': 'br',
        Origin: 'http://localhost:3000',
        'If-None-Match': r200.headers.etag
      });
      assert.strictEqual(r304.status, 304, `${staticPath}: matching ETag must return 304`);
      assert.ok(hasVaryToken(r304.headers.vary, 'Origin'), `${staticPath}: 304 must preserve Vary: Origin`);
      assert.ok(hasVaryToken(r304.headers.vary, 'Accept-Encoding'), `${staticPath}: 304 must preserve Vary: Accept-Encoding`);

      const r304NoAe = await reqBuf(staticPath, { 'If-None-Match': r200.headers.etag });
      assert.strictEqual(r304NoAe.status, 304);
      assert.ok(hasVaryToken(r304NoAe.headers.vary, 'Accept-Encoding'), `${staticPath}: 304 without Accept-Encoding must still set Vary: Accept-Encoding`);

      const headRes = await reqBuf(staticPath, { 'Accept-Encoding': 'br', Origin: 'http://localhost:3000' }, 'HEAD');
      assert.strictEqual(headRes.status, 200);
      assert.strictEqual(headRes.headers['content-encoding'], undefined);
      assert.strictEqual(headRes.body.length, 0);
      assert.ok(hasVaryToken(headRes.headers.vary, 'Origin'), `${staticPath}: HEAD 200 must preserve Vary: Origin`);
      assert.ok(hasVaryToken(headRes.headers.vary, 'Accept-Encoding'), `${staticPath}: HEAD 200 must include Vary: Accept-Encoding`);

      const rangeRes = await reqBuf(staticPath, { 'Accept-Encoding': 'br', Range: 'bytes=0-15' });
      assert.strictEqual(rangeRes.status, 206);
      assert.strictEqual(rangeRes.headers['content-encoding'], undefined);
      assert.ok(
        hasVaryToken(rangeRes.headers.vary, 'Accept-Encoding'),
        `${staticPath}: Range 206 must include Vary: Accept-Encoding`
      );
    }

    // Round 14 Bug 2: HEAD 200 & 304 on compressible static, SPA fallback, and API JSON vs incompressible assets
    for (const staticPath of ['/', '/app.js', '/style.css', '/spa/deep-link']) {
      const getUncomp = await reqBuf(staticPath, { Origin: 'http://localhost:3000' });
      assert.strictEqual(getUncomp.status, 200);

      for (const aeHeaders of [
        { 'Accept-Encoding': 'br', Origin: 'http://localhost:3000' },
        { Origin: 'http://localhost:3000' },
        { 'Accept-Encoding': 'br' }
      ]) {
        const h200 = await reqBuf(staticPath, aeHeaders, 'HEAD');
        assert.strictEqual(h200.status, 200, `${staticPath}: HEAD 200`);
        assert.strictEqual(h200.headers['content-encoding'], undefined, `${staticPath}: HEAD must not set Content-Encoding`);
        assert.strictEqual(h200.body.length, 0, `${staticPath}: HEAD body must be 0 bytes`);
        assert.strictEqual(h200.headers.etag, getUncomp.headers.etag, `${staticPath}: HEAD ETag must match uncompressed GET`);
        assert.ok(hasVaryToken(h200.headers.vary, 'Accept-Encoding'), `${staticPath}: HEAD 200 must emit Vary: Accept-Encoding`);
        if (aeHeaders.Origin) {
          assert.ok(hasVaryToken(h200.headers.vary, 'Origin'), `${staticPath}: HEAD 200 must preserve Vary: Origin`);
        }

        const h304 = await reqBuf(staticPath, { ...aeHeaders, 'If-None-Match': getUncomp.headers.etag }, 'HEAD');
        assert.strictEqual(h304.status, 304, `${staticPath}: HEAD 304`);
        assert.strictEqual(h304.headers['content-encoding'], undefined, `${staticPath}: HEAD 304 must not set Content-Encoding`);
        assert.strictEqual(h304.body.length, 0, `${staticPath}: HEAD 304 body must be 0 bytes`);
        assert.ok(hasVaryToken(h304.headers.vary, 'Accept-Encoding'), `${staticPath}: HEAD 304 must emit Vary: Accept-Encoding`);
        if (aeHeaders.Origin) {
          assert.ok(hasVaryToken(h304.headers.vary, 'Origin'), `${staticPath}: HEAD 304 must preserve Vary: Origin`);
        }
      }
    }

    // B2: Compressible Express res.json() (>=1024B and <1024B)
    for (const jsonPath of ['/json-big', '/json-small']) {
      const r200 = await reqBuf(jsonPath, { 'Accept-Encoding': 'br' });
      assert.strictEqual(r200.status, 200);
      assert.ok(hasVaryToken(r200.headers.vary, 'Accept-Encoding'), `${jsonPath}: 200 must vary on Accept-Encoding`);
      if (jsonPath === '/json-big') {
        assert.strictEqual(r200.headers['content-encoding'], 'br');
      } else {
        assert.strictEqual(r200.headers['content-encoding'], undefined);
      }
      const r304 = await reqBuf(jsonPath, { 'Accept-Encoding': 'br', 'If-None-Match': r200.headers.etag });
      assert.strictEqual(r304.status, 304);
      assert.ok(hasVaryToken(r304.headers.vary, 'Accept-Encoding'), `${jsonPath}: 304 must preserve Vary: Accept-Encoding`);

      const h200 = await reqBuf(jsonPath, { 'Accept-Encoding': 'br', Origin: 'http://localhost:3000' }, 'HEAD');
      assert.strictEqual(h200.status, 200);
      assert.strictEqual(h200.headers['content-encoding'], undefined, `${jsonPath}: HEAD 200 must not set Content-Encoding`);
      assert.strictEqual(h200.body.length, 0, `${jsonPath}: HEAD 200 body must be 0 bytes`);
      assert.ok(hasVaryToken(h200.headers.vary, 'Origin'), `${jsonPath}: HEAD 200 must preserve Vary: Origin`);
      assert.ok(hasVaryToken(h200.headers.vary, 'Accept-Encoding'), `${jsonPath}: HEAD 200 must emit Vary: Accept-Encoding`);

      const h304 = await reqBuf(jsonPath, { 'Accept-Encoding': 'br', Origin: 'http://localhost:3000', 'If-None-Match': h200.headers.etag }, 'HEAD');
      assert.strictEqual(h304.status, 304);
      assert.strictEqual(h304.headers['content-encoding'], undefined, `${jsonPath}: HEAD 304 must not set Content-Encoding`);
      assert.strictEqual(h304.body.length, 0, `${jsonPath}: HEAD 304 body must be 0 bytes`);
      assert.ok(hasVaryToken(h304.headers.vary, 'Origin'), `${jsonPath}: HEAD 304 must preserve Vary: Origin`);
      assert.ok(hasVaryToken(h304.headers.vary, 'Accept-Encoding'), `${jsonPath}: HEAD 304 must emit Vary: Accept-Encoding`);
    }

    // B2: Incompressible static binaries (.png, .ico, .bin) must NOT add Vary: Accept-Encoding on GET or HEAD 200/304
    for (const binPath of ['/pixel.png', '/favicon.ico', '/blob.bin']) {
      const r200 = await reqBuf(binPath, { 'Accept-Encoding': 'br' });
      assert.strictEqual(r200.status, 200);
      assert.strictEqual(r200.headers['content-encoding'], undefined);
      assert.ok(!hasVaryToken(r200.headers.vary, 'Accept-Encoding'), `${binPath}: 200 binary must not vary on Accept-Encoding`);
      const r304 = await reqBuf(binPath, { 'Accept-Encoding': 'br', 'If-None-Match': r200.headers.etag });
      assert.strictEqual(r304.status, 304);
      assert.ok(!hasVaryToken(r304.headers.vary, 'Accept-Encoding'), `${binPath}: 304 binary must not vary on Accept-Encoding`);

      const h200 = await reqBuf(binPath, { 'Accept-Encoding': 'br' }, 'HEAD');
      assert.strictEqual(h200.status, 200);
      assert.strictEqual(h200.headers['content-encoding'], undefined);
      assert.strictEqual(h200.body.length, 0);
      assert.ok(!hasVaryToken(h200.headers.vary, 'Accept-Encoding'), `${binPath}: HEAD 200 binary must not vary on Accept-Encoding`);
      const h304 = await reqBuf(binPath, { 'Accept-Encoding': 'br', 'If-None-Match': r200.headers.etag }, 'HEAD');
      assert.strictEqual(h304.status, 304);
      assert.strictEqual(h304.headers['content-encoding'], undefined);
      assert.strictEqual(h304.body.length, 0);
      assert.ok(!hasVaryToken(h304.headers.vary, 'Accept-Encoding'), `${binPath}: HEAD 304 binary must not vary on Accept-Encoding`);
    }

    // B2: Edge cases (bare 304, overwritten Content-Type before 304, removed Content-Type on 200, no-transform)
    const bare304 = await reqBuf('/bare-304', { 'Accept-Encoding': 'br' });
    assert.strictEqual(bare304.status, 304);
    assert.ok(!hasVaryToken(bare304.headers.vary, 'Accept-Encoding'), 'Bare 304 without Content-Type must not add Vary: Accept-Encoding');

    const override304 = await reqBuf('/override-to-png-304', { 'Accept-Encoding': 'br' });
    assert.strictEqual(override304.status, 304);
    assert.ok(!hasVaryToken(override304.headers.vary, 'Accept-Encoding'), '304 whose latest Content-Type was image/png must not add Vary: Accept-Encoding');

    const removedCt200 = await reqBuf('/removed-ct-200', { 'Accept-Encoding': 'br' });
    assert.strictEqual(removedCt200.status, 200);
    assert.ok(!hasVaryToken(removedCt200.headers.vary, 'Accept-Encoding'), 'Non-304 response with Content-Type removed must not fall back to lastContentType');

    const noTransform = await reqBuf('/no-transform', { 'Accept-Encoding': 'br' });
    assert.strictEqual(noTransform.status, 200);
    assert.strictEqual(noTransform.headers['content-encoding'], undefined, 'no-transform must skip compression');

    // B3: headersSent === true must never throw ERR_HTTP_HEADERS_SENT
    const wRes = await reqBuf('/write-after-writehead', { 'Accept-Encoding': 'br' });
    assert.strictEqual(routeErrors.writeAfterWriteHead, null, 'writeHead + write must not throw ERR_HTTP_HEADERS_SENT');
    assert.strictEqual(wRes.status, 200);
    assert.strictEqual(wRes.body.toString('utf8'), 'hello world');

    const fRes = await reqBuf('/end-after-flush', { 'Accept-Encoding': 'br' });
    assert.strictEqual(routeErrors.endAfterFlush, null, 'flushHeaders + end must not throw ERR_HTTP_HEADERS_SENT');
    assert.strictEqual(fRes.status, 200);
    assert.strictEqual(fRes.body.toString('utf8'), 'hello world');

    const r304Wh = await reqBuf('/end-304-after-writehead', { 'Accept-Encoding': 'br' });
    assert.strictEqual(routeErrors.end304AfterWriteHead, null, 'writeHead(304) + end must not throw ERR_HTTP_HEADERS_SENT');
    assert.strictEqual(r304Wh.status, 304);
  } finally {
    if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
    await new Promise((resolve) => srv.close(resolve));
    fs.rmSync(tmpStaticDir, { recursive: true, force: true });
  }
}
console.log('✅ Round 13 B2 (304 Vary: Accept-Encoding), B3 (headersSent guard) & Round 14 Bug 2 (HEAD Vary: Accept-Encoding) verified');

// Round 14 Bug 1: createRoom accounts for vacated solo room before maxRooms cap and eviction
{
  const savedRooms = new Map(roomManager.rooms);
  const savedSocketToRoom = new Map(roomManager.socketToRoom);
  const savedMaxRooms = roomManager.maxRooms;
  const savedLobbyGrace = roomManager.lobbyGraceMs;
  const savedRoomCleanup = roomManager.roomCleanupMs;
  const clearAllTempRooms = () => {
    for (const code of Array.from(roomManager.rooms.keys())) {
      if (!savedRooms.has(code)) {
        roomManager.evictRoom(code);
      }
    }
  };

  try {
    roomManager.rooms.clear();
    roomManager.socketToRoom.clear();

    // 1A: Solo host in lobby at maxRooms=1 succeeds and deletes old room
    roomManager.maxRooms = 1;
    const r1aFirst = roomManager.createRoom('r14_1a_host', 'SoloA', '🦊');
    const code1aFirst = r1aFirst.code;
    const r1aSecond = roomManager.createRoom('r14_1a_host', 'SoloA', '🦊');
    assert.notStrictEqual(r1aSecond.code, code1aFirst, '1A: should create a new room code');
    assert.strictEqual(roomManager.rooms.has(code1aFirst), false, '1A: vacated solo lobby must be deleted');
    assert.strictEqual(roomManager.rooms.size, 1, '1A: total rooms must remain at maxRooms (1)');
    assert.strictEqual(roomManager.socketToRoom.get('r14_1a_host'), r1aSecond.code, '1A: socket must map to new room');
    roomManager.evictRoom(r1aSecond.code);

    // 1B: Solo host at maxRooms=2 does NOT evict an unrelated 0-connected reconnectable in-game room
    roomManager.maxRooms = 2;
    roomManager.roomCleanupMs = 60000;
    const rGame = roomManager.createRoom('r14_1b_g1', 'G1', '🐶');
    const gameCode = rGame.code;
    roomManager.joinRoom(gameCode, 'r14_1b_g2', 'G2', '🐱');
    roomManager.joinRoom(gameCode, 'r14_1b_g3', 'G3', '🐼');
    const started1b = roomManager.startGame(gameCode, 'r14_1b_g1');
    assert.ifError(started1b.error);
    const g1Token = rGame.players.find(p => p.id === 'r14_1b_g1').reconnectToken;
    roomManager.leaveRoom('r14_1b_g1');
    roomManager.leaveRoom('r14_1b_g2');
    roomManager.leaveRoom('r14_1b_g3');
    assert.strictEqual(roomManager.rooms.has(gameCode), true, '1B: disconnected in-game room remains reconnectable');

    const rSolo = roomManager.createRoom('r14_1b_solo', 'SoloB', '🦊');
    const soloCode = rSolo.code;
    assert.strictEqual(roomManager.rooms.size, 2);
    const rSoloNext = roomManager.createRoom('r14_1b_solo', 'SoloB', '🦊');
    assert.strictEqual(roomManager.rooms.has(gameCode), true, '1B: unrelated reconnectable in-game room must NOT be evicted');
    assert.strictEqual(roomManager.rooms.has(soloCode), false, '1B: old solo lobby must be deleted');
    assert.strictEqual(roomManager.rooms.has(rSoloNext.code), true, '1B: new room must exist');
    assert.strictEqual(roomManager.rooms.size, 2, '1B: total rooms should stay at 2');
    const rejoin1b = roomManager.joinRoom(gameCode, 'r14_1b_g1_back', 'G1', '🐶', g1Token);
    assert.ifError(rejoin1b.error);
    assert.strictEqual(rejoin1b.reconnected, true, '1B: unrelated in-game room remains reconnectable');
    roomManager.evictRoom(gameCode);
    roomManager.evictRoom(rSoloNext.code);

    // 1C: Non-solo host (2 connected players) at maxRooms=1 is rejected without leaving current room
    roomManager.maxRooms = 1;
    const r1c = roomManager.createRoom('r14_1c_host', 'HostC', '🦊');
    roomManager.joinRoom(r1c.code, 'r14_1c_p2', 'GuestC', '🐱');
    assert.throws(
      () => roomManager.createRoom('r14_1c_host', 'HostC', '🦊'),
      /Server room limit reached/,
      '1C: non-solo host at maxRooms=1 must be rejected'
    );
    assert.strictEqual(roomManager.rooms.has(r1c.code), true, '1C: current room must remain');
    assert.strictEqual(roomManager.socketToRoom.get('r14_1c_host'), r1c.code, '1C: host must remain mapped to current room');
    assert.strictEqual(r1c.players.length, 2, '1C: host must remain in current room');

    // Outsider (not in any room) at maxRooms=1 is still rejected
    assert.throws(
      () => roomManager.createRoom('r14_outsider', 'Outsider', '🦁'),
      /Server room limit reached/,
      'Outsider at maxRooms=1 must still be rejected'
    );
    roomManager.evictRoom(r1c.code);

    // 1D: Lobby host with a disconnected player holding a pending grace timer is rejected without leaving
    roomManager.lobbyGraceMs = 60000;
    const r1d = roomManager.createRoom('r14_1d_host', 'HostD', '🦊');
    roomManager.joinRoom(r1d.code, 'r14_1d_p2', 'GuestD', '🐱');
    roomManager.leaveRoom('r14_1d_p2'); // transient disconnect starts lobby grace timer
    assert.throws(
      () => roomManager.createRoom('r14_1d_host', 'HostD', '🦊'),
      /Server room limit reached/,
      '1D: lobby host with grace-timer peer must be rejected (leaveRoom keeps room)'
    );
    assert.strictEqual(roomManager.rooms.has(r1d.code), true, '1D: room must remain');
    assert.strictEqual(roomManager.socketToRoom.get('r14_1d_host'), r1d.code, '1D: host must remain in room');
    roomManager.evictRoom(r1d.code);

    // 1E: Solo remaining player in-game (all others explicitly left) at maxRooms=1 succeeds
    const r1e = roomManager.createRoom('r14_1e_h', 'H1E', '🦊');
    const code1e = r1e.code;
    roomManager.joinRoom(code1e, 'r14_1e_p2', 'P2E', '🐱');
    roomManager.joinRoom(code1e, 'r14_1e_p3', 'P3E', '🐶');
    assert.ifError(roomManager.startGame(code1e, 'r14_1e_h').error);
    roomManager.leaveRoom('r14_1e_p2', { explicit: true });
    roomManager.leaveRoom('r14_1e_p3', { explicit: true });
    const r1eNext = roomManager.createRoom('r14_1e_h', 'H1E', '🦊');
    assert.strictEqual(roomManager.rooms.has(code1e), false, '1E: vacated solo in-game room must be deleted');
    assert.strictEqual(roomManager.rooms.size, 1, '1E: total rooms must stay at 1');
    roomManager.evictRoom(r1eNext.code);

    // 1F: In-game host with a disconnected reconnectable peer at maxRooms=1 is rejected without leaving
    const r1f = roomManager.createRoom('r14_1f_h', 'H1F', '🦊');
    const code1f = r1f.code;
    roomManager.joinRoom(code1f, 'r14_1f_p2', 'P2F', '🐱');
    roomManager.joinRoom(code1f, 'r14_1f_p3', 'P3F', '🐶');
    assert.ifError(roomManager.startGame(code1f, 'r14_1f_h').error);
    roomManager.leaveRoom('r14_1f_p2', { explicit: true });
    roomManager.leaveRoom('r14_1f_p3'); // transient disconnect retains reconnectToken
    assert.throws(
      () => roomManager.createRoom('r14_1f_h', 'H1F', '🦊'),
      /Server room limit reached/,
      '1F: in-game host with reconnectable peer must be rejected (leaveRoom keeps room)'
    );
    assert.strictEqual(roomManager.rooms.has(code1f), true, '1F: room must remain');
    assert.strictEqual(roomManager.socketToRoom.get('r14_1f_h'), code1f, '1F: host must remain in room');
    roomManager.evictRoom(code1f);

    // 1G: Solo in-game host at maxRooms=2 does NOT evict an unrelated 0-connected reconnectable room
    roomManager.maxRooms = 2;
    const r1gUnrel = roomManager.createRoom('r14_1g_u1', 'U1', '🐶');
    const unrelCode = r1gUnrel.code;
    roomManager.joinRoom(unrelCode, 'r14_1g_u2', 'U2', '🐱');
    roomManager.joinRoom(unrelCode, 'r14_1g_u3', 'U3', '🐼');
    assert.ifError(roomManager.startGame(unrelCode, 'r14_1g_u1').error);
    roomManager.leaveRoom('r14_1g_u1');
    roomManager.leaveRoom('r14_1g_u2');
    roomManager.leaveRoom('r14_1g_u3');

    const r1gSolo = roomManager.createRoom('r14_1g_h', 'H1G', '🦊');
    const soloGameCode = r1gSolo.code;
    roomManager.joinRoom(soloGameCode, 'r14_1g_p2', 'P2G', '🐱');
    roomManager.joinRoom(soloGameCode, 'r14_1g_p3', 'P3G', '🐶');
    assert.ifError(roomManager.startGame(soloGameCode, 'r14_1g_h').error);
    roomManager.leaveRoom('r14_1g_p2', { explicit: true });
    roomManager.leaveRoom('r14_1g_p3', { explicit: true });

    const r1gNext = roomManager.createRoom('r14_1g_h', 'H1G', '🦊');
    assert.strictEqual(roomManager.rooms.has(unrelCode), true, '1G: unrelated reconnectable room must NOT be evicted');
    assert.strictEqual(roomManager.rooms.has(soloGameCode), false, '1G: vacated solo in-game room must be deleted');
    assert.strictEqual(roomManager.rooms.size, 2, '1G: total rooms must stay at 2');
    roomManager.evictRoom(unrelCode);
    roomManager.evictRoom(r1gNext.code);
  } finally {
    clearAllTempRooms();
    roomManager.rooms.clear();
    for (const [k, v] of savedRooms.entries()) roomManager.rooms.set(k, v);
    roomManager.socketToRoom.clear();
    for (const [k, v] of savedSocketToRoom.entries()) roomManager.socketToRoom.set(k, v);
    roomManager.maxRooms = savedMaxRooms;
    roomManager.lobbyGraceMs = savedLobbyGrace;
    roomManager.roomCleanupMs = savedRoomCleanup;
  }
}
console.log('✅ Round 14 Bug 1 (createRoom solo-room vacancy before maxRooms cap/eviction) verified');

// Round 15 Bug 1: always emit Vary: Origin on dynamic CORS responses (including disallowed Origin)
{
  const http = require('http');
  const vm = require('vm');
  const zlib = require('zlib');
  const express = require('express');
  const cors = require('cors');
  const { spawn } = require('child_process');

  const indexSrc = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const corsHelperStart = indexSrc.indexOf('function isPrivateOrLocalHostname(');
  const corsHelperEnd = indexSrc.indexOf('function parseTrustProxy(');
  const compStart = indexSrc.indexOf('const MIN_COMPRESS_BYTES = 1024;');
  const compEnd = indexSrc.indexOf('// Apply HTTP security headers');
  const corsUseStart = indexSrc.indexOf('// Restrict CORS to configured CORS_ORIGIN');
  const corsUseEnd = indexSrc.indexOf("app.use(express.json(");
  assert.ok(
    corsHelperStart !== -1 && corsHelperEnd !== -1 &&
    compStart !== -1 && compEnd !== -1 &&
    corsUseStart !== -1 && corsUseEnd !== -1,
    'Could not extract CORS and compression middleware from server/index.js'
  );

  const countVaryTokens = (varyHeader, token) => {
    if (typeof varyHeader !== 'string') return 0;
    return varyHeader
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t === token.toLowerCase())
      .length;
  };

  const reqOnce = (port, urlPath, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method, agent: false, headers: { Connection: 'close', ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.end();
  });

  // Part A: extracted real middleware with immutable /assets/* and index.html
  const tmpCorsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r15_cors_static_'));
  const tmpAssetsDir = path.join(tmpCorsDir, 'assets');
  fs.mkdirSync(tmpAssetsDir);
  fs.writeFileSync(path.join(tmpCorsDir, 'index.html'), '<!doctype html><html><body>' + 'a'.repeat(1500) + '</body></html>', 'utf8');
  fs.writeFileSync(path.join(tmpAssetsDir, 'app.js'), 'console.log("' + 'x'.repeat(2048) + '");\n', 'utf8');
  fs.writeFileSync(path.join(tmpAssetsDir, 'style.css'), 'body { color: #fff; }\n'.repeat(100), 'utf8');

  const app = express();
  const sandbox = {
    zlib,
    Buffer,
    URL,
    process: { env: {} },
    app,
    cors,
    module: { exports: {} }
  };
  const extracted =
    indexSrc.slice(corsHelperStart, corsHelperEnd) + '\n' +
    indexSrc.slice(compStart, compEnd) + '\n' +
    'app.use(httpCompressionMiddleware);\n' +
    indexSrc.slice(corsUseStart, corsUseEnd) + '\n' +
    'module.exports = { isAllowedOrigin };';
  vm.runInNewContext(extracted, sandbox);

  app.use(
    express.static(tmpCorsDir, {
      setHeaders: (res, filePath) => {
        const relToAssets = path.relative(tmpAssetsDir, filePath);
        if (relToAssets && !relToAssets.startsWith('..') && !path.isAbsolute(relToAssets)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (path.basename(filePath) === 'index.html') {
          res.setHeader('Cache-Control', 'no-cache');
        }
      }
    })
  );

  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const staticPort = srv.address().port;

  let child = null;
  try {
    for (const target of ['/', '/assets/app.js', '/assets/style.css']) {
      for (const method of ['GET', 'HEAD']) {
        const evil = await reqOnce(staticPort, target, {
          Origin: 'https://evil.example',
          'Accept-Encoding': 'br'
        }, method);
        assert.strictEqual(evil.status, 200, `${method} ${target} disallowed Origin status`);
        assert.strictEqual(evil.headers['access-control-allow-origin'], undefined, `${method} ${target} must omit ACAO for disallowed Origin`);
        assert.strictEqual(countVaryTokens(evil.headers.vary, 'Origin'), 1, `${method} ${target} disallowed Origin must emit single Vary: Origin (got: ${evil.headers.vary})`);
        assert.strictEqual(countVaryTokens(evil.headers.vary, 'Accept-Encoding'), 1, `${method} ${target} disallowed Origin must emit single Vary: Accept-Encoding (got: ${evil.headers.vary})`);
        if (target.startsWith('/assets/')) {
          assert.strictEqual(evil.headers['cache-control'], 'public, max-age=31536000, immutable');
        }

        const allowed = await reqOnce(staticPort, target, {
          Origin: 'http://localhost:3000',
          'Accept-Encoding': 'br'
        }, method);
        assert.strictEqual(allowed.status, 200, `${method} ${target} allowed Origin status`);
        assert.strictEqual(allowed.headers['access-control-allow-origin'], 'http://localhost:3000', `${method} ${target} must reflect allowed Origin`);
        assert.strictEqual(countVaryTokens(allowed.headers.vary, 'Origin'), 1, `${method} ${target} allowed Origin must emit single Vary: Origin (got: ${allowed.headers.vary})`);
        assert.strictEqual(countVaryTokens(allowed.headers.vary, 'Accept-Encoding'), 1, `${method} ${target} allowed Origin must emit single Vary: Accept-Encoding (got: ${allowed.headers.vary})`);

        const noOrigin = await reqOnce(staticPort, target, {
          'Accept-Encoding': 'br'
        }, method);
        assert.strictEqual(noOrigin.status, 200, `${method} ${target} no Origin status`);
        assert.strictEqual(noOrigin.headers['access-control-allow-origin'], undefined);
        assert.strictEqual(countVaryTokens(noOrigin.headers.vary, 'Origin'), 1, `${method} ${target} no Origin must emit single Vary: Origin (got: ${noOrigin.headers.vary})`);
        assert.strictEqual(countVaryTokens(noOrigin.headers.vary, 'Accept-Encoding'), 1, `${method} ${target} no Origin must emit single Vary: Accept-Encoding (got: ${noOrigin.headers.vary})`);
      }

      // 304 preserves single Vary: Origin + Accept-Encoding for disallowed Origin
      const base = await reqOnce(staticPort, target, { Origin: 'https://evil.example', 'Accept-Encoding': 'br' });
      const r304 = await reqOnce(staticPort, target, {
        Origin: 'https://evil.example',
        'Accept-Encoding': 'br',
        'If-None-Match': base.headers.etag
      });
      assert.strictEqual(r304.status, 304, `${target} disallowed Origin 304`);
      assert.strictEqual(r304.headers['access-control-allow-origin'], undefined);
      assert.strictEqual(countVaryTokens(r304.headers.vary, 'Origin'), 1, `${target} 304 must emit single Vary: Origin`);
      assert.strictEqual(countVaryTokens(r304.headers.vary, 'Accept-Encoding'), 1, `${target} 304 must emit single Vary: Accept-Encoding`);
    }

    // Part B: live ephemeral server/index.js for /api/network-info 403 + Cache-Control: no-store
    child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
      env: { ...process.env, PORT: '0', CUSTOM_QUESTIONS_PATH: customQuestionsTestFile },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const livePort = await new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => reject(new Error(`Server did not start in time. stdout=${stdout} stderr=${stderr}`)), 10000);
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        const m = stdout.match(/http:\/\/localhost:(\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited early (${code}). stderr=${stderr}`));
      });
    });

    const netEvil = await reqOnce(livePort, '/api/network-info', { Origin: 'https://evil.example', 'Accept-Encoding': 'br' });
    assert.strictEqual(netEvil.status, 403, '/api/network-info disallowed Origin must return 403');
    assert.strictEqual(netEvil.headers['cache-control'], 'no-store');
    assert.strictEqual(netEvil.headers['access-control-allow-origin'], undefined);
    assert.strictEqual(countVaryTokens(netEvil.headers.vary, 'Origin'), 1, `/api/network-info 403 must emit single Vary: Origin (got: ${netEvil.headers.vary})`);
    assert.strictEqual(countVaryTokens(netEvil.headers.vary, 'Accept-Encoding'), 1, `/api/network-info 403 must emit single Vary: Accept-Encoding (got: ${netEvil.headers.vary})`);

    const netAllowed = await reqOnce(livePort, '/api/network-info', { Origin: 'http://localhost:3000', 'Accept-Encoding': 'br' });
    assert.strictEqual(netAllowed.status, 200);
    assert.strictEqual(netAllowed.headers['cache-control'], 'no-store');
    assert.strictEqual(netAllowed.headers['access-control-allow-origin'], 'http://localhost:3000');
    assert.strictEqual(countVaryTokens(netAllowed.headers.vary, 'Origin'), 1, `/api/network-info 200 must emit single Vary: Origin (got: ${netAllowed.headers.vary})`);
    assert.strictEqual(countVaryTokens(netAllowed.headers.vary, 'Accept-Encoding'), 1, `/api/network-info 200 must emit single Vary: Accept-Encoding (got: ${netAllowed.headers.vary})`);
  } finally {
    if (child && child.exitCode === null) {
      await new Promise((resolve) => {
        const killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 3000);
        child.once('exit', () => { clearTimeout(killTimer); resolve(); });
        child.kill('SIGTERM');
      });
    }
    if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
    await new Promise((resolve) => srv.close(resolve));
    fs.rmSync(tmpCorsDir, { recursive: true, force: true });
  }
}
console.log('✅ Round 15 Bug 1 (Vary: Origin emitted on dynamic CORS responses including disallowed Origin) verified');

// Round 15 Bug 2: selectContentEncoding RFC 9110 §12.4.2 qvalue parsing and malformed q= rejection
{
  const http = require('http');
  const vm = require('vm');
  const zlib = require('zlib');
  const express = require('express');

  const indexSrc = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  const compStart = indexSrc.indexOf('const MIN_COMPRESS_BYTES = 1024;');
  const compEnd = indexSrc.indexOf('// Apply HTTP security headers');
  assert.ok(compStart !== -1 && compEnd !== -1, 'Could not extract selectContentEncoding from server/index.js');
  const snippet = indexSrc.slice(compStart, compEnd) + '\nmodule.exports = { selectContentEncoding, httpCompressionMiddleware };';
  const sandbox = { zlib, Buffer, module: { exports: {} } };
  vm.runInNewContext(snippet, sandbox);
  const { selectContentEncoding, httpCompressionMiddleware } = sandbox.module.exports;

  const cases = [
    // Valid RFC 9110 qvalue edge cases (OWS allowed around ';', NOT around '=')
    ['br;q=0., gzip;q=0.5', 'gzip'],
    ['br;q=1., gzip;q=0.5', 'br'],
    ['br;Q=0., gzip;Q=0.5', 'gzip'],
    ['br; q=0. , gzip; q=0.5', 'gzip'],
    ['br;q=0.123, gzip;q=0.122', 'br'],
    ['br;q=1.000, gzip;q=0.5', 'br'],
    ['br;q=0.000, gzip;q=0.001', 'gzip'],
    ['gzip;q=0.8, br;q=0.5', 'gzip'],
    ['br;q=0.5, gzip;q=0.5', 'br'],
    ['br, gzip', 'br'],
    ['gzip', 'gzip'],
    ['deflate', null],
    ['br;q=0, *;q=1', 'gzip'],
    ['br;q=0, gzip;q=0, *;q=1', null],
    ['br;quality=0.5, gzip;q=0.8', 'br'],
    ['', null],
    [null, null],
    [undefined, null],
    // Malformed q= parameters must be ignored (never promoted to q=1)
    ['gzip;q=-0.5, br;q=0.1', 'br'],
    ['gzip;q=abc, br;q=0.5', 'br'],
    ['br;q=, gzip;q=0.5', 'gzip'],
    ['*;q=invalid', null],
    ['br;q=1.5, gzip;q=0.5', 'gzip'],
    ['br;q=NaN, gzip;q=0.5', 'gzip'],
    ['br;q=1.0001, gzip;q=0.5', 'gzip'],
    ['br;q=.5, gzip;q=0.4', 'gzip'],
    ['br;q=0.5;q=invalid, gzip;q=0.2', 'gzip'],
    ['gzip;q=invalid, br;q=invalid', null],
    ['br;q=0, br;q=invalid', null],
    ['br;q=0.5, br;q=invalid', 'br'],
    ['gzip;q=0, gzip;q=invalid, br;q=0.1', 'br'],
    // Round 23 Bug #2: reject >3 fractional digits and whitespace around '='
    ['br;q=0.1234', null],
    ['br;q=0.0001', null],
    ['gzip;q=1.0000', null],
    ['br;q=0.1234, gzip;q=0.5', 'gzip'],
    ['br; q = 0. , gzip; q = 0.5', null],
    ['gzip; q = 0.9', null],
    ['br;q =0.8', null],
    ['br;q= 0.8', null],
    // Round 24 Bug #2: reject duplicate q= weight parameters per RFC 9110 §12.4.2 / §12.5.3
    ['br;q=0;q=1', null],
    ['br;q=0;Q=1', null],
    ['br;q=1;q=0', null],
    ['br;q=0.5;q=0.5', null],
    ['br;q=0.5;q =1', null],
    ['br;q=invalid;q=1', null],
    ['gzip;q=0.5, br;q=0;q=1', 'gzip'],
    ['*, br;q=1;q=0', 'br'],
    ['*, br;q=0;q=1', 'br'],
    ['*;q=0;q=1', null],
    ['br;quality=0.5;q=0.2, gzip;q=0.5', 'gzip'],
    ['br;quality=0.5;q=0.8;q=0.2, gzip;q=0.5', 'gzip']
  ];
  for (const [header, expected] of cases) {
    assert.strictEqual(
      selectContentEncoding(header),
      expected,
      `selectContentEncoding(${JSON.stringify(header)}) expected ${JSON.stringify(expected)}`
    );
  }

  // Verify end-to-end HTTP negotiation through httpCompressionMiddleware
  const app = express();
  app.use(httpCompressionMiddleware);
  app.get('/payload', (req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('compressible-payload-'.repeat(120));
  });
  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  const getEncoding = (acceptEncoding) => new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/payload',
        method: 'GET',
        agent: false,
        headers: { Connection: 'close', 'Accept-Encoding': acceptEncoding }
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, encoding: res.headers['content-encoding'] || null }));
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.end();
  });

  try {
    assert.deepStrictEqual(await getEncoding('br;q=0., gzip;q=0.5'), { status: 200, encoding: 'gzip' });
    assert.deepStrictEqual(await getEncoding('br;q=1., gzip;q=0.5'), { status: 200, encoding: 'br' });
    assert.deepStrictEqual(await getEncoding('gzip;q=-0.5, br;q=0.1'), { status: 200, encoding: 'br' });
    assert.deepStrictEqual(await getEncoding('gzip;q=abc, br;q=0.5'), { status: 200, encoding: 'br' });
    assert.deepStrictEqual(await getEncoding('br;q=, gzip;q=0.5'), { status: 200, encoding: 'gzip' });
    assert.deepStrictEqual(await getEncoding('*;q=invalid'), { status: 200, encoding: null });
    assert.deepStrictEqual(await getEncoding('br;q=1.5, gzip;q=0.5'), { status: 200, encoding: 'gzip' });
    assert.deepStrictEqual(await getEncoding('br;q=0.1234'), { status: 200, encoding: null });
    assert.deepStrictEqual(await getEncoding('br;q=0.0001'), { status: 200, encoding: null });
    assert.deepStrictEqual(await getEncoding('gzip;q=1.0000'), { status: 200, encoding: null });
    assert.deepStrictEqual(await getEncoding('gzip; q = 0.9'), { status: 200, encoding: null });
    assert.deepStrictEqual(await getEncoding('br;q =0.8'), { status: 200, encoding: null });
    assert.deepStrictEqual(await getEncoding('br;q= 0.8'), { status: 200, encoding: null });
    assert.deepStrictEqual(await getEncoding('br;q=0.123'), { status: 200, encoding: 'br' });
    assert.deepStrictEqual(await getEncoding('gzip;q=1.000'), { status: 200, encoding: 'gzip' });
    assert.deepStrictEqual(await getEncoding('br;q=0;q=1'), { status: 200, encoding: null });
    assert.deepStrictEqual(await getEncoding('br;q=0;Q=1'), { status: 200, encoding: null });
    assert.deepStrictEqual(await getEncoding('gzip;q=0.5, br;q=0;q=1'), { status: 200, encoding: 'gzip' });
    assert.deepStrictEqual(await getEncoding('*, br;q=1;q=0'), { status: 200, encoding: 'br' });
    assert.deepStrictEqual(await getEncoding('br;quality=0.5, gzip;q=0.8'), { status: 200, encoding: 'br' });
  } finally {
    if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
    await new Promise((resolve) => srv.close(resolve));
  }
}
console.log('✅ Round 15 Bug 2 (selectContentEncoding RFC 9110 qvalue syntax & malformed q= rejection) verified');

// Double Blind Mode tests (tiered decoy data integrity, settings validation/compat, Classic levels 0..3, Question mode, zero-leak)
{
  const wordsJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'words.json'), 'utf-8'));
  const dbWordsJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'double_blind_words.json'), 'utf-8'));
  assert.strictEqual(dbWordsJson.length, 10, 'Expected 10 categories in double_blind_words.json');
  assert.strictEqual(dbWordsJson.length, wordsJson.length, 'double_blind_words.json category count must match words.json');
  const expectedCatIds = new Set(wordsJson.map(c => c.id));
  const classicWordSet = new Set(wordsJson.flatMap(c => c.words.map(w => w.trim().toLowerCase())));
  const allPrimaryLower = new Set();
  let totalSets = 0;
  const TIER_KEYS = ['word', 'close', 'balanced', 'vague'];
  for (const cat of dbWordsJson) {
    assert.ok(expectedCatIds.has(cat.id), `Unexpected category id ${cat.id} in double_blind_words.json`);
    assert.ok(Array.isArray(cat.pairs) && cat.pairs.length === 30, `${cat.id} must have 30 curated tiered sets`);
    const catUniqueWords = new Set();
    for (const entry of cat.pairs) {
      assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry), `Invalid tiered entry in ${cat.id}`);
      const vals = TIER_KEYS.map(k => entry[k]);
      for (let i = 0; i < vals.length; i++) {
        assert.ok(
          typeof vals[i] === 'string' && vals[i].trim().length > 0,
          `Empty ${TIER_KEYS[i]} in ${cat.id}`
        );
        const lowA = vals[i].trim().toLowerCase();
        catUniqueWords.add(lowA);
        for (let j = i + 1; j < vals.length; j++) {
          const lowB = vals[j].trim().toLowerCase();
          assert.notStrictEqual(lowA, lowB, `Duplicate word in ${cat.id} entry: ${vals[i]}`);
          assert.ok(
            !lowA.includes(lowB) && !lowB.includes(lowA),
            `Substring overlap in ${cat.id} entry: ${vals[i]} <-> ${vals[j]}`
          );
        }
      }
      const primaryLow = entry.word.trim().toLowerCase();
      assert.ok(!allPrimaryLower.has(primaryLow), `Duplicate primary word across file: ${entry.word}`);
      allPrimaryLower.add(primaryLow);
      assert.ok(!classicWordSet.has(primaryLow), `Double Blind primary word should be distinct from words.json: ${entry.word}`);
      totalSets += 1;
    }
    assert.strictEqual(catUniqueWords.size, 120, `${cat.id} must have 120 unique words across 30 4-tier sets`);
  }
  assert.strictEqual(totalSets, 300, 'Must contain exactly 300 curated Double Blind tiered sets');
  console.log('✅ double_blind_words.json integrity verified (10 categories, 300 unique tiered sets, 0 substring overlaps)');

  // Helper to verify zero role/hint leaks in blind state
  const assertZeroBlindLeak = (state, label, isQuestions) => {
    assert.strictEqual(state.roleInfo.role, 'player', `${label}: role must be "player"`);
    assert.strictEqual(state.roleInfo.fellowImposters, undefined, `${label}: fellowImposters must be hidden`);
    assert.strictEqual(state.roleInfo.hint, undefined, `${label}: hint must NEVER leak in Double Blind`);
    assert.strictEqual(state.roleInfo.hintLevel, undefined, `${label}: hintLevel must NEVER leak in Double Blind`);
    assert.strictEqual(state.secretWord, null, `${label}: secretWord must be null`);
    assert.strictEqual(state.imposterWord, null, `${label}: imposterWord must be null`);
    assert.strictEqual(state.imposterHint, null, `${label}: imposterHint must be null`);
    assert.strictEqual(state.imposterHintLevel, null, `${label}: imposterHintLevel must be null`);
    assert.deepStrictEqual(state.guessOptions, [], `${label}: guessOptions must be empty`);
    for (const p of state.players) {
      assert.strictEqual(p.role, undefined, `${label}: players[].role must be undefined`);
      assert.strictEqual(p.imposterHint, undefined, `${label}: players[].imposterHint must be undefined`);
    }
    if (isQuestions) {
      assert.strictEqual(state.revealedQuestion, null, `${label}: revealedQuestion must be null in Double Blind`);
      assert.strictEqual(state.imposterQuestion, null, `${label}: imposterQuestion must be null`);
      for (const a of state.answers) {
        assert.strictEqual(a.isImposter, undefined, `${label}: answers[].isImposter must be undefined`);
      }
    }
  };

  // Defaults & settings validation + backward-compat mapping for doubleBlindWordPairing
  const dbRoom = roomManager.createRoom('db_h', 'DBHost', '👑');
  assert.strictEqual(dbRoom.settings.doubleBlind, false);
  assert.strictEqual(dbRoom.settings.doubleBlindWordPairing, 'curated');
  assert.strictEqual(dbRoom.settings.imposterHintLevel, 2);
  assert.strictEqual(dbRoom.imposterWord, null);

  assert.ok(roomManager.updateSettings(dbRoom.code, 'db_h', { doubleBlind: 'yes' }).error);
  assert.ok(roomManager.updateSettings(dbRoom.code, 'db_h', { doubleBlindWordPairing: 'invalid' }).error);
  // Legacy doubleBlindWordPairing without imposterHintLevel maps random->0, curated->3
  assert.ok(!roomManager.updateSettings(dbRoom.code, 'db_h', { doubleBlindWordPairing: 'random' }).error);
  assert.strictEqual(dbRoom.settings.imposterHintLevel, 0);
  assert.strictEqual(dbRoom.settings.doubleBlindWordPairing, 'random');
  assert.ok(!roomManager.updateSettings(dbRoom.code, 'db_h', { doubleBlindWordPairing: 'curated' }).error);
  assert.strictEqual(dbRoom.settings.imposterHintLevel, 3);
  assert.strictEqual(dbRoom.settings.doubleBlindWordPairing, 'curated');
  // Explicit imposterHintLevel takes precedence over doubleBlindWordPairing in same patch
  assert.ok(!roomManager.updateSettings(dbRoom.code, 'db_h', { doubleBlindWordPairing: 'random', imposterHintLevel: 2 }).error);
  assert.strictEqual(dbRoom.settings.imposterHintLevel, 2);
  assert.strictEqual(dbRoom.settings.doubleBlindWordPairing, 'curated');
  assert.ok(!roomManager.updateSettings(dbRoom.code, 'db_h', { doubleBlind: true, imposterHintLevel: 2 }).error);
  assert.strictEqual(dbRoom.settings.doubleBlind, true);
  assert.strictEqual(dbRoom.settings.imposterHintLevel, 2);

  // Verify levels 1 (Vague), 2 (Balanced), 3 (Close) pick exact tiered pairs & swap ~50/50
  const foodEntries = dbWordsJson.find(c => c.id === 'food').pairs;
  for (const [lvl, tierKey] of [[1, 'vague'], [2, 'balanced'], [3, 'close']]) {
    const validPairs = new Set(
      foodEntries.flatMap(e => [`${e.word}||${e[tierKey]}`, `${e[tierKey]}||${e.word}`])
    );
    const tierRoom = roomManager.createRoom(`dbt_h_${lvl}`, 'DBTH', '👑');
    roomManager.joinRoom(tierRoom.code, `dbt_1_${lvl}`, 'DBT1', '🐱');
    roomManager.joinRoom(tierRoom.code, `dbt_2_${lvl}`, 'DBT2', '🐶');
    assert.ok(!roomManager.updateSettings(tierRoom.code, `dbt_h_${lvl}`, {
      doubleBlind: true,
      imposterHintLevel: lvl,
      categoryId: 'food'
    }).error);
    let primaryAsReal = 0;
    let decoyAsReal = 0;
    for (let trial = 0; trial < 30; trial++) {
      assert.ok(!roomManager.startGame(tierRoom.code, `dbt_h_${lvl}`).error);
      const pairKey = `${tierRoom.currentWord}||${tierRoom.imposterWord}`;
      assert.ok(validPairs.has(pairKey), `Level ${lvl} (${tierKey}) unexpected pair: ${pairKey}`);
      const isPrimaryReal = foodEntries.some(e => e.word === tierRoom.currentWord);
      if (isPrimaryReal) primaryAsReal += 1;
      else decoyAsReal += 1;
      assert.deepStrictEqual(tierRoom.guessOptions, []);
      for (const p of tierRoom.players) {
        assertZeroBlindLeak(roomManager.getClientState(tierRoom, p.id), `db-level-${lvl}-${p.id}`, false);
      }
      assert.ok(!roomManager.playAgain(tierRoom.code, `dbt_h_${lvl}`).error);
    }
    assert.ok(primaryAsReal > 0 && decoyAsReal > 0, `Level ${lvl}: expected 50/50 swap (got ${primaryAsReal}/${decoyAsReal})`);
    roomManager.evictRoom(tierRoom.code);
  }

  // 5-player 2-imposter Classic Double Blind (Balanced, default) — allowImposterTeammateReveal: true must NOT leak teammates!
  assert.ok(!roomManager.updateSettings(dbRoom.code, 'db_h', { imposterCount: 2, allowImposterTeammateReveal: true, categoryId: 'food' }).error);
  for (let i = 1; i <= 4; i++) {
    roomManager.joinRoom(dbRoom.code, `db_p${i}`, `DBP${i}`, '🐶');
  }
  const dbCuratedStart = roomManager.startGame(dbRoom.code, 'db_h');
  assert.ok(!dbCuratedStart.error);
  assert.strictEqual(dbRoom.phase, 'role_reveal');
  assert.ok(dbRoom.currentWord && dbRoom.imposterWord);
  assert.notStrictEqual(dbRoom.currentWord.toLowerCase(), dbRoom.imposterWord.toLowerCase());
  assert.deepStrictEqual(dbRoom.guessOptions, [], 'Typed-only Last Stand keeps guessOptions empty');

  // Check zero leak across role_reveal
  for (const p of dbRoom.players) {
    const st = roomManager.getClientState(dbRoom, p.id);
    assertZeroBlindLeak(st, `classic-curated role_reveal ${p.id}`, false);
    const expectedWord = dbRoom.imposterIds.includes(p.id) ? dbRoom.imposterWord : dbRoom.currentWord;
    assert.strictEqual(st.roleInfo.word, expectedWord);
  }

  // Reconnect during role_reveal still has zero leak
  const impId = dbRoom.imposterIds[0];
  const impPlayer = dbRoom.players.find(p => p.id === impId);
  roomManager.leaveRoom(impId, { explicit: false });
  const rjRes = roomManager.joinRoom(dbRoom.code, 'db_imp_re', impPlayer.name, impPlayer.avatar, impPlayer.reconnectToken);
  assert.ok(!rjRes.error && rjRes.reconnected);
  assertZeroBlindLeak(roomManager.getClientState(dbRoom, 'db_imp_re'), 'classic-curated reconnect', false);
  assert.strictEqual(roomManager.getClientState(dbRoom, 'db_imp_re').roleInfo.word, dbRoom.imposterWord);

  // Move to clue_round and voting — still zero leak
  for (const p of dbRoom.players) {
    roomManager.playerReady(dbRoom.code, p.id);
  }
  assert.strictEqual(dbRoom.phase, 'clue_round');
  for (const p of dbRoom.players) {
    assertZeroBlindLeak(roomManager.getClientState(dbRoom, p.id), `classic-curated clue_round ${p.id}`, false);
  }
  roomManager.startVoting(dbRoom.code, dbRoom.hostId);
  assert.strictEqual(dbRoom.phase, 'voting');
  for (const p of dbRoom.players) {
    assertZeroBlindLeak(roomManager.getClientState(dbRoom, p.id), `classic-curated voting ${p.id}`, false);
  }

  // Vote out both imposters -> imposter_guess plot twist!
  const dbImpIds = [...dbRoom.imposterIds];
  const dbInnIds = dbRoom.players.map(p => p.id).filter(id => !dbImpIds.includes(id));
  for (const p of dbRoom.players) {
    const targets = dbImpIds.includes(p.id) ? dbInnIds.slice(0, 2) : dbImpIds;
    const vRes = roomManager.submitVote(dbRoom.code, p.id, targets);
    assert.ok(!vRes.error);
  }
  assert.strictEqual(dbRoom.phase, 'imposter_guess');
  for (const p of dbRoom.players) {
    const st = roomManager.getClientState(dbRoom, p.id);
    if (dbImpIds.includes(p.id)) {
      assert.strictEqual(st.roleInfo.role, 'imposter');
      assert.strictEqual(st.roleInfo.word, null);
      assert.strictEqual(st.roleInfo.decoyWord, dbRoom.imposterWord);
      assert.strictEqual(st.roleInfo.hint, undefined, 'Double Blind imposter_guess must not leak hint');
      assert.strictEqual(st.roleInfo.hintLevel, undefined, 'Double Blind imposter_guess must not leak hintLevel');
      assert.deepStrictEqual(st.guessOptions, []);
      assert.strictEqual(st.roleInfo.fellowImposters.length, 1);
    } else {
      assert.strictEqual(st.roleInfo.role, 'innocent');
      assert.strictEqual(st.roleInfo.word, dbRoom.currentWord);
      assert.deepStrictEqual(st.guessOptions, []);
    }
    assert.strictEqual(st.imposterWord, null);
  }

  // Correct guess steals the victory and reveals both words in results
  const guessWin = roomManager.submitImposterGuess(dbRoom.code, dbImpIds[0], dbRoom.currentWord);
  assert.ok(!guessWin.error && guessWin.isCorrect === true);
  assert.strictEqual(dbRoom.phase, 'results');
  assert.strictEqual(dbRoom.winner, 'imposters');
  const resState = roomManager.getClientState(dbRoom, dbInnIds[0]);
  assert.strictEqual(resState.secretWord, dbRoom.currentWord);
  assert.strictEqual(resState.imposterWord, dbRoom.imposterWord);
  assert.strictEqual(resState.imposterHint, null, 'Double Blind Classic results must not expose imposterHint');
  assert.strictEqual(resState.imposterHintLevel, null, 'Double Blind Classic results must not expose imposterHintLevel');
  assert.ok(resState.players.every(p => p.imposterHint === undefined), 'Double Blind Classic players[].imposterHint must be undefined');
  assert.ok(resState.players.every(p => p.role === 'imposter' || p.role === 'innocent'));

  // Anti-repeat across all curated pairs in 'food' category, then cycle
  const foodPairCount = foodEntries.length;
  for (let r = 1; r < foodPairCount; r++) {
    assert.ok(!roomManager.playAgain(dbRoom.code, dbRoom.hostId).error);
    assert.strictEqual(dbRoom.imposterWord, null, 'playAgain must clear imposterWord');
    assert.ok(!roomManager.startGame(dbRoom.code, dbRoom.hostId).error);
    assert.strictEqual(dbRoom.usedDoubleBlindPairs.size, r + 1);
  }
  assert.strictEqual(dbRoom.usedDoubleBlindPairs.size, foodPairCount);
  assert.ok(!roomManager.playAgain(dbRoom.code, dbRoom.hostId).error);
  assert.ok(!roomManager.startGame(dbRoom.code, dbRoom.hostId).error);
  assert.strictEqual(dbRoom.usedDoubleBlindPairs.size, 1, `After exhausting ${foodPairCount} pairs, set must cycle cleanly`);

  // Random mode (imposterHintLevel: 0) draws from Double Blind unique category word pool with anti-repeat wraparound
  const dbRandRoom = roomManager.createRoom('dbr_h', 'DBRandHost', '👑');
  roomManager.joinRoom(dbRandRoom.code, 'dbr_1', 'DBR1', '🐱');
  roomManager.joinRoom(dbRandRoom.code, 'dbr_2', 'DBR2', '🐼');
  assert.ok(!roomManager.updateSettings(dbRandRoom.code, 'dbr_h', {
    doubleBlind: true,
    imposterHintLevel: 0,
    categoryId: 'animals'
  }).error);
  const animalDbPool = new Set(
    dbWordsJson.find(c => c.id === 'animals').pairs.flatMap(e => [e.word, e.close, e.balanced, e.vague])
  );
  assert.strictEqual(animalDbPool.size, 120);
  assert.ok(!roomManager.startGame(dbRandRoom.code, 'dbr_h').error);
  assert.ok(dbRandRoom.currentWord && dbRandRoom.imposterWord);
  assert.notStrictEqual(dbRandRoom.currentWord.toLowerCase(), dbRandRoom.imposterWord.toLowerCase());
  assert.deepStrictEqual(dbRandRoom.guessOptions, []);
  assert.ok(
    animalDbPool.has(dbRandRoom.currentWord) && animalDbPool.has(dbRandRoom.imposterWord),
    'Double Blind Random must draw both words from the Double Blind unique word pool'
  );
  for (const p of dbRandRoom.players) roomManager.playerReady(dbRandRoom.code, p.id);
  roomManager.startVoting(dbRandRoom.code, 'dbr_h');
  const rImp = dbRandRoom.imposterIds[0];
  const rInns = dbRandRoom.players.map(p => p.id).filter(id => id !== rImp);
  roomManager.submitVote(dbRandRoom.code, rInns[0], [rImp]);
  roomManager.submitVote(dbRandRoom.code, rInns[1], [rImp]);
  roomManager.submitVote(dbRandRoom.code, rImp, [rInns[0]]);
  assert.strictEqual(dbRandRoom.phase, 'imposter_guess');
  const wrongGuess = roomManager.submitImposterGuess(dbRandRoom.code, rImp, dbRandRoom.imposterWord);
  assert.ok(!wrongGuess.error && wrongGuess.isCorrect === false);
  assert.strictEqual(dbRandRoom.phase, 'results');
  assert.strictEqual(dbRandRoom.winner, 'innocents');
  const rResState = roomManager.getClientState(dbRandRoom, rImp);
  assert.strictEqual(rResState.secretWord, dbRandRoom.currentWord);
  assert.strictEqual(rResState.imposterWord, dbRandRoom.imposterWord);
  // Exhaust remaining random words in animals pool and confirm clean wraparound
  assert.strictEqual(dbRandRoom.usedWords.size, 1);
  for (let r = 1; r < animalDbPool.size; r++) {
    assert.ok(!roomManager.playAgain(dbRandRoom.code, 'dbr_h').error);
    assert.ok(!roomManager.startGame(dbRandRoom.code, 'dbr_h').error);
    assert.strictEqual(dbRandRoom.usedWords.size, r + 1);
  }
  assert.ok(!roomManager.playAgain(dbRandRoom.code, 'dbr_h').error);
  assert.ok(!roomManager.startGame(dbRandRoom.code, 'dbr_h').error);
  assert.strictEqual(dbRandRoom.usedWords.size, 1, `Random Double Blind pool wraps around after ${animalDbPool.size} unique words`);

  // Question Imposter + Double Blind (5 players, 2 imposters, allowImposterTeammateReveal: true)
  const dbqRoom = roomManager.createRoom('dbq_h', 'DBQHost', '👑');
  for (let i = 1; i <= 4; i++) roomManager.joinRoom(dbqRoom.code, `dbq_p${i}`, `DBQ${i}`, '🦁');
  assert.ok(!roomManager.updateSettings(dbqRoom.code, 'dbq_h', {
    gameMode: 'questions',
    doubleBlind: true,
    imposterCount: 2,
    allowImposterTeammateReveal: true
  }).error);
  assert.ok(!roomManager.startGame(dbqRoom.code, 'dbq_h').error);
  assert.strictEqual(dbqRoom.phase, 'question_answering');
  assert.strictEqual(dbqRoom.imposterWord, null);
  for (const p of dbqRoom.players) {
    assertZeroBlindLeak(roomManager.getClientState(dbqRoom, p.id), `q-db answering ${p.id}`, true);
    assert.ok(!roomManager.submitAnswer(dbqRoom.code, p.id, `Ans-${p.id}`).error);
  }
  assert.strictEqual(dbqRoom.phase, 'question_reveal');
  for (const p of dbqRoom.players) {
    const st = roomManager.getClientState(dbqRoom, p.id);
    assertZeroBlindLeak(st, `q-db reveal ${p.id}`, true);
    const expectedQ = dbqRoom.imposterIds.includes(p.id)
      ? dbqRoom.currentQuestionPair.imposterQuestion
      : dbqRoom.currentQuestionPair.normalQuestion;
    assert.strictEqual(st.roleInfo.myQuestion, expectedQ);
    assert.strictEqual(st.answers.length, 5);
  }
  roomManager.startVoting(dbqRoom.code, 'dbq_h');
  assert.strictEqual(dbqRoom.phase, 'voting');
  for (const p of dbqRoom.players) {
    assertZeroBlindLeak(roomManager.getClientState(dbqRoom, p.id), `q-db voting ${p.id}`, true);
  }
  const qImpIds = [...dbqRoom.imposterIds];
  const qInnIds = dbqRoom.players.map(p => p.id).filter(id => !qImpIds.includes(id));
  for (const p of dbqRoom.players) {
    roomManager.submitVote(dbqRoom.code, p.id, qImpIds.includes(p.id) ? qInnIds.slice(0, 2) : qImpIds);
  }
  assert.strictEqual(dbqRoom.phase, 'results');
  assert.strictEqual(dbqRoom.winner, 'innocents');
  const qResState = roomManager.getClientState(dbqRoom, qInnIds[0]);
  assert.strictEqual(qResState.revealedQuestion, dbqRoom.currentQuestionPair.normalQuestion);
  assert.strictEqual(qResState.imposterQuestion, dbqRoom.currentQuestionPair.imposterQuestion);
  assert.ok(qResState.players.every(p => p.role === 'imposter' || p.role === 'innocent'));

  // Clean up test rooms
  roomManager.evictRoom(dbRoom.code);
  roomManager.evictRoom(dbRandRoom.code);
  roomManager.evictRoom(dbqRoom.code);
  console.log('✅ Double Blind Classic (curated/random/anti-repeat/Last Stand) & Question Mode zero-leak verified');
}

// 11 New Features Unit Tests: word_hints.json, imposterHintLevel, sanitizeAvatarCustom, updatePlayerAvatar, 30m cleanup
{
  const wordsJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'words.json'), 'utf-8'));
  const wordHints = JSON.parse(fs.readFileSync(path.join(__dirname, 'word_hints.json'), 'utf-8'));
  const allWords = wordsJson.flatMap(c => c.words);
  assert.strictEqual(wordsJson.length, 10, 'Expected 10 categories in words.json');
  assert.strictEqual(allWords.length, 410, 'Expected 410 words in words.json');
  assert.strictEqual(new Set(allWords.map(w => w.toLowerCase())).size, 410, 'All words in words.json must be unique');
  assert.strictEqual(Object.keys(wordHints).length, 410, 'Expected 410 entries in word_hints.json');
  for (const w of allWords) {
    const entry = wordHints[w];
    assert.ok(entry, `Missing hint entry for ${w}`);
    const seenTiers = new Set();
    for (const key of ['vague', 'balanced', 'close']) {
      assert.ok(typeof entry[key] === 'string' && entry[key].trim().length > 0, `Empty ${key} hint for ${w}`);
      assert.ok(
        !entry[key].toLowerCase().includes(w.toLowerCase()),
        `Hint ${key} for ${w} leaks target word: ${entry[key]}`
      );
      const lowTier = entry[key].trim().toLowerCase();
      assert.ok(!seenTiers.has(lowTier), `Duplicate hint tier for ${w}: ${entry[key]}`);
      seenTiers.add(lowTier);
    }
  }

  // sanitizeAvatarCustom allowlists, binary header/dimension checks, size limits, legacy strokes stripping, empty -> null
  const makeTestPngUrl = (w, h, extraBytes = 0) => {
    const buf = Buffer.alloc(24 + extraBytes);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
    buf.writeUInt32BE(13, 8);
    buf.write('IHDR', 12, 'ascii');
    buf.writeUInt32BE(w, 16);
    buf.writeUInt32BE(h, 20);
    return `data:image/png;base64,${buf.toString('base64')}`;
  };
  const makeTestWebpUrl = (chunk, w, h, { flags = 0, badMagic = false } = {}) => {
    const isVp8L = chunk === 'VP8L';
    const totalLen = isVp8L ? 25 : 30;
    const buf = Buffer.alloc(totalLen);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(totalLen - 8, 4);
    buf.write('WEBP', 8, 'ascii');
    buf.write(chunk, 12, 'ascii');
    if (chunk === 'VP8 ') {
      buf.writeUInt32LE(10, 16);
      buf[20] = badMagic ? 0x01 : 0x00;
      buf[23] = 0x9d;
      buf[24] = 0x01;
      buf[25] = 0x2a;
      buf.writeUInt16LE(w, 26);
      buf.writeUInt16LE(h, 28);
    } else if (chunk === 'VP8L') {
      buf.writeUInt32LE(5, 16);
      buf[20] = badMagic ? 0x00 : 0x2f;
      const bits = ((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14);
      buf.writeUInt32LE(bits >>> 0, 21);
    } else if (chunk === 'VP8X') {
      buf.writeUInt32LE(10, 16);
      buf[20] = flags;
      const wMinus = w - 1;
      const hMinus = h - 1;
      buf[24] = wMinus & 0xff;
      buf[25] = (wMinus >>> 8) & 0xff;
      buf[26] = (wMinus >>> 16) & 0xff;
      buf[27] = hMinus & 0xff;
      buf[28] = (hMinus >>> 8) & 0xff;
      buf[29] = (hMinus >>> 16) & 0xff;
    }
    return `data:image/webp;base64,${buf.toString('base64')}`;
  };

  const validPng1 = makeTestPngUrl(1, 1);
  const validPng128 = makeTestPngUrl(128, 128);
  const validVp8 = makeTestWebpUrl('VP8 ', 64, 128);
  const validVp8L = makeTestWebpUrl('VP8L', 128, 128);
  const validVp8X = makeTestWebpUrl('VP8X', 128, 96, { flags: 0x10 });

  assert.strictEqual(roomManager.sanitizeAvatarCustom(null), null);
  assert.strictEqual(roomManager.sanitizeAvatarCustom({ hat: 'evil_hat', drawing: null }), null);
  assert.strictEqual(
    roomManager.sanitizeAvatarCustom({
      hat: null,
      strokes: [{ color: '#f43f5e', width: 4, points: [[10, 10], [20, 20]] }]
    }),
    null,
    'Legacy strokes-only payload must sanitize to null'
  );
  assert.deepStrictEqual(
    roomManager.sanitizeAvatarCustom({
      hat: 'crown',
      strokes: [{ color: '#f43f5e', width: 4, points: [[10, 10], [20, 20]] }]
    }),
    { hat: 'crown', drawing: null },
    'Legacy strokes field must be stripped while preserving valid hat'
  );
  assert.deepStrictEqual(
    roomManager.sanitizeAvatarCustom({ hat: 'crown', drawing: validPng1 }),
    { hat: 'crown', drawing: validPng1 }
  );
  assert.deepStrictEqual(
    roomManager.sanitizeAvatarCustom({ hat: null, drawing: validPng128 }),
    { hat: null, drawing: validPng128 }
  );
  assert.deepStrictEqual(
    roomManager.sanitizeAvatarCustom({ hat: null, drawing: validVp8 }),
    { hat: null, drawing: validVp8 }
  );
  assert.deepStrictEqual(
    roomManager.sanitizeAvatarCustom({ hat: null, drawing: validVp8L }),
    { hat: null, drawing: validVp8L }
  );
  assert.deepStrictEqual(
    roomManager.sanitizeAvatarCustom({ hat: null, drawing: validVp8X }),
    { hat: null, drawing: validVp8X }
  );

  // Reject unsafe MIME types, URLs, bad headers, oversized dims, animated VP8X, non-canonical base64, >16KB bytes
  const invalidDrawings = [
    'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    'data:text/html;base64,PHNjcmlwdD48L3NjcmlwdD4=',
    'https://example.com/avatar.png',
    'blob:http://localhost:3000/abc',
    `data:image/png;base64,${Buffer.from('not-a-png-header-at-all-12345678').toString('base64')}`,
    makeTestPngUrl(129, 128),
    makeTestPngUrl(10000, 10000),
    makeTestPngUrl(0, 64),
    makeTestWebpUrl('VP8 ', 129, 64),
    makeTestWebpUrl('VP8 ', 64, 64, { badMagic: true }),
    makeTestWebpUrl('VP8L', 128, 129),
    makeTestWebpUrl('VP8L', 64, 64, { badMagic: true }),
    makeTestWebpUrl('VP8X', 128, 128, { flags: 0x02 }), // animated WebP rejected
    makeTestWebpUrl('VP8X', 129, 128),
    makeTestPngUrl(16, 16, 16 * 1024), // > 16KB decoded payload
    makeTestPngUrl(1, 1, 1).replace(/==$/, 'B=') // non-canonical base64 padding bits
  ];
  for (const bad of invalidDrawings) {
    assert.strictEqual(
      roomManager.sanitizeAvatarCustom({ hat: null, drawing: bad }),
      null,
      `Invalid drawing must be rejected: ${String(bad).slice(0, 60)}`
    );
  }
  assert.deepStrictEqual(
    roomManager.sanitizeAvatarCustom({ hat: 'halo', drawing: invalidDrawings[0] }),
    { hat: 'halo', drawing: null },
    'Invalid drawing stripped while valid hat retained'
  );

  // 30m roomCleanupMs
  assert.strictEqual(roomManager.roomCleanupMs, 30 * 60 * 1000, 'roomCleanupMs must be 30 minutes');

  // updatePlayerAvatar (Lobby-only, persists on reconnect) + imposterHintLevel (0..3, Classic non-DB Imposter only)
  const featRoom = roomManager.createRoom('feat_h', 'FeatHost', '🦊', { hat: 'wizard', drawing: validPng1 });
  const featTok = featRoom.players[0].reconnectToken;
  roomManager.joinRoom(featRoom.code, 'feat_1', 'Feat1', '🐱');
  roomManager.joinRoom(featRoom.code, 'feat_2', 'Feat2', '🐶');
  assert.strictEqual(featRoom.settings.imposterHintLevel, 2, 'Default imposterHintLevel is 2 (Balanced)');
  assert.ok(roomManager.updateSettings(featRoom.code, 'feat_h', { imposterHintLevel: 4 }).error);
  assert.ok(roomManager.updateSettings(featRoom.code, 'feat_h', { imposterHintLevel: -1 }).error);
  assert.ok(roomManager.updateSettings(featRoom.code, 'feat_h', { imposterHintLevel: 1.5 }).error);

  const avUpd = roomManager.updatePlayerAvatar(featRoom.code, 'feat_1', '🐼', { hat: 'halo', drawing: validVp8L });
  assert.ifError(avUpd.error);
  assert.strictEqual(avUpd.changed, true, 'First distinct avatar update reports changed: true');
  const avNoop = roomManager.updatePlayerAvatar(featRoom.code, 'feat_1', '🐼', { hat: 'halo', drawing: validVp8L });
  assert.ifError(avNoop.error);
  assert.strictEqual(avNoop.changed, false, 'Identical avatar update reports changed: false');
  const avEmpty = roomManager.updatePlayerAvatar(featRoom.code, 'feat_1');
  assert.ifError(avEmpty.error);
  assert.strictEqual(avEmpty.changed, false, 'Empty avatar update reports changed: false');
  const avClear = roomManager.updatePlayerAvatar(featRoom.code, 'feat_1', '🐼', { hat: 'halo', drawing: null });
  assert.ifError(avClear.error);
  assert.strictEqual(avClear.changed, true, 'Clearing drawing reports changed: true');
  assert.strictEqual(
    roomManager.getClientState(featRoom, 'feat_h').players.find(p => p.id === 'feat_1').avatarCustom.drawing,
    null
  );
  // Disconnected lobby player cannot mutate avatar
  assert.strictEqual(
    roomManager.getClientState(featRoom, 'feat_h').players.find(p => p.id === 'feat_1').avatarCustom.hat,
    'halo'
  );
  roomManager.leaveRoom('feat_h');
  assert.ok(
    roomManager.updatePlayerAvatar(featRoom.code, 'feat_h', '🐸', { hat: 'crown', drawing: null }).error,
    'Transiently disconnected lobby player must be rejected by updatePlayerAvatar'
  );
  roomManager.joinRoom(featRoom.code, 'feat_h2', 'FeatHost', '🦊', featTok);
  const featReconnCustom = roomManager.getClientState(featRoom, 'feat_h2').players.find(p => p.id === 'feat_h2').avatarCustom;
  assert.strictEqual(featReconnCustom.hat, 'wizard', 'avatarCustom.hat persists across reconnect');
  assert.strictEqual(featReconnCustom.drawing, validPng1, 'avatarCustom.drawing persists across reconnect');

  // Level 0 = Off -> no hint attached (even in results)
  assert.ifError(roomManager.updateSettings(featRoom.code, 'feat_h2', { imposterHintLevel: 0 }).error);
  roomManager.startGame(featRoom.code, 'feat_h2');
  const imp0 = featRoom.imposterIds[0];
  assert.strictEqual(roomManager.getClientState(featRoom, imp0).roleInfo.hint, undefined);
  assert.strictEqual(roomManager.getClientState(featRoom, imp0).imposterHint, null);
  assert.strictEqual(roomManager.getClientState(featRoom, imp0).imposterHintLevel, null);
  assert.ok(roomManager.updatePlayerAvatar(featRoom.code, imp0, '🐸', null).error, 'Avatar locked mid-game');
  for (const p of featRoom.players) roomManager.playerReady(featRoom.code, p.id);
  roomManager.startVoting(featRoom.code, 'feat_h2');
  roomManager.forceAdvancePhase(featRoom.code, 'feat_h2'); // 0 votes -> results
  assert.strictEqual(featRoom.phase, 'results');
  const offResSt = roomManager.getClientState(featRoom, 'feat_h2');
  assert.strictEqual(offResSt.imposterHint, null);
  assert.strictEqual(offResSt.imposterHintLevel, null);
  assert.ok(offResSt.players.every(p => p.imposterHint === undefined));
  roomManager.playAgain(featRoom.code, 'feat_h2');

  // Levels 1, 2, 3 attach exact curated hints for Imposter ONLY (never Innocent) and hide results hint fields pre-results
  for (const [lvl, key] of [[1, 'vague'], [2, 'balanced'], [3, 'close']]) {
    assert.ifError(roomManager.updateSettings(featRoom.code, 'feat_h2', { imposterHintLevel: lvl, doubleBlind: false }).error);
    roomManager.startGame(featRoom.code, 'feat_h2');
    const impId = featRoom.imposterIds[0];
    const innId = featRoom.players.find(p => p.id !== impId).id;
    const impSt = roomManager.getClientState(featRoom, impId);
    const innSt = roomManager.getClientState(featRoom, innId);
    assert.strictEqual(impSt.roleInfo.hint, wordHints[featRoom.currentWord][key]);
    assert.strictEqual(impSt.roleInfo.hintLevel, lvl);
    assert.strictEqual(innSt.roleInfo.hint, undefined, 'Innocent must never receive clue hint');
    assert.strictEqual(impSt.imposterHint, null, 'Results imposterHint must be null pre-results');
    assert.strictEqual(impSt.imposterHintLevel, null, 'Results imposterHintLevel must be null pre-results');
    assert.strictEqual(innSt.imposterHint, null, 'Results imposterHint must be null pre-results for Innocent');
    assert.strictEqual(innSt.imposterHintLevel, null, 'Results imposterHintLevel must be null pre-results for Innocent');
    assert.ok(impSt.players.every(p => p.imposterHint === undefined), 'players[].imposterHint must be undefined pre-results');
    assert.ok(innSt.players.every(p => p.imposterHint === undefined), 'players[].imposterHint must be undefined pre-results');
    roomManager.playAgain(featRoom.code, 'feat_h2');
  }

  // 5-player 2-imposter Classic level 2 -> results reveals imposterHint for every imposter ONLY
  roomManager.joinRoom(featRoom.code, 'feat_3', 'Feat3', '🦁');
  roomManager.joinRoom(featRoom.code, 'feat_4', 'Feat4', '🐨');
  assert.ifError(roomManager.updateSettings(featRoom.code, 'feat_h2', { imposterCount: 2, imposterHintLevel: 2, doubleBlind: false }).error);
  assert.ifError(roomManager.startGame(featRoom.code, 'feat_h2').error);
  const expectedBalancedHint = wordHints[featRoom.currentWord].balanced;
  assert.strictEqual(featRoom.imposterHint, expectedBalancedHint);
  assert.strictEqual(featRoom.imposterHintLevel, 2);
  for (const p of featRoom.players) roomManager.playerReady(featRoom.code, p.id);
  roomManager.startVoting(featRoom.code, 'feat_h2');
  roomManager.forceAdvancePhase(featRoom.code, 'feat_h2'); // 0 votes -> results
  assert.strictEqual(featRoom.phase, 'results');
  const imp2Id = featRoom.imposterIds[0];
  const inn2Id = featRoom.players.find(p => !featRoom.imposterIds.includes(p.id)).id;
  for (const viewerId of [imp2Id, inn2Id]) {
    const resSt = roomManager.getClientState(featRoom, viewerId);
    assert.strictEqual(resSt.imposterHint, expectedBalancedHint);
    assert.strictEqual(resSt.imposterHintLevel, 2);
    for (const p of resSt.players) {
      if (featRoom.imposterIds.includes(p.id)) {
        assert.strictEqual(p.imposterHint, expectedBalancedHint, 'Each imposter must have imposterHint at results');
      } else {
        assert.strictEqual(p.imposterHint, undefined, 'Innocents must not have imposterHint at results');
      }
    }
  }
  assert.ifError(roomManager.playAgain(featRoom.code, 'feat_h2').error);
  assert.strictEqual(featRoom.imposterHint, null, 'playAgain must clear imposterHint');
  assert.strictEqual(featRoom.imposterHintLevel, null, 'playAgain must clear imposterHintLevel');

  // Double Blind NEVER attaches hint
  assert.ifError(roomManager.updateSettings(featRoom.code, 'feat_h2', { doubleBlind: true, imposterHintLevel: 3 }).error);
  roomManager.startGame(featRoom.code, 'feat_h2');
  for (const p of featRoom.players) {
    assert.strictEqual(roomManager.getClientState(featRoom, p.id).roleInfo.hint, undefined);
  }
  roomManager.evictRoom(featRoom.code);
  console.log('✅ word_hints (410/410), imposterHintLevel (0..3), sanitizeAvatarCustom, updatePlayerAvatar & 30m cleanup verified');
}

// Multi-select Word & Question Categories Unit Tests
{
  const mcRoom = roomManager.createRoom('mc_h', 'MCHost', '🦊');
  roomManager.joinRoom(mcRoom.code, 'mc_1', 'MC1', '🐱');
  roomManager.joinRoom(mcRoom.code, 'mc_2', 'MC2', '🐶');

  // Defaults
  assert.deepStrictEqual(mcRoom.settings.categoryIds, []);
  assert.strictEqual(mcRoom.settings.categoryId, 'all');
  assert.deepStrictEqual(mcRoom.settings.questionCategoryIds, []);
  assert.strictEqual(mcRoom.settings.questionCategoryId, 'all');

  // Classic validation rejects non-arrays, unknown IDs, 'all' inside array
  assert.ok(roomManager.updateSettings(mcRoom.code, 'mc_h', { categoryIds: 'food' }).error);
  assert.ok(roomManager.updateSettings(mcRoom.code, 'mc_h', { categoryIds: ['nonexistent'] }).error);
  assert.ok(roomManager.updateSettings(mcRoom.code, 'mc_h', { categoryIds: ['all'] }).error);
  assert.ok(roomManager.updateSettings(mcRoom.code, 'mc_h', { categoryIds: [123] }).error);

  // Dedupe & canonical ordering -> categoryId 'multi'
  assert.ifError(
    roomManager.updateSettings(mcRoom.code, 'mc_h', { categoryIds: ['animals', 'food', 'animals'] }).error
  );
  assert.deepStrictEqual(mcRoom.settings.categoryIds, ['food', 'animals']);
  assert.strictEqual(mcRoom.settings.categoryId, 'multi');

  // Normal Classic draws strictly from selected subset and hits both across trials
  const seenClassicCats = new Set();
  for (let i = 0; i < 20; i++) {
    assert.ifError(roomManager.startGame(mcRoom.code, 'mc_h').error);
    assert.ok(['food', 'animals'].includes(mcRoom.currentCategory.id));
    seenClassicCats.add(mcRoom.currentCategory.id);
    roomManager.playAgain(mcRoom.code, 'mc_h');
  }
  assert.deepStrictEqual([...seenClassicCats].sort(), ['animals', 'food']);

  // Double Blind Classic (Random level 0 & Balanced level 2) respects categoryIds
  for (const lvl of [0, 2]) {
    assert.ifError(
      roomManager.updateSettings(mcRoom.code, 'mc_h', { doubleBlind: true, imposterHintLevel: lvl }).error
    );
    for (let i = 0; i < 10; i++) {
      assert.ifError(roomManager.startGame(mcRoom.code, 'mc_h').error);
      assert.ok(['food', 'animals'].includes(mcRoom.currentCategory.id));
      roomManager.playAgain(mcRoom.code, 'mc_h');
    }
  }

  // Selecting all 6 word categories normalizes to [] / 'all'
  const allWordIds = JSON.parse(fs.readFileSync(path.join(__dirname, 'words.json'), 'utf-8')).map(c => c.id);
  assert.ifError(roomManager.updateSettings(mcRoom.code, 'mc_h', { categoryIds: allWordIds }).error);
  assert.deepStrictEqual(mcRoom.settings.categoryIds, []);
  assert.strictEqual(mcRoom.settings.categoryId, 'all');

  // Legacy single categoryId stays synced with categoryIds
  assert.ifError(roomManager.updateSettings(mcRoom.code, 'mc_h', { categoryId: 'jobs' }).error);
  assert.deepStrictEqual(mcRoom.settings.categoryIds, ['jobs']);
  assert.strictEqual(mcRoom.settings.categoryId, 'jobs');
  assert.ifError(roomManager.updateSettings(mcRoom.code, 'mc_h', { categoryId: 'all' }).error);
  assert.deepStrictEqual(mcRoom.settings.categoryIds, []);

  // Question Mode multi-select validation & pooling
  roomManager.clearCustomQuestions(mcRoom.code, 'mc_h');
  assert.ifError(roomManager.updateSettings(mcRoom.code, 'mc_h', { gameMode: 'questions', includeAdultQuestions: false }).error);
  assert.ok(roomManager.updateSettings(mcRoom.code, 'mc_h', { questionCategoryIds: 'Travel' }).error);
  assert.ok(roomManager.updateSettings(mcRoom.code, 'mc_h', { questionCategoryIds: ['all'] }).error);
  assert.ok(roomManager.updateSettings(mcRoom.code, 'mc_h', { questionCategoryIds: ['No Such Topic'] }).error);
  assert.ok(roomManager.updateSettings(mcRoom.code, 'mc_h', { questionCategoryIds: ['Custom Questions'] }).error);

  assert.ifError(
    roomManager.updateSettings(mcRoom.code, 'mc_h', {
      questionCategoryIds: ['Travel', 'Food & Dining', 'Travel']
    }).error
  );
  assert.deepStrictEqual(mcRoom.settings.questionCategoryIds, ['Travel', 'Food & Dining']);
  assert.strictEqual(mcRoom.settings.questionCategoryId, 'multi');

  const seenQCats = new Set();
  for (let i = 0; i < 20; i++) {
    assert.ifError(roomManager.startGame(mcRoom.code, 'mc_h').error);
    assert.ok(['Travel', 'Food & Dining'].includes(mcRoom.currentQuestionPair.category));
    seenQCats.add(mcRoom.currentQuestionPair.category);
    roomManager.playAgain(mcRoom.code, 'mc_h');
  }
  assert.deepStrictEqual([...seenQCats].sort(), ['Food & Dining', 'Travel']);

  // Explicitly multi-selecting After Dark (18+) overrides includeAdultQuestions: false
  assert.ifError(
    roomManager.updateSettings(mcRoom.code, 'mc_h', {
      includeAdultQuestions: false,
      questionCategoryIds: ['Food & Dining', 'After Dark (18+)']
    }).error
  );
  let sawAdultMulti = false;
  for (let i = 0; i < 40; i++) {
    assert.ifError(roomManager.startGame(mcRoom.code, 'mc_h').error);
    assert.ok(['Food & Dining', 'After Dark (18+)'].includes(mcRoom.currentQuestionPair.category));
    if (mcRoom.currentQuestionPair.category === 'After Dark (18+)') sawAdultMulti = true;
    roomManager.playAgain(mcRoom.code, 'mc_h');
  }
  assert.ok(sawAdultMulti, 'Explicitly selecting After Dark (18+) in multi-select must include it');

  // Mixing Custom Questions + curated, then pruning Custom Questions when removed/cleared
  const cqAdd = roomManager.addCustomQuestion(mcRoom.code, 'mc_h', {
    normalQuestion: 'Multi select normal test prompt?',
    imposterQuestion: 'Multi select imposter test prompt?'
  });
  assert.ifError(cqAdd.error);
  assert.ifError(
    roomManager.updateSettings(mcRoom.code, 'mc_h', {
      questionCategoryIds: ['Custom Questions', 'Food & Dining']
    }).error
  );
  let sawCustomMulti = false;
  let sawFoodMulti = false;
  for (let i = 0; i < 30; i++) {
    assert.ifError(roomManager.startGame(mcRoom.code, 'mc_h').error);
    assert.ok(['Custom Questions', 'Food & Dining'].includes(mcRoom.currentQuestionPair.category));
    if (mcRoom.currentQuestionPair.category === 'Custom Questions') sawCustomMulti = true;
    if (mcRoom.currentQuestionPair.category === 'Food & Dining') sawFoodMulti = true;
    roomManager.playAgain(mcRoom.code, 'mc_h');
  }
  assert.ok(sawCustomMulti && sawFoodMulti, 'Multi-select pool must include both Custom Questions and Food & Dining');

  // Removing last custom question prunes only 'Custom Questions' while retaining 'Food & Dining'
  assert.ifError(roomManager.removeCustomQuestion(mcRoom.code, 'mc_h', cqAdd.customPair.id).error);
  assert.deepStrictEqual(mcRoom.settings.questionCategoryIds, ['Food & Dining']);
  assert.strictEqual(mcRoom.settings.questionCategoryId, 'Food & Dining');

  // Sole 'Custom Questions' selection resets to [] / 'all' on clearCustomQuestions
  const cqAdd2 = roomManager.addCustomQuestion(mcRoom.code, 'mc_h', {
    normalQuestion: 'Sole custom normal test prompt?',
    imposterQuestion: 'Sole custom imposter test prompt?'
  });
  assert.ifError(cqAdd2.error);
  assert.ifError(
    roomManager.updateSettings(mcRoom.code, 'mc_h', { questionCategoryIds: ['Custom Questions'] }).error
  );
  assert.ifError(roomManager.clearCustomQuestions(mcRoom.code, 'mc_h').error);
  assert.deepStrictEqual(mcRoom.settings.questionCategoryIds, []);
  assert.strictEqual(mcRoom.settings.questionCategoryId, 'all');

  roomManager.evictRoom(mcRoom.code);
  console.log('✅ Multi-select Word & Question categories (sync, pools, Double Blind, 18+, pruning) verified');
}

console.log('\n🎉 ALL ROOM MANAGER, MULTI-IMPOSTER, QUESTION MODE & CUSTOM QUESTION TESTS PASSED!\n');
} finally {
  roomManager.lobbyGraceMs = 30000;
  roomManager.setOnRoomUpdated(null);
  try {
    if (fs.existsSync(customQuestionsTestFile)) {
      fs.unlinkSync(customQuestionsTestFile);
    }
  } catch {
    // Ignore temp file cleanup error
  }
}
})().catch((err) => {
  console.error('❌ Test Run Failed:', err);
  process.exit(1);
});

