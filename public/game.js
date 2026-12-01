/* ============================================================
   基米斗 · 在线对战 — 格斗模式客户端
   服务器权威：客户端只发移动/动作，渲染服务器快照
   ============================================================ */

(() => {
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;

  const $ = (id) => document.getElementById(id);
  const connEl = $('conn');
  const lobbyScreen = $('lobby-screen');
  const roomScreen = $('room-screen');
  const gameScreen = $('game-screen');
  const killScreen = $('kill-screen');
  const roomListEl = $('room-list');
  const charGrid = $('char-grid');
  const roomCodeEl = $('room-code');
  const roomStatusEl = $('room-status');
  const selectTip = $('select-tip');
  const overlay = $('overlay');
  const overlayTitle = $('overlay-title');
  const overlayText = $('overlay-text');

  const CHAR_INFO = {
    maimao: { name: '奶牛猫', passive: '主动·战吼：随机喊话获得增益' },
    laowu: { name: '老吴', passive: '被动：对奶牛猫伤害翻倍' },
    wang: { name: '王之蔑视', passive: '主动：+30 怒气 +30 体力' },
    maodie: { name: '耄耋', passive: '被动：哈气 3 次，下次抓挠 +20' },
    chouju: { name: '丑橘', passive: '被动：嚼口香糖时对方每秒 -0.5 血' },
  };
  const CHAR_ORDER = ['maimao', 'laowu', 'wang', 'maodie', 'chouju'];

  const HEARTBEAT_MS = 8000;
  const FIGHTER_H = 176;

  let ws = null;
  let myPid = null;
  let myName = '玩家';
  let myRoomId = null;
  let mySide = 1;
  let mySeat = 0;
  let selectedMode = 'fight';
  let killCharsList = [];
  let roomState = null;
  let snap = null;
  let running = false;
  let ended = false;
  let world = { w: 1000, h: 560, ground: 332 };

  const SPRITES = {};
  let stageImg = null;
  const view = {};
  let fxList = [];

  const keys = { left: false, right: false };
  let jumpQueued = false;
  let lastT = 0;

  // ---------- 素材 ----------
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('素材加载失败: ' + src));
      img.src = src;
    });
  }

  // 从四边漫水填充去掉纯色背景，再按不透明区域裁切
  function cutout(img) {
    const S = 512;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, S, S);
    const data = g.getImageData(0, 0, S, S);
    const px = data.data;

    // 背景色 = 四角平均
    let br = 0, bg = 0, bb = 0;
    for (const [x, y] of [[0, 0], [S - 1, 0], [0, S - 1], [S - 1, S - 1]]) {
      const i = (y * S + x) * 4;
      br += px[i]; bg += px[i + 1]; bb += px[i + 2];
    }
    br /= 4; bg /= 4; bb /= 4;

    const TOL = 34;
    const seen = new Uint8Array(S * S);
    const stack = [];
    for (let x = 0; x < S; x++) { stack.push(x, 0, x, S - 1); }
    for (let y = 0; y < S; y++) { stack.push(0, y, S - 1, y); }

    while (stack.length) {
      const y = stack.pop();
      const x = stack.pop();
      if (x < 0 || y < 0 || x >= S || y >= S) continue;
      const idx = y * S + x;
      if (seen[idx]) continue;
      seen[idx] = 1;
      const i = idx * 4;
      if (Math.abs(px[i] - br) > TOL || Math.abs(px[i + 1] - bg) > TOL || Math.abs(px[i + 2] - bb) > TOL) continue;
      px[i + 3] = 0;
      stack.push(x + 1, y, x - 1, y, x, y + 1, x, y - 1);
    }

    // 洋红幕布：被腿/身体围起来的封闭背景块也要清掉（漫水填充到不了）
    const isMagenta = br > 150 && bb > 100 && bg < 100;
    if (isMagenta) {
      for (let idx = 0; idx < S * S; idx++) {
        const i = idx * 4;
        if (px[i + 3] === 0) continue;
        const dr = px[i] - br, dg = px[i + 1] - bg, db = px[i + 2] - bb;
        if (Math.sqrt(dr * dr + dg * dg + db * db) < 120) px[i + 3] = 0;
      }
    }

    // 二次清理：贴着透明区的幕布残边（抗锯齿混色）一并去掉，避免彩色描边
    for (let pass = 0; pass < 2; pass++) {
      for (let y = 1; y < S - 1; y++) {
        for (let x = 1; x < S - 1; x++) {
          const idx = y * S + x;
          if (px[idx * 4 + 3] === 0) continue;
          const nearTransparent =
            px[(idx - 1) * 4 + 3] === 0 || px[(idx + 1) * 4 + 3] === 0 ||
            px[(idx - S) * 4 + 3] === 0 || px[(idx + S) * 4 + 3] === 0;
          if (!nearTransparent) continue;
          const i = idx * 4;
          const dr = px[i] - br, dg = px[i + 1] - bg, db = px[i + 2] - bb;
          if (Math.sqrt(dr * dr + dg * dg + db * db) < 150) px[i + 3] = 0;
        }
      }
    }
    g.putImageData(data, 0, 0);

    // 裁切到不透明包围盒
    let minX = S, minY = S, maxX = 0, maxY = 0;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        if (px[(y * S + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX <= minX || maxY <= minY) return { canvas: c, w: S, h: S };

    const w = maxX - minX + 1, h = maxY - minY + 1;
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    out.getContext('2d').drawImage(c, minX, minY, w, h, 0, 0, w, h);
    return { canvas: out, w, h };
  }

  (async () => {
    try {
      await Promise.all(CHAR_ORDER.map(async (id) => {
        const img = await loadImage('assets/fighter/' + id + '.png');
        SPRITES[id] = cutout(img);
      }));
      stageImg = await loadImage('assets/fighter/stage.jpg');
      refreshCharCardImages();
      if (window.JimiApp && typeof window.JimiApp._spriteReady === 'function') window.JimiApp._spriteReady();
    } catch (e) {
      console.warn(e.message);
    }
  })();

  // ---------- 连接 ----------
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(proto + '://' + location.host + '/ws');

    ws.addEventListener('open', () => {
      if (myPid) backToLobby(); // 断线重连后房间已在服务端释放
      connEl.classList.add('ok');
      connEl.innerHTML = '<span class="dot"></span>已连接';
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      handle(msg);
    });

    ws.addEventListener('close', () => {
      connEl.classList.remove('ok');
      connEl.innerHTML = '<span class="dot"></span>连接断开，重连中…';
      setTimeout(connect, 1500);
    });

    ws.addEventListener('error', () => { /* close 会处理 */ });
  }

  function send(obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }

  // 与 kill.js 共享连接与切屏的桥
  window.JimiApp = {
    send,
    showScreen,
    getMyPid: () => myPid,
    getMyName: () => myName,
    getMySeat: () => mySeat,
    getKillChars: () => killCharsList,
    getGeneralSrc: (id) => {
      const sp = SPRITES[id];
      return sp ? sp.canvas.toDataURL('image/png') : ('assets/fighter/' + id + '.png');
    },
    onSpritesReady(cb) { this._spriteReady = cb; },
    _kill: null,
    setKill(h) { this._kill = h; },
    emit(type, payload) { if (this._kill && typeof this._kill[type] === 'function') this._kill[type](payload); },
    leaveRoom() { send({ type: 'leave' }); backToLobby(); },
  };

  setInterval(() => send({ type: 'ping' }), HEARTBEAT_MS);

  // ---------- 消息处理 ----------
  function handle(msg) {
    switch (msg.type) {
      case 'connected':
        myPid = msg.playerId;
        myName = msg.name || '玩家';
        const meEl = $('me-name');
        if (meEl) meEl.textContent = '你：' + myName;
        break;
      case 'pong':
        break;
      case 'lobby':
        killCharsList = msg.killChars || killCharsList;
        renderLobby(msg.rooms || []);
        break;
      case 'joined':
        myRoomId = msg.roomId;
        mySide = msg.as;
        if (typeof msg.mySeat === 'number') mySeat = msg.mySeat;
        roomCodeEl.textContent = msg.roomId;
        roomState = null;
        showScreen('room');
        if (msg.mode === 'kill') {
          charGrid.classList.add('hidden');
        } else {
          charGrid.classList.remove('hidden');
          buildCharGrid();
        }
        break;
      case 'room':
        roomState = msg.room;
        if (roomState && roomState.mode === 'kill') renderKillRoom();
        else renderRoom();
        break;
      case 'start':
        world = msg.world || world;
        startGame(msg.players || []);
        break;
      case 'snapshot':
        snap = msg;
        updateHud();
        if (msg.state === 'ended' && !ended) {
          ended = true;
          running = false;
          const win = msg.winner === myPid;
          showOverlay(win ? '🏆 你赢了！' : (msg.winner === 'draw' ? '平局' : '你被挠趴了…'),
            win ? '下一局还揍它！' : '再来一场？');
        }
        break;
      case 'fx':
        for (const ev of msg.events) addFx(ev);
        break;
      case 'kill_start':
        showScreen('kill');
        window.JimiApp.emit('start', msg);
        break;
      case 'kill_state':
        window.JimiApp.emit('state', msg.view);
        break;
      case 'kill_event':
        window.JimiApp.emit('event', msg.event);
        break;
      case 'kill_end':
        window.JimiApp.emit('end', msg.result);
        break;
      case 'error':
        alert(msg.message || '操作失败');
        break;
    }
  }

  // ---------- 大厅 ----------
  function renderLobby(rooms) {
    if (!rooms.length) {
      roomListEl.innerHTML = '<div class="empty">暂无房间，创建一个开始对战吧</div>';
      return;
    }
    roomListEl.innerHTML = '';
    for (const r of rooms) {
      const max = r.maxPlayers || (r.mode === 'kill' ? 4 : 2);
      const full = r.playerCount >= max;
      const modeLabel = r.mode === 'kill' ? '基米杀' : '基米斗';
      const item = document.createElement('div');
      item.className = 'room-item' + (full ? ' full' : '');
      const statusText = r.state === 'playing' ? '对战中' : r.state === 'ended' ? '已结束' : '等人中';
      item.innerHTML =
        '<div><div class="code">' + r.id +
        ' <span class="mode-tag ' + (r.mode === 'kill' ? 'kill' : 'fight') + '">' + modeLabel + '</span></div>' +
        '<div class="meta">玩家 ' + r.playerCount + '/' + max + ' · ' + statusText + '</div></div>';
      const btn = document.createElement('button');
      btn.className = 'btn ghost';
      btn.textContent = full ? '已满' : '加入';
      btn.disabled = full;
      btn.addEventListener('click', () => send({ type: 'join', roomId: r.id }));
      item.appendChild(btn);
      roomListEl.appendChild(item);
    }
  }

  // ---------- 选角 ----------
  function buildCharGrid() {
    if (charGrid.childElementCount) return;
    for (const id of CHAR_ORDER) {
      const info = CHAR_INFO[id];
      const card = document.createElement('div');
      card.className = 'char-card';
      card.dataset.char = id;
      card.innerHTML =
        '<img src="assets/fighter/' + id + '.png" alt="' + info.name + '">' +
        '<div class="cn">' + info.name + '</div>' +
        '<div class="cp">' + info.passive + '</div>';
      card.addEventListener('click', () => send({ type: 'pick', char: id }));
      charGrid.appendChild(card);
    }
    refreshCharCardImages();
  }

  // 选角卡也用抠好的透明图，避免露出一块幕布底色
  function refreshCharCardImages() {
    for (const card of charGrid.children) {
      const sp = SPRITES[card.dataset.char];
      if (!sp) continue;
      const img = card.querySelector('img');
      if (img) img.src = sp.canvas.toDataURL('image/png');
    }
  }

  function renderRoom() {
    if (!roomState) return;
    const mine = roomState.players.find(p => p.as === mySide);
    const foe = roomState.players.find(p => p.as !== mySide);
    const n = roomState.players.length;

    const rp = $('room-players');
    if (rp) {
      rp.textContent = roomState.players
        .map(p => (p.as === mySide ? '你' : '对手') + '：' + (p.playerName || '—'))
        .join('　VS　');
    }

    roomStatusEl.textContent = n < 2 ? '等待对手加入…'
      : (roomState.state === 'playing' ? '对战中' : (roomState.state === 'ended' ? '已结束' : '选择角色中…'));

    for (const card of charGrid.children) {
      const id = card.dataset.char;
      card.classList.toggle('me', !!(mine && mine.char === id));
      card.classList.toggle('foe', !!(foe && foe.char === id));
    }

    if (!mine || !mine.char) {
      selectTip.textContent = n < 2 ? '先选一个角色吧，等对手进来就能开打' : '选一个角色，双方选定后自动开战';
    } else if (!foe || !foe.char) {
      selectTip.textContent = '已选择「' + CHAR_INFO[mine.char].name + '」，等对手选角…';
    } else {
      selectTip.textContent = '开战！';
    }
  }

  // ---------- 基米杀 房间等待页 ----------
  function renderKillRoom() {
    if (!roomState) return;
    const max = roomState.maxPlayers || 4;
    const slots = [];
    for (let i = 0; i < max; i++) {
      const p = (roomState.players || []).find(x => x.seat === i);
      slots.push({ seat: i, name: p ? p.name : null });
    }
    const rp = $('room-players');
    if (rp) {
      rp.innerHTML = slots.map(s =>
        '<div class="kill-room-seat ' + (s.name ? 'filled' : 'empty') + (s.seat === mySeat ? ' me' : '') + '">' +
        '<span class="krs-no">' + (s.seat + 1) + '</span>' +
        '<span class="krs-name">' + (s.name ? (s.seat === mySeat ? '你 · ' : '') + s.name : '空位') + '</span>' +
        '</div>'
      ).join('');
    }
    charGrid.classList.add('hidden');
    const host = mySeat === 0;
    const startBtn = $('btn-start-kill');
    if (startBtn) {
      startBtn.classList.toggle('hidden', !(host && roomState.state === 'waiting'));
      startBtn.disabled = roomState.state !== 'waiting';
    }
    const tip = $('select-tip');
    if (tip) {
      tip.textContent = roomState.state === 'playing' ? '牌局进行中…'
        : (host ? '你是房主，点击「开始基米杀」开局（不足 4 人由电脑补位）' : '等待房主开始…');
    }
  }

  // ---------- 屏幕 ----------
  function showScreen(name) {
    lobbyScreen.classList.toggle('hidden', name !== 'lobby');
    roomScreen.classList.toggle('hidden', name !== 'room');
    gameScreen.classList.toggle('hidden', name !== 'game');
    killScreen.classList.toggle('hidden', name !== 'kill');
  }

  function backToLobby() {
    myRoomId = null;
    roomState = null;
    snap = null;
    running = false;
    ended = false;
    showOverlayHide();
    showScreen('lobby');
    window.JimiApp.emit('reset');
  }

  function startGame(players) {
    ended = false;
    running = true;
    snap = null;
    fxList = [];
    for (const k in view) delete view[k];

    const mine = players.find(p => p.as === mySide);
    const foe = players.find(p => p.as !== mySide);
    const leftP = mySide === 1 ? mine : foe;
    const rightP = mySide === 2 ? mine : foe;
    $('name-a').textContent = leftP ? (leftP.playerName || '—') : '—';
    $('name-b').textContent = rightP ? (rightP.playerName || '—') : '—';
    $('cname-a').textContent = leftP ? CHAR_INFO[leftP.char].name : '';
    $('cname-b').textContent = rightP ? CHAR_INFO[rightP.char].name : '';
    $('fcard-a').classList.toggle('me', mySide === 1);
    $('fcard-b').classList.toggle('me', mySide === 2);

    // 主动技按钮：只有奶牛猫 / 王之蔑视可用
    const hasSkill = mine && (mine.char === 'maimao' || mine.char === 'wang');
    $('btn-skill').classList.toggle('hidden-skill', !hasSkill);

    showOverlayHide();
    showScreen('game');
  }

  function showOverlay(title, text) {
    overlayTitle.textContent = title;
    overlayText.textContent = text || '';
    overlay.classList.remove('hidden');
  }
  function showOverlayHide() { overlay.classList.add('hidden'); }

  for (const b of document.querySelectorAll('#mode-switch .mode-btn')) {
    b.addEventListener('click', () => {
      selectedMode = b.dataset.mode;
      for (const x of document.querySelectorAll('#mode-switch .mode-btn')) x.classList.toggle('active', x === b);
      const tip = $('lobby-tip');
      if (tip) tip.textContent = selectedMode === 'kill'
        ? '创建房间 → 房主点开始 → 不足 4 人由电脑补位 · 4 人身份场'
        : '创建房间 → 另一位玩家加入 → 各自选角色 → 自动开战';
    });
  }
  document.getElementById('btn-create').addEventListener('click', () => send({ type: 'create', mode: selectedMode }));
  const startKillBtn = document.getElementById('btn-start-kill');
  if (startKillBtn) startKillBtn.addEventListener('click', () => send({ type: 'start_kill' }));
  document.getElementById('btn-leave').addEventListener('click', () => {
    send({ type: 'leave' });
    backToLobby();
  });
  document.getElementById('btn-leave-game').addEventListener('click', () => {
    send({ type: 'leave' });
    backToLobby();
  });
  document.getElementById('btn-quit').addEventListener('click', () => {
    send({ type: 'leave' });
    backToLobby();
  });

  // ---------- 输入：键盘 ----------
  const MOVE_KEYS = { a: 'left', arrowleft: 'left', d: 'right', arrowright: 'right' };
  const ACT_KEYS = { j: 'scratch', k: 'hiss', l: 'gum', u: 'skill' };

  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (MOVE_KEYS[k] || ACT_KEYS[k] || k === 'w' || k === 'arrowup' || k === ' ') e.preventDefault();
    if (MOVE_KEYS[k]) keys[MOVE_KEYS[k]] = true;
    if (k === 'w' || k === 'arrowup') jumpQueued = true;
    if (!e.repeat && ACT_KEYS[k]) doAction(ACT_KEYS[k]);
  });
  window.addEventListener('keyup', (e) => {
    const k = e.key.toLowerCase();
    if (MOVE_KEYS[k]) keys[MOVE_KEYS[k]] = false;
  });
  window.addEventListener('blur', () => { keys.left = false; keys.right = false; });

  function doAction(act) {
    if (!running) return;
    send({ type: 'action', act });
  }

  // ---------- 输入：触屏 ----------
  for (const btn of document.querySelectorAll('[data-move]')) {
    const dir = btn.dataset.move;
    const on = (e) => {
      e.preventDefault();
      if (dir === 'jump') jumpQueued = true;
      else keys[dir] = true;
    };
    const off = (e) => {
      e.preventDefault();
      if (dir !== 'jump') keys[dir] = false;
    };
    btn.addEventListener('pointerdown', on);
    btn.addEventListener('pointerup', off);
    btn.addEventListener('pointerleave', off);
    btn.addEventListener('pointercancel', off);
  }
  for (const btn of document.querySelectorAll('[data-act]')) {
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      doAction(btn.dataset.act);
    });
  }

  setInterval(() => {
    if (!running) return;
    send({ type: 'input', left: keys.left, right: keys.right, jump: jumpQueued });
    jumpQueued = false;
  }, 33);

  // ---------- HUD ----------
  function setBar(id, value, max) {
    const el = $(id);
    if (el) el.style.width = Math.max(0, Math.min(100, (value / max) * 100)) + '%';
  }

  function updateHud() {
    if (!snap) return;
    const ids = Object.keys(snap.players);
    const me = snap.players[myPid];
    const foeId = ids.find(id => id !== myPid);
    const foe = foeId ? snap.players[foeId] : null;

    const left = mySide === 1 ? me : foe;
    const right = mySide === 2 ? me : foe;

    if (left) {
      setBar('hp-a', left.hp, 100);
      setBar('st-a', left.st, 100);
      setBar('rage-a', left.rage, 100);
      $('rage-badge-a').textContent = '怒气 ' + Math.round(left.rage) + ' · 伤害 +' + (left.rage * 0.5).toFixed(1);
    }
    if (right) {
      setBar('hp-b', right.hp, 100);
      setBar('st-b', right.st, 100);
      setBar('rage-b', right.rage, 100);
      $('rage-badge-b').textContent = '怒气 ' + Math.round(right.rage) + ' · 伤害 +' + (right.rage * 0.5).toFixed(1);
    }

    // 技能冷却
    if (me) {
      for (const btn of document.querySelectorAll('[data-act]')) {
        const act = btn.dataset.act;
        if (act === 'skill' && !(me.char === 'maimao' || me.char === 'wang')) continue;
        const remain = me.cd[act] || 0;
        const mask = btn.querySelector('.cd');
        if (mask) mask.style.height = Math.min(100, (remain / (act === 'gum' ? 13000 : act === 'skill' ? 12000 : 1000)) * 100) + '%';
        const noSt = (act === 'scratch' || act === 'hiss') && me.st < 5;
        btn.classList.toggle('disabled', remain > 0 || noSt);
        btn.classList.toggle('ready', remain <= 0 && !noSt);
      }
    }
  }

  // ---------- 特效 ----------
  function addFx(ev) {
    const life = ev.kind === 'line' ? 1700 : ev.kind === 'dmg' ? 950 : 450;
    fxList.push(Object.assign({}, ev, { born: performance.now(), life }));
    if (fxList.length > 40) fxList.shift();
  }

  function drawFx(now) {
    fxList = fxList.filter(f => now - f.born < f.life);
    ctx.save();
    ctx.textAlign = 'center';
    for (const f of fxList) {
      const p = (now - f.born) / f.life;
      const alpha = 1 - p;
      if (f.kind === 'dmg') {
        ctx.globalAlpha = alpha;
        ctx.font = '900 34px "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.lineWidth = 6;
        ctx.strokeStyle = '#2f2a44';
        const y = f.y - 40 - p * 46;
        ctx.strokeText('-' + f.amount, f.x, y);
        ctx.fillStyle = '#ff5a5a';
        ctx.fillText('-' + f.amount, f.x, y);
      } else if (f.kind === 'slash') {
        const facing = facingOf(f.pid);
        ctx.globalAlpha = alpha * 0.9;
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 9;
        ctx.beginPath();
        const a0 = facing > 0 ? -0.9 : Math.PI - 0.9;
        const a1 = facing > 0 ? 0.9 : Math.PI + 0.9;
        ctx.arc(f.x, f.y, 62, a0 + p * 0.5, a1 + p * 0.5);
        ctx.stroke();
        ctx.strokeStyle = '#ffd166';
        ctx.lineWidth = 4;
        ctx.stroke();
      } else if (f.kind === 'hiss') {
        ctx.globalAlpha = alpha * 0.75;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 4;
        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          ctx.arc(f.x, f.y, 18 + p * 46 + i * 12, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (f.kind === 'empower') {
        ctx.globalAlpha = alpha;
        ctx.fillStyle = '#ffd166';
        ctx.font = '900 26px sans-serif';
        ctx.fillText('⚡强化', f.x, f.y - 150 - p * 30);
      } else if (f.kind === 'line') {
        const pos = fighterPos(f.pid);
        if (pos) drawBubble(pos.x, pos.y - FIGHTER_H - 26, f.text, alpha);
      }
    }
    ctx.restore();
  }

  function drawBubble(x, y, text, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = '900 22px "PingFang SC", "Microsoft YaHei", sans-serif';
    const w = ctx.measureText(text).width + 34;
    const h = 44;
    const bx = x - w / 2, by = y - h;
    ctx.fillStyle = '#fffaf0';
    ctx.strokeStyle = '#2f2a44';
    ctx.lineWidth = 4;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, by, w, h, 16);
    else ctx.rect(bx, by, w, h);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 8, by + h);
    ctx.lineTo(x + 8, by + h);
    ctx.lineTo(x, by + h + 12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#2f2a44';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, by + h / 2);
    ctx.restore();
  }

  function facingOf(pid) {
    const p = snap && snap.players[pid];
    return p ? p.facing : 1;
  }
  function fighterPos(pid) {
    const v = view[pid];
    return v && v.ready ? v : null;
  }

  // 角色头顶名牌：自己蓝色，对手红色
  function drawNameplate(x, y, text, isMe) {
    if (!text) return;
    ctx.save();
    ctx.font = '900 17px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const w = Math.max(56, ctx.measureText(text).width + 22);
    const h = 26;
    const ty = y - FIGHTER_H - 38;
    ctx.fillStyle = isMe ? '#3a86ff' : '#ef476f';
    ctx.strokeStyle = '#2f2a44';
    ctx.lineWidth = 3;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x - w / 2, ty - h / 2, w, h, 13);
    else ctx.rect(x - w / 2, ty - h / 2, w, h);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.fillText(text, x, ty + 1);
    ctx.restore();
  }

  // ---------- 渲染 ----------
  function drawStage() {
    if (stageImg) {
      const s = Math.max(W / stageImg.width, H / stageImg.height);
      const dw = stageImg.width * s, dh = stageImg.height * s;
      ctx.drawImage(stageImg, (W - dw) / 2, (H - dh) / 2, dw, dh);
    } else {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#ffd9a0');
      g.addColorStop(1, '#ff9f8c');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    // 地面阴影带
    const gy = world.ground;
    const sg = ctx.createLinearGradient(0, gy - 10, 0, gy + 40);
    sg.addColorStop(0, 'rgba(120, 70, 40, 0.28)');
    sg.addColorStop(1, 'rgba(120, 70, 40, 0)');
    ctx.fillStyle = sg;
    ctx.fillRect(0, gy - 10, W, 50);
  }

  function drawFighter(pid, p, now) {
    const sp = SPRITES[p.char];
    let v = view[pid];
    if (!v) { v = view[pid] = { x: p.x, y: p.y, ready: false }; }
    v.x += (p.x - v.x) * 0.4;
    v.y += (p.y - v.y) * 0.4;
    if (Math.abs(p.x - v.x) < 0.5 && Math.abs(p.y - v.y) < 0.5) v.ready = true;

    const x = v.x, y = v.y;
    const air = Math.max(0, world.ground - y);

    // 影子
    ctx.save();
    const shrink = Math.max(0.45, 1 - air / 320);
    ctx.globalAlpha = 0.22 * shrink;
    ctx.fillStyle = '#3a2418';
    ctx.beginPath();
    ctx.ellipse(x, world.ground + 2, 58 * shrink, 13 * shrink, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (!sp) {
      ctx.fillStyle = '#ff8fab';
      ctx.beginPath();
      ctx.arc(x, y - 60, 40, 0, Math.PI * 2);
      ctx.fill();
      return;
    }

    const h = FIGHTER_H;
    const w = h * (sp.w / sp.h);
    const bob = (p.moving && p.onGround) ? Math.sin(now / 70) * 4 : 0;

    ctx.save();
    ctx.translate(x, y + bob);
    ctx.scale(p.facing < 0 ? -1 : 1, 1);
    ctx.drawImage(sp.canvas, -w / 2, -h, w, h);
    if (p.hurt) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.45;
      ctx.drawImage(sp.canvas, -w / 2, -h, w, h);
    }
    ctx.restore();

    // 嚼口香糖：绿色气泡
    if (p.gum > 0) {
      ctx.save();
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = '#8ce27a';
      ctx.strokeStyle = '#2f2a44';
      ctx.lineWidth = 2;
      for (let i = 0; i < 3; i++) {
        const t = (now / 600 + i * 0.6) % 1;
        const bx = x + Math.sin(now / 300 + i) * 26;
        const by = y - h * 0.55 - t * 70;
        ctx.globalAlpha = 0.7 * (1 - t);
        ctx.beginPath();
        ctx.arc(bx, by, 7 + i * 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();

      // 进度条
      const ratio = p.gum / 10000;
      ctx.save();
      ctx.fillStyle = 'rgba(47,42,68,0.5)';
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x - 34, y - h - 18, 68, 8, 4) : ctx.rect(x - 34, y - h - 18, 68, 8);
      ctx.fill();
      ctx.fillStyle = '#8ce27a';
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x - 34, y - h - 18, 68 * ratio, 8, 4) : ctx.rect(x - 34, y - h - 18, 68 * ratio, 8);
      ctx.fill();
      ctx.restore();
    }

    // 耄耋强化标记
    if (p.empowered) {
      ctx.save();
      ctx.font = '900 24px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('⚡', x, y - h - 10);
      ctx.restore();
    }

    drawNameplate(x, y, p.playerName, pid === myPid);
  }

  function draw(now) {
    drawStage();

    if (snap && snap.players) {
      const ids = Object.keys(snap.players);
      ids.sort((a, b) => {
        const pa = snap.players[a], pb = snap.players[b];
        return (pa.y - pb.y) || 0;
      });
      for (const pid of ids) drawFighter(pid, snap.players[pid], now);
    } else {
      ctx.save();
      ctx.fillStyle = 'rgba(47,42,68,0.45)';
      ctx.font = '900 26px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('准备开战…', W / 2, H / 2);
      ctx.restore();
    }

    drawFx(now);
  }

  function loop(now) {
    if (!lastT) lastT = now;
    lastT = now;
    draw(now);
    requestAnimationFrame(loop);
  }

  // ---------- 启动 ----------
  connect();
  requestAnimationFrame(loop);
})();
