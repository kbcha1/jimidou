/* ============================================================
   基米杀 · 核心引擎（KillMatch）
   4 人身份场 · 简化机制 · 服务器权威
   自包含：不依赖 ws / DOM，可被纯 Node 脚本驱动测试。
   对外事件：onUpdate（状态变更）/ onEvent（公开日志）/ onEnd（结算）
   座位索引 0..3，顺时针；主公先手。
   ============================================================ */

// 复用 5 只猫角色 id（与 server.js CHARS 对齐，头像同名），各分配 1 个技能
const KILL_CHARS = {
  maimao: { id: 'maimao', name: '奶牛猫', skillName: '奶香',   skill: 'heal_draw'   }, // 回复 1 点体力后摸 1 张
  laowu:  { id: 'laowu',  name: '老吴',   skillName: '夜行',   skill: 'sha_x2'      }, // 每回合出杀上限 2
  wang:   { id: 'wang',   name: '王之蔑视', skillName: '高贵', skill: 'counter_trick' }, // 顺/拆前须对方弃 1 牌否则无效
  maodie: { id: 'maodie', name: '耄耋',   skillName: '饱腹',   skill: 'hand_plus1'  }, // 手牌上限 +1
  chouju: { id: 'chouju', name: '丑橘',   skillName: '蓬松',   skill: 'draw_plus1'  }, // 摸牌阶段 +1
};
const KILL_CHAR_IDS = Object.keys(KILL_CHARS);

const CARD_INFO = {
  sha:      { name: '杀',   color: '#d94545' },
  shan:     { name: '闪',   color: '#3fae6a' },
  tao:      { name: '桃',   color: '#e889b9' },
  shunshou: { name: '顺手牵羊', color: '#9b6bd6' },
  chaiqiao: { name: '过河拆桥', color: '#7c6bd6' },
  wuzhong:  { name: '无中生有', color: '#c28a2e' },
};

const TICK_MS = 500;            // AI / 超时驱动节拍
const RESPONSE_TIMEOUT = 7000;  // 真人响应窗口超时（ms）
const AI_PICK_DELAY = 1;        // AI 选将延时 tick 数
const AI_ACT_DELAY = 1;         // AI 出牌节拍（每 tick 最多 1 步）

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildDeck() {
  const list = [];
  const add = (type, n) => { for (let i = 0; i < n; i++) list.push(type); };
  add('sha', 16); add('shan', 8); add('tao', 4);
  add('shunshou', 3); add('chaiqiao', 3); add('wuzhong', 2);
  return shuffle(list.map((type, i) => ({ id: 'c' + i + '_' + Math.random().toString(36).slice(2, 6), type })));
}

class KillMatch {
  // seatsCfg: [{pid,name,isAI}] 长度 4（pid 为 null 表示 AI 补位）
  constructor(seatsCfg) {
    this.seats = seatsCfg.map((s, i) => ({
      seat: i, pid: s.pid || null, name: s.name, isAI: !s.pid || !!s.isAI,
      general: null, identity: null, hp: 0, maxHp: 0, hand: [], alive: true, shaUsed: 0,
    }));
    // 身份分配
    const ids = shuffle(['lord', 'loyal', 'rebel', 'spy']);
    this.seats.forEach((s, i) => { s.identity = ids[i]; });

    this.deck = buildDeck();
    this.discard = [];
    this.turn = -1;          // 当前回合座位
    this.phase = 'pick';     // pick | draw | play | discard | ended
    this.pending = null;     // 响应窗口 {kind, target, attacker, askSeat, askQueue, since}
    this.result = null;
    this.log = [];
    this.aiCooldown = {};    // seat -> remaining ticks before next AI action
    this.seats.forEach((s, i) => { this.aiCooldown[i] = AI_PICK_DELAY; });

    this.onUpdate = null;
    this.onEvent = null;
    this.onEnd = null;

    this._timer = setInterval(() => this._tick(), TICK_MS);
  }

  destroy() { if (this._timer) clearInterval(this._timer); this._timer = null; }

