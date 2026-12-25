const roomManager = require('./roomManager');

let registeredIo = null;
const createRoomRateMap = new Map(); // clientKey -> number[] (timestamps)
const CREATE_ROOM_WINDOW_MS = 60 * 1000;
const CREATE_ROOM_MAX_PER_WINDOW =
  Number(process.env.CREATE_ROOM_MAX_PER_MINUTE) > 0
    ? Number(process.env.CREATE_ROOM_MAX_PER_MINUTE)
    : 15;

function checkCreateRoomRateLimit(socket) {
  const key = socket.handshake?.address || socket.id;
  const now = Date.now();
  const cutoff = now - CREATE_ROOM_WINDOW_MS;
  const timestamps = (createRoomRateMap.get(key) || []).filter(t => t > cutoff);
  if (timestamps.length >= CREATE_ROOM_MAX_PER_WINDOW) {
    createRoomRateMap.set(key, timestamps);
    return false;
  }
  timestamps.push(now);
  createRoomRateMap.set(key, timestamps);
  // Prune idle entries periodically to prevent unbounded growth
  if (createRoomRateMap.size > 500) {
    for (const [k, list] of createRoomRateMap.entries()) {
      const fresh = list.filter(t => t > cutoff);
      if (fresh.length === 0) createRoomRateMap.delete(k);
      else createRoomRateMap.set(k, fresh);
    }
  }
  return true;
}

function broadcastRoomState(io, room) {
  if (!room) return;
  room.players.forEach(player => {
    if (!player.isConnected) return;
    const clientState = roomManager.getClientState(room, player.id);
    io.to(player.id).emit('room_state', clientState);
  });
}

function parsePayload(payload, callback) {
  const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const cb = typeof payload === 'function' ? payload : callback;
  return { data, cb };
}

