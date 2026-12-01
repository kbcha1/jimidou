/* ============================================================
   基米杀 · 客户端（通过 window.JimiApp 复用 game.js 的连接）
   消费：kill_start / kill_state / kill_event / kill_end
   发送：pick / play / end_turn / respond
   ============================================================ */
(() => {
  const app = window.JimiApp;
  if (!app) return;
  const $ = (id) => document.getElementById(id);

  const slotEls = {
    bottom: document.querySelector('#kill-screen [data-pos="bottom"]'),
    right: document.querySelector('#kill-screen [data-pos="right"]'),
    top: document.querySelector('#kill-screen [data-pos="top"]'),
    left: document.querySelector('#kill-screen [data-pos="left"]'),
  };
  const POS_OFFSET = { bottom: 0, right: 1, top: 2, left: 3 };

  const ID_NAME = { lord: '主公', loyal: '忠臣', rebel: '反贼', spy: '内奸' };
  const ID_LABEL = { lord: '主', loyal: '忠', rebel: '反', spy: '内' };
  const ID_COLOR = { lord: '#ffd23f', loyal: '#5aa9ff', rebel: '#ff6b6b', spy: '#b28dff' };
  const TARGET_CARDS = new Set(['sha', 'shunshou', 'chaiqiao']);

  let view = null;
  let pickingCard = null; // { cardId }
  const logs = [];

  // ---------- 工具 ----------
  function posOf(actual) {
    const d = ((actual - view.mySeat) % 4 + 4) % 4;
    return ['bottom', 'right', 'top', 'left'][d];
  }
  function seatAtPos(pos) {
    return (view.mySeat + POS_OFFSET[pos]) % 4;
  }
  function idName(id) { return ID_NAME[id] || ''; }

  // ---------- 渲染席位 ----------
  function seatHTML(s) {
    const idColor = s.identity ? ID_COLOR[s.identity] : '#cfc8de';
    const genSrc = s.general ? app.getGeneralSrc(s.general) : '';
    const hpPct = Math.max(0, (s.hp / Math.max(1, s.maxHp)) * 100);
    const dead = !s.alive;
    let html = '<div class="kseat' + (s.isTurn ? ' turn' : '') + (dead ? ' dead' : '') + (s.seat === view.mySeat ? ' mine' : '') + '">';
    html += '<div class="kseat-avatar">';
    html += genSrc ? '<img src="' + genSrc + '" alt="" data-general="' + s.general + '">' : '<div class="kseat-avatar-ph">未选将</div>';
    html += '<span class="kseat-identity" style="background:' + idColor + '">' + (s.identity ? ID_LABEL[s.identity] : '') + '</span>';
    if (s.isAI) html += '<span class="kseat-ai">AI</span>';
    html += '</div>';
    html += '<div class="kseat-info">';
    html += '<div class="kseat-name">' + s.name + '</div>';
    html += '<div class="kseat-general">' + (s.generalName ? s.generalName + ' · ' + s.skillName : '未选将') + '</div>';
    html += '<div class="kseat-hpbar"><i style="width:' + hpPct + '%"></i><span>' + s.hp + '/' + s.maxHp + '</span></div>';
    html += '<div class="kseat-hand">' + (dead ? '已阵亡' : '手牌 ' + s.handCount) + '</div>';
    html += '</div></div>';
    return html;
  }
  function renderSeats() {
    for (const pos of ['bottom', 'right', 'top', 'left']) slotEls[pos].innerHTML = '';
    if (!view) return;
    for (const s of view.seats) slotEls[posOf(s.seat)].innerHTML = seatHTML(s);
    if (pickingCard) highlightTargets(true);
  }

  // ---------- 手牌 ----------
  function renderHand() {
    const handEl = $('k-hand');
    if (!handEl || !view) return;
    handEl.innerHTML = '';
    const playable = new Set(view.playable || []);
    for (const c of view.myHand) {
      const el = document.createElement('div');
      el.className = 'kcard' + (playable.has(c.id) ? ' playable' : '') +
        (pickingCard && pickingCard.cardId === c.id ? ' picking' : '');
      el.style.borderColor = c.color;
      el.style.background = 'linear-gradient(180deg,' + c.color + ', rgba(0,0,0,0.25)),' + c.color;
      el.innerHTML = '<span class="kcard-name">' + c.name + '</span>';
      el.addEventListener('click', () => onCardClick(c));
      handEl.appendChild(el);
    }
  }
  function onCardClick(c) {
    if (!view) return;
    const playable = new Set(view.playable || []);
    if (!playable.has(c.id)) return;
    if (!TARGET_CARDS.has(c.type)) {
      app.send({ type: 'play', cardId: c.id, target: -1 });
      pickingCard = null;
      return;
    }
    if (pickingCard && pickingCard.cardId === c.id) {
      pickingCard = null;
    } else {
      pickingCard = { cardId: c.id };
    }
    renderHand();
    highlightTargets(!!pickingCard);
  }
  function highlightTargets(on) {
    if (!view) return;
    for (const s of view.seats) {
      const el = slotEls[posOf(s.seat)].querySelector('.kseat');
      if (!el) continue;
      el.classList.toggle('targetable', on && s.seat !== view.mySeat && s.alive);
    }
  }
  // 席位点击：选目标
  for (const pos of ['bottom', 'right', 'top', 'left']) {
    slotEls[pos].addEventListener('click', () => {
      if (!pickingCard || !view) return;
      const actual = seatAtPos(pos);
      const s = view.seats[actual];
      if (!s || s.seat === view.mySeat || !s.alive) return;
      app.send({ type: 'play', cardId: pickingCard.cardId, target: s.seat });
      pickingCard = null;
    });
  }

  // ---------- 操作栏 ----------
  function updateActions() {
    const btn = $('k-endturn');
    const hint = $('k-hint');
    if (!view) { if (btn) btn.disabled = true; if (hint) hint.textContent = ''; return; }
    const myTurn = view.turnSeat === view.mySeat && view.phase === 'play' && !view.pending;
    if (btn) btn.disabled = !myTurn;
    if (hint) {
      if (view.pending && view.pending.askSeat === view.mySeat) hint.textContent = view.pending.kind === 'peach' ? '求出桃！' : '请出闪！';
      else if (view.pending) hint.textContent = '等待他人响应…';
      else if (myTurn) hint.textContent = '轮到你出牌';
      else if (view.phase === 'pick') hint.textContent = '选将中';
      else if (view.phase === 'ended') hint.textContent = '已结束';
      else hint.textContent = '';
    }
  }

  // ---------- 选将 ----------
  function renderPick() {
    const modal = $('k-modal-pick');
    if (!view || view.phase !== 'pick' || !view.availableGenerals.length) { modal.classList.add('hidden'); return; }
    modal.classList.remove('hidden');
    const grid = $('k-generals');
    grid.innerHTML = '';
    for (const g of view.availableGenerals) {
      const el = document.createElement('div');
      el.className = 'k-general';
      el.innerHTML = '<img src="' + app.getGeneralSrc(g.id) + '" data-general="' + g.id + '" alt="">' +
        '<div class="kg-name">' + g.name + '</div><div class="kg-skill">' + g.skillName + '</div>';
      el.addEventListener('click', () => app.send({ type: 'pick', char: g.id }));
      grid.appendChild(el);
    }
  }

  // ---------- 响应 ----------
  function renderResponse() {
    const modal = $('k-modal-resp');
    if (!view || !view.pending || view.pending.askSeat !== view.mySeat) { modal.classList.add('hidden'); return; }
    modal.classList.remove('hidden');
    $('k-resp-title').textContent = view.pending.kind === 'peach' ? '是否出桃救人？' : '是否出闪抵消？';
    const cardsEl = $('k-resp-cards');
    cardsEl.innerHTML = '';
    const resp = new Set(view.respondable || []);
    let any = false;
    for (const c of view.myHand) {
      if (!resp.has(c.id)) continue;
      any = true;
      const el = document.createElement('div');
      el.className = 'kcard small playable';
      el.style.borderColor = c.color;
      el.style.background = c.color;
      el.innerHTML = '<span class="kcard-name">' + c.name + '</span>';
      el.addEventListener('click', () => app.send({ type: 'respond', cardId: c.id }));
      cardsEl.appendChild(el);
    }
    if (!any) cardsEl.innerHTML = '<div class="tip">没有可出的牌</div>';
  }

  // ---------- 结算 ----------
  function onEnd(result) {
    const modal = $('k-modal-end');
    modal.classList.remove('hidden');
    $('k-end-title').textContent = result.text;
    const me = view ? view.myIdentity : null;
    let won = false;
    if (result.winner === 'loyal') won = (me === 'lord' || me === 'loyal');
    else if (result.winner === 'rebel') won = (me === 'rebel');
    else if (result.winner === 'spy') won = (me === 'spy');
    $('k-end-text').textContent = won ? '你的阵营获胜！' : '你的阵营落败…';
  }

  // ---------- 日志 ----------
  function appendLog(ev) {
    let text = '';
    switch (ev.kind) {
      case 'start': text = '游戏开始，主公先手'; break;
      case 'turn': text = '—— ' + ev.name + ' 的回合 ——'; break;
      case 'pick': text = ev.name + ' 选择了 ' + ev.generalName + '（' + ev.skillName + '）'; break;
      case 'draw': text = ev.name + ' 摸 ' + ev.count + ' 张' + (ev.reason ? '（' + ev.reason + '）' : ''); break;
      case 'play_sha': text = ev.name + ' 对 ' + ev.targetName + ' 出【杀】'; break;
      case 'play_tao': text = ev.name + ' 打出【桃】回复体力'; break;
      case 'play_wuzhong': text = ev.name + ' 打出【无中生有】'; break;
      case 'play_shunshou': text = ev.name + ' 对 ' + ev.targetName + ' 使用【顺手牵羊】'; break;
      case 'play_chaiqiao': text = ev.name + ' 对 ' + ev.targetName + ' 使用【过河拆桥】'; break;
      case 'play_shunshou_empty': text = '顺手牵羊失败：对方无手牌'; break;
      case 'play_chaiqiao_empty': text = '过河拆桥失败：对方无手牌'; break;
      case 'counter': text = ev.name + ' 的技能「高贵」触发，' + ev.byName + ' 须弃 1 牌'; break;
      case 'ask_dodge': text = ev.targetName + ' 需要出闪'; break;
      case 'dodge': text = ev.name + ' 出闪，抵消伤害'; break;
      case 'damage': text = '💥 ' + ev.targetName + ' 受到 ' + ev.amount + ' 点伤害'; break;
      case 'ask_peach': text = '⚠️ ' + ev.targetName + ' 濒死，求出桃'; break;
      case 'peach_save': text = ev.name + ' 出桃救回 ' + (view ? (view.seats[ev.target] || {}).name : '') ; break;
      case 'death': text = '☠️ ' + ev.name + ' 阵亡，身份：' + idName(ev.identity); break;
      case 'rebel_reward': text = '🎁 ' + ev.name + ' 击杀反贼，摸 3 张'; break;
      case 'discard_phase': text = ev.name + ' 弃牌，剩 ' + ev.left + ' 张'; break;
      case 'reshuffle': text = '弃牌堆洗回牌堆'; break;
      case 'win': text = '🏆 ' + ev.text; break;
      default: text = ev.kind;
    }
    logs.push(text);
    if (logs.length > 50) logs.shift();
    const logEl = $('k-log');
    const line = document.createElement('div');
    line.className = 'k-log-line';
    line.textContent = text;
    logEl.appendChild(line);
    logEl.scrollTop = logEl.scrollHeight;
  }

  // ---------- 主渲染 ----------
  function render(v) {
    view = v;
    // 保留目标选择态：仅当选的牌已离手或不再可出时才清除（状态更新频繁，不能每次重置）
    if (pickingCard) {
      const stillHere = (v.myHand || []).some(c => c.id === pickingCard.cardId);
      const stillPlayable = (v.playable || []).includes(pickingCard.cardId);
      if (!stillHere || !stillPlayable) pickingCard = null;
    }
    $('k-my-identity').textContent = '身份：' + (idName(v.myIdentity) || '—');
    $('k-deck').textContent = v.deckCount;
    $('k-discard').textContent = v.discardCount;
    const turnSeat = v.seats.find(s => s.seat === v.turnSeat);
    $('k-turn').textContent =
      v.phase === 'pick' ? '选将阶段' :
      v.phase === 'ended' ? '已结束' :
      (turnSeat ? turnSeat.name + ' 的回合' : '—');
    renderSeats();
    renderHand();
    renderPick();
    renderResponse();
    updateActions();
  }

  function reset() {
    view = null;
    pickingCard = null;
    logs.length = 0;
    const logEl = $('k-log'); if (logEl) logEl.innerHTML = '';
    for (const id of ['k-modal-pick', 'k-modal-resp', 'k-modal-end']) {
      const m = $(id); if (m) m.classList.add('hidden');
    }
    for (const pos of ['bottom', 'right', 'top', 'left']) if (slotEls[pos]) slotEls[pos].innerHTML = '';
    const handEl = $('k-hand'); if (handEl) handEl.innerHTML = '';
  }

  // ---------- 按钮 ----------
  $('k-endturn').addEventListener('click', () => app.send({ type: 'end_turn' }));
  $('k-leave').addEventListener('click', () => app.leaveRoom());
  $('k-end-back').addEventListener('click', () => app.leaveRoom());
  $('k-resp-skip').addEventListener('click', () => app.send({ type: 'respond', cardId: null }));

  // 素材就绪后刷新头像
  app.onSpritesReady(() => {
    document.querySelectorAll('#kill-screen img[data-general]').forEach(img => {
      const id = img.dataset.general;
      if (id) img.src = app.getGeneralSrc(id);
    });
  });

  // 注册到 game.js 的桥
  app.setKill({
    start() { reset(); },
    state(v) { render(v); },
    event(ev) { appendLog(ev); },
    end(res) { onEnd(res); },
    reset() { reset(); },
  });
})();
