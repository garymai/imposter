const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
let socketIoClientPath;
try {
  socketIoClientPath = require.resolve('socket.io-client', {
    paths: [__dirname, path.join(__dirname, '../client/node_modules')]
  });
} catch {
  socketIoClientPath = 'socket.io-client';
}
const { io: ClientIO } = require(socketIoClientPath);
const assert = require('assert');

const tempCustomFile = path.join(os.tmpdir(), `imposter_e2e_custom_${process.pid}.json`);
process.env.CUSTOM_QUESTIONS_PATH = tempCustomFile;
fs.writeFileSync(tempCustomFile, '[]', 'utf-8');

const { registerSocketHandlers, clearPendingBroadcasts } = require('./socketHandlers');
const roomManager = require('./roomManager');
const { getLocalIpAddress } = require('./networkUtils');

function emitAck(socket, event, payload, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout waiting for ack on "${event}"`));
    }, timeoutMs);
    socket.emit(event, payload, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

async function runE2ESimulation() {
  console.log('🚀 Starting Full-Stack End-to-End Multi-Device Simulation...\n');

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { cors: { origin: '*' } });

  io.on('connection', (socket) => {
    registerSocketHandlers(io, socket);
  });

  const allClients = [];
  const latestState = new Map();

  try {
    await new Promise((resolve) => server.listen(0, resolve));
    const port = server.address().port;
    console.log(`📡 Test server listening on port ${port}`);

    const SERVER_URL = `http://localhost:${port}`;

    // Helper to create client
    const createClient = () => {
      return new Promise((resolve, reject) => {
        const client = ClientIO(SERVER_URL, { transports: ['websocket'] });
        allClients.push(client);
        client.on('room_state', (s) => latestState.set(client, s));
        const timer = setTimeout(() => reject(new Error('Client connect timeout')), 4000);
        client.on('connect', () => {
          clearTimeout(timer);
          resolve(client);
        });
      });
    };

    const hostSocket = await createClient();
    const playerSockets = [
      await createClient(),
      await createClient(),
      await createClient(),
      await createClient(),
      await createClient()
    ];
    console.log('👥 6 client sockets connected (1 Host, 5 Mobile Players)');

    // 1. Host creates room
    const createRes = await emitAck(hostSocket, 'create_room', {
      playerName: 'Host Alice',
      avatar: '👑'
    });
    assert.ok(createRes.success);
    assert.ok(createRes.reconnectToken, 'create_room returns reconnectToken');
    const roomCode = createRes.roomCode;
    console.log(`✅ Host created room: ${roomCode}`);

    // 2. 5 players join
    const names = ['Bob', 'Charlie', 'Dave', 'Eve', 'Frank'];
    const playerTokens = [];
    for (let i = 0; i < playerSockets.length; i++) {
      const joinRes = await emitAck(playerSockets[i], 'join_room', {
        roomCode,
        playerName: names[i],
        avatar: '🐱'
      });
      assert.ok(joinRes.success);
      assert.ok(joinRes.reconnectToken);
      playerTokens.push(joinRes.reconnectToken);
    }
    console.log('✅ All 5 players joined room');

    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(latestState.get(hostSocket).players.length, 6);

    // 3. Host updates settings to 2 imposters
    await emitAck(hostSocket, 'update_settings', { newSettings: { imposterCount: 2 } });
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(latestState.get(hostSocket).settings.imposterCount, 2);
    console.log('✅ Settings set to 2 Imposters');

    // 4. Host starts game
    await emitAck(hostSocket, 'start_game', {});
    await new Promise((r) => setTimeout(r, 100));

    const gameClients = [hostSocket, ...playerSockets];
    const allStates = gameClients.map((c) => latestState.get(c));

    assert.strictEqual(allStates[0].phase, 'role_reveal');

    // Count roles
    const imposterStates = allStates.filter((s) => s.roleInfo.role === 'imposter');
    const innocentStates = allStates.filter((s) => s.roleInfo.role === 'innocent');

    assert.strictEqual(imposterStates.length, 2, 'Must have exactly 2 imposters');
    assert.strictEqual(innocentStates.length, 4, 'Must have exactly 4 innocents');

    // Verify secret word & guessOptions security
    imposterStates.forEach((s) => {
      assert.strictEqual(s.roleInfo.word, null, 'Imposter must NOT receive secret word');
      assert.deepStrictEqual(s.guessOptions, [], 'Imposter must NOT receive guessOptions before imposter_guess');
    });
    const secretWord = innocentStates[0].roleInfo.word;
    assert.ok(secretWord, 'Innocents have secret word');
    innocentStates.forEach((s) => {
      assert.strictEqual(s.roleInfo.word, secretWord, 'All innocents have same word');
    });
    console.log(`✅ Roles securely assigned! Word is "${secretWord}". Imposters: ${imposterStates.length}, Innocents: ${innocentStates.length}`);

    // 5. All players ready
    for (const s of gameClients) {
      await emitAck(s, 'player_ready', {});
    }
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(latestState.get(hostSocket).phase, 'clue_round');
    console.log('✅ All players ready -> Clue round started');

    // 6. Start voting
    await emitAck(hostSocket, 'start_voting', {});
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(latestState.get(hostSocket).phase, 'voting');
    console.log('✅ Voting phase started');

    // 7. Test voting validation: try 1 vote in 2-imposter mode
    const badVoteRes = await emitAck(playerSockets[0], 'submit_vote', {
      targetIds: [allStates[0].players[1].id]
    });
    assert.ok(badVoteRes.error.includes('must vote for exactly 2'), 'Must reject 1-suspect vote in 2-imposter mode');
    console.log('✅ Rejected invalid 1-suspect vote in 2-imposter mode');

    // 8. Find imposter socket IDs and innocent socket IDs
    const imposterIds = allStates
      .filter((s) => s.roleInfo.role === 'imposter')
      .map((s) => s.myPlayerId);

    const innocentIds = allStates
      .filter((s) => s.roleInfo.role === 'innocent')
      .map((s) => s.myPlayerId);

    // Cast valid votes:
    // Innocents vote for both imposters!
    // Imposters vote for two innocents.
    for (const client of gameClients) {
      const isImp = imposterIds.includes(client.id);
      const targets = isImp ? innocentIds.slice(0, 2) : imposterIds;
      await emitAck(client, 'submit_vote', { targetIds: targets });
    }

    await new Promise((r) => setTimeout(r, 100));

    // Both imposters received 4 votes each (top 2), so both are caught!
    assert.strictEqual(latestState.get(hostSocket).phase, 'imposter_guess');
    console.log('✅ Top 2 vote recipients (both imposters) caught! Phase: imposter_guess');

    // 9. One caught imposter guesses the secret word correctly!
    const imposterClient = gameClients.find((c) => imposterIds.includes(c.id));
    const guessRes = await emitAck(imposterClient, 'submit_imposter_guess', {
      guessedWord: secretWord
    });
    assert.ok(guessRes.isCorrect);

    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(latestState.get(hostSocket).phase, 'results');
    assert.strictEqual(latestState.get(hostSocket).winner, 'imposters');
    console.log(`✅ Imposter guessed secret word correctly! Winner: ${latestState.get(hostSocket).winner}`);

    // 10. Play Again
    await emitAck(hostSocket, 'play_again', {});
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(latestState.get(hostSocket).phase, 'lobby');
    assert.strictEqual(latestState.get(hostSocket).players.length, 6);
    console.log('✅ Play Again reset to lobby with 6 players intact');

    // 11. Null/missing payloads & unjoined socket !roomCode error callbacks do not crash server
    const unjoinedClient = await createClient();
    const nullCreateRes = await emitAck(unjoinedClient, 'create_room', null);
    assert.ok(nullCreateRes.success || nullCreateRes.error, 'Null create_room handled without crash');
    await emitAck(unjoinedClient, 'leave_room', null);

    const notInRoomVote = await emitAck(unjoinedClient, 'submit_vote', null);
    assert.strictEqual(notInRoomVote.error, 'Not in a room', '!roomCode submit_vote returns error callback');

    const nullSettingsRes = await emitAck(hostSocket, 'update_settings', null);
    assert.strictEqual(nullSettingsRes.error, 'Invalid settings', 'Null update_settings returns error');
    console.log('✅ Null payloads and unjoined !roomCode error callbacks handled safely');

    // 12. Live reconnectToken takeover, voting out disconnected imposter, & explicit leave_room on results
    await emitAck(hostSocket, 'update_settings', { newSettings: { imposterCount: 1 } });
    await emitAck(hostSocket, 'start_game', {});
    await new Promise((r) => setTimeout(r, 100));

    // Bob's new network socket takes over while old Bob socket (playerSockets[0]) is still connected
    const oldBob = playerSockets[0];
    let oldBobDisconnected = false;
    oldBob.on('disconnect', () => {
      oldBobDisconnected = true;
    });
    const bobNewSocket = await createClient();

    const takeoverRes = await emitAck(bobNewSocket, 'join_room', {
      roomCode,
      playerName: 'Bob',
      avatar: '🐱',
      reconnectToken: playerTokens[0]
    });
    assert.ok(takeoverRes.success && takeoverRes.reconnected);
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(oldBobDisconnected, true, 'Stale socket is disconnected on live token takeover');
    console.log('✅ Live token takeover disconnected stale socket');

    const activeClients = [hostSocket, bobNewSocket, ...playerSockets.slice(1)];
    for (const c of activeClients) {
      await emitAck(c, 'player_ready', {});
    }
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(latestState.get(hostSocket).phase, 'clue_round');

    await emitAck(hostSocket, 'start_voting', {});
    await new Promise((r) => setTimeout(r, 100));

    // Disconnect the imposter during voting, then have everyone else vote them out
    const impSock = activeClients.find((c) => latestState.get(c)?.roleInfo?.role === 'imposter');
    assert.ok(impSock, 'Found round 2 imposter client');
    const impSockId = impSock.id;

    impSock.disconnect();
    await new Promise((r) => setTimeout(r, 100));

    const remainingClients = activeClients.filter((c) => c !== impSock);
    for (const c of remainingClients) {
      const voteRes = await emitAck(c, 'submit_vote', { targetIds: [impSockId] });
      assert.ok(voteRes.success, 'Remaining players can vote for disconnected imposter');
    }
    await new Promise((r) => setTimeout(r, 100));

    const activeHost = remainingClients.find((c) => latestState.get(c)?.isHost);
    assert.ok(activeHost, 'Active connected host exists after imposter disconnect');
    assert.strictEqual(latestState.get(activeHost).phase, 'imposter_guess');
    assert.strictEqual(latestState.get(activeHost).imposterDisconnected, true);

    await emitAck(activeHost, 'skip_imposter_guess', {});
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(latestState.get(activeHost).phase, 'results');

    // 13. Explicit leave_room on results must NOT snap leaving client back into results
    const nonHostRemaining = remainingClients.filter((c) => c !== activeHost);
    const leavingClient = nonHostRemaining[0];
    const secondLeavingClient = nonHostRemaining[1];
    let leftReceivedAfterLeave = false;
    leavingClient.on('room_state', () => {
      leftReceivedAfterLeave = true;
    });
    await emitAck(leavingClient, 'leave_room', {});
    await emitAck(secondLeavingClient, 'leave_room', {});
    await emitAck(activeHost, 'play_again', {});
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(
      leftReceivedAfterLeave,
      false,
      'Client that left from results must not receive subsequent room_state broadcasts'
    );
    console.log('✅ Disconnected-imposter voting and leave_room broadcast isolation verified');

    // 14. Classic Mode clue_round turn progression via next_clue (stale index & non-numeric payload guards)
    const clueHost = await createClient();
    const clueP2 = await createClient();
    const clueP3 = await createClient();
    const clueCreate = await emitAck(clueHost, 'create_room', { playerName: 'ClueHost', avatar: '👑' });
    const clueCode = clueCreate.roomCode;
    await emitAck(clueP2, 'join_room', { roomCode: clueCode, playerName: 'ClueBob', avatar: '🐶' });
    await emitAck(clueP3, 'join_room', { roomCode: clueCode, playerName: 'ClueCat', avatar: '🐱' });
    await emitAck(clueHost, 'start_game', {});
    const clueClients = [clueHost, clueP2, clueP3];
    for (const c of clueClients) {
      await emitAck(c, 'player_ready', {});
    }
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(latestState.get(clueHost).phase, 'clue_round');
    assert.strictEqual(latestState.get(clueHost).currentClueIndex, 0);

    const firstSpeakerId = latestState.get(clueHost).currentCluePlayerId;
    const firstSpeakerClient = clueClients.find((c) => c.id === firstSpeakerId);
    const nextRes0 = await emitAck(firstSpeakerClient, 'next_clue', { expectedIndex: 0 });
    assert.ok(nextRes0.success, 'Speaker 0 advances turn 0 -> 1');
    const staleNext = await emitAck(clueHost, 'next_clue', { expectedIndex: 0 });
    assert.ok(staleNext.error, 'Stale expectedIndex is rejected');
    roomManager.clueAdvanceGuardMs = 10;
    await new Promise((r) => setTimeout(r, 20));
    const badTypeNext = await emitAck(clueHost, 'next_clue', { expectedIndex: { bad: true } });
    assert.ok(badTypeNext.success, 'Non-numeric expectedIndex from host advances safely');
    const finalNext = await emitAck(clueHost, 'next_clue', {});
    assert.ok(finalNext.success, 'Final next_clue auto-transitions to voting');
    roomManager.clueAdvanceGuardMs = 500;
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(latestState.get(clueHost).phase, 'voting');
    console.log('✅ Classic clue_round next_clue progression & guards verified');

    // 15. Question Mode + Custom Questions E2E (validation, author protection, answers, voting, clear_custom_questions)
    await emitAck(clueHost, 'play_again', {});
    await emitAck(clueHost, 'update_settings', { newSettings: { gameMode: 'questions', imposterCount: 1 } });
    const sameCqRes = await emitAck(clueP2, 'add_custom_question', {
      normalQuestion: 'Identical prompt?',
      imposterQuestion: 'identical prompt?'
    });
    assert.ok(sameCqRes.error, 'Identical normal and imposter questions rejected over Socket.IO');

    const validCqRes = await emitAck(clueP2, 'add_custom_question', {
      normalQuestion: 'Favorite weekend breakfast?',
      imposterQuestion: 'Favorite midnight snack?'
    });
    assert.ok(validCqRes.success);
    await emitAck(clueHost, 'update_settings', { newSettings: { questionCategoryId: 'Custom Questions' } });
    await emitAck(clueHost, 'start_game', {});
    await new Promise((r) => setTimeout(r, 80));

    assert.strictEqual(latestState.get(clueHost).phase, 'question_answering');
    assert.notStrictEqual(latestState.get(clueP2).roleInfo.question, undefined);
    const qImpClient = clueClients.find((c) => latestState.get(c).roleInfo.question === 'Favorite midnight snack?');
    assert.ok(qImpClient && qImpClient !== clueP2, 'Author ClueBob is protected from being Question Mode imposter');

    for (const c of clueClients) {
      const ansRes = await emitAck(c, 'submit_answer', { answer: c === qImpClient ? 'Cold pizza' : 'Pancakes' });
      assert.ok(ansRes.success);
    }
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(latestState.get(clueHost).phase, 'question_reveal');
    assert.strictEqual(latestState.get(clueHost).questionAuthor, null, 'Author hidden in question_reveal');

    await emitAck(clueHost, 'start_voting', {});
    for (const c of clueClients) {
      const target = c === qImpClient ? clueP2.id : qImpClient.id;
      await emitAck(c, 'submit_vote', { targetIds: [target] });
    }
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(latestState.get(clueHost).phase, 'results', 'Question Mode skips imposter_guess');
    assert.strictEqual(latestState.get(clueHost).winner, 'innocents');
    assert.strictEqual(latestState.get(clueHost).questionAuthor, 'ClueBob', 'Author revealed at results');

    await emitAck(clueHost, 'play_again', {});
    const clearCqRes = await emitAck(clueHost, 'clear_custom_questions', {});
    assert.ok(clearCqRes.success);
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(latestState.get(clueHost).customQuestionsCount, 0);
    assert.strictEqual(latestState.get(clueHost).settings.questionCategoryId, 'all');
    console.log('✅ Question Mode E2E flow & custom questions lifecycle verified');

    // 16. Async lobby disconnect grace timer broadcasts room_state & recovers host for new joiners
    roomManager.lobbyGraceMs = 80;
    const graceHostSock = await createClient();
    const graceCreate = await emitAck(graceHostSock, 'create_room', { playerName: 'GraceHost', avatar: '👑' });
    const graceCode = graceCreate.roomCode;
    graceHostSock.disconnect();
    await new Promise((r) => setTimeout(r, 20));

    const graceBobSock = await createClient();
    const graceBroadcastPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout waiting for lobby grace timer broadcast')), 2000);
      graceBobSock.on('room_state', (s) => {
        if (s && s.code === graceCode && s.players.every((p) => p.name !== 'GraceHost')) {
          clearTimeout(timer);
          resolve(s);
        }
      });
    });

    const graceBobJoin = await emitAck(graceBobSock, 'join_room', {
      roomCode: graceCode,
      playerName: 'GraceBob',
      avatar: '🐶'
    });
    assert.ok(graceBobJoin.success);
    assert.strictEqual(graceBobJoin.state.isHost, true, 'New joiner recovers host immediately when existing host is offline');
    const prunedBroadcast = await graceBroadcastPromise;
    assert.strictEqual(prunedBroadcast.players.length, 1, 'Grace timer broadcast removes expired offline host on clients');
    roomManager.lobbyGraceMs = 30000;
    console.log('✅ Async lobby grace timer Socket.IO broadcast & host recovery verified');

    // 17. Mid-game leave during imposter_guess, mid-game End Round (play_again) reconnect, full mid-game abandon cleanup, & networkUtils
    const mgHost = await createClient();
    const mgP2 = await createClient();
    const mgP3 = await createClient();
    const mgCreate = await emitAck(mgHost, 'create_room', { playerName: 'MgHost', avatar: '👑' });
    const mgCode = mgCreate.roomCode;
    const mgP2Join = await emitAck(mgP2, 'join_room', { roomCode: mgCode, playerName: 'MgBob', avatar: '🐶' });
    const mgP3Join = await emitAck(mgP3, 'join_room', { roomCode: mgCode, playerName: 'MgCat', avatar: '🐱' });
    const mgClients = [mgHost, mgP2, mgP3];

    await emitAck(mgHost, 'start_game', {});
    for (const c of mgClients) await emitAck(c, 'player_ready', {});
    await emitAck(mgHost, 'start_voting', {});
    await new Promise((r) => setTimeout(r, 80));

    const mgImpClient = mgClients.find((c) => latestState.get(c)?.roleInfo?.role === 'imposter');
    const mgInnClients = mgClients.filter((c) => c !== mgImpClient);
    for (const c of mgInnClients) await emitAck(c, 'submit_vote', { targetIds: [mgImpClient.id] });
    await emitAck(mgImpClient, 'submit_vote', { targetIds: [mgInnClients[0].id] });
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(latestState.get(mgInnClients[0]).phase, 'imposter_guess');

    // Caught imposter explicitly clicks mid-game Leave -> auto-concludes in results
    await emitAck(mgImpClient, 'leave_room', {});
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(
      latestState.get(mgInnClients[0]).phase,
      'results',
      'Explicit leave by caught imposter auto-concludes imposter_guess into results'
    );
    assert.strictEqual(latestState.get(mgInnClients[0]).winner, 'innocents');

    // Remaining players start a new round -> one disconnects transiently -> host triggers mid-game End Round (play_again) -> offline player rejoins cleanly with fresh token
    const mgActiveHost = mgInnClients.find((c) => latestState.get(c)?.isHost);
    const mgOtherInn = mgInnClients.find((c) => c !== mgActiveHost);
    const mgOtherOldToken = mgOtherInn === mgP2 ? mgP2Join.reconnectToken : mgP3Join.reconnectToken;
    const mgOtherName = mgOtherInn === mgP2 ? 'MgBob' : 'MgCat';
    await emitAck(mgActiveHost, 'play_again', {});
    const mgThird = await createClient();
    await emitAck(mgThird, 'join_room', { roomCode: mgCode, playerName: 'MgThird', avatar: '🦊' });
    await emitAck(mgActiveHost, 'start_game', {});
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(latestState.get(mgActiveHost).phase, 'role_reveal');

    mgOtherInn.disconnect();
    await new Promise((r) => setTimeout(r, 80));
    await emitAck(mgActiveHost, 'play_again', {}); // Mid-game End Round prunes offline mgOtherInn
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(latestState.get(mgActiveHost).phase, 'lobby');

    const mgRejoinSock = await createClient();
    const keptRejoinRes = await emitAck(mgRejoinSock, 'join_room', {
      roomCode: mgCode,
      playerName: mgOtherName,
      avatar: '🐶',
      reconnectToken: mgOtherOldToken
    });
    assert.ok(
      keptRejoinRes.success && keptRejoinRes.reconnected,
      'Transiently disconnected player kept on play_again reconnects with their token during lobby grace'
    );

    // Start game again and have all 3 explicitly leave mid-game -> room deleted immediately
    await emitAck(mgActiveHost, 'start_game', {});
    await new Promise((r) => setTimeout(r, 80));
    await emitAck(mgActiveHost, 'leave_room', {});
    await emitAck(mgThird, 'leave_room', {});
    await emitAck(mgRejoinSock, 'leave_room', {});
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(roomManager.rooms.has(mgCode), false, 'All-explicit mid-game leave deletes room immediately');

    const detectedIp = getLocalIpAddress();
    assert.strictEqual(typeof detectedIp === 'string' && detectedIp.length > 0, true, 'getLocalIpAddress returns valid string');
    console.log('✅ Mid-game imposter leave auto-conclude, End Round stale-token rejoin, full abandon cleanup & networkUtils verified');

    // 18. Host AFK recovery controls E2E (kick_player, force_advance, skip_imposter_guess while connected)
    const afkH = await createClient();
    const afkP1 = await createClient();
    const afkP2 = await createClient();
    const afkP3 = await createClient();
    const afkCreate = await emitAck(afkH, 'create_room', { playerName: 'AfkE2EHost', avatar: '👑' });
    const afkCode = afkCreate.roomCode;
    await emitAck(afkP1, 'join_room', { roomCode: afkCode, playerName: 'AfkE2E1', avatar: '🐶' });
    await emitAck(afkP2, 'join_room', { roomCode: afkCode, playerName: 'AfkE2E2', avatar: '🐱' });
    await emitAck(afkP3, 'join_room', { roomCode: afkCode, playerName: 'AfkE2E3', avatar: '🐸' });
    const afkP3Kicked = new Promise((resolve) => afkP3.once('kicked', resolve));
    const kickRes = await emitAck(afkH, 'kick_player', { targetPlayerId: afkP3.id });
    assert.ok(kickRes.success, 'Host kick_player succeeds in lobby');
    const kickedPayload = await afkP3Kicked;
    assert.strictEqual(kickedPayload.roomCode, afkCode, 'Kicked socket receives kicked event');

    // Regression (BUG-02): Kicked player immediately creating a new room must NOT be disconnected by the 50ms timer
    let kickedVictimDisconnected = false;
    afkP3.on('disconnect', () => {
      kickedVictimDisconnected = true;
    });
    const victimNewRoom = await emitAck(afkP3, 'create_room', { playerName: 'AfkE2E3Fresh', avatar: '🐸' });
    assert.ok(victimNewRoom.success && victimNewRoom.roomCode, 'Kicked player can immediately create a new room');
    await new Promise((r) => setTimeout(r, 120));
    assert.strictEqual(kickedVictimDisconnected, false, '50ms kick timer must NOT disconnect socket after joining a new room');
    assert.strictEqual(afkP3.connected, true);
    await emitAck(afkP3, 'leave_room', {});

    await emitAck(afkH, 'start_game', {});
    await new Promise((r) => setTimeout(r, 60));
    const nonHostFa = await emitAck(afkP1, 'force_advance', {});
    assert.ok(nonHostFa.error, 'Non-host force_advance rejected');
    const faRes = await emitAck(afkH, 'force_advance', {});
    assert.ok(faRes.success && faRes.phase === 'clue_round', 'Host force_advance unstuck role_reveal');
    await emitAck(afkH, 'start_voting', {});
    await new Promise((r) => setTimeout(r, 60));
    const afkAll = [afkH, afkP1, afkP2];
    const afkImpSock = afkAll.find((c) => latestState.get(c)?.roleInfo?.role === 'imposter');
    const afkInnSock = afkAll.find((c) => c !== afkImpSock);
    await emitAck(afkInnSock, 'submit_vote', { targetIds: [afkImpSock.id] });
    const faVoteRes = await emitAck(afkH, 'force_advance', {});
    assert.ok(faVoteRes.success && faVoteRes.phase === 'imposter_guess', 'Host force_advance forced vote tally');
    const skipConnRes = await emitAck(afkH, 'skip_imposter_guess', {});
    assert.ok(skipConnRes.success, 'Host skip_imposter_guess succeeds even while imposter is connected');
    await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual(latestState.get(afkH).phase, 'results');
    assert.strictEqual(latestState.get(afkH).winner, 'innocents');
    console.log('✅ Host AFK recovery E2E controls (kick_player, force_advance, skip_imposter_guess) verified');

    // 19. 12-player / 4-imposter Classic E2E (min threshold, teammate reveal, 4-suspect vote, catch all 4)
    const expClients = [];
    for (let i = 0; i < 12; i++) expClients.push(await createClient());
    const expCreate = await emitAck(expClients[0], 'create_room', { playerName: 'Exp0', avatar: '👑' });
    const expCode = expCreate.roomCode;
    for (let i = 1; i < 12; i++) {
      const jr = await emitAck(expClients[i], 'join_room', {
        roomCode: expCode,
        playerName: `Exp${i}`,
        avatar: '🐱'
      });
      assert.ok(jr.success);
    }
    const set4Res = await emitAck(expClients[0], 'update_settings', {
      newSettings: { imposterCount: 4, gameMode: 'classic', allowImposterTeammateReveal: true }
    });
    assert.ok(set4Res.success);
    assert.ok((await emitAck(expClients[0], 'start_game', {})).success);
    await new Promise((r) => setTimeout(r, 120));

    const expImpClients = expClients.filter((c) => latestState.get(c)?.roleInfo?.role === 'imposter');
    const expInnClients = expClients.filter((c) => latestState.get(c)?.roleInfo?.role === 'innocent');
    assert.strictEqual(expImpClients.length, 4, 'Must deal 4 imposters');
    assert.strictEqual(expInnClients.length, 8, 'Must deal 8 innocents');
    expImpClients.forEach((c) => {
      assert.strictEqual(latestState.get(c).roleInfo.fellowImposters.length, 3, 'Each imposter sees 3 teammates');
    });
    for (const c of expClients) await emitAck(c, 'player_ready', {});
    await emitAck(expClients[0], 'start_voting', {});
    await new Promise((r) => setTimeout(r, 80));

    const expImpIds = expImpClients.map((c) => c.id);
    const expInnIds = expInnClients.map((c) => c.id);
    for (const c of expInnClients) {
      assert.ok((await emitAck(c, 'submit_vote', { targetIds: expImpIds })).success);
    }
    for (const c of expImpClients) {
      assert.ok((await emitAck(c, 'submit_vote', { targetIds: expInnIds.slice(0, 4) })).success);
    }
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(latestState.get(expClients[0]).phase, 'imposter_guess');
    assert.strictEqual(latestState.get(expClients[0]).voteResults.allImpostersCaught, true);
    await emitAck(expImpClients[0], 'submit_imposter_guess', { guessedWord: 'DefinitelyWrongWordXYZ' });
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(latestState.get(expClients[0]).phase, 'results');
    assert.strictEqual(latestState.get(expClients[0]).winner, 'innocents');
    console.log('✅ 12-player / 4-imposter Classic E2E verified');

    // 20. Round 3 BUG-4 E2E: voted target kicked or leaves mid-voting resets affected voter's hasVoted & allows re-vote
    for (const mode of ['kick', 'leave_room']) {
      const b4H = await createClient();
      const b4P1 = await createClient();
      const b4P2 = await createClient();
      const b4P3 = await createClient();
      const b4Create = await emitAck(b4H, 'create_room', { playerName: `B4H_${mode}`, avatar: '👑' });
      const b4Code = b4Create.roomCode;
      await emitAck(b4P1, 'join_room', { roomCode: b4Code, playerName: 'B4P1', avatar: '🐶' });
      await emitAck(b4P2, 'join_room', { roomCode: b4Code, playerName: 'B4P2', avatar: '🐱' });
      await emitAck(b4P3, 'join_room', { roomCode: b4Code, playerName: 'B4P3', avatar: '🐸' });
      const b4All = [b4H, b4P1, b4P2, b4P3];
      await emitAck(b4H, 'start_game', {});
      await new Promise((r) => setTimeout(r, 60));
      const b4Imp = b4All.find((c) => latestState.get(c)?.roleInfo?.role === 'imposter');
      const b4NonHostInns = b4All.filter((c) => c !== b4Imp && c !== b4H);
      const b4Target = b4NonHostInns[0];
      const b4Voter = b4All.find((c) => c !== b4Imp && c !== b4Target);
      const b4OtherInn = b4All.find((c) => c !== b4Imp && c !== b4Target && c !== b4Voter);
      for (const c of b4All) await emitAck(c, 'player_ready', {});
      await emitAck(b4H, 'start_voting', {});
      await new Promise((r) => setTimeout(r, 60));

      assert.ok((await emitAck(b4Voter, 'submit_vote', { targetIds: [b4Target.id] })).success);
      assert.ok((await emitAck(b4OtherInn, 'submit_vote', { targetIds: [b4Imp.id] })).success);
      assert.ok((await emitAck(b4Imp, 'submit_vote', { targetIds: [b4OtherInn.id] })).success);

      if (mode === 'kick') {
        assert.ok((await emitAck(b4H, 'kick_player', { targetPlayerId: b4Target.id })).success);
      } else {
        assert.ok((await emitAck(b4Target, 'leave_room', {})).success);
      }
      await new Promise((r) => setTimeout(r, 60));

      const afterState = latestState.get(b4Voter);
      assert.strictEqual(afterState.phase, 'voting', `${mode}: stays in voting awaiting re-vote`);
      assert.strictEqual(
        afterState.players.find((p) => p.id === b4Voter.id).hasVoted,
        false,
        `${mode}: affected voter hasVoted reset to false`
      );
      const revoteRes = await emitAck(b4Voter, 'submit_vote', { targetIds: [b4Imp.id] });
      assert.ok(revoteRes.success, `${mode}: affected voter can re-vote`);
      await new Promise((r) => setTimeout(r, 60));

      const finalState = latestState.get(b4Voter);
      assert.strictEqual(finalState.phase, 'imposter_guess', `${mode}: imposter caught after re-vote`);
      const totalVotes = Object.values(finalState.voteResults.voteCounts).reduce((a, b) => a + b, 0);
      assert.strictEqual(totalVotes, 3, `${mode}: all 3 active voters counted`);
    }
    console.log('✅ Mid-voting target kick/leave ballot clear & re-vote E2E verified');

    // 21. Per-IP create_room rate limiting
    let rateLimited = false;
    for (let i = 0; i < 20; i++) {
      const sock = await createClient();
      const res = await emitAck(sock, 'create_room', { playerName: `Flood${i}`, avatar: '🦊' });
      if (res.error && /too many rooms/i.test(res.error)) {
        rateLimited = true;
        break;
      }
    }
    assert.strictEqual(rateLimited, true, 'Excessive create_room burst must be rate-limited');
    console.log('✅ Per-IP create_room rate limiting verified');

    // 22. TRUST_PROXY client IP extraction, 24p LAN join, join_room brute-force limit, & per-socket mutation limit
    const { getClientIp, createBoundedRateLimiter } = require('./socketHandlers');
    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      delete process.env.TRUST_PROXY;
      assert.strictEqual(
        getClientIp({ handshake: { address: '127.0.0.1', headers: { 'x-forwarded-for': '203.0.113.9' } } }),
        '127.0.0.1',
        'Ignores X-Forwarded-For when TRUST_PROXY is unset'
      );
      process.env.TRUST_PROXY = '1';
      assert.strictEqual(
        getClientIp({ handshake: { address: '127.0.0.1', headers: { 'x-forwarded-for': '198.51.100.1, 203.0.113.9' } } }),
        '203.0.113.9',
        'Uses rightmost trusted hop when TRUST_PROXY=1'
      );
      assert.strictEqual(
        getClientIp({ handshake: { address: '::ffff:127.0.0.1', headers: { 'x-real-ip': '203.0.113.42' } } }),
        '203.0.113.42',
        'Falls back to X-Real-IP when TRUST_PROXY=1 and XFF missing'
      );
      process.env.TRUST_PROXY = '2';
      assert.strictEqual(
        getClientIp({ handshake: { address: '127.0.0.1', headers: { 'x-forwarded-for': '1.1.1.1, 198.51.100.1, 203.0.113.9' } } }),
        '198.51.100.1',
        'Uses 2nd hop from right when TRUST_PROXY=2'
      );
      process.env.TRUST_PROXY = 'true';
      assert.strictEqual(
        getClientIp({ handshake: { address: '127.0.0.1', headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' } } }),
        '1.1.1.1',
        'Trusts all hops when TRUST_PROXY=true (matches Express req.ip)'
      );
      process.env.TRUST_PROXY = 'loopback';
      assert.strictEqual(
        getClientIp({ handshake: { address: '203.0.113.77', headers: { 'x-forwarded-for': '1.2.3.4' } } }),
        '203.0.113.77',
        'TRUST_PROXY=loopback ignores XFF from untrusted peer'
      );
      assert.strictEqual(
        getClientIp({ handshake: { address: '127.0.0.1', headers: { 'x-forwarded-for': '1.2.3.4, 198.51.100.9', 'x-real-ip': '9.9.9.9' } } }),
        '198.51.100.9',
        'TRUST_PROXY=loopback walks XFF right-to-left and ignores X-Real-IP when XFF is present'
      );
      assert.strictEqual(
        getClientIp({ handshake: { address: '::ffff:127.0.0.1', headers: { 'x-forwarded-for': '198.51.100.9' } } }),
        '198.51.100.9',
        'TRUST_PROXY=loopback accepts XFF from trusted IPv4-mapped loopback peer'
      );
      process.env.TRUST_PROXY = '127.0.0.1';
      assert.strictEqual(
        getClientIp({ handshake: { address: '198.51.100.55', headers: { 'x-forwarded-for': '8.8.8.8' } } }),
        '198.51.100.55',
        'TRUST_PROXY=127.0.0.1 ignores XFF from untrusted peer'
      );
      process.env.TRUST_PROXY = '198.51.100.1';
      assert.strictEqual(
        getClientIp({ handshake: { address: '::ffff:127.0.0.1', headers: { 'x-real-ip': '9.9.9.9' } } }),
        '127.0.0.1',
        'TRUST_PROXY=198.51.100.1 ignores X-Real-IP from untrusted peer'
      );
      process.env.TRUST_PROXY = '10.0.0.0/8';
      assert.strictEqual(
        getClientIp({ handshake: { address: '203.0.113.99', headers: { 'x-forwarded-for': '198.51.100.2' } } }),
        '203.0.113.99',
        'TRUST_PROXY=10.0.0.0/8 ignores XFF from untrusted peer'
      );
      process.env.TRUST_PROXY = 'loopback, 10.0.0.0/8';
      assert.strictEqual(
        getClientIp({ handshake: { address: '127.0.0.1', headers: { 'x-forwarded-for': '1.2.3.4, 198.51.100.9, 10.1.2.3' } } }),
        '198.51.100.9',
        'TRUST_PROXY comma-separated list validates each hop right-to-left'
      );
      process.env.TRUST_PROXY = '1';

      // Bounded rate limiter cap check under 4,000+ distinct-IP burst
      const bounded = createBoundedRateLimiter({ windowMs: 60000, maxPerWindow: 15, maxEntries: 500, pruneIntervalMs: 30000 });
      for (let i = 0; i < 4000; i++) {
        bounded.consume(`10.${(i >> 8) & 255}.${i & 255}.1`, 100000 + i);
      }
      assert.ok(bounded.map.size <= 500, `Bounded rate map must stay <= 500 entries (got ${bounded.map.size})`);

      // Helper to connect with extraHeaders
      const createClientWithIp = (ip) => new Promise((resolve, reject) => {
        const client = ClientIO(SERVER_URL, {
          transports: ['websocket'],
          extraHeaders: { 'X-Forwarded-For': ip, 'X-Real-IP': ip }
        });
        allClients.push(client);
        client.on('room_state', (s) => latestState.set(client, s));
        const timer = setTimeout(() => reject(new Error('Client connect timeout')), 4000);
        client.on('connect', () => {
          clearTimeout(timer);
          resolve(client);
        });
      });

      // 17 distinct proxied clients can all create_room without colliding
      let proxiedCreated = 0;
      for (let i = 1; i <= 17; i++) {
        const s = await createClientWithIp(`203.0.113.${i}`);
        const res = await emitAck(s, 'create_room', { playerName: `Proxy${i}`, avatar: '🦊' });
        if (res && res.success) proxiedCreated += 1;
        await emitAck(s, 'leave_room', {});
      }
      assert.strictEqual(proxiedCreated, 17, 'All 17 distinct proxied IPs must pass create_room rate limit');

      // 24-player LAN party joining a valid room from ONE shared IP all succeed
      const lanIp = '198.51.100.50';
      const lanHost = await createClientWithIp(lanIp);
      const lanCreate = await emitAck(lanHost, 'create_room', { playerName: 'LanHost', avatar: '👑' });
      assert.ok(lanCreate.success);
      let lanJoined = 0;
      for (let i = 1; i <= 23; i++) {
        const p = await createClientWithIp(lanIp);
        const jr = await emitAck(p, 'join_room', {
          roomCode: lanCreate.roomCode,
          playerName: `LanP${i}`,
          avatar: '🐱'
        });
        if (jr && jr.success) lanJoined += 1;
      }
      assert.strictEqual(lanJoined, 23, 'All 23 LAN players on same IP must join valid 24p room');

      // Failed join_room brute-force attempts from one IP are throttled
      const bfClient = await createClientWithIp('198.51.100.99');
      let bfRateLimited = 0;
      for (let i = 0; i < 30; i++) {
        const res = await emitAck(bfClient, 'join_room', { roomCode: 'ZZZZ', playerName: 'Brute', avatar: '🤖' });
        if (res && res.error && /too many join attempts/i.test(res.error)) {
          bfRateLimited += 1;
        }
      }
      assert.ok(bfRateLimited >= 5, `Brute-force join_room guesses must be throttled (got ${bfRateLimited})`);

      // Per-socket mutation event flood is throttled
      let floodLimited = 0;
      for (let i = 0; i < 30; i++) {
        const res = await emitAck(lanHost, 'update_settings', { newSettings: { discussionTime: 90 } });
        if (res && res.error && /too many requests/i.test(res.error)) {
          floodLimited += 1;
        }
      }
      assert.ok(floodLimited >= 5, `Rapid mutation flood must be throttled (got ${floodLimited})`);

      // Live untrusted proxy peer cannot bypass create_room rate limit with spoofed XFF/X-Real-IP
      process.env.TRUST_PROXY = '198.51.100.1';
      const spoofedClient = await createClientWithIp('198.51.100.250');
      const spoofedRes = await emitAck(spoofedClient, 'create_room', { playerName: 'Spoof', avatar: '🤖' });
      assert.ok(
        spoofedRes && spoofedRes.error && /too many rooms/i.test(spoofedRes.error),
        `Untrusted peer must not bypass create_room rate limit via spoofed XFF (got ${JSON.stringify(spoofedRes)})`
      );
      console.log('✅ TRUST_PROXY IP extraction, bounded rate map, 24p LAN join, brute-force & mutation limits verified');

      // 23. Round 10 R10-B2: player_ready rate limiting and duplicate no-op broadcast suppression
      process.env.TRUST_PROXY = '1';
      const prHost = await createClientWithIp('198.51.100.120');
      const prAlice = await createClientWithIp('198.51.100.121');
      const prBob = await createClientWithIp('198.51.100.122');
      const prCreate = await emitAck(prHost, 'create_room', { playerName: 'PrHost', avatar: '👑' });
      assert.ok(prCreate.success);
      assert.ok((await emitAck(prAlice, 'join_room', { roomCode: prCreate.roomCode, playerName: 'PrAlice', avatar: '🐱' })).success);
      assert.ok((await emitAck(prBob, 'join_room', { roomCode: prCreate.roomCode, playerName: 'PrBob', avatar: '🐶' })).success);
      assert.ok((await emitAck(prHost, 'start_game', {})).success);
      await new Promise((r) => setTimeout(r, 80));

      let prBobBroadcasts = 0;
      const onPrBobState = () => { prBobBroadcasts += 1; };
      prBob.on('room_state', onPrBobState);

      let prSuccess = 0;
      let prRateLimited = 0;
      for (let i = 0; i < 30; i++) {
        const res = await emitAck(prAlice, 'player_ready', {});
        if (res && res.success) prSuccess += 1;
        else if (res && res.error && /too many requests/i.test(res.error)) prRateLimited += 1;
      }
      await new Promise((r) => setTimeout(r, 120));
      prBob.off('room_state', onPrBobState);

      assert.strictEqual(
        prBobBroadcasts,
        1,
        `Expected exactly 1 room_state broadcast for 30 player_ready emits from 1 player (got ${prBobBroadcasts})`
      );
      assert.ok(
        prRateLimited >= 10,
        `Expected player_ready burst to hit rate limit >=10 times (got ${prRateLimited}, success=${prSuccess})`
      );
      console.log('✅ player_ready rate limiting and duplicate broadcast suppression verified');

      // 24. Round 12 Commit 2: Coalesce rapid same-phase room_state broadcasts during 24p bursts
      const cHost = await createClientWithIp('198.51.100.140');
      const cBots = [];
      for (let i = 1; i <= 23; i++) {
        cBots.push(await createClientWithIp(`198.51.100.${140 + i}`));
      }
      const cCreate = await emitAck(cHost, 'create_room', { playerName: 'CoalesceHost', avatar: '👑' });
      assert.ok(cCreate.success);
      let cJoinFrames = 0;
      const onCJoin = () => { cJoinFrames += 1; };
      cHost.on('room_state', onCJoin);
      await Promise.all(
        cBots.map((bot, idx) =>
          emitAck(bot, 'join_room', {
            roomCode: cCreate.roomCode,
            playerName: `CoBot${idx + 1}`,
            avatar: '🐶'
          })
        )
      );
      await new Promise((r) => setTimeout(r, 80));
      cHost.off('room_state', onCJoin);
      assert.strictEqual(latestState.get(cHost).players.length, 24, 'All 24 players present after coalesced join burst');
      assert.ok(
        cJoinFrames < 10,
        `Expected 23-player join burst to coalesce to <10 host room_state frames (got ${cJoinFrames})`
      );

      // Simultaneous player_ready burst (23 non-last + 1 last triggering phase change)
      assert.ok((await emitAck(cHost, 'update_settings', { newSettings: { imposterCount: 4 } })).success);
      assert.ok((await emitAck(cHost, 'start_game', {})).success);
      await new Promise((r) => setTimeout(r, 60));
      let cReadyFrames = 0;
      const onCReady = () => { cReadyFrames += 1; };
      cHost.on('room_state', onCReady);
      await Promise.all(cBots.map((bot) => emitAck(bot, 'player_ready', {})));
      await new Promise((r) => setTimeout(r, 60));
      cHost.off('room_state', onCReady);
      assert.strictEqual(latestState.get(cHost).players.filter((p) => p.ready).length, 23);
      assert.ok(
        cReadyFrames < 10,
        `Expected 23-player ready burst to coalesce to <10 host room_state frames (got ${cReadyFrames})`
      );
      // Final player_ready changes phase immediately
      const tPhaseStart = Date.now();
      const cluePhasePromise = new Promise((resolve) => {
        const handler = (s) => {
          if (s && s.phase === 'clue_round') {
            cHost.off('room_state', handler);
            resolve(Date.now() - tPhaseStart);
          }
        };
        cHost.on('room_state', handler);
      });
      await emitAck(cHost, 'player_ready', {});
      const clueLatencyMs = await cluePhasePromise;
      assert.strictEqual(latestState.get(cHost).phase, 'clue_round');

      // Question Mode 23-player answer burst coalescing
      assert.ok((await emitAck(cHost, 'play_again', {})).success);
      assert.ok((await emitAck(cHost, 'update_settings', { newSettings: { gameMode: 'questions', imposterCount: 4 } })).success);
      assert.ok((await emitAck(cHost, 'start_game', {})).success);
      await new Promise((r) => setTimeout(r, 60));
      let cAnsFrames = 0;
      const onCAns = () => { cAnsFrames += 1; };
      cHost.on('room_state', onCAns);
      await Promise.all(cBots.map((bot, idx) => emitAck(bot, 'submit_answer', { answer: `Ans${idx}` })));
      await new Promise((r) => setTimeout(r, 60));
      cHost.off('room_state', onCAns);
      assert.strictEqual(latestState.get(cHost).players.filter((p) => p.hasAnswered).length, 23);
      assert.ok(
        cAnsFrames < 10,
        `Expected 23-player answer burst to coalesce to <10 host room_state frames (got ${cAnsFrames})`
      );

      // Final answer changes phase to question_reveal immediately; 23-player vote burst coalesces
      assert.ok((await emitAck(cHost, 'submit_answer', { answer: 'HostAns' })).success);
      await new Promise((r) => setTimeout(r, 60));
      assert.strictEqual(latestState.get(cHost).phase, 'question_reveal');
      assert.ok((await emitAck(cHost, 'start_voting', {})).success);
      await new Promise((r) => setTimeout(r, 60));
      assert.strictEqual(latestState.get(cHost).phase, 'voting');
      const allIds = latestState.get(cHost).players.map((p) => p.id);
      let cVoteFrames = 0;
      const onCVote = () => { cVoteFrames += 1; };
      cHost.on('room_state', onCVote);
      await Promise.all(
        cBots.map((bot) => {
          const targets = allIds.filter((id) => id !== bot.id).slice(0, 4);
          return emitAck(bot, 'submit_vote', { targetIds: targets });
        })
      );
      await new Promise((r) => setTimeout(r, 60));
      cHost.off('room_state', onCVote);
      assert.strictEqual(latestState.get(cHost).players.filter((p) => p.hasVoted).length, 23);
      assert.ok(
        cVoteFrames < 10,
        `Expected 23-player vote burst to coalesce to <10 host room_state frames (got ${cVoteFrames})`
      );
      console.log(`✅ 24p burst coalescing verified (joins=${cJoinFrames}, ready=${cReadyFrames}, answers=${cAnsFrames}, votes=${cVoteFrames}, phaseFlush=${clueLatencyMs}ms)`);
    } finally {
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }

    console.log('\n🎉 FULL-STACK END-TO-END SIMULATION PASSED COMPLETELY!\n');
  } finally {
    roomManager.lobbyGraceMs = 30000;
    clearPendingBroadcasts();
    allClients.forEach((c) => {
      try {
        c.disconnect();
      } catch {
        // Ignore socket disconnect cleanup error
      }
    });
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    await new Promise((resolve) => io.close(() => resolve()));
    await roomManager.flushCustomQuestions();
    try {
      if (fs.existsSync(tempCustomFile)) {
        fs.unlinkSync(tempCustomFile);
      }
    } catch {
      // Ignore temp file cleanup error
    }
  }
}

runE2ESimulation().catch((err) => {
  console.error('❌ E2E Simulation Failed:', err);
  process.exit(1);
});