  // ---------- 公开日志 ----------
  _log(payload) {
    this.log.push(payload);
    if (this.onEvent) this.onEvent(payload);
  }
  _changed() { if (this.onUpdate) this.onUpdate(); }

  // ---------- 武将选择 ----------
  availableGenerals() {
    const taken = new Set(this.seats.map(s => s.general).filter(Boolean));
    return KILL_CHAR_IDS.filter(id => !taken.has(id));
  }
  pickGeneral(seat, charId) {
    if (this.phase !== 'pick') return;
    const s = this.seats[seat];
    if (!s || s.general) return;
    if (!KILL_CHARS[charId] || !this.availableGenerals().includes(charId)) return;
    s.general = charId;
    this._log({ kind: 'pick', seat, name: s.name, general: charId, generalName: KILL_CHARS[charId].name, skillName: KILL_CHARS[charId].skillName });
    if (this.seats.every(x => x.general)) this._startGame();
    else this._changed();
  }
  _autoPick() {
    for (let i = 0; i < this.seats.length; i++) {
      const s = this.seats[i];
      if (!s.general) {
        const pool = this.availableGenerals();
        if (pool.length) this.pickGeneral(i, pool[Math.floor(Math.random() * pool.length)]);
      }
    }
  }

  // ---------- 开局 ----------
  _startGame() {
    this.seats.forEach(s => {
      s.maxHp = s.identity === 'lord' ? 5 : 4;
      s.hp = s.maxHp;
      s.hand = [];
    });
    // 起手 4 张
    this.seats.forEach(s => { this._drawTo(s, 4); });
    // 主公先手
    this.turn = this.seats.findIndex(s => s.identity === 'lord');
    this.phase = 'draw';
    this._log({ kind: 'start', lordSeat: this.turn });
    this._beginTurn();
    this._changed();
  }

  _drawTo(seat, n) {
    for (let i = 0; i < n; i++) seat.hand.push(this._drawOne());
  }
  _drawOne() {
    if (this.deck.length === 0) {
      if (this.discard.length === 0) return { id: 'empty', type: 'wuzhong' }; // 极端兜底
      this.deck = shuffle(this.discard);
      this.discard = [];
      this._log({ kind: 'reshuffle' });
    }
    return this.deck.pop();
  }
  _draw(seat, n, reason) {
    const s = this.seats[seat];
    const cards = [];
    for (let i = 0; i < n; i++) cards.push(this._drawOne());
    s.hand.push(...cards);
    if (reason) this._log({ kind: 'draw', seat, name: s.name, count: n, reason });
  }
  _discardCard(seat, card) {
    const s = this.seats[seat];
    const idx = s.hand.findIndex(c => c.id === card.id);
    if (idx >= 0) s.hand.splice(idx, 1);
    this.discard.push(card);
  }
  _findCard(seat, cardId) {
    return this.seats[seat].hand.find(c => c.id === cardId);
  }

  // ---------- 回合 ----------
  _beginTurn() {
    const s = this.seats[this.turn];
    if (!s.alive) { this._nextTurn(); return; }
    this.phase = 'draw';
    s.shaUsed = 0;
    const drawN = 2 + (s.general === 'chouju' ? 1 : 0);
    this._draw(this.turn, drawN, '摸牌');
    this.phase = 'play';
    this._log({ kind: 'turn', seat: this.turn, name: s.name });
    this._changed();
  }
  _nextTurn() {
    if (this.phase === 'ended') return;
    let next = (this.turn + 1) % 4;
    let guard = 0;
    while (!this.seats[next].alive && guard < 4) { next = (next + 1) % 4; guard++; }
    if (!this.seats[next].alive) { this._checkWin(); return; }
    this.turn = next;
    this._beginTurn();
  }

  // 手牌上限
  _handLimit(seat) {
    const s = this.seats[seat];
    return Math.max(0, s.hp) + (s.general === 'maodie' ? 1 : 0);
  }
  _shaLimit(seat) {
    return this.seats[seat].general === 'laowu' ? 2 : 1;
  }

