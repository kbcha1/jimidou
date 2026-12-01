/* ============================================================
   Cat Fighter Online — 服务器端（阶段 1：横版格斗）
   Node.js 20 · Express 静态托管 + ws 实时通信
   架构：服务器权威（客户端只发输入/动作指令，服务器跑物理并广播快照）
   ============================================================ */

const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { KillMatch, KILL_CHARS, KILL_CHAR_IDS, CARD_INFO } = require('./killmatch.js');
const KILL_CHARS_LIST = KILL_CHAR_IDS.map(id => ({ id, name: KILL_CHARS[id].name, skillName: KILL_CHARS[id].skillName }));

const PORT = parseInt(process.env.PORT || '8000', 10);
const TICK_MS = 1000 / 60;   // 物理步进 60Hz
const SNAPSHOT_MS = 50;      // 快照广播 20Hz

// ---------- 场地与物理 ----------
const WORLD_W = 1000;
const WORLD_H = 560;
const GROUND_Y = 332;        // 地面高度（角色脚底）
const WALL_PAD = 90;
const MOVE_SPEED = 260;
const JUMP_VY = -700;
const GRAVITY = 1900;

// 多场景：地形（地面高度）与手感（重力 / 跳跃初速）各不相同，每局随机选一个
const SCENES = [
  { id: 0, name: '草原擂台', ground: 332, gravity: 1900, jumpVy: -700 },
  { id: 1, name: '雪地高台', ground: 284, gravity: 1700, jumpVy: -770 },
  { id: 2, name: '熔岩深坑', ground: 388, gravity: 2050, jumpVy: -650 },
];

// ---------- 数值 ----------
const MAX_HP = 100;
const MAX_ST = 100;
const MAX_RAGE = 100;
const ST_REGEN = 0.5;        // 每秒体力自然恢复（设为 0 即关闭）
const GUM_TIME = 10000;      // 嚼口香糖持续 10s
const GUM_CD = 13000;        // 口香糖冷却 13s
const ACTION_CD = 1000;      // 抓挠 / 哈气 冷却 1s
const SKILL_CD = 12000;      // 主动技能冷却 12s
const SCRATCH_COST = 5;
const HISS_COST = 5;
const SCRATCH_BASE = 5;      // 抓挠基础伤害
const RAGE_DMG = 0.25;       // 每点怒气 +0.25 伤害（满怒 100 → +25）
const REACH_X = 120;         // 抓挠横向判定
const REACH_Y = 120;         // 抓挠纵向判定

const CHARS = {
  maimao: { id: 'maimao', name: '奶牛猫', skillName: '战吼' },
  laowu: { id: 'laowu', name: '老吴', skillName: null },
  wang: { id: 'wang', name: '王之蔑视', skillName: '王之蔑视' },
  maodie: { id: 'maodie', name: '耄耋', skillName: null },
  chouju: { id: 'chouju', name: '丑橘', skillName: null },
};
const CHAR_IDS = Object.keys(CHARS);

