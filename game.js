import { ClashNetworkClient } from './clashNet.js';

// Render 배포 시 실제 서버 URL로 교체하세요.
const SERVER_URL =
  window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
    ? 'http://localhost:3000'
    : window.location.origin;

const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

const lobbyOverlay = document.getElementById('lobbyOverlay');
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

let players = [];
let mySlot = 0;
let myPlayerId = '';
let shakeTimer = 0;
let effects = [];

const net = new ClashNetworkClient(SERVER_URL, handleNetEvent);

function getPlayerId() {
  const typed = nicknameInput.value.trim();
  if (typed) return typed;
  if (net.session.playerId) return net.session.playerId;
  const generated = `Fighter_${Math.floor(1000 + Math.random() * 9000)}`;
  nicknameInput.value = generated;
  return generated;
}

function handleNetEvent(type, payload) {
  switch (type) {
    case 'connected':
      statusText.textContent = '서버 연결 완료';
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
      lobbyOverlay.classList.add('hidden');
      roomBadge.textContent = payload.roomId;
      statusText.textContent = '전투 시작!';
      break;
    case 'reconnect_success':
      mySlot = payload.slot;
      players = payload.players || [];
      lobbyOverlay.classList.add('hidden');
      roomBadge.textContent = `${payload.roomId} (재접속됨)`;
      break;
    case 'state_sync':
      players = payload.players || [];
      syncHud();
      break;
    case 'combat_events':
      for (const ev of payload.events || []) {
        if (ev.type === 'HIT') {
          shakeTimer = 0.1;
          const target = players.find((p) => p.id === ev.defenderId);
          if (target) {
            effects.push({
              x: target.x,
              y: 460 - target.y,
              radius: ev.action === 'ULTIMATE' ? 95 : 55,
              alpha: 0.9,
              color: ev.action === 'ULTIMATE' ? '#ffd54f' : '#ff5252'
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
    case 'match_end':
      lobbyOverlay.classList.remove('hidden');
      statusText.textContent =
        payload.winnerId === myPlayerId ? '승리했습니다!' : '패배했습니다.';
      break;
  }
}

function syncHud() {
  const p0 = players.find((p) => p.slot === 0);
  const p1 = players.find((p) => p.slot === 1);

  if (p0) {
    p0NameEl.textContent = p0.id;
    p0HpEl.style.width = `${Math.max(0, (p0.hp / p0.maxHp) * 100)}%`;
    p0GaugeEl.style.width = `${Math.min(100, p0.gauge)}%`;
  }
  if (p1) {
    p1NameEl.textContent = p1.id;
    p1HpEl.style.width = `${Math.max(0, (p1.hp / p1.maxHp) * 100)}%`;
    p1GaugeEl.style.width = `${Math.min(100, p1.gauge)}%`;
  }

  const me = players.find((p) => p.slot === mySlot);
  const ultBtn = document.getElementById('btnUlt');
  if (me) {
    ultBtn.classList.toggle('ready', me.gauge >= 100);
  }

  const maxCombo = Math.max(0, ...players.map((p) => p.comboCount || 0));
  comboBadge.textContent = maxCombo >= 2 ? `${maxCombo} HIT COMBO!` : '';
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
  if (pressedKeys.has(e.code)) return;
  const pair = keyToAction[e.code];
  if (!pair) return;
  pressedKeys.add(e.code);
  net.sendInput(pair[0]);
});

window.addEventListener('keyup', (e) => {
  pressedKeys.delete(e.code);
  const pair = keyToAction[e.code];
  if (pair && pair[1]) {
    net.sendInput(pair[1]);
  }
});

// 모바일 멀티터치 가상 방향 패드
const dpadBase = document.getElementById('dpadBase');
const dpadKnob = document.getElementById('dpadKnob');
let dpadPointerId = null;
let currentMoveAction = null;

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
    net.sendInput(nextMove);
  }

  if (dy < -28) net.sendInput('JUMP');
  else if (dy > 28) net.sendInput('CROUCH');
  else net.sendInput('STAND');
}

function resetDpad() {
  dpadPointerId = null;
  dpadKnob.style.transform = 'translate(0px, 0px)';
  if (currentMoveAction && currentMoveAction !== 'STOP_MOVE') {
    net.sendInput('STOP_MOVE');
  }
  currentMoveAction = 'STOP_MOVE';
  net.sendInput('STAND');
}

dpadBase.addEventListener('pointerdown', (e) => {
  if (dpadPointerId !== null) return;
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

// 모바일 멀티터치 액션 버튼 (각 pointerId 개별 추적)
const activeButtonPointers = new Map();

document.querySelectorAll('.touch-btn').forEach((btn) => {
  const action = btn.dataset.action;

  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    activeButtonPointers.set(e.pointerId, btn);
    btn.classList.add('active');
    net.sendInput(action === 'GUARD' ? 'GUARD_ON' : action);
  });

  const releaseBtn = (e) => {
    if (!activeButtonPointers.has(e.pointerId)) return;
    const targetBtn = activeButtonPointers.get(e.pointerId);
    activeButtonPointers.delete(e.pointerId);
    targetBtn.classList.remove('active');
    if (targetBtn.dataset.action === 'GUARD') {
      net.sendInput('GUARD_OFF');
    }
  };

  btn.addEventListener('pointerup', releaseBtn);
  btn.addEventListener('pointercancel', releaseBtn);
});

// 렌더 루프
function render() {
  ctx.save();
  if (shakeTimer > 0) {
    shakeTimer = Math.max(0, shakeTimer - 1 / 60);
    ctx.translate((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
  }

  // 배경 & 지면
  ctx.fillStyle = '#141926';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const groundY = 500;
  ctx.fillStyle = '#252e42';
  ctx.fillRect(0, groundY, canvas.width, canvas.height - groundY);
  ctx.fillStyle = '#4f658d';
  ctx.fillRect(0, groundY, canvas.width, 4);

  // 캐릭터 렌더
  for (const p of players) {
    const drawY = groundY - p.y - (p.state === 'CROUCH' ? 56 : 92);
    const drawH = p.state === 'CROUCH' ? 56 : 92;

    ctx.fillStyle = p.slot === 0 ? '#4fc3f7' : '#ff7043';
    ctx.fillRect(p.x - 24, drawY, 48, drawH);

    // 시선 방향 표시
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(p.x + p.facing * 12 - 5, drawY + 14, 10, 8);

    // 방어 실드
    if (p.state === 'GUARD') {
      ctx.strokeStyle = '#80deea';
      ctx.lineWidth = 4;
      ctx.strokeRect(p.x - 32, drawY - 6, 64, drawH + 12);
    }
  }

  // 타격 이펙트
  effects = effects.filter((fx) => fx.alpha > 0.04);
  for (const fx of effects) {
    ctx.beginPath();
    ctx.arc(fx.x, fx.y, fx.radius, 0, Math.PI * 2);
    ctx.strokeStyle = fx.color;
    ctx.globalAlpha = fx.alpha;
    ctx.lineWidth = 6;
    ctx.stroke();
    fx.alpha *= 0.84;
    fx.radius += 6;
  }
  ctx.globalAlpha = 1;

  ctx.restore();
  requestAnimationFrame(render);
}

render();