  endTurn(seat) {
    if (this.phase !== 'play' || this.turn !== seat || this.pending) return;
    this._discardPhase(seat);
  }
  _discardPhase(seat) {
    const s = this.seats[seat];
    const limit = this._handLimit(seat);
    while (s.hand.length > limit) {
      // 弃牌：AI 随机弃；真人需手动，但简化为自动弃多余（从末尾）— 真人客户端会发 discard，这里兜底
      const card = s.hand[s.hand.length - 1];
      this._discardCard(seat, card);
    }
    this._log({ kind: 'discard_phase', seat, name: s.name, left: s.hand.length });
    this._nextTurn();
    this._changed();
  }
  discard(seat, cardIds) {
    // 客户端主动弃牌（可选）；这里只在弃牌阶段接受
    if (this.phase !== 'play' || this.turn !== seat || this.pending) return;
    const s = this.seats[seat];
    cardIds.forEach(id => {
      const c = this._findCard(seat, id);
      if (c) this._discardCard(seat, c);
    });
    this._changed();
  }

  // ---------- 出牌 ----------
  play(seat, cardId, targetSeat) {
    if (this.phase !== 'play' || this.turn !== seat || this.pending) return;
    const s = this.seats[seat];
    const card = this._findCard(seat, cardId);
    if (!card) return;
    if (!this._playableHints(seat).includes(cardId)) return; // 服务端可出性校验（闪等不可主动出）
    const target = (targetSeat === undefined || targetSeat === null) ? -1 : targetSeat;
    switch (card.type) {
      case 'sha': {
        if (s.shaUsed >= this._shaLimit(seat)) return;
        if (target < 0 || target === seat || !this.seats[target].alive) return;
        s.shaUsed++;
        this._discardCard(seat, card);
        this._log({ kind: 'play_sha', seat, name: s.name, target, targetName: this.seats[target].name });
        this._openDodge(target, seat);
        return;
      }
      case 'tao': {
        if (s.hp >= s.maxHp) return; // 满血不可用
        this._discardCard(seat, card);
        this._heal(seat, 1, seat);
        this._log({ kind: 'play_tao', seat, name: s.name });
        break;
      }
      case 'wuzhong': {
        this._discardCard(seat, card);
        this._draw(seat, 2, '无中生有');
        this._log({ kind: 'play_wuzhong', seat, name: s.name });
        break;
      }
      case 'shunshou':
      case 'chaiqiao': {
        if (target < 0 || target === seat || !this.seats[target].alive) return;
        if (this._applyCounterTrick(target, seat, card)) {
          this._log({ kind: 'counter', seat: target, name: this.seats[target].name, by: seat, byName: s.name, reason: '高贵' });
          this._discardCard(seat, card);
          break;
        }
        this._discardCard(seat, card);
        if (card.type === 'shunshou') {
          const t = this.seats[target];
          if (t.hand.length === 0) { this._log({ kind: 'play_shunshou_empty', seat, target }); break; }
          const idx = Math.floor(Math.random() * t.hand.length);
          const taken = t.hand.splice(idx, 1)[0];
          s.hand.push(taken);
          this._log({ kind: 'play_shunshou', seat, name: s.name, target, targetName: t.name });
        } else {
          const t = this.seats[target];
          if (t.hand.length === 0) { this._log({ kind: 'play_chaiqiao_empty', seat, target }); break; }
          const idx = Math.floor(Math.random() * t.hand.length);
          const taken = t.hand.splice(idx, 1)[0];
          this.discard.push(taken);
          this._log({ kind: 'play_chaiqiao', seat, name: s.name, target, targetName: t.name });
        }
        break;
      }
      default:
        return;
    }
    this._checkWin();
    this._changed();
  }

  // 高贵（wang）：目标为 wang 时，使用者须先弃 1 张「其他」手牌，否则该锦囊无效
  _applyCounterTrick(targetSeat, attackerSeat, playedCard) {
    if (this.seats[targetSeat].general !== 'wang') return false;
    const atk = this.seats[attackerSeat];
    const others = atk.hand.filter(c => c.id !== playedCard.id);
    if (others.length === 0) return true; // 无其他牌可弃 → 无效
    const idx = Math.floor(Math.random() * others.length);
    const cost = others[idx];
    const i = atk.hand.findIndex(c => c.id === cost.id);
    atk.hand.splice(i, 1);
    this.discard.push(cost);
    return false; // 已弃牌 → 锦囊有效
  }