// ---------- 玩家名：IP → 确定性搞笑猫网名（同一 IP 永远同名）----------
// 模式 0：搞笑前缀 + 猫品种（如「摸鱼的橘猫」）
const NAME_A = ['摸鱼的', '社恐的', '熬夜的', '干饭的', '躺平的', '拆家的', '高冷的', '撒娇的', '粘人的', '掉毛的', '打呼的', '踩奶的', '跑酷的', '护食的', '怕水的', '戏精的', '摆烂的', '佛系的', '暴躁的', '慵懒的', '机灵的', '贪吃的', '贪睡的', '胆小的', '胆大的', '傲娇的', '呆萌的', '腹黑的', '内卷的', '退休的', '啃脚的', '偷窥的'];
// 模式 1：独立搞笑短语（本身就是完整网名，全是猫梗）
const NAME_B = ['呼噜制造机', '罐罐守护者', '铲屎官克星', '九条命选手', '毛线球杀手', '激光笔捕获者', '猫薄荷中毒', '猫砂盆守护者', '肚皮不能摸', '尾巴尖敏感', '凌晨跑酷冠军', '踩奶专业户', '拆家小能手', '熬夜冠军喵', '干饭之王', '压路由器的猫', '蹲键盘的猫', '推杯子选手', '偷火腿肠的猫', '会开门的猫', '坐脸怪', '钻纸箱爱好者', '扒窗帘选手', '咬耳机狂魔', '高冷本尊', '撒娇第一名', '掉毛怪物', '瞪谁谁怀孕', '暗中观察喵', '偷袭脚后跟'];
// 猫品种 / 喵系名词
const NAME_RIGHT = ['橘猫', '奶牛猫', '狸花猫', '三花', '黑猫', '白猫', '布偶猫', '英短', '美短', '暹罗', '波斯猫', '缅因猫', '加菲猫', '蓝猫', '金渐层', '银渐层', '无毛猫', '折耳猫', '短腿猫', '田园猫', '小奶猫', '大肥猫', '流浪猫', '喵星人', '猫主子', '喵喵', '喵酱', '猫大人', '猫爷', '胖橘'];
// 模式 2：品种 + 后缀（如「橘猫选手」）
const NAME_SUFFIX = ['选手', '达人', '大师', '本尊', '之王', '冠军', '小可爱', '小朋友', '同志', '酱', '大人', '本喵'];

function nameFromIp(ip) {
  const key = String(ip || 'unknown');
  const h = crypto.createHash('md5').update(key).digest();
  const dv = new DataView(h.buffer, h.byteOffset, h.byteLength);
  const a = dv.getUint32(0), b = dv.getUint32(4), c = dv.getUint32(8);
  const mode = a % 10;
  if (mode < 4) return NAME_A[a % NAME_A.length] + NAME_RIGHT[b % NAME_RIGHT.length]; // 40% 前缀+品种
  if (mode < 8) return NAME_B[b % NAME_B.length];                                      // 40% 独立搞笑短语
  return NAME_RIGHT[c % NAME_RIGHT.length] + NAME_SUFFIX[a % NAME_SUFFIX.length];      // 20% 品种+后缀
}

function clientIp(req) {
  const headers = (req && req.headers) || {};
  const xff = headers['x-forwarded-for'];
  if (xff) {
    const first = String(xff).split(',')[0].trim();
    if (first) return first;
  }
  const xri = headers['x-real-ip'];
  if (xri) return String(xri).trim();
  return (req && req.socket && req.socket.remoteAddress) || 'unknown';
}

// 同房间内若撞名（同 IP），加 ②③ 后缀区分；不影响 IP→名 的确定性
function dedupeNames(items) {
  const counts = {};
  for (const it of items) counts[it.name] = (counts[it.name] || 0) + 1;
  const seen = {};
  const suf = ['', '②', '③', '④', '⑤'];
  return items.map((it) => {
    if (counts[it.name] > 1) {
      seen[it.name] = (seen[it.name] || 0) + 1;
      return Object.assign({}, it, { displayName: it.name + (suf[seen[it.name]] || ('#' + seen[it.name])) });
    }
    return Object.assign({}, it, { displayName: it.name });
  });
}

// ---------- 工具 ----------
function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); // 1 === OPEN
}
function randId(len = 8) { return crypto.randomBytes(len).toString('hex'); }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function round1(v) { return Math.round(v * 10) / 10; }
function genRoomCode() {
  let code;
  do { code = String(Math.floor(1000 + Math.random() * 9000)); } while (rooms.has(code));
  return code;
}

