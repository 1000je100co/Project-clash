import { ClashNetworkClient } from './clashNet.js';

const SERVER_URL =
  window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
    ? 'http://localhost:3000'
    : window.location.origin;

const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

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

let targetPlayers = [];
let renderPlayers = [];
let mySlot = 0;
let myPlayerId = '';
let shakeTimer = 0;
let animTime = 0;
let lastFrameTime = performance.now();
let effects = [];
let isPlaying = false;

// DOM 불필요 재갱신 방지 캐시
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

function syncTargetPlayers(serverPlayers) {
  targetPlayers = serverPlayers || [];
  if (renderPlayers.length !== targetPlayers.length) {
    renderPlayers = targetPlayers.map((p) => ({ ...p }));
  } else {
    for (let i = 0; i < targetPlayers.length; i++) {
      const tp = targetPlayers[i];
      const rp = renderPlayers.find((p) => p.slot === tp.slot);
      if (rp) {
        rp.hp = tp.hp;
        rp.maxHp = tp.maxHp;
        rp.gauge = tp.gauge;
        rp.facing = tp.facing;
        rp.state = tp.state;
        rp.comboCount = tp.comboCount;
        rp.id = tp.id;
      }
    }
  }
}

function predictLocalAction(action) {
  const me = renderPlayers.find((p) => p.slot === mySlot);
  if (!me || me.state === 'KO') return;
  if (action === 'LIGHT_ATK' || action === 'HEAVY_ATK' || action === 'SPECIAL_ATK') {
    me.state = action;
  } else if (action === 'ULTIMATE' && me.gauge >= 100) {
    me.state = 'ULTIMATE';
  } else if (action === 'GUARD_ON' && me.y === 0) {
    me.state = 'GUARD';
  } else if (action === 'GUARD_OFF' && me.state === 'GUARD') {
    me.state = 'IDLE';
  }
}

function sendAction(action) {
  predictLocalAction(action);
  net.sendInput(action);
}

