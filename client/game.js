import { ClashNetworkClient } from './clashNet.js';

const SERVER_URL =
  window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
    ? 'http://localhost:3000'
    : window.location.origin;

const ARENA_WIDTH = 1200;
const ARENA_HEIGHT = 600;
const GROUND_Y = 500;
const STEP_DT = 1 / 30;

const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d', { alpha: false });

// 정적 배경/지면 오프스크린 캐시 (매 프레임 배경 그리기 연산 제거)
const bgCanvas = document.createElement('canvas');
bgCanvas.width = ARENA_WIDTH;
bgCanvas.height = ARENA_HEIGHT;
const bgCtx = bgCanvas.getContext('2d', { alpha: false });
bgCtx.fillStyle = '#141926';
bgCtx.fillRect(0, 0, ARENA_WIDTH, ARENA_HEIGHT);
bgCtx.fillStyle = '#252e42';
bgCtx.fillRect(0, GROUND_Y, ARENA_WIDTH, ARENA_HEIGHT - GROUND_Y);
bgCtx.fillStyle = '#4f658d';
bgCtx.fillRect(0, GROUND_Y, ARENA_WIDTH, 4);

const hud = document.getElementById('hud');
const touchControls = document.getElementById('touchControls');
const lobbyOverlay = document.getElementById('lobbyOverlay');
const resultOverlay = document.getElementById('resultOverlay');
const resultTitle = document.getElementById('resultTitle');
const resultSub = document.getElementById('resultSub');
const resultStats = document.getElementById('resultStats');

const nicknameInput = document.getElementById('nicknameInput');
const roomCodeInput = document.getElementById('roomCodeInput');
const statusText = document.getElementById('statusText');
const roomBadge = document.getElementById('roomBadge');
const comboBadge = document.getElementById('comboBadge');

const p0HpEl = document.getElementById('p0Hp');
const p1HpEl = document.getElementById('p1Hp');
const p0GaugeEl = document.getElementById('p0Gauge');
const p1GaugeEl = document.getElementById('p1Gauge');
const p0NameEl = document.getElementById('p0Name');
const p1NameEl = document.getElementById('p1Name');
const ultBtn = document.getElementById('btnUlt');

let players = [];
let mySlot = 0;
let myPlayerId = '';
let shakeTimer = 0;
let animTime = 0;
let simAccumulator = 0;
let lastFrameTime = performance.now();
let effects = [];
let isPlaying = false;

const hudCache = {
  p0Name: '', p1Name: '',
  p0Hp: -1, p1Hp: -1,
  p0Gauge: -1, p1Gauge: -1,
  ultReady: null,
  comboText: ''
};

const net = new ClashNetworkClient(SERVER_URL, handleNetEvent);

function getPlayerId() {
  const typed = nicknameInput.value.trim();
  if (typed) return typed;
  if (net.session.playerId) return net.session.playerId;
  const generated = `Fighter_${Math.floor(1000 + Math.random() * 9000)}`;
  nicknameInput.value = generated;
  return generated;
}

function setBattleUI(active) {
  isPlaying = active;
  hud.classList.toggle('hidden', !active);
  touchControls.classList.toggle('hidden', !active);
}

function initPlayers(serverPlayers) {
  players = (serverPlayers || []).map((p) => ({
    id: p.id || `P${p.slot + 1}`,
    slot: p.slot,
    x: p.x ?? (p.slot === 0 ? 320 : ARENA_WIDTH - 320),
    y: p.y ?? 0,
    vx: 0,
    vy: 0,
    targetX: p.x ?? (p.slot === 0 ? 320 : ARENA_WIDTH - 320),
    targetY: p.y ?? 0,
    facing: p.facing ?? (p.slot === 0 ? 1 : -1),
    hp: p.hp ?? 1000,
    maxHp: p.maxHp ?? 1000,
    gauge: p.gauge ?? 0,
    state: p.state || 'IDLE',
    localStateTimer: 0,
    comboCount: p.comboCount || 0
  }));
}