  // ---------- 伤害 / 回复 / 濒死 ----------
  _heal(seat, amount, source) {
    const s = this.seats[seat];
    const before = s.hp;
    s.hp = Math.min(s.maxHp, s.hp + amount);
    if (s.hp > before && s.general === 'maimao') {
      this._draw(seat, 1, '奶香');
    }
  }
  _dealDamage(target, amount, source) {
    const s = this.seats[target];
    s.hp -= amount;
    this._log({ kind: 'damage', target, targetName: s.name, amount, source, sourceName: source >= 0 ? this.seats[source].name : null });
    if (s.hp <= 0 && s.alive) this._openPeach(target, source);
  }
  _openDodge(target, attacker) {
    this.pending = { kind: 'dodge', target, attacker, askSeat: target, since: Date.now() };
    this._log({ kind: 'ask_dodge', target, targetName: this.seats[target].name });
    this._changed();
  }
  _openPeach(dying, source) {
    const queue = this._aliveOrderFrom(this.turn);
    this.pending = { kind: 'peach', target: dying, attacker: source, askSeat: queue[0], askQueue: queue, qi: 0, since: Date.now() };
    this._log({ kind: 'ask_peach', target: dying, targetName: this.seats[dying].name });
    this._changed();
  }
  _aliveOrderFrom(start) {
    const order = [];
    for (let i = 0; i < 4; i++) {
      const idx = (start + i) % 4;
      if (this.seats[idx].alive) order.push(idx);
    }
    return order;
  }
  _advancePeachAsker() {
    const p = this.pending;
    p.qi++;
    while (p.qi < p.askQueue.length && !this.seats[p.askQueue[p.qi]].alive) p.qi++;
    if (p.qi >= p.askQueue.length) {
      // 无人救 → 死亡
      this._finalizeDeath(p.target, p.attacker);
      this.pending = null;
      this._checkWin();
    } else {
      p.askSeat = p.askQueue[p.qi];
      p.since = Date.now();
    }
    this._changed();
  }
  _finalizeDeath(seat, source) {
    const s = this.seats[seat];
    s.alive = false;
    s.hp = 0;
    // 手牌弃掉
    s.hand.forEach(c => this.discard.push(c));
    s.hand = [];
    this._log({ kind: 'death', seat, name: s.name, identity: s.identity, source, sourceName: source >= 0 ? this.seats[source].name : null });
    if (s.identity === 'rebel' && source >= 0 && this.seats[source].alive) {
      this._draw(source, 3, '击杀反贼');
      this._log({ kind: 'rebel_reward', source, name: this.seats[source].name });
    }
  }

  respond(seat, cardId) {
    const p = this.pending;
    if (!p || p.askSeat !== seat) return;
    const card = this._findCard(seat, cardId);
    if (!card) return;
    if (p.kind === 'dodge' && card.type === 'shan') {
      this._discardCard(seat, card);
      this._log({ kind: 'dodge', seat, name: this.seats[seat].name });
      this.pending = null; // 抵消
      this._changed();
      return;
    }
    if (p.kind === 'peach' && card.type === 'tao') {
      this._discardCard(seat, card);
      const dy = this.seats[p.target];
      dy.hp += 1;
      this._log({ kind: 'peach_save', seat, name: this.seats[seat].name, target: p.target });
      if (dy.hp >= 1) {
        this.pending = null; // 救活
        this._changed();
        return;
      }
      // 仍濒死，继续问下一个
      this._advancePeachAsker();
      return;
    }
  }
  // 放弃响应（超时 / 客户端点放弃）
  skipRespond(seat) {
    const p = this.pending;
    if (!p || p.askSeat !== seat) return;
    if (p.kind === 'dodge') {
      this.pending = null;
      this._dealDamage(p.target, 1, p.attacker);
      this._checkWin();
      this._changed();
      return;
    }
    if (p.kind === 'peach') {
      this._advancePeachAsker();
    }
  }

