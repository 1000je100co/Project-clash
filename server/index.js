const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

app.use(express.static(path.join(__dirname, '../client')));

const TICK_RATE = 60;
const TICK_MS = 1000 / TICK_RATE;
const SYNC_EVERY_TICKS = 3; // 60Hz 시뮬레이션, 20Hz 네트워크 전송
const RECONNECT_GRACE_MS = 25000;
const ROOM_CLEANUP_MS = 60000;
const ARENA_WIDTH = 1200;

const VALID_ACTIONS = new Set([
  'MOVE_LEFT', 'MOVE_RIGHT', 'STOP_MOVE',
  'CROUCH', 'STAND', 'JUMP',
  'LIGHT_ATK', 'HEAVY_ATK', 'SPECIAL_ATK',
  'GUARD_ON', 'GUARD_OFF', 'ULTIMATE'
]);

const rooms = new Map();
const matchQueue = [];
const socketToSession = new Map();

function generateRoomCode() {
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function createPlayer(id, socketId, slot) {
  return {
    id,
    socketId,
    slot,
    connected: true,
    disconnectedAt: null,
    x: slot === 0 ? 320 : ARENA_WIDTH - 320,
    y: 0,
    vx: 0,
    vy: 0,
    facing: slot === 0 ? 1 : -1,
    hp: 1000,
    maxHp: 1000,
    gauge: 0,
    maxGauge: 100,
    state: 'IDLE',
    stateTimer: 0,
    hitstopTimer: 0,
    comboCount: 0,
    airHits: 0,
    lastInputAt: 0,
    stats: { wins: 0, losses: 0 }
  };
}

function createRoom(roomId, isPrivate = false) {
  const room = {
    roomId,
    isPrivate,
    status: 'WAITING',
    tick: 0,
    players: [],
    disconnectTimer: null,
    cleanupTimer: null
  };
  rooms.set(roomId, room);
  return room;
}

function scheduleRoomCleanup(room) {
  if (room.cleanupTimer) return;
  room.cleanupTimer = setTimeout(() => {
    for (const p of room.players) {
      if (p.socketId) socketToSession.delete(p.socketId);
    }
    rooms.delete(room.roomId);
  }, ROOM_CLEANUP_MS);
}

function isActionValid(player, action, now) {
  if (!VALID_ACTIONS.has(action)) return false;
  if (player.state === 'KO') return false;
  if (now - player.lastInputAt < 25) return false;
  player.lastInputAt = now;

  if ((player.state === 'HITSTUN' || player.state === 'KNOCKDOWN') && action !== 'GUARD_ON') {
    return false;
  }
  if (action === 'ULTIMATE' && player.gauge < 100) {
    return false;
  }
  return true;
}

function applyAction(room, attacker, defender, action) {
  const events = [];

  switch (action) {
    case 'MOVE_LEFT':
      attacker.vx = -640;
      if (attacker.y === 0 && (attacker.state === 'IDLE' || attacker.state === 'MOVE')) attacker.state = 'MOVE';
      break;
    case 'MOVE_RIGHT':
      attacker.vx = 640;
      if (attacker.y === 0 && (attacker.state === 'IDLE' || attacker.state === 'MOVE')) attacker.state = 'MOVE';
      break;
    case 'STOP_MOVE':
      attacker.vx = 0;
      if (attacker.state === 'MOVE') attacker.state = 'IDLE';
      break;
    case 'CROUCH':
      if (attacker.y === 0) {
        attacker.vx = 0;
        attacker.state = 'CROUCH';
      }
      break;
    case 'STAND':
      if (attacker.state === 'CROUCH') attacker.state = 'IDLE';
      break;
    case 'JUMP':
      if (attacker.y === 0) {
        attacker.vy = 820;
        attacker.y = 1;
        attacker.state = 'JUMP';
        events.push({ type: 'JUMP', playerId: attacker.id });
      }
      break;
    case 'GUARD_ON':
      if (attacker.y === 0 && !attacker.state.includes('ATK') && attacker.state !== 'ULTIMATE') {
        attacker.vx = 0;
        attacker.state = 'GUARD';
      }
      break;
    case 'GUARD_OFF':
      if (attacker.state === 'GUARD') attacker.state = 'IDLE';
      break;
    case 'LIGHT_ATK':
    case 'HEAVY_ATK':
    case 'SPECIAL_ATK':
    case 'ULTIMATE': {
      const isUlt = action === 'ULTIMATE';
      const isHeavy = action === 'HEAVY_ATK';
      const isSpecial = action === 'SPECIAL_ATK';

      // 캔슬 연계 규칙: 약공격 중 강공격/특수기/필살기 즉시 캔슬 허용
      const canCancelFromLight =
        attacker.state === 'LIGHT_ATK' && (isHeavy || isSpecial || isUlt);
      const canCancelFromHeavyOrSp =
        (attacker.state === 'HEAVY_ATK' || attacker.state === 'SPECIAL_ATK') && isUlt;

      if (
        (attacker.state.includes('ATK') || attacker.state === 'ULTIMATE') &&
        !canCancelFromLight &&
        !canCancelFromHeavyOrSp
      ) {
        return events;
      }

      if (isUlt) attacker.gauge = 0;

      attacker.state = action;
      attacker.stateTimer = isUlt ? 0.5 : isHeavy ? 0.28 : isSpecial ? 0.26 : 0.16;

      if (isSpecial) attacker.vx = attacker.facing * 520;
      if (isUlt) attacker.vx = attacker.facing * 720;

      const reach = isUlt ? 360 : isHeavy ? 195 : isSpecial ? 240 : 155;
      const dist = Math.abs(attacker.x - defender.x);
      const inFront = (defender.x - attacker.x) * attacker.facing >= -35;

      events.push({ type: 'ATTACK_SWING', playerId: attacker.id, action });

      if (dist <= reach && inFront) {
        const baseDmg = isUlt ? 260 : isHeavy ? 115 : isSpecial ? 95 : 55;
        const comboScale = Math.max(0.55, 1 - defender.comboCount * 0.06);
        const rawDamage = Math.round(baseDmg * comboScale);

        if (defender.state === 'GUARD' && !isUlt) {
          const chipDmg = Math.round(rawDamage * 0.15);
          defender.hp = Math.max(0, defender.hp - chipDmg);
          defender.vx = attacker.facing * 260;
          attacker.gauge = Math.min(100, attacker.gauge + 8);
          defender.gauge = Math.min(100, defender.gauge + 12);
          events.push({
            type: 'GUARD_HIT',
            attackerId: attacker.id,
            defenderId: defender.id,
            damage: chipDmg
          });
        } else {
          defender.hp = Math.max(0, defender.hp - rawDamage);
          defender.comboCount += 1;
          attacker.gauge = Math.min(100, attacker.gauge + (isUlt ? 0 : 16));
          defender.gauge = Math.min(100, defender.gauge + 10);

          if (defender.y > 0) {
            defender.airHits += 1;
          }

          if (isHeavy || isUlt || defender.airHits >= 4) {
            defender.vx = attacker.facing * (isUlt ? 760 : 520);
            defender.vy = isUlt ? 640 : 460;
            defender.y = Math.max(defender.y, 1);
            defender.state = isUlt || defender.airHits >= 4 ? 'KNOCKDOWN' : 'HITSTUN';
            defender.stateTimer = isUlt ? 0.55 : 0.3;
            defender.hitstopTimer = isUlt ? 0.1 : 0.05;
          } else {
            defender.vx = attacker.facing * 220;
            defender.state = 'HITSTUN';
            defender.stateTimer = 0.18;
            defender.hitstopTimer = 0.025;
          }

          events.push({
            type: 'HIT',
            attackerId: attacker.id,
            defenderId: defender.id,
            action,
            damage: rawDamage,
            combo: defender.comboCount
          });
        }
      }
      break;
    }
  }

  return events;
}

setInterval(() => {
  const dt = 1 / TICK_RATE;

  for (const room of rooms.values()) {
    if (room.status !== 'FIGHTING' || room.players.length < 2) continue;
    room.tick += 1;

    for (const p of room.players) {
      if (p.hitstopTimer > 0) {
        p.hitstopTimer = Math.max(0, p.hitstopTimer - dt);
        continue;
      }

      if (p.stateTimer > 0) {
        p.stateTimer = Math.max(0, p.stateTimer - dt);
        if (p.stateTimer === 0 && p.state !== 'KO') {
          p.state = p.y > 0 ? 'JUMP' : 'IDLE';
          if (p.state === 'IDLE') {
            p.comboCount = 0;
            p.airHits = 0;
          }
        }
      }

      p.x += p.vx * dt;
      p.vx *= Math.pow(0.04, dt);
      p.x = Math.max(60, Math.min(ARENA_WIDTH - 60, p.x));

      if (p.y > 0 || p.vy > 0) {
        p.y += p.vy * dt;
        p.vy -= 2400 * dt;
        if (p.y <= 0) {
          p.y = 0;
          p.vy = 0;
          p.airHits = 0;
          if (p.state === 'JUMP' || p.state === 'KNOCKDOWN') p.state = 'IDLE';
        }
      }

      if (p.hp <= 0 && p.state !== 'KO') {
        p.state = 'KO';
        p.hp = 0;
      }
    }

    const [p0, p1] = room.players;
    // 지면 IDLE/MOVE 상태에서만 상대 방향으로 자동 정렬
    if (p0.y === 0 && (p0.state === 'IDLE' || p0.state === 'MOVE')) {
      p0.facing = p1.x >= p0.x ? 1 : -1;
    }
    if (p1.y === 0 && (p1.state === 'IDLE' || p1.state === 'MOVE')) {
      p1.facing = p0.x >= p1.x ? 1 : -1;
    }

    if (p0.hp <= 0 || p1.hp <= 0) {
      room.status = 'FINISHED';
      const winner = p0.hp > 0 ? p0 : p1;
      const loser = p0.hp > 0 ? p1 : p0;
      winner.stats.wins += 1;
      loser.stats.losses += 1;

      io.to(room.roomId).emit('match_end', {
        roomId: room.roomId,
        winnerId: winner.id,
        loserId: loser.id,
        stats: {
          [p0.id]: p0.stats,
          [p1.id]: p1.stats
        }
      });
      scheduleRoomCleanup(room);
    }

    if (room.tick % SYNC_EVERY_TICKS === 0 || room.status === 'FINISHED') {
      io.to(room.roomId).emit('state_sync', {
        tick: room.tick,
        status: room.status,
        players: room.players.map((p) => ({
          id: p.id,
          slot: p.slot,
          connected: p.connected,
          x: Math.round(p.x),
          y: Math.round(p.y),
          facing: p.facing,
          hp: p.hp,
          maxHp: p.maxHp,
          gauge: p.gauge,
          state: p.state,
          comboCount: p.comboCount
        }))
      });
    }
  }
}, TICK_MS);

function startMatchInRoom(room) {
  room.status = 'FIGHTING';
  room.tick = 0;
  io.to(room.roomId).emit('match_start', {
    roomId: room.roomId,
    players: room.players.map((p) => ({
      id: p.id,
      slot: p.slot,
      x: Math.round(p.x),
      y: Math.round(p.y),
      facing: p.facing,
      hp: p.hp,
      maxHp: p.maxHp,
      gauge: p.gauge,
      state: p.state
    }))
  });
}

io.on('connection', (socket) => {
  socket.on('find_match', ({ playerId }) => {
    const cleanId = String(playerId || socket.id).slice(0, 32);
    if (matchQueue.includes(socket.id)) return;
    matchQueue.push(socket.id);
    socket.data.playerId = cleanId;
    socket.emit('queue_status', { status: 'SEARCHING' });

    while (matchQueue.length >= 2) {
      const s1Id = matchQueue.shift();
      const s2Id = matchQueue.shift();
      const s1 = io.sockets.sockets.get(s1Id);
      const s2 = io.sockets.sockets.get(s2Id);
      if (!s1 || !s2) continue;

      const roomId = `MATCH_${generateRoomCode()}`;
      const room = createRoom(roomId, false);
      const p1 = createPlayer(s1.data.playerId, s1.id, 0);
      const p2 = createPlayer(s2.data.playerId, s2.id, 1);
      room.players.push(p1, p2);

      s1.join(roomId);
      s2.join(roomId);
      socketToSession.set(s1.id, { roomId, playerId: p1.id });
      socketToSession.set(s2.id, { roomId, playerId: p2.id });
      startMatchInRoom(room);
    }
  });

  socket.on('create_private_room', ({ playerId }) => {
    const cleanId = String(playerId || socket.id).slice(0, 32);
    const code = generateRoomCode();
    const room = createRoom(code, true);
    const p1 = createPlayer(cleanId, socket.id, 0);
    room.players.push(p1);
    socket.join(code);
    socketToSession.set(socket.id, { roomId: code, playerId: p1.id });
    socket.emit('private_room_created', { roomId: code, slot: 0 });
  });

  socket.on('join_private_room', ({ roomId, playerId }) => {
    const code = String(roomId || '').trim().toUpperCase();
    const cleanId = String(playerId || socket.id).slice(0, 32);
    const room = rooms.get(code);

    if (!room || room.status !== 'WAITING' || room.players.length >= 2) {
      socket.emit('room_error', { message: '입장할 수 없는 방 코드입니다.' });
      return;
    }

    const p2 = createPlayer(cleanId, socket.id, 1);
    room.players.push(p2);
    socket.join(code);
    socketToSession.set(socket.id, { roomId: code, playerId: p2.id });
    startMatchInRoom(room);
  });

  socket.on('player_input', ({ action, seq }) => {
    const session = socketToSession.get(socket.id);
    if (!session) return;
    const room = rooms.get(session.roomId);
    if (!room || room.status !== 'FIGHTING') return;

    const attacker = room.players.find((p) => p.id === session.playerId);
    const defender = room.players.find((p) => p.id !== session.playerId);
    if (!attacker || !defender || !attacker.connected) return;

    if (!isActionValid(attacker, action, Date.now())) {
      socket.emit('input_rejected', { seq, action });
      return;
    }

    const events = applyAction(room, attacker, defender, action);
    if (events.length > 0) {
      io.to(room.roomId).emit('combat_events', { tick: room.tick, events });
    }
  });

  socket.on('reconnect_match', ({ roomId, playerId }) => {
    const code = String(roomId || '').trim().toUpperCase();
    const cleanId = String(playerId || '').trim();
    const room = rooms.get(code);

    if (!room || room.status === 'FINISHED') {
      socket.emit('reconnect_failed', { reason: '종료되었거나 존재하지 않는 경기입니다.' });
      return;
    }

    const player = room.players.find((p) => p.id === cleanId);
    if (!player) {
      socket.emit('reconnect_failed', { reason: '플레이어 세션을 찾을 수 없습니다.' });
      return;
    }

    if (room.disconnectTimer) {
      clearTimeout(room.disconnectTimer);
      room.disconnectTimer = null;
    }

    if (player.socketId) socketToSession.delete(player.socketId);
    player.socketId = socket.id;
    player.connected = true;
    player.disconnectedAt = null;

    socket.join(code);
    socketToSession.set(socket.id, { roomId: code, playerId: player.id });

    socket.emit('reconnect_success', {
      roomId: code,
      slot: player.slot,
      tick: room.tick,
      status: room.status,
      players: room.players
    });
    io.to(code).emit('opponent_reconnected', { playerId: player.id });
  });

  socket.on('disconnect', () => {
    const qIdx = matchQueue.indexOf(socket.id);
    if (qIdx !== -1) matchQueue.splice(qIdx, 1);

    const session = socketToSession.get(socket.id);
    if (!session) return;
    socketToSession.delete(socket.id);

    const room = rooms.get(session.roomId);
    if (!room || room.status === 'FINISHED') return;

    const player = room.players.find((p) => p.id === session.playerId);
    if (!player) return;

    player.connected = false;
    player.disconnectedAt = Date.now();
    player.vx = 0;

    io.to(room.roomId).emit('opponent_disconnected', {
      playerId: player.id,
      graceMs: RECONNECT_GRACE_MS
    });

    if (!room.disconnectTimer) {
      room.disconnectTimer = setTimeout(() => {
        if (room.status === 'FINISHED') return;
        const stillDisconnected = room.players.find((p) => !p.connected);
        if (stillDisconnected) {
          const winner = room.players.find((p) => p.id !== stillDisconnected.id);
          stillDisconnected.hp = 0;
          stillDisconnected.state = 'KO';
          room.status = 'FINISHED';
          if (winner) winner.stats.wins += 1;
          stillDisconnected.stats.losses += 1;

          io.to(room.roomId).emit('match_end', {
            roomId: room.roomId,
            reason: 'DISCONNECT_TIMEOUT',
            winnerId: winner ? winner.id : null,
            loserId: stillDisconnected.id
          });
          scheduleRoomCleanup(room);
        }
      }, RECONNECT_GRACE_MS);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`PROJECT: CLASH v3 server listening on port ${PORT}`);
});