// ---------- 战斗实例（每局私有，避免跨房间串扰）----------
class Match {
  constructor(entries) {
    // entries: [{ pid, char, side, playerName }]
    this.state = 'playing';
    this.winner = null;
    this.fighters = {};
    this.fx = [];
    this.scene = SCENES[Math.floor(Math.random() * SCENES.length)];
    for (const e of entries) {
      this.fighters[e.pid] = {
        pid: e.pid,
        char: e.char,
        name: CHARS[e.char].name,
        playerName: e.playerName,
        x: e.side === 1 ? 250 : WORLD_W - 250,
        y: this.scene.ground,
        vx: 0, vy: 0,
        onGround: true,
        facing: e.side === 1 ? 1 : -1,
        hp: MAX_HP, st: MAX_ST, rage: 0,
        gumLeft: 0,
        cd: { scratch: 0, hiss: 0, gum: 0, skill: 0 },
        hissCount: 0,
        empowered: false,
        hurt: 0,
        input: { left: false, right: false, jump: false },
      };
    }
  }

  list() { return Object.values(this.fighters); }
  foeOf(f) { return this.list().find(x => x !== f) || null; }

  pushFx(e) {
    e.id = randId(4);
    this.fx.push(e);
  }

  damage(target, amount, source, opts = {}) {
    if (this.state !== 'playing') return;
    target.hp -= amount;
    target.hurt = 220;
    if (!opts.noInterrupt) target.gumLeft = 0; // 受击打断嚼口香糖
    if (target.hp <= 0) {
      target.hp = 0;
      this.state = 'ended';
      this.winner = source ? source.pid : 'draw';
    }
  }

  // 客户端动作：scratch / hiss / gum / skill
  action(f, act) {
    if (this.state !== 'playing') return;
    const foe = this.foeOf(f);
    if (!foe) return;

    if (act === 'scratch') {
      if (f.cd.scratch > 0 || f.st < SCRATCH_COST) return;
      f.st -= SCRATCH_COST;
      f.cd.scratch = ACTION_CD;

      let dmg = SCRATCH_BASE + f.rage * RAGE_DMG;
      // 耄耋被动：每 3 次哈气强化一次抓挠 +20
      if (f.char === 'maodie' && f.empowered) {
        dmg += 20;
        f.empowered = false;
        this.pushFx({ kind: 'empower', pid: f.pid });
      }
      this.pushFx({ kind: 'slash', pid: f.pid, x: f.x + f.facing * 46, y: f.y - 78 });

      const dx = Math.abs(foe.x - f.x);
      const dy = Math.abs(foe.y - f.y);
      if (dx <= REACH_X && dy <= REACH_Y) {
        // 老吴被动：对奶牛猫伤害翻倍
        if (f.char === 'laowu' && foe.char === 'maimao') dmg *= 2;
        const dealt = round1(dmg);
        this.damage(foe, dealt, f);
        this.pushFx({ kind: 'dmg', pid: foe.pid, x: foe.x, y: foe.y - 140, amount: dealt });
      }
      return;
    }

    if (act === 'hiss') {
      if (f.cd.hiss > 0 || f.st < HISS_COST) return;
      f.st -= HISS_COST;
      f.cd.hiss = ACTION_CD;
      f.rage = Math.min(MAX_RAGE, f.rage + 5);
      // 耄耋被动：哈气三次强化一次抓挠
      if (f.char === 'maodie') {
        f.hissCount += 1;
        if (f.hissCount >= 3) { f.hissCount = 0; f.empowered = true; }
      }
      this.pushFx({ kind: 'hiss', pid: f.pid, x: f.x + f.facing * 40, y: f.y - 92 });
      return;
    }

    if (act === 'gum') {
      if (f.cd.gum > 0) return;
      f.cd.gum = GUM_CD;
      f.gumLeft = GUM_TIME;
      this.pushFx({ kind: 'gum', pid: f.pid });
      return;
    }

    if (act === 'skill') {
      if (f.cd.skill > 0) return;

      if (f.char === 'maimao') {
        // 战吼：随机台词 + 增益
        f.cd.skill = SKILL_CD;
        const table = [
          { text: '老吴！', rage: 20 },
          { text: '老吴~' },
          { text: '老吴？', st: 10 },
          { text: '吴老！', rage: 50, teleport: true },
        ];
        const pick = table[Math.floor(Math.random() * table.length)];
        if (pick.rage) f.rage = Math.min(MAX_RAGE, f.rage + pick.rage);
        if (pick.st) f.st = Math.min(MAX_ST, f.st + pick.st);
        if (pick.teleport) {
          f.x = clamp(foe.x - foe.facing * 110, WALL_PAD, WORLD_W - WALL_PAD);
          f.y = this.scene.ground;
          f.vy = 0;
          f.onGround = true;
        }
        this.pushFx({ kind: 'line', pid: f.pid, text: pick.text });
        return;
      }

      if (f.char === 'wang') {
        // 王之蔑视：+30 怒气 +30 体力
        f.cd.skill = SKILL_CD;
        f.rage = Math.min(MAX_RAGE, f.rage + 30);
        f.st = Math.min(MAX_ST, f.st + 30);
        this.pushFx({ kind: 'line', pid: f.pid, text: '王之蔑视' });
        return;
      }
    }
  }

