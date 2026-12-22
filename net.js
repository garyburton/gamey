/* Gamey PeerJS lobby + host-authority net (Peer cloud broker; game data is P2P). */
(() => {
  const TEAM_SIZE = 4;
  const DEFAULTS = {
    0: { teamName: 'Red Reef', names: ['Spike', 'Coral', 'Glow', 'Tide'] },
    1: { teamName: 'Blue Abyss', names: ['Ink', 'Surge', 'Pearl', 'Rift'] },
  };

  const el = {
    lobby: document.getElementById('lobby'),
    status: document.getElementById('lobbyStatus'),
    home: document.getElementById('lobbyHome'),
    hostPanel: document.getElementById('lobbyHost'),
    joinPanel: document.getElementById('lobbyJoin'),
    rosterPanel: document.getElementById('lobbyRoster'),
    roomCode: document.getElementById('roomCode'),
    joinCode: document.getElementById('joinCode'),
    teamName: document.getElementById('teamName'),
    cukeNames: [...document.querySelectorAll('[data-cuke-name]')],
    readyBtn: document.getElementById('readyBtn'),
    startLocalBtn: document.getElementById('startLocalBtn'),
    copyBtn: document.getElementById('copyRoom'),
    peerMeta: document.getElementById('peerMeta'),
  };

  const state = {
    mode: 'menu', // menu | host | guest | local | playing
    role: null, // host | guest | local
    peer: null,
    conn: null,
    myTeam: 0,
    room: '',
    ready: { 0: false, 1: false },
    rosters: {
      0: { teamName: DEFAULTS[0].teamName, names: [...DEFAULTS[0].names] },
      1: { teamName: DEFAULTS[1].teamName, names: [...DEFAULTS[1].names] },
    },
    onMatchStart: null,
    onRemoteInput: null,
    onRemoteCarve: null,
    onRemoteSnap: null,
  };

  function setStatus(msg, ok) {
    if (!el.status) return;
    el.status.textContent = msg;
    el.status.dataset.ok = ok ? '1' : '0';
  }

  function show(panel) {
    for (const p of [el.home, el.hostPanel, el.joinPanel, el.rosterPanel]) {
      if (p) p.hidden = p !== panel;
    }
  }

  function destroyPeer() {
    try { state.conn?.close(); } catch (_) {}
    try { state.peer?.destroy(); } catch (_) {}
    state.conn = null;
    state.peer = null;
  }

  function send(msg) {
    if (state.conn?.open) state.conn.send(msg);
  }

  function wireConn(conn, asHost) {
    state.conn = conn;
    conn.on('open', () => {
      setStatus(asHost ? 'Friend joined — set your team' : 'Connected — set your team', true);
      show(el.rosterPanel);
      fillRosterForm(state.myTeam);
      if (!asHost) send({ t: 'hello', v: 1 });
      else broadcastLobby();
    });
    conn.on('data', (data) => onMsg(data, asHost));
    conn.on('close', () => setStatus('Connection closed', false));
    conn.on('error', (err) => setStatus(`Link error: ${err?.type || err}`, false));
  }

  function broadcastLobby() {
    send({
      t: 'lobby',
      ready: { ...state.ready },
      rosters: JSON.parse(JSON.stringify(state.rosters)),
    });
    maybeStartOnline();
  }

  function onMsg(data, asHost) {
    if (!data || typeof data !== 'object') return;
    switch (data.t) {
      case 'hello':
        if (asHost) broadcastLobby();
        break;
      case 'roster': {
        const team = data.team | 0;
        if (team !== 0 && team !== 1) break;
        state.rosters[team] = {
          teamName: String(data.teamName || DEFAULTS[team].teamName).slice(0, 24),
          names: normalizeNames(data.names, team),
        };
        state.ready[team] = !!data.ready;
        updateReadyUi();
        if (asHost) broadcastLobby();
        else if (data.rosters) {
          state.rosters = data.rosters;
          state.ready = data.ready || state.ready;
        }
        maybeStartOnline();
        break;
      }
      case 'lobby':
        if (!asHost) {
          state.rosters = data.rosters || state.rosters;
          state.ready = data.ready || state.ready;
          updateReadyUi();
        }
        maybeStartOnline();
        break;
      case 'start':
        beginMatch(data.seed, data.rosters, 'online');
        break;
      case 'input':
        state.onRemoteInput?.(data);
        break;
      case 'carve':
        state.onRemoteCarve?.(data);
        break;
      case 'snap':
        state.onRemoteSnap?.(data);
        break;
      default:
        break;
    }
  }

  function normalizeNames(names, team) {
    const fallback = DEFAULTS[team].names;
    const out = [];
    for (let i = 0; i < TEAM_SIZE; i++) {
      const n = String(names?.[i] || fallback[i] || `Cuke ${i + 1}`).trim().slice(0, 16);
      out.push(n || fallback[i]);
    }
    return out;
  }

  function fillRosterForm(team) {
    const r = state.rosters[team];
    el.teamName.value = r.teamName;
    el.cukeNames.forEach((input, i) => { input.value = r.names[i] || ''; });
    el.peerMeta.textContent = state.role === 'host'
      ? `You are Host · Team ${team === 0 ? 'Red' : 'Blue'} · Room ${state.room}`
      : state.role === 'guest'
        ? `You are Guest · Team ${team === 0 ? 'Red' : 'Blue'}`
        : 'Local hot-seat — edit both teams below';
    // Local: show dual editor via data attribute
    el.rosterPanel.dataset.local = state.role === 'local' ? '1' : '0';
    document.getElementById('localBlueBlock').hidden = state.role !== 'local';
    if (el.readyBtn) el.readyBtn.hidden = state.role === 'local';
    if (el.startLocalBtn) el.startLocalBtn.hidden = state.role !== 'local';
    const redTitle = el.rosterPanel.querySelector('.team-block.red h3');
    if (redTitle) {
      redTitle.textContent = state.role === 'local'
        ? 'Red team'
        : (team === 0 ? 'Your team (Red)' : 'Your team (Blue)');
    }
    if (state.role === 'local') {
      document.getElementById('teamNameBlue').value = state.rosters[1].teamName;
      [...document.querySelectorAll('[data-cuke-name-blue]')].forEach((input, i) => {
        input.value = state.rosters[1].names[i] || '';
      });
    }
    updateReadyUi();
  }

  function readLocalRoster(team) {
    if (team === 0) {
      return {
        teamName: String(el.teamName.value || DEFAULTS[0].teamName).slice(0, 24),
        names: el.cukeNames.map((input, i) => String(input.value || DEFAULTS[0].names[i]).slice(0, 16)),
      };
    }
    return {
      teamName: String(document.getElementById('teamNameBlue').value || DEFAULTS[1].teamName).slice(0, 24),
      names: [...document.querySelectorAll('[data-cuke-name-blue]')].map((input, i) =>
        String(input.value || DEFAULTS[1].names[i]).slice(0, 16)),
    };
  }

  function updateReadyUi() {
    const a = state.ready[0] ? 'ready' : '…';
    const b = state.ready[1] ? 'ready' : '…';
    const tip = document.getElementById('readyState');
    if (tip) tip.textContent = `Red ${a} · Blue ${b}`;
    if (el.readyBtn && state.role !== 'local') {
      el.readyBtn.textContent = state.ready[state.myTeam] ? 'Unready' : 'Ready';
    }
  }

  function maybeStartOnline() {
    if (state.mode === 'playing') return;
    if (state.role !== 'host') return;
    if (!(state.ready[0] && state.ready[1])) return;
    const seed = Math.random() * 1e9;
    send({ t: 'start', seed, rosters: state.rosters });
    beginMatch(seed, state.rosters, 'online');
  }

  function beginMatch(seed, rosters, mode) {
    state.mode = 'playing';
    state.rosters = {
      0: { teamName: rosters[0].teamName, names: normalizeNames(rosters[0].names, 0) },
      1: { teamName: rosters[1].teamName, names: normalizeNames(rosters[1].names, 1) },
    };
    if (el.lobby) el.lobby.hidden = true;
    setStatus('Match on', true);
    state.onMatchStart?.({
      seed,
      mode,
      role: state.role,
      myTeam: state.role === 'local' ? null : state.myTeam,
      rosters: state.rosters,
    });
  }

  function makeRoomCode() {
    return 'g' + Math.random().toString(36).slice(2, 8);
  }

  function hostGame() {
    destroyPeer();
    state.role = 'host';
    state.myTeam = 0;
    state.ready = { 0: false, 1: false };
    state.mode = 'host';
    const code = makeRoomCode();
    state.room = code;
    setStatus('Connecting to PeerJS…', false);
    show(el.hostPanel);
    el.roomCode.textContent = code;

    const peer = new Peer(code, { debug: 1 });
    state.peer = peer;
    peer.on('open', (id) => {
      state.room = id;
      el.roomCode.textContent = id;
      setStatus('Share this room code — waiting for friend…', true);
    });
    peer.on('connection', (conn) => {
      if (state.conn) { try { conn.close(); } catch (_) {} return; }
      wireConn(conn, true);
    });
    peer.on('error', (err) => {
      setStatus(`Host error: ${err?.type || err}`, false);
      if (err?.type === 'unavailable-id') hostGame();
    });
  }

  function joinGame(code) {
    destroyPeer();
    const id = String(code || '').trim().toLowerCase();
    if (!id) { setStatus('Enter a room code', false); return; }
    state.role = 'guest';
    state.myTeam = 1;
    state.ready = { 0: false, 1: false };
    state.mode = 'guest';
    state.room = id;
    setStatus('Joining…', false);
    show(el.rosterPanel);
    fillRosterForm(1);

    const peer = new Peer({ debug: 1 });
    state.peer = peer;
    peer.on('open', () => {
      const conn = peer.connect(id, { serialization: 'json', reliable: true });
      wireConn(conn, false);
    });
    peer.on('error', (err) => setStatus(`Join error: ${err?.type || err}`, false));
  }

  function localSetup() {
    destroyPeer();
    state.role = 'local';
    state.myTeam = null;
    state.mode = 'local';
    state.ready = { 0: true, 1: true };
    show(el.rosterPanel);
    fillRosterForm(0);
    setStatus('Local hot-seat — name both teams, then start', true);
  }

  function toggleReady() {
    if (state.role === 'local') return;
    const team = state.myTeam;
    const roster = readLocalRoster(0); // form always edits "my" fields via fill
    // For guest, form still uses teamName / cuke-name fields for their team
    const mine = {
      teamName: String(el.teamName.value || DEFAULTS[team].teamName).slice(0, 24),
      names: el.cukeNames.map((input, i) => String(input.value || DEFAULTS[team].names[i]).slice(0, 16)),
    };
    state.rosters[team] = mine;
    state.ready[team] = !state.ready[team];
    updateReadyUi();
    send({ t: 'roster', team, teamName: mine.teamName, names: mine.names, ready: state.ready[team] });
    if (state.role === 'host') broadcastLobby();
  }

  function startLocal() {
    state.rosters[0] = readLocalRoster(0);
    state.rosters[1] = readLocalRoster(1);
    beginMatch(Math.random() * 1e9, state.rosters, 'local');
  }

  // UI binds
  document.getElementById('btnHost')?.addEventListener('click', hostGame);
  document.getElementById('btnJoin')?.addEventListener('click', () => show(el.joinPanel));
  document.getElementById('btnLocal')?.addEventListener('click', localSetup);
  document.getElementById('btnDoJoin')?.addEventListener('click', () => joinGame(el.joinCode.value));
  document.getElementById('btnBack')?.addEventListener('click', () => {
    destroyPeer();
    state.mode = 'menu';
    show(el.home);
    setStatus('Host a room or join a friend’s code. Data is peer-to-peer via PeerJS.', true);
  });
  document.getElementById('btnBack2')?.addEventListener('click', () => document.getElementById('btnBack')?.click());
  document.getElementById('btnBack3')?.addEventListener('click', () => document.getElementById('btnBack')?.click());
  el.copyBtn?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(el.roomCode.textContent.trim());
      setStatus('Room code copied', true);
    } catch (_) {
      setStatus('Copy failed — select the code manually', false);
    }
  });
  el.readyBtn?.addEventListener('click', toggleReady);
  el.startLocalBtn?.addEventListener('click', startLocal);

  window.GameyNet = {
    TEAM_SIZE,
    state,
    send,
    isOnline: () => state.role === 'host' || state.role === 'guest',
    isHost: () => state.role === 'host',
    isGuest: () => state.role === 'guest',
    isLocal: () => state.role === 'local',
    myTeam: () => state.myTeam,
    canControlTeam: (team) => state.role === 'local' || state.myTeam === team,
    sendInput: (payload) => send({ t: 'input', ...payload }),
    sendCarve: (x, y, r) => send({ t: 'carve', x, y, r }),
    sendSnap: (snap) => send({ t: 'snap', ...snap }),
    setHandlers: (h) => {
      state.onMatchStart = h.onMatchStart || null;
      state.onRemoteInput = h.onRemoteInput || null;
      state.onRemoteCarve = h.onRemoteCarve || null;
      state.onRemoteSnap = h.onRemoteSnap || null;
    },
    reopenLobby: () => {
      if (el.lobby) el.lobby.hidden = false;
      destroyPeer();
      state.mode = 'menu';
      show(el.home);
      setStatus('Host a room or join a friend’s code. Data is peer-to-peer via PeerJS.', true);
    },
  };

  show(el.home);
  setStatus('Host a room or join a friend’s code. Data is peer-to-peer via PeerJS.', true);
})();