function registerSocketHandlers(io, socket) {
  if (registeredIo !== io) {
    registeredIo = io;
    roomManager.setOnRoomUpdated((room) => broadcastRoomState(io, room));
  }

  // 1. Create Room
  socket.on('create_room', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    try {
      if (!checkCreateRoomRateLimit(socket)) {
        if (typeof cb === 'function') {
          cb({ error: 'Too many rooms created recently. Please wait a moment and try again.' });
        }
        return;
      }

      const prevCode = roomManager.socketToRoom.get(socket.id);
      if (prevCode) {
        socket.leave(`room_${prevCode}`);
        const prevRes = roomManager.leaveRoom(socket.id, { explicit: true });
        if (prevRes && prevRes.room && !prevRes.deleted) {
          broadcastRoomState(io, prevRes.room);
        }
      }

      const room = roomManager.createRoom(socket.id, data.playerName, data.avatar);
      socket.join(`room_${room.code}`);
      const clientState = roomManager.getClientState(room, socket.id);
      const reconnectToken = room.players[0]?.reconnectToken;
      if (typeof cb === 'function') {
        cb({ success: true, roomCode: room.code, reconnectToken, state: clientState });
      }
      broadcastRoomState(io, room);
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 2. Join Room
  socket.on('join_room', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    try {
      const prevCode = roomManager.socketToRoom.get(socket.id);
      const res = roomManager.joinRoom(
        data.roomCode,
        socket.id,
        data.playerName,
        data.avatar,
        data.reconnectToken
      );
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      if (prevCode && prevCode !== res.room.code) {
        socket.leave(`room_${prevCode}`);
        const prevRoom = roomManager.rooms.get(prevCode);
        if (prevRoom) {
          broadcastRoomState(io, prevRoom);
        }
      }

      if (res.replacedSocketId) {
        const oldSocket = io.sockets.sockets.get(res.replacedSocketId);
        if (oldSocket) {
          oldSocket.leave(`room_${res.room.code}`);
          oldSocket.disconnect(true);
        }
      }

      socket.join(`room_${res.room.code}`);
      const clientState = roomManager.getClientState(res.room, socket.id);
      if (typeof cb === 'function') {
        cb({
          success: true,
          roomCode: res.room.code,
          reconnectToken: res.reconnectToken,
          state: clientState,
          reconnected: res.reconnected
        });
      }
      broadcastRoomState(io, res.room);
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 3. Update Settings (Host only)
  socket.on('update_settings', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.updateSettings(roomCode, socket.id, data.newSettings);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }
      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 4. Start Game (Host only)
  socket.on('start_game', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.startGame(roomCode, socket.id);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }
      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 5. Player Ready (viewed role)
  socket.on('player_ready', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const room = roomManager.playerReady(roomCode, socket.id);
      if (room) {
        broadcastRoomState(io, room);
        if (typeof cb === 'function') cb({ success: true });
      } else if (typeof cb === 'function') {
        cb({ error: 'Cannot mark ready right now' });
      }
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 5b. Submit Answer (Question Imposter Mode)
  socket.on('submit_answer', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.submitAnswer(roomCode, socket.id, data.answer);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 5c. Add Custom Question Pair
  socket.on('add_custom_question', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.addCustomQuestion(roomCode, socket.id, {
        normalQuestion: data.normalQuestion,
        imposterQuestion: data.imposterQuestion
      });
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true, customPair: res.customPair });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 5d. Remove Custom Question Pair
  socket.on('remove_custom_question', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.removeCustomQuestion(roomCode, socket.id, data.questionId);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 5e. Clear Custom Questions in Room (Host only)
  socket.on('clear_custom_questions', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.clearCustomQuestions(roomCode, socket.id);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 6. Next Clue / Clues Done
  socket.on('next_clue', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const room = roomManager.nextClue(roomCode, socket.id, data.expectedIndex);
      if (room) {
        broadcastRoomState(io, room);
        if (typeof cb === 'function') cb({ success: true });
      } else if (typeof cb === 'function') {
        cb({ error: 'Cannot advance clue right now' });
      }
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 7. Start Voting
  socket.on('start_voting', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const room = roomManager.startVoting(roomCode, socket.id);
      if (room) {
        broadcastRoomState(io, room);
        if (typeof cb === 'function') cb({ success: true });
      } else if (typeof cb === 'function') {
        cb({ error: 'Cannot start voting right now' });
      }
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 8. Submit Vote (Supports 1 or 2 suspect IDs)
  socket.on('submit_vote', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.submitVote(roomCode, socket.id, data.targetIds);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 9. Imposter Word Guess
  socket.on('submit_imposter_guess', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.submitImposterGuess(roomCode, socket.id, data.guessedWord);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true, isCorrect: res.isCorrect });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 9b. Skip Imposter Guess (Host only — works for disconnected or AFK imposter)
  socket.on('skip_imposter_guess', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.skipImposterGuess(roomCode, socket.id);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 9c. Kick Player (Host only — works in lobby and mid-game)
  socket.on('kick_player', (payload, callback) => {
    const { data, cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.kickPlayer(roomCode, socket.id, data.targetPlayerId);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      if (res.kickedSocketId) {
        const targetSocket = io.sockets.sockets.get(res.kickedSocketId);
        if (targetSocket) {
          targetSocket.emit('kicked', {
            roomCode,
            reason: 'You were removed from the room by the host.'
          });
          targetSocket.leave(`room_${roomCode}`);
          const disconnectTimer = setTimeout(() => {
            try {
              if (!roomManager.socketToRoom.has(targetSocket.id)) {
                targetSocket.disconnect(true);
              }
            } catch {
              // Ignore disconnect cleanup error
            }
          }, 50);
          if (disconnectTimer.unref) disconnectTimer.unref();
        }
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') {
        cb({ success: true, kickedPlayerName: res.kickedPlayerName });
      }
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 9d. Force Advance Phase (Host only — unstick role_reveal, question_answering, voting)
  socket.on('force_advance', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.forceAdvancePhase(roomCode, socket.id);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true, phase: res.room.phase });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 10. Play Again (Host only)
  socket.on('play_again', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (!roomCode) {
        if (typeof cb === 'function') cb({ error: 'Not in a room' });
        return;
      }

      const res = roomManager.playAgain(roomCode, socket.id);
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }

      broadcastRoomState(io, res.room);
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 10b. Leave Room explicitly
  socket.on('leave_room', (payload, callback) => {
    const { cb } = parsePayload(payload, callback);
    try {
      const roomCode = roomManager.socketToRoom.get(socket.id);
      if (roomCode) {
        socket.leave(`room_${roomCode}`);
      }
      const res = roomManager.leaveRoom(socket.id, { explicit: true });
      if (res && res.room && !res.deleted) {
        broadcastRoomState(io, res.room);
      }
      if (typeof cb === 'function') cb({ success: true });
    } catch (err) {
      if (typeof cb === 'function') cb({ error: err.message });
    }
  });

  // 11. Disconnect
  socket.on('disconnect', () => {
    try {
      const res = roomManager.leaveRoom(socket.id);
      if (res && res.room && !res.deleted) {
        broadcastRoomState(io, res.room);
      }
    } catch (err) {
      console.error('Error during disconnect cleanup:', err.message);
    }
  });
}

module.exports = { registerSocketHandlers, broadcastRoomState };