  // ---------- 胜负 ----------
  _checkWin() {
    if (this.phase === 'ended') return;
    const lordSeat = this.seats.findIndex(s => s.identity === 'lord');
    const lordAlive = lordSeat >= 0 && this.seats[lordSeat].alive;
    const alive = this.seats.filter(s => s.alive);
    const aliveRebels = alive.filter(s => s.identity === 'rebel').length;
    const aliveSpies = alive.filter(s => s.identity === 'spy').length;

    let winner = null;
    if (!lordAlive) {
      winner = (aliveRebels > 0) ? 'rebel' : 'spy';
    } else if (aliveRebels === 0 && aliveSpies === 0) {
      winner = 'loyal'; // 主忠胜
    }
    if (winner) {
      this.phase = 'ended';
      this.pending = null;
      const text = { loyal: '主忠胜利！', rebel: '反贼胜利！', spy: '内奸胜利！' }[winner];
      this.result = { winner, text };
      this._log({ kind: 'win', winner, text });
      if (this.onEnd) this.onEnd(this.result);
      this._changed();
    }
  }

  // ---------- AI 与超时驱动 ----------
  _tick() {
    if (this.phase === 'ended') return;
    // 1) 选将阶段：AI 选将 / 兜底
    if (this.phase === 'pick') {
      // 真人未选的，超过一定时间自动分配（简化：直接让 AI 选；真人慢也兜底）
      this._autoPick();
      return;
    }
    // 2) 响应窗口超时
    if (this.pending) {
      const p = this.pending;
      const asker = this.seats[p.askSeat];
      if (asker.isAI) {
        // AI 立即决策
        this._aiRespond(p);
      } else if (Date.now() - p.since > RESPONSE_TIMEOUT) {
        this.skipRespond(p.askSeat);
      }
      return;
    }
    // 3) 当前回合 AI 行牌
    if (this.phase === 'play' && this.seats[this.turn].isAI) {
      if (this.aiCooldown[this.turn] > 0) { this.aiCooldown[this.turn]--; return; }
      this.aiCooldown[this.turn] = AI_ACT_DELAY;
      this._aiAct(this.turn);
    }
  }

  _aiRespond(p) {
    const asker = this.seats[p.askSeat];
    if (p.kind === 'dodge') {
      const shan = asker.hand.find(c => c.type === 'shan');
      if (shan) this.respond(p.askSeat, shan.id); else this.skipRespond(p.askSeat);
      return;
    }
    if (p.kind === 'peach') {
      // 救自己或同阵营
      const dying = this.seats[p.target];
      const ally = this._isAlly(p.askSeat, p.target);
      const tao = asker.hand.find(c => c.type === 'tao');
      if (tao && (p.askSeat === p.target || ally)) this.respond(p.askSeat, tao.id);
      else this.skipRespond(p.askSeat);
    }
  }
  _isAlly(a, b) {
    const ia = this.seats[a].identity, ib = this.seats[b].identity;
    if (ia === 'spy' || ib === 'spy') return false;
    return (ia === ib) || (ia === 'lord' && ib === 'loyal') || (ia === 'loyal' && ib === 'lord');
  }
  // AI 选目标：按身份优先级 + 残血优先。反/内优先杀主公；主忠优先杀反贼。
  _aiTarget(seat) {
    const me = this.seats[seat];
    const cands = this.seats.map((t, i) => ({ t, i })).filter(x => x.i !== seat && x.t.alive);
    if (!cands.length) return -1;
    const score = (id) => {
      if (me.identity === 'rebel' || me.identity === 'spy') return id === 'lord' ? 0 : 1;
      if (id === 'rebel') return 0;
      if (id === 'spy') return 1;
      return 2;
    };
    cands.sort((a, b) => score(a.t.identity) - score(b.t.identity) || a.t.hp - b.t.hp);
    return cands[0].i;
  }
  _aiAct(seat) {
    const s = this.seats[seat];
    // 桃：血量不满就吃
    const tao = s.hand.find(c => c.type === 'tao');
    if (tao && s.hp < s.maxHp) { this.play(seat, tao.id); return; }
    // 无中生有
    const wz = s.hand.find(c => c.type === 'wuzhong');
    if (wz) { this.play(seat, wz.id); return; }
    // 杀：按身份优先级选目标
    if (s.shaUsed < this._shaLimit(seat)) {
      const sha = s.hand.find(c => c.type === 'sha');
      if (sha) {
        const target = this._aiTarget(seat);
        if (target >= 0) { this.play(seat, sha.id, target); return; }
      }
    }
    // 顺手 / 过河拆桥：优先对优先级目标（需有手牌），否则任意有手牌者
    const trick = s.hand.find(c => c.type === 'shunshou' || c.type === 'chaiqiao');
    if (trick) {
      const pri = this._aiTarget(seat);
      const candidates = this.seats
        .map((t, i) => ({ t, i }))
        .filter(x => x.i !== seat && x.t.alive && x.t.hand.length > 0);
      if (candidates.length) {
        const pick = (pri >= 0 && this.seats[pri].hand.length > 0)
          ? { i: pri }
          : candidates[Math.floor(Math.random() * candidates.length)];
        this.play(seat, trick.id, pick.i);
        return;
      }
    }
    // 无可出 → 结束回合
    this.endTurn(seat);
  }