  update(dt) {
    const sec = dt / 1000;
    const fs = this.list();

    for (const f of fs) {
      // 移动
      let dir = 0;
      if (f.input.left) dir -= 1;
      if (f.input.right) dir += 1;
      f.vx = dir * MOVE_SPEED;
      if (f.input.jump && f.onGround) {
        f.vy = this.scene.jumpVy;
        f.onGround = false;
      }
      f.input.jump = false; // 跳跃为边沿触发
      f.vy += this.scene.gravity * sec;
      f.x += f.vx * sec;
      f.y += f.vy * sec;
      if (f.y >= this.scene.ground) { f.y = this.scene.ground; f.vy = 0; f.onGround = true; }
      f.x = clamp(f.x, WALL_PAD, WORLD_W - WALL_PAD);

      // 冷却
      for (const k in f.cd) f.cd[k] = Math.max(0, f.cd[k] - dt);
      if (f.hurt > 0) f.hurt -= dt;

      // 体力自然恢复
      f.st = Math.min(MAX_ST, f.st + ST_REGEN * sec);

      // 嚼口香糖：每秒 +1 血 +1 体力
      if (f.gumLeft > 0 && this.state === 'playing') {
        f.gumLeft = Math.max(0, f.gumLeft - dt);
        f.hp = Math.min(MAX_HP, f.hp + sec);
        f.st = Math.min(MAX_ST, f.st + sec);
      }
    }

    // 自动面向对手
    if (fs.length === 2) {
      fs[0].facing = fs[1].x >= fs[0].x ? 1 : -1;
      fs[1].facing = fs[0].x >= fs[1].x ? 1 : -1;

      // 角色互推，避免完全重叠
      const [a, b] = fs;
      const minD = 74;
      const d = b.x - a.x;
      if (Math.abs(d) < minD) {
        const push = (minD - Math.abs(d)) / 2 * (d < 0 ? -1 : 1);
        a.x = clamp(a.x - push, WALL_PAD, WORLD_W - WALL_PAD);
        b.x = clamp(b.x + push, WALL_PAD, WORLD_W - WALL_PAD);
      }
    }

    if (this.state !== 'playing') return;

    // 丑橘被动：自己嚼口香糖时，对方每秒 -0.5 血
    for (const f of fs) {
      if (f.char === 'chouju' && f.gumLeft > 0) {
        const foe = this.foeOf(f);
        if (foe) this.damage(foe, 0.5 * sec, f, { noInterrupt: true });
      }
    }
  }

  snapshotMsg() {
    const players = {};
    for (const f of this.list()) {
      players[f.pid] = {
        char: f.char,
        name: f.name,
        playerName: f.playerName,
        x: round1(f.x),
        y: round1(f.y),
        facing: f.facing,
        onGround: f.onGround,
        moving: Math.abs(f.vx) > 1,
        hp: round1(f.hp),
        st: round1(f.st),
        rage: round1(f.rage),
        gum: Math.max(0, Math.round(f.gumLeft)),
        cd: {
          scratch: Math.round(f.cd.scratch),
          hiss: Math.round(f.cd.hiss),
          gum: Math.round(f.cd.gum),
          skill: Math.round(f.cd.skill),
        },
        hissCount: f.hissCount,
        empowered: f.empowered,
        hurt: f.hurt > 0,
      };
    }
    return { type: 'snapshot', state: this.state, winner: this.winner, players };
  }