function applyServerSync(serverPlayers) {
  for (const sp of serverPlayers || []) {
    let p = players.find((item) => item.slot === sp.slot);
    if (!p) {
      p = {
        id: `P${sp.slot + 1}`,
        slot: sp.slot,
        x: sp.x,
        y: sp.y,
        vx: 0,
        vy: 0,
        targetX: sp.x,
        targetY: sp.y,
        facing: sp.facing,
        hp: sp.hp,
        maxHp: 1000,
        gauge: sp.gauge,
        state: sp.state,
        localStateTimer: 0,
        comboCount: sp.combo || 0
      };
      players.push(p);
    }

    p.hp = sp.hp;
    p.gauge = sp.gauge;
    p.comboCount = sp.combo || 0;

    if (sp.slot === mySlot) {
      const driftX = sp.x - p.x;
      if (Math.abs(driftX) > 65) {
        p.x += driftX * 0.25;
      }
      if (Math.abs(sp.y - p.y) > 55) {
        p.y += (sp.y - p.y) * 0.25;
      }
      if (sp.state === 'HITSTUN' || sp.state === 'KNOCKDOWN' || sp.state === 'KO') {
        p.state = sp.state;
        p.facing = sp.facing;
      }
    } else {
      p.targetX = sp.x;
      p.targetY = sp.y;
      p.facing = sp.facing;
      p.state = sp.state;
    }
  }
  syncHud();
}

function applyLocalPrediction(action) {
  const me = players.find((p) => p.slot === mySlot);
  if (!me || me.state === 'KO' || me.state === 'HITSTUN' || me.state === 'KNOCKDOWN') return;

  switch (action) {
    case 'MOVE_LEFT':
      me.vx = -640;
      if (me.y === 0 && (me.state === 'IDLE' || me.state === 'MOVE')) me.state = 'MOVE';
      break;
    case 'MOVE_RIGHT':
      me.vx = 640;
      if (me.y === 0 && (me.state === 'IDLE' || me.state === 'MOVE')) me.state = 'MOVE';
      break;
    case 'STOP_MOVE':
      me.vx = 0;
      if (me.state === 'MOVE') me.state = 'IDLE';
      break;
    case 'CROUCH':
      if (me.y === 0) {
        me.vx = 0;
        me.state = 'CROUCH';
      }
      break;
    case 'STAND':
      if (me.state === 'CROUCH') me.state = 'IDLE';
      break;
    case 'JUMP':
      if (me.y === 0) {
        me.vy = 820;
        me.y = 1;
        me.state = 'JUMP';
      }
      break;
    case 'GUARD_ON':
      if (me.y === 0 && !me.state.includes('ATK') && me.state !== 'ULTIMATE') {
        me.vx = 0;
        me.state = 'GUARD';
      }
      break;
    case 'GUARD_OFF':
      if (me.state === 'GUARD') me.state = 'IDLE';
      break;
    case 'LIGHT_ATK':
    case 'HEAVY_ATK':
    case 'SPECIAL_ATK':
    case 'ULTIMATE': {
      const canCancelFromLight =
        me.state === 'LIGHT_ATK' && action !== 'LIGHT_ATK';
      const canCancelFromHeavyOrSp =
        (me.state === 'HEAVY_ATK' || me.state === 'SPECIAL_ATK') && action === 'ULTIMATE';

      if (
        (me.state.includes('ATK') || me.state === 'ULTIMATE') &&
        !canCancelFromLight &&
        !canCancelFromHeavyOrSp
      ) {
        return;
      }

      if (action === 'ULTIMATE' && me.gauge < 100) return;

      me.state = action;
      me.localStateTimer =
        action === 'ULTIMATE' ? 0.45 : action === 'HEAVY_ATK' ? 0.25 : action === 'SPECIAL_ATK' ? 0.24 : 0.14;
      if (action === 'SPECIAL_ATK') me.vx = me.facing * 520;
      if (action === 'ULTIMATE') me.vx = me.facing * 720;
      break;
    }
  }
}

function sendAction(action) {
  if (!isPlaying) return;
  applyLocalPrediction(action);
  net.sendInput(action);
}