function handleNetEvent(type, payload) {
  switch (type) {
    case 'connected':
      statusText.textContent = '서버 연결 완료';
      break;
    case 'connect_error':
      statusText.textContent = '서버 깨우는 중... 잠시 후 다시 연결됩니다.';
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
      syncTargetPlayers(payload.players);
      const me = (payload.players || []).find((p) => p.id === myPlayerId);
      if (me) mySlot = me.slot;
      roomBadge.textContent = payload.roomId;
      statusText.textContent = '전투 시작!';
      break;
    case 'reconnect_success':
      mySlot = payload.slot;
      resultOverlay.classList.add('hidden');
      lobbyOverlay.classList.add('hidden');
      setBattleUI(true);
      syncTargetPlayers(payload.players);
      roomBadge.textContent = `${payload.roomId} (재접속됨)`;
      break;
    case 'state_sync':
      syncTargetPlayers(payload.players);
      syncHud();
      break;
    case 'combat_events':
      for (const ev of payload.events || []) {
        if (ev.type === 'HIT') {
          shakeTimer = 0.12;
          const target = renderPlayers.find((p) => p.id === ev.defenderId);
          if (target) {
            effects.push({
              x: target.x,
              y: 455 - target.y,
              radius: ev.action === 'ULTIMATE' ? 100 : ev.action === 'HEAVY_ATK' ? 68 : 48,
              alpha: 0.95,
              color: ev.action === 'ULTIMATE' ? '#ffd54f' : ev.action === 'HEAVY_ATK' ? '#ff9800' : '#ff5252'
            });
          }
        } else if (ev.type === 'GUARD_HIT') {
          const target = renderPlayers.find((p) => p.id === ev.defenderId);
          if (target) {
            effects.push({
              x: target.x,
              y: 455 - target.y,
              radius: 42,
              alpha: 0.85,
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
  const p0 = targetPlayers.find((p) => p.slot === 0);
  const p1 = targetPlayers.find((p) => p.slot === 1);

  if (p0) {
    if (hudCache.p0Name !== p0.id) {
      hudCache.p0Name = p0.id;
      p0NameEl.textContent = p0.id;
    }
    const p0HpPct = Math.max(0, (p0.hp / p0.maxHp) * 100);
    if (hudCache.p0Hp !== p0HpPct) {
      hudCache.p0Hp = p0HpPct;
      p0HpEl.style.width = `${p0HpPct}%`;
    }
    const p0GaugePct = Math.min(100, p0.gauge);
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
    const p1HpPct = Math.max(0, (p1.hp / p1.maxHp) * 100);
    if (hudCache.p1Hp !== p1HpPct) {
      hudCache.p1Hp = p1HpPct;
      p1HpEl.style.width = `${p1HpPct}%`;
    }
    const p1GaugePct = Math.min(100, p1.gauge);
    if (hudCache.p1Gauge !== p1GaugePct) {
      hudCache.p1Gauge = p1GaugePct;
      p1GaugeEl.style.width = `${p1GaugePct}%`;
    }
  }

  const me = targetPlayers.find((p) => p.slot === mySlot);
  if (me) {
    const ready = me.gauge >= 100;
    if (hudCache.ultReady !== ready) {
      hudCache.ultReady = ready;
      ultBtn.classList.toggle('ready', ready);
    }
  }

  const maxCombo = Math.max(0, ...targetPlayers.map((p) => p.comboCount || 0));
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

// PC 키보드 입력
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

// 모바일 멀티터치 가상 방향 패드 (중복 전송 방지)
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

  dpadKnob.style.transform = `translate(${clampedX}px, ${clampedY}px)`;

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
  dpadKnob.style.transform = 'translate(0px, 0px)';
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

// 모바일 멀티터치 액션 버튼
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

function drawFighter(p, groundY) {
  const color = p.slot === 0 ? '#4fc3f7' : '#ff7043';
  const accent = p.slot === 0 ? '#e1f5fe' : '#ffe0b2';
  const f = p.facing;
  const x = p.x;
  const baseBottom = groundY - p.y;

  const isCrouch = p.state === 'CROUCH';
  const isKO = p.state === 'KO' || p.state === 'KNOCKDOWN';
  const breathe = p.state === 'IDLE' ? Math.sin(animTime * 6 + p.slot) * 3 : 0;

  ctx.save();
  ctx.translate(x, baseBottom);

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
    ctx.stroke();
    ctx.strokeStyle = '#ffd54f';
    ctx.lineWidth = 4;
    ctx.beginPath();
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
    ctx.fillStyle = 'rgba(255, 213, 79, 0.35)';
    ctx.beginPath();
    ctx.arc(0, bodyTop + 20, 64 + Math.sin(animTime * 40) * 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 213, 79, 0.85)';
    ctx.fillRect(f > 0 ? 10 : -240, bodyTop - 8, 230, 38);
  } else if (p.state === 'GUARD') {
    ctx.strokeStyle = '#80deea';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(f * 22, bodyTop + 20, 44, -1.1, 1.1, f < 0);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(f * 8, bodyTop + 20);
    ctx.lineTo(f * 24, bodyTop + 8);
    ctx.stroke();
  }

  ctx.restore();
}

function render(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
  lastFrameTime = now;
  animTime += dt;

  const lerpFactor = 1 - Math.exp(-18 * dt);
  for (const tp of targetPlayers) {
    const rp = renderPlayers.find((p) => p.slot === tp.slot);
    if (!rp) continue;
    rp.x += (tp.x - rp.x) * lerpFactor;
    rp.y += (tp.y - rp.y) * lerpFactor;
  }

  ctx.save();
  if (shakeTimer > 0) {
    shakeTimer = Math.max(0, shakeTimer - dt);
    ctx.translate((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
  }

  ctx.fillStyle = '#141926';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const groundY = 500;
  ctx.fillStyle = '#252e42';
  ctx.fillRect(0, groundY, canvas.width, canvas.height - groundY);
  ctx.fillStyle = '#4f658d';
  ctx.fillRect(0, groundY, canvas.width, 4);

  for (const p of renderPlayers) {
    drawFighter(p, groundY);
  }

  effects = effects.filter((fx) => fx.alpha > 0.04);
  for (const fx of effects) {
    ctx.beginPath();
    ctx.arc(fx.x, fx.y, fx.radius, 0, Math.PI * 2);
    ctx.strokeStyle = fx.color;
    ctx.globalAlpha = fx.alpha;
    ctx.lineWidth = 6;
    ctx.stroke();
    fx.alpha *= Math.pow(0.0001, dt);
    fx.radius += 360 * dt;
  }
  ctx.globalAlpha = 1;

  ctx.restore();
  requestAnimationFrame(render);
}

requestAnimationFrame(render);
