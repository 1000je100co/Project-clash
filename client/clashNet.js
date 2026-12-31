const SESSION_STORAGE_KEY = 'project_clash_session_v1';

export class ClashNetworkClient {
  constructor(serverUrl, onEvent) {
    this.socket = window.io(serverUrl, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: 12,
      reconnectionDelay: 600,
      reconnectionDelayMax: 3000
    });
    this.onEvent = onEvent;
    this.inputSeq = 0;
    this.session = this.loadSession();
    this.bindEvents();
  }

  saveSession(data) {
    this.session = { ...this.session, ...data };
    try {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(this.session));
    } catch (_) {}
  }

  loadSession() {
    try {
      return JSON.parse(localStorage.getItem(SESSION_STORAGE_KEY)) || {};
    } catch (_) {
      return {};
    }
  }

  clearSession() {
    this.session = {};
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch (_) {}
  }

  bindEvents() {
    this.socket.on('connect', () => {
      this.onEvent('connected', { socketId: this.socket.id });
      if (this.session.roomId && this.session.playerId) {
        this.requestReconnect(this.session.roomId, this.session.playerId);
      }
    });

    this.socket.on('connect_error', () => {
      this.onEvent('connect_error', {});
    });

    this.socket.on('queue_status', (p) => this.onEvent('queue_status', p));
    this.socket.on('private_room_created', (p) => {
      this.saveSession({ roomId: p.roomId, slot: p.slot });
      this.onEvent('private_room_created', p);
    });
    this.socket.on('room_error', (p) => this.onEvent('room_error', p));
    this.socket.on('match_start', (p) => {
      this.saveSession({ roomId: p.roomId });
      this.onEvent('match_start', p);
    });
    this.socket.on('state_sync', (p) => this.onEvent('state_sync', p));
    this.socket.on('combat_events', (p) => this.onEvent('combat_events', p));
    this.socket.on('input_rejected', (p) => this.onEvent('input_rejected', p));
    this.socket.on('opponent_disconnected', (p) => this.onEvent('opponent_disconnected', p));
    this.socket.on('opponent_reconnected', (p) => this.onEvent('opponent_reconnected', p));
    this.socket.on('reconnect_success', (p) => {
      this.saveSession({ roomId: p.roomId, slot: p.slot });
      this.onEvent('reconnect_success', p);
    });
    this.socket.on('reconnect_failed', (p) => {
      this.clearSession();
      this.onEvent('reconnect_failed', p);
    });
    this.socket.on('match_end', (p) => {
      this.clearSession();
      this.onEvent('match_end', p);
    });
  }

  findMatch(playerId) {
    this.saveSession({ playerId });
    this.socket.emit('find_match', { playerId });
  }

  createPrivateRoom(playerId) {
    this.saveSession({ playerId });
    this.socket.emit('create_private_room', { playerId });
  }

  joinPrivateRoom(roomId, playerId) {
    this.saveSession({ roomId, playerId });
    this.socket.emit('join_private_room', { roomId, playerId });
  }

  requestReconnect(roomId, playerId) {
    this.socket.emit('reconnect_match', { roomId, playerId });
  }

  sendInput(action) {
    this.inputSeq += 1;
    this.socket.emit('player_input', {
      action,
      seq: this.inputSeq,
      clientTime: performance.now()
    });
  }
}