function handleNetEvent(type, payload) {
  switch (type) {
    case 'connected':
      statusText.textContent = '서버 연결 완료';
      break;
    case 'connect_error':
      statusText.textContent = '서버 깨우는 중... 잠시만 기다려 주세요.';
      break;
    case 'queue_status':
      statusText.textContent = '상대 매칭 중...';
      break;
    case 'private_room_created':
      statusText.textContent = `방 코드: ${payload.roomId} (상대 입장 대기 중)`;
      roomBadge.textContent = `ROOM ${payload.roomId}`;
      break;
    case 'room_error':
      statusText.textContent = payload.message;
      break;
    case 'match_start':
      resultOverlay.classList.add('hidden');
      lobbyOverlay.classList.add('hidden');
      setBattleUI(true);
      initPlayers(payload.players);
      const me = players.find((p) => p.id === myPlayerId);
      if (me) mySlot = me.slot;
      roomBadge.textContent = payload.roomId;
      statusText.textContent = '전투 시작!';
      break;
    case 'reconnect_success':
      mySlot = payload.slot;
      resultOverlay.classList.add('hidden');
      lobbyOverlay.classList.add('hidden');
      setBattleUI(true);
      initPlayers(payload.players);
      roomBadge.textContent = `${payload.roomId} (재접속됨)`;
      break;
    case 'state_sync':
      applyServerSync(payload.players);
      break;
    case 'combat_events':
      for (const ev of payload.events || []) {
        if (ev.type === 'HIT') {
          shakeTimer = 0.08;
          const target = players.find((p) => p.id === ev.defenderId);
          if (target && effects.length < 8) {
            effects.push({
              x: target.x,
              y: GROUND_Y - 45 - target.y,
              radius: ev.action === 'ULTIMATE' ? 85 : ev.action === 'HEAVY_ATK' ? 58 : 38,
              alpha: 0.9,
              color: ev.action === 'ULTIMATE' ? '#ffd54f' : ev.action === 'HEAVY_ATK' ? '#ff9800' : '#ff5252'
            });
          }
        } else if (ev.type === 'GUARD_HIT') {
          const target = players.find((p) => p.id === ev.defenderId);
          if (target && effects.length < 8) {
            effects.push({
              x: target.x,
              y: GROUND_Y - 45 - target.y,
              radius: 35,
              alpha: 0.8,
              color: '#80deea'
            });
          }
        }
      }
      break;
    case 'opponent_disconnected':
      statusText.textContent = '상대 연결 끊김 — 재접속 대기 중';
      break;
    case 'opponent_reconnected':
      statusText.textContent = '상대가 복귀했습니다';
      break;
    case 'match_end': {
      setBattleUI(false);
      lobbyOverlay.classList.add('hidden');
      resultOverlay.classList.remove('hidden');

      const won = payload.winnerId === myPlayerId;
      resultTitle.textContent = won ? 'VICTORY!' : 'DEFEAT';
      resultTitle.className = won ? 'win' : 'lose';
      resultSub.textContent =
        payload.reason === 'DISCONNECT_TIMEOUT'
          ? '상대 연결 끊김으로 경기가 종료되었습니다.'
          : won
          ? `${payload.loserId}에게 승리했습니다!`
          : `${payload.winnerId}에게 패배했습니다.`;

      const myStats = payload.stats && payload.stats[myPlayerId];
      resultStats.textContent = myStats ? `전적: ${myStats.wins}승 ${myStats.losses}패` : '';
      break;
    }
  }
}