  drainFx() {
    const out = this.fx;
    this.fx = [];
    return out;
  }
}

// ---------- 房间 ----------
const rooms = new Map();
const clients = new Set();

class Room {
  constructor(id, mode = 'fight') {
    this.id = id;
    this.mode = mode;                 // 'fight' | 'kill'
    this.maxPlayers = mode === 'kill' ? 4 : 2;
    this.players = new Map();         // pid -> { seat, as, char, ws, name, isAI }
    this.state = 'waiting';           // waiting | playing | ended
    this.match = null;                // 格斗 Match
    this.kill = null;                 // 基米杀 KillMatch
  }

  addPlayer(pid, ws, as) {
    const seat = this.players.size;
    this.players.set(pid, { seat, as, char: null, ws, name: ws.playerName || '玩家', isAI: false });
  }

  removePlayer(pid) {
    this.players.delete(pid);
  }

  seatOf(pid) {
    const p = this.players.get(pid);
    return p ? p.seat : -1;
  }

  info() {
    return {
      id: this.id,
      mode: this.mode,
      maxPlayers: this.maxPlayers,
      playerCount: this.players.size,
      state: this.state,
    };
  }

  roomMsg() {
    const players = dedupeNames([...this.players.values()].map(p => ({ as: p.as, seat: p.seat, char: p.char, name: p.name })));
    return {
      id: this.id,
      mode: this.mode,
      maxPlayers: this.maxPlayers,
      state: this.state,
      players: players.map(p => ({ as: p.as, seat: p.seat, char: p.char, name: p.displayName })),
    };
  }

  broadcast(obj) {
    for (const p of this.players.values()) send(p.ws, obj);
  }

  broadcastRoom() {
    this.broadcast({ type: 'room', room: this.roomMsg() });
  }

  bothPicked() {
    const ps = [...this.players.values()];
    return ps.length === 2 && ps.every(p => p.char);
  }

  start() {
    const raw = [...this.players.entries()].map(([pid, p]) => ({
      pid, char: p.char, side: p.as, name: p.name,
    }));
    const entries = dedupeNames(raw).map(e => ({
      pid: e.pid, char: e.char, side: e.side, playerName: e.displayName,
    }));
    this.match = new Match(entries);
    this.state = 'playing';
    this.broadcast({
      type: 'start',
      world: { w: WORLD_W, h: WORLD_H, ground: this.match.scene.ground, scene: this.match.scene.id, sceneName: this.match.scene.name },
      players: entries.map(e => ({ as: e.side, char: e.char, name: CHARS[e.char].name, playerName: e.playerName })),
    });
    broadcastLobby();
  }

  tick(dt) {
    if (!this.match) return;
    this.match.update(dt);
    this.state = this.match.state === 'ended' ? 'ended' : 'playing';
  }

  pushSnapshot() {
    if (!this.match) return;
    const snap = this.match.snapshotMsg();
    const fx = this.match.drainFx();
    const payload = JSON.stringify(snap);
    const fxPayload = fx.length ? JSON.stringify({ type: 'fx', events: fx }) : null;
    for (const p of this.players.values()) {
      if (p.ws.readyState !== 1) continue;
      p.ws.send(payload);
      if (fxPayload) p.ws.send(fxPayload);
    }
  }

  // ---------- 基米杀 ----------
  broadcastKillState() {
    if (!this.kill) return;
    for (const p of this.players.values()) {
      if (p.ws.readyState !== 1) continue;
      send(p.ws, { type: 'kill_state', view: this.kill.getView(p.seat) });
    }
  }

