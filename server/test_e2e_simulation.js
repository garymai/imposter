const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { io: ClientIO } = require('socket.io-client');
const assert = require('assert');

const tempCustomFile = path.join(os.tmpdir(), `imposter_e2e_custom_${process.pid}.json`);
process.env.CUSTOM_QUESTIONS_PATH = tempCustomFile;
fs.writeFileSync(tempCustomFile, '[]', 'utf-8');

const { registerSocketHandlers } = require('./socketHandlers');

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

    console.log('\n🎉 FULL-STACK END-TO-END SIMULATION PASSED COMPLETELY!\n');
  } finally {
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