function syncHud() {
  const p0 = players.find((p) => p.slot === 0);
  const p1 = players.find((p) => p.slot === 1);

  if (p0) {
    if (hudCache.p0Name !== p0.id) {
      hudCache.p0Name = p0.id;
      p0NameEl.textContent = p0.id;
    }
    const p0HpPct = Math.max(0, Math.round((p0.hp / p0.maxHp) * 100));
    if (hudCache.p0Hp !== p0HpPct) {
      hudCache.p0Hp = p0HpPct;
      p0HpEl.style.width = `${p0HpPct}%`;
    }
    const p0GaugePct = Math.min(100, Math.round(p0.gauge));
    if (hudCache.p0Gauge !== p0GaugePct) {
      hudCache.p0Gauge = p0GaugePct;
      p0GaugeEl.style.width = `${p0GaugePct}%`;
    }
  }

  if (p1) {
    if (hudCache.p1Name !== p1.id) {
      hudCache.p1Name = p1.id;
      p1NameEl.textContent = p1.id;
    }
    const p1HpPct = Math.max(0, Math.round((p1.hp / p1.maxHp) * 100));
    if (hudCache.p1Hp !== p1HpPct) {
      hudCache.p1Hp = p1HpPct;
      p1HpEl.style.width = `${p1HpPct}%`;
    }
    const p1GaugePct = Math.min(100, Math.round(p1.gauge));
    if (hudCache.p1Gauge !== p1GaugePct) {
      hudCache.p1Gauge = p1GaugePct;
      p1GaugeEl.style.width = `${p1GaugePct}%`;
    }
  }

  const me = players.find((p) => p.slot === mySlot);
  if (me) {
    const ready = me.gauge >= 100;
    if (hudCache.ultReady !== ready) {
      hudCache.ultReady = ready;
      ultBtn.classList.toggle('ready', ready);
    }
  }

  const maxCombo = Math.max(0, ...players.map((p) => p.comboCount || 0));
  const comboText = maxCombo >= 2 ? `${maxCombo} HIT COMBO!` : '';
  if (hudCache.comboText !== comboText) {
    hudCache.comboText = comboText;
    comboBadge.textContent = comboText;
  }
}

document.getElementById('btnQuickMatch').addEventListener('click', () => {
  myPlayerId = getPlayerId();
  net.findMatch(myPlayerId);
});

document.getElementById('btnCreateRoom').addEventListener('click', () => {
  myPlayerId = getPlayerId();
  net.createPrivateRoom(myPlayerId);
});

document.getElementById('btnJoinRoom').addEventListener('click', () => {
  myPlayerId = getPlayerId();
  const code = roomCodeInput.value.trim().toUpperCase();
  if (!code) {
    statusText.textContent = '방 코드를 입력하세요.';
    return;
  }
  net.joinPrivateRoom(code, myPlayerId);
});

document.getElementById('btnRematch').addEventListener('click', () => {
  resultOverlay.classList.add('hidden');
  lobbyOverlay.classList.remove('hidden');
  setBattleUI(false);
  myPlayerId = getPlayerId();
  net.findMatch(myPlayerId);
});

document.getElementById('btnBackToLobby').addEventListener('click', () => {
  resultOverlay.classList.add('hidden');
  lobbyOverlay.classList.remove('hidden');
  setBattleUI(false);
  statusText.textContent = '대기 중...';
});

const keyToAction = {
  KeyA: ['MOVE_LEFT', 'STOP_MOVE'],
  KeyD: ['MOVE_RIGHT', 'STOP_MOVE'],
  KeyS: ['CROUCH', 'STAND'],
  KeyW: ['JUMP', null],
  Space: ['JUMP', null],
  KeyJ: ['LIGHT_ATK', null],
  KeyK: ['HEAVY_ATK', null],
  KeyL: ['SPECIAL_ATK', null],
  KeyU: ['GUARD_ON', 'GUARD_OFF'],
  KeyI: ['ULTIMATE', null]
};
const pressedKeys = new Set();

window.addEventListener('keydown', (e) => {
  if (!isPlaying || pressedKeys.has(e.code)) return;
  const pair = keyToAction[e.code];
  if (!pair) return;
  pressedKeys.add(e.code);
  sendAction(pair[0]);
});

window.addEventListener('keyup', (e) => {
  pressedKeys.delete(e.code);
  const pair = keyToAction[e.code];
  if (isPlaying && pair && pair[1]) {
    sendAction(pair[1]);
  }
});

// 모바일 멀티터치 가상 방향 패드
const dpadBase = document.getElementById('dpadBase');
const dpadKnob = document.getElementById('dpadKnob');
let dpadPointerId = null;
let currentMoveAction = 'STOP_MOVE';
let currentVerticalAction = 'STAND';