  startKill() {
    if (this.mode !== 'kill' || this.state !== 'waiting') return false;
    const seatsCfg = [0, 1, 2, 3].map(i => {
      const p = [...this.players.values()].find(x => x.seat === i);
      return p ? { pid: 'p_' + i, name: p.name, isAI: false } : { pid: null, name: '电脑' + (i + 1), isAI: true };
    });
    this.kill = new KillMatch(seatsCfg);
    this.state = 'playing';
    this.kill.onUpdate = () => this.broadcastKillState();
    this.kill.onEvent = (ev) => this.broadcast({ type: 'kill_event', event: ev });
    this.kill.onEnd = (res) => {
      this.state = 'ended';
      this.broadcast({ type: 'kill_end', result: res });
    };
    for (const p of this.players.values()) {
      if (p.ws.readyState !== 1) continue;
      send(p.ws, { type: 'kill_start', mySeat: p.seat, mode: 'kill' });
    }
    this.broadcastKillState();
    broadcastLobby();
    return true;
  }

  killPick(pid, char) { if (this.kill) { const s = this.seatOf(pid); if (s >= 0) this.kill.pickGeneral(s, char); } }
  killPlay(pid, cardId, target) { if (this.kill) { const s = this.seatOf(pid); if (s >= 0) this.kill.play(s, cardId, target); } }
  killEndTurn(pid) { if (this.kill) { const s = this.seatOf(pid); if (s >= 0) this.kill.endTurn(s); } }
  killDiscard(pid, cardIds) { if (this.kill) { const s = this.seatOf(pid); if (s >= 0) this.kill.discard(s, cardIds || []); } }
  killRespond(pid, cardId) {
    if (!this.kill) return;
    const s = this.seatOf(pid);
    if (s < 0) return;
    if (cardId) this.kill.respond(s, cardId); else this.kill.skipRespond(s);
  }
  abandonSeat(pid) {
    const s = this.seatOf(pid);
    if (this.kill && s >= 0 && this.kill.seats[s]) {
      this.kill.seats[s].isAI = true;
      this.kill.seats[s].pid = null;
    }
  }
  destroyKill() { if (this.kill) { this.kill.destroy(); this.kill = null; } }
}

function broadcastLobby() {
  const list = [...rooms.values()].map(r => r.info());
  for (const ws of clients) send(ws, { type: 'lobby', rooms: list, killChars: KILL_CHARS_LIST });
}

// ---------- HTTP / WebSocket 服务 ----------
const app = express();
app.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