  // ---------- 视角（给客户端） ----------
  getView(seat) {
    const me = this.seats[seat];
    const p = this.pending;
    const askSeat = p ? p.askSeat : -1;
    const seats = this.seats.map((s, i) => {
      let shownIdentity = null;
      if (s.identity === 'lord') shownIdentity = 'lord';
      else if (i === seat) shownIdentity = s.identity;
      else if (!s.alive) shownIdentity = s.identity;
      return {
        seat: i, name: s.name, isAI: s.isAI,
        general: s.general, generalName: s.general ? KILL_CHARS[s.general].name : null,
        skillName: s.general ? KILL_CHARS[s.general].skillName : null,
        hp: s.hp, maxHp: s.maxHp, alive: s.alive,
        handCount: s.hand.length, identity: shownIdentity,
        isTurn: i === this.turn && this.phase !== 'ended' && this.phase !== 'pick',
      };
    });
    const view = {
      mySeat: seat,
      myIdentity: me ? me.identity : null,
      myHand: me ? me.hand.map(c => ({ id: c.id, type: c.type, name: CARD_INFO[c.type].name, color: CARD_INFO[c.type].color })) : [],
      seats,
      turnSeat: this.turn,
      phase: this.phase,
      deckCount: this.deck.length,
      discardCount: this.discard.length,
      availableGenerals: this.availableGenerals().map(id => ({ id, name: KILL_CHARS[id].name, skillName: KILL_CHARS[id].skillName })),
      pending: p ? { kind: p.kind, targetSeat: p.target, askSeat } : null,
      result: this.result,
    };
    // 可出 / 可响应提示
    view.playable = this._playableHints(seat);
    view.respondable = (p && p.askSeat === seat) ? this._respondableHints(seat) : [];
    return view;
  }
  _playableHints(seat) {
    if (this.phase !== 'play' || this.turn !== seat || this.pending) return [];
    const s = this.seats[seat];
    return s.hand
      .filter(c => {
        if (c.type === 'shan') return false; // 闪只能在响应时出
        if (c.type === 'sha') return s.shaUsed < this._shaLimit(seat);
        if (c.type === 'tao') return s.hp < s.maxHp;
        return true; // 锦囊 / 无中
      })
      .map(c => c.id);
  }
  _respondableHints(seat) {
    const p = this.pending;
    if (!p || p.askSeat !== seat) return [];
    if (p.kind === 'dodge') return this.seats[seat].hand.filter(c => c.type === 'shan').map(c => c.id);
    if (p.kind === 'peach') return this.seats[seat].hand.filter(c => c.type === 'tao').map(c => c.id);
    return [];
  }
}

module.exports = { KillMatch, KILL_CHARS, KILL_CHAR_IDS, CARD_INFO };