function updateDpadFromClientPos(clientX, clientY) {
  const rect = dpadBase.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const dx = clientX - cx;
  const dy = clientY - cy;
  const maxR = 42;
  const dist = Math.hypot(dx, dy);
  const clampedX = dist > maxR ? (dx / dist) * maxR : dx;
  const clampedY = dist > maxR ? (dy / dist) * maxR : dy;

  dpadKnob.style.transform = `translate3d(${clampedX}px, ${clampedY}px, 0)`;

  let nextMove = 'STOP_MOVE';
  if (dx < -18) nextMove = 'MOVE_LEFT';
  else if (dx > 18) nextMove = 'MOVE_RIGHT';

  if (nextMove !== currentMoveAction) {
    currentMoveAction = nextMove;
    sendAction(nextMove);
  }

  let nextVertical = 'STAND';
  if (dy < -28) nextVertical = 'JUMP';
  else if (dy > 28) nextVertical = 'CROUCH';

  if (nextVertical !== currentVerticalAction) {
    currentVerticalAction = nextVertical;
    sendAction(nextVertical);
  }
}

function resetDpad() {
  dpadPointerId = null;
  dpadKnob.style.transform = 'translate3d(0px, 0px, 0)';
  if (currentMoveAction !== 'STOP_MOVE') {
    currentMoveAction = 'STOP_MOVE';
    sendAction('STOP_MOVE');
  }
  if (currentVerticalAction !== 'STAND') {
    currentVerticalAction = 'STAND';
    sendAction('STAND');
  }
}

dpadBase.addEventListener('pointerdown', (e) => {
  if (!isPlaying || dpadPointerId !== null) return;
  dpadPointerId = e.pointerId;
  dpadBase.setPointerCapture(e.pointerId);
  updateDpadFromClientPos(e.clientX, e.clientY);
});

dpadBase.addEventListener('pointermove', (e) => {
  if (e.pointerId !== dpadPointerId) return;
  updateDpadFromClientPos(e.clientX, e.clientY);
});

dpadBase.addEventListener('pointerup', (e) => {
  if (e.pointerId === dpadPointerId) resetDpad();
});
dpadBase.addEventListener('pointercancel', (e) => {
  if (e.pointerId === dpadPointerId) resetDpad();
});

const activeButtonPointers = new Map();

document.querySelectorAll('.touch-btn').forEach((btn) => {
  const action = btn.dataset.action;

  btn.addEventListener('pointerdown', (e) => {
    if (!isPlaying) return;
    e.preventDefault();
    activeButtonPointers.set(e.pointerId, btn);
    btn.classList.add('active');
    sendAction(action === 'GUARD' ? 'GUARD_ON' : action);
  });

  const releaseBtn = (e) => {
    if (!activeButtonPointers.has(e.pointerId)) return;
    const targetBtn = activeButtonPointers.get(e.pointerId);
    activeButtonPointers.delete(e.pointerId);
    targetBtn.classList.remove('active');
    if (targetBtn.dataset.action === 'GUARD') {
      sendAction('GUARD_OFF');
    }
  };

  btn.addEventListener('pointerup', releaseBtn);
  btn.addEventListener('pointercancel', releaseBtn);
});

function stepFixedSimulation(dt) {
  const me = players.find((p) => p.slot === mySlot);
  const opp = players.find((p) => p.slot !== mySlot);

  if (me) {
    if (me.localStateTimer > 0) {
      me.localStateTimer = Math.max(0, me.localStateTimer - dt);
      if (me.localStateTimer === 0 && (me.state.includes('ATK') || me.state === 'ULTIMATE')) {
        me.state = me.y > 0 ? 'JUMP' : 'IDLE';
      }
    }

    me.x += me.vx * dt;
    me.vx *= Math.pow(0.04, dt);
    me.x = Math.max(60, Math.min(ARENA_WIDTH - 60, me.x));

    if (me.y > 0 || me.vy > 0) {
      me.y += me.vy * dt;
      me.vy -= 2400 * dt;
      if (me.y <= 0) {
        me.y = 0;
        me.vy = 0;
        if (me.state === 'JUMP') me.state = 'IDLE';
      }
    }

    if (opp && me.y === 0 && (me.state === 'IDLE' || me.state === 'MOVE')) {
      me.facing = opp.x >= me.x ? 1 : -1;
    }
  }

  if (opp) {
    opp.x += (opp.targetX - opp.x) * 0.45;
    opp.y += (opp.targetY - opp.y) * 0.45;
  }
}