// ---------- WebSocket 事件 ----------
wss.on('connection', (ws, req) => {
  const playerId = randId();
  const ip = clientIp(req);
  const playerName = nameFromIp(ip);
  ws.playerName = playerName;
  clients.add(ws);
  console.log('[connect] player=' + playerId + ' ip=' + ip + ' name=' + playerName);

  send(ws, { type: 'connected', playerId, name: playerName });
  send(ws, {
    type: 'lobby',
    rooms: [...rooms.values()].map(r => r.info()),
    chars: CHAR_IDS.map(id => CHARS[id]),
    killChars: KILL_CHARS_LIST,
  });

  let myRoom = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    switch (msg.type) {
      case 'create': {
        if (myRoom) return;
        const mode = msg.mode === 'kill' ? 'kill' : 'fight';
        const id = genRoomCode();
        const room = new Room(id, mode);
        room.addPlayer(playerId, ws, 1);
        rooms.set(id, room);
        myRoom = room;
        const me = room.players.get(playerId);
        send(ws, { type: 'joined', roomId: id, mode, as: me.as, mySeat: me.seat });
        room.broadcastRoom();
        broadcastLobby();
        break;
      }
      case 'join': {
        if (myRoom) return;
        const room = rooms.get(msg.roomId);
        if (!room || room.state !== 'waiting' || room.players.size >= room.maxPlayers) {
          send(ws, { type: 'error', message: '房间不可加入' });
          return;
        }
        room.addPlayer(playerId, ws, room.mode === 'fight' ? 2 : room.players.size);
        myRoom = room;
        const me = room.players.get(playerId);
        send(ws, { type: 'joined', roomId: room.id, mode: room.mode, as: me.as, mySeat: me.seat });
        room.broadcastRoom();
        broadcastLobby();
        break;
      }
      case 'pick': {
        if (!myRoom) return;
        if (myRoom.mode === 'kill') { myRoom.killPick(playerId, msg.char); break; }
        if (myRoom.state !== 'waiting') return;
        if (!CHARS[msg.char]) return;
        const p = myRoom.players.get(playerId);
        if (!p) return;
        p.char = msg.char;
        myRoom.broadcastRoom();
        if (myRoom.bothPicked()) myRoom.start();
        break;
      }
      case 'start_kill': {
        if (!myRoom || myRoom.mode !== 'kill') return;
        if (myRoom.seatOf(playerId) !== 0) return; // 仅房主（座位 0）可开始
        myRoom.startKill();
        break;
      }
      case 'play': {
        if (!myRoom) return;
        myRoom.killPlay(playerId, msg.cardId, msg.target);
        break;
      }
      case 'end_turn': {
        if (!myRoom) return;
        myRoom.killEndTurn(playerId);
        break;
      }
      case 'discard': {
        if (!myRoom) return;
        myRoom.killDiscard(playerId, msg.cardIds);
        break;
      }
      case 'respond': {
        if (!myRoom) return;
        myRoom.killRespond(playerId, msg.cardId);
        break;
      }
      case 'input': {
        if (!myRoom || !myRoom.match) return;
        const f = myRoom.match.fighters[playerId];
        if (!f) return;
        f.input.left = !!msg.left;
        f.input.right = !!msg.right;
        if (msg.jump) f.input.jump = true;
        break;
      }
      case 'action': {
        if (!myRoom || !myRoom.match) return;
        const f = myRoom.match.fighters[playerId];
        if (!f) return;
        myRoom.match.action(f, msg.act);
        break;
      }
      case 'ping': {
        send(ws, { type: 'pong' });
        break;
      }
      case 'leave': {
        leaveRoom();
        break;
      }
    }
  });

  ws.on('close', () => {
    console.log('[close] player=' + playerId + ' room=' + (myRoom ? myRoom.id : '-'));
    leaveRoom();
    clients.delete(ws);
    broadcastLobby();
  });

  function leaveRoom() {
    if (!myRoom) return;
    const room = myRoom;
    myRoom = null;
    if (room.mode === 'kill') {
      // 基米杀：断线席位交给 AI 托管，牌局继续，不直接判负
      room.abandonSeat(playerId);
    } else if (room.match && room.state === 'playing') {
      // 格斗：对手直接获胜
      const foe = [...room.players.keys()].find(pid => pid !== playerId);
      room.match.state = 'ended';
      room.match.winner = foe || 'draw';
      room.state = 'ended';
    }
    room.removePlayer(playerId);
    if (room.players.size === 0) {
      room.destroyKill();
      rooms.delete(room.id);
    } else {
      room.broadcastRoom();
    }
    broadcastLobby();
  }
});

// ---------- 主循环：物理步进 + 快照广播 ----------
// 按真实经过时间步进：定时器精度不足（如 Windows 约 15.6ms）时仍保持真实速度
let lastTickAt = Date.now();
setInterval(() => {
  const now = Date.now();
  let dt = now - lastTickAt;
  lastTickAt = now;
  if (dt > 200) dt = 200; // 长时间挂起后避免一次性跳太多
  for (const room of rooms.values()) room.tick(dt);
}, TICK_MS);

setInterval(() => {
  for (const room of rooms.values()) {
    if (room.match && (room.state === 'playing' || room.state === 'ended')) room.pushSnapshot();
  }
}, SNAPSHOT_MS);

// ---------- 连接保活：定期发 WS ping 控制帧，配合客户端应用层心跳 ----------
setInterval(() => {
  for (const ws of clients) {
    if (ws.readyState === 1) {
      try { ws.ping(); } catch (_) { /* 连接已失效，close 会处理 */ }
    }
  }
}, 25000);

// ---------- 启动 ----------
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Cat Fighter server listening on 0.0.0.0:${PORT}`);
});