function drawFighter(p) {
  const color = p.slot === 0 ? '#4fc3f7' : '#ff7043';
  const accent = p.slot === 0 ? '#e1f5fe' : '#ffe0b2';
  const f = p.facing;
  const baseBottom = GROUND_Y - p.y;

  const isCrouch = p.state === 'CROUCH';
  const isKO = p.state === 'KO' || p.state === 'KNOCKDOWN';
  const breathe = p.state === 'IDLE' ? Math.sin(animTime * 6 + p.slot) * 3 : 0;

  ctx.save();
  ctx.translate(p.x, baseBottom);

  if (p.state === 'MOVE') ctx.rotate(f * 0.14);
  else if (p.state === 'HITSTUN') ctx.rotate(-f * 0.22);
  else if (isKO) ctx.rotate(-f * 1.45);

  const bodyH = isCrouch ? 50 : 78;
  const bodyW = 40;
  const bodyTop = -bodyH + breathe;

  ctx.strokeStyle = accent;
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  const stride = p.state === 'MOVE' ? Math.sin(animTime * 18) * 14 : 0;
  ctx.beginPath();
  ctx.moveTo(-10, -18);
  ctx.lineTo(-10 + stride, 0);
  ctx.moveTo(10, -18);
  ctx.lineTo(10 - stride, 0);
  ctx.stroke();

  ctx.fillStyle = p.state === 'HITSTUN' ? '#ffffff' : color;
  ctx.fillRect(-bodyW / 2, bodyTop, bodyW, bodyH - 16);

  ctx.beginPath();
  ctx.arc(0, bodyTop - 16, 16, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#0d1017';
  ctx.fillRect(f * 6 - 3, bodyTop - 20, 6, 5);

  ctx.strokeStyle = accent;
  ctx.lineWidth = 9;
  if (p.state === 'LIGHT_ATK') {
    ctx.beginPath();
    ctx.moveTo(f * 10, bodyTop + 18);
    ctx.lineTo(f * 68, bodyTop + 14);
    ctx.moveTo(f * 30, bodyTop + 6);
    ctx.lineTo(f * 84, bodyTop + 14);
    ctx.stroke();
  } else if (p.state === 'HEAVY_ATK') {
    ctx.strokeStyle = '#ff9800';
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.moveTo(f * 10, bodyTop + 34);
    ctx.lineTo(f * 82, bodyTop - 24);
    ctx.stroke();
  } else if (p.state === 'SPECIAL_ATK') {
    ctx.strokeStyle = '#00e5ff';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(f * 26, bodyTop + 16, 58, -0.7, 0.9, f < 0);
    ctx.stroke();
  } else if (p.state === 'ULTIMATE') {
    ctx.fillStyle = '#ffd54f';
    ctx.fillRect(f > 0 ? 10 : -240, bodyTop - 8, 230, 38);
  } else if (p.state === 'GUARD') {
    ctx.strokeStyle = '#80deea';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(f * 22, bodyTop + 20, 44, -1.1, 1.1, f < 0);
    ctx.stroke();
  }

  ctx.restore();
}

function render(now) {
  const frameDt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
  lastFrameTime = now;
  animTime += frameDt;
  simAccumulator += frameDt;

  while (simAccumulator >= STEP_DT) {
    stepFixedSimulation(STEP_DT);
    simAccumulator -= STEP_DT;
  }

  ctx.save();
  if (shakeTimer > 0) {
    shakeTimer = Math.max(0, shakeTimer - frameDt);
    ctx.translate((Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12);
  }

  // 캐시된 배경/지면 복사
  ctx.drawImage(bgCanvas, 0, 0);

  for (const p of players) {
    drawFighter(p);
  }

  if (effects.length > 0) {
    const nextEffects = [];
    for (const fx of effects) {
      fx.alpha *= Math.pow(0.0001, frameDt);
      fx.radius += 360 * frameDt;
      if (fx.alpha > 0.05) {
        ctx.beginPath();
        ctx.arc(fx.x, fx.y, fx.radius, 0, Math.PI * 2);
        ctx.strokeStyle = fx.color;
        ctx.globalAlpha = fx.alpha;
        ctx.lineWidth = 6;
        ctx.stroke();
        nextEffects.push(fx);
      }
    }
    ctx.globalAlpha = 1;
    effects = nextEffects;
  }

  ctx.restore();
  requestAnimationFrame(render);
}

requestAnimationFrame(render);
