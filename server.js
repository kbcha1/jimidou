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
const WORLD_H = 700;
const GROUND_Y = 332;        // 地面高度（角色脚底）
const WALL_PAD = 90;
const FOOT_PAD = 26;         // 平台落地判定的脚部横向容差
const MOVE_SPEED = 260;
const JUMP_VY = -700;
const GRAVITY = 1900;

// 多场景：地形（地面高度）与手感（重力 / 跳跃初速）各不相同，每局随机选一个
// w：该地形的地图宽度（空间大小不同，客户端用镜头跟随展示）
// platforms：可站立的悬空平台（x 左端、y 台面高度、w 宽度），单向平台，只能从上方落下
const SCENES = [
  {
    id: 0, name: '草原擂台', ground: 540, gravity: 1900, jumpVy: -700, w: 1800,
    platforms: [
      { x: 200, y: 430, w: 200 },
      { x: 470, y: 340, w: 190 },
      { x: 760, y: 440, w: 220 },
      { x: 820, y: 260, w: 180 },
      { x: 1120, y: 350, w: 200 },
      { x: 1450, y: 450, w: 200 },
    ],
  },
  {
    id: 1, name: '雪地高台', ground: 500, gravity: 1700, jumpVy: -770, w: 2200,
    platforms: [
      { x: 230, y: 400, w: 200 },
      { x: 520, y: 300, w: 200 },
      { x: 800, y: 200, w: 180 },
      { x: 1060, y: 300, w: 200 },
      { x: 1360, y: 380, w: 200 },
      { x: 1700, y: 290, w: 180 },
    ],
  },
  {
    id: 2, name: '熔岩深坑', ground: 580, gravity: 2050, jumpVy: -650, w: 1600,
    platforms: [
      { x: 180, y: 490, w: 180 },
      { x: 430, y: 400, w: 190 },
      { x: 690, y: 310, w: 170 },
      { x: 960, y: 420, w: 200 },
      { x: 1250, y: 500, w: 180 },
    ],
  },
];

// ---------- 数值 ----------
const MAX_HP = 100;
const MAX_ST = 100;
const MAX_RAGE = 100;
const ST_REGEN = 0.8;        // 每秒体力自然恢复（设为 0 即关闭）
const GUM_TIME = 10000;      // 嚼口香糖持续 10s
const GUM_CD = 15000;        // 口香糖冷却 15s
const ACTION_CD = 1000;      // 抓挠 / 哈气 冷却 1s
const SKILL_CD = 13000;      // 主动技能冷却 13s
const SCRATCH_COST = 4;
const HISS_COST = 4;
const SCRATCH_BASE = 6;      // 抓挠基础伤害
const RAGE_DMG = 0.15;       // 每点怒气 +0.15 伤害（满怒 100 → +15）
const HISS_RAGE = 10;        // 哈气获得怒气
const HURT_RAGE = 2;         // 受击获得怒气（追赶机制）
const REACH_X = 105;         // 抓挠横向判定
const REACH_Y = 95;          // 抓挠纵向判定

// ---------- 基础操作机制 ----------
const GUARD_SLOW = 0.4;      // 格挡时移速倍率
const GUARD_DRAIN = 12;      // 格挡每秒体力消耗
const PARRY_MS = 180;        // 完美格挡窗口
const DODGE_COST = 10;       // 翻滚体力
const DODGE_CD = 1200;       // 翻滚冷却
const DODGE_TIME = 250;      // 翻滚无敌时长
const DIVE_COST = 10;        // 空中飞扑体力
const DIVE_CD = 900;         // 飞扑冷却
const DIVE_TIME = 420;       // 飞扑持续
const WHIFF_RECOVER = 140;   // 空挥硬直
const DIVE_RECOVER = 300;    // 飞扑落地硬直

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
  constructor(entries, sceneId) {
    // entries: [{ pid, char, side, playerName }]；sceneId 为 null/未指定时随机地形
    this.state = 'playing';
    this.winner = null;
    this.fighters = {};
    this.fx = [];
    this.scene = SCENES[sceneId] || SCENES[Math.floor(Math.random() * SCENES.length)];
    for (const e of entries) {
      this.fighters[e.pid] = {
        pid: e.pid,
        char: e.char,
        name: CHARS[e.char].name,
        playerName: e.playerName,
        // 出生点按地图宽度取 30% / 70%，宽地图开局也能同屏看到双方
        x: Math.round(this.scene.w * (e.side === 1 ? 0.3 : 0.7)),
        y: this.scene.ground,
        vx: 0, vy: 0,
        onGround: true,
        facing: e.side === 1 ? 1 : -1,
        hp: MAX_HP, st: MAX_ST, rage: 0,
        gumLeft: 0,
        cd: { scratch: 0, hiss: 0, gum: 0, skill: 0, dodge: 0, dive: 0 },
        hissCount: 0,
        empowered: false,
        hurt: 0,
        input: { left: false, right: false, jump: false },
        ai: !!e.ai,
        aiTimer: 0,
        aiAct: 0,
        // 机制状态：凝视（老吴）/ 龙相（耄耋）/ 耐看（丑橘）
        gaze: 0, gazeTimer: 0,
        dragon: 0,
        tank: 0,
        // 通用状态计时
        weakLeft: 0, weakRate: 0,      // 自身攻击力削弱
        shieldLeft: 0, shieldRate: 0,  // 自身减伤
        vulnLeft: 0, vulnRate: 0,      // 自身受伤加深
        reachLeft: 0,                  // 攻击距离缩短
        dashLeft: 0, dashHit: false, dashDir: 1,   // 基米冲锋
        firstHitLeft: e.char === 'wang' ? 5000 : 0,
        firstHitUsed: false,
        speedLeft: 0, speedRate: 1,
        // 基础操作：格挡 / 眩晕 / 翻滚 / 飞扑 / 收招硬直 / 下穿平台
        guard: false, guarding: false, guardTime: 0,
        stunLeft: 0, rollLeft: 0, rollDir: 1,
        diveLeft: 0, diveHit: false, recoverLeft: 0, dropTimer: 0,
        aiGuardLeft: 0,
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
    // 翻滚期间无敌
    if (target.rollLeft > 0) return;
    // 格挡：普通抓挠可挡，飞扑（overhead）不可挡
    if (opts.blockable && target.guarding) {
      if (target.guardTime <= PARRY_MS) {
        // 完美格挡：免伤、攻击方硬直、自己回怒气
        target.rage = Math.min(MAX_RAGE, target.rage + 10);
        if (source) {
          source.stunLeft = Math.max(source.stunLeft, 600);
          source.recoverLeft = Math.max(source.recoverLeft, 200);
        }
        this.pushFx({ kind: 'line', pid: target.pid, text: '完美格挡！' });
        return;
      }
      this.pushFx({ kind: 'line', pid: target.pid, text: '格挡' });
      amount *= 0.3; // 普通格挡：正面减伤 70%
    }
    let dealt = amount;
    if (target.shieldLeft > 0) dealt *= (1 - target.shieldRate);
    if (target.vulnLeft > 0) dealt *= (1 + target.vulnRate);
    target.hp -= dealt;
    target.hurt = 220;
    if (!opts.noInterrupt) {
      target.gumLeft = 0; // 受击打断嚼口香糖
      target.rage = Math.min(MAX_RAGE, target.rage + HURT_RAGE); // 挨打积累怒气
    }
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
    if (f.stunLeft > 0 || f.recoverLeft > 0) return;

    // 翻滚：短距离无敌位移
    if (act === 'dodge') {
      if (!f.onGround || f.cd.dodge > 0 || f.st < DODGE_COST) return;
      f.st -= DODGE_COST;
      f.cd.dodge = DODGE_CD;
      f.rollLeft = DODGE_TIME;
      f.rollDir = f.input.left ? -1 : (f.input.right ? 1 : f.facing);
      return;
    }

    // 格挡期间不能出招
    if (f.guarding) return;

    if (act === 'scratch') {
      // 空中抓挠 = 飞扑：过顶攻击，不可被格挡
      if (!f.onGround) {
        if (f.cd.dive > 0 || f.diveLeft > 0 || f.st < DIVE_COST) return;
        f.st -= DIVE_COST;
        f.cd.dive = DIVE_CD;
        f.diveLeft = DIVE_TIME;
        f.diveHit = false;
        f.vy = 520;
        f.vx = f.facing * 320;
        this.pushFx({ kind: 'slash', pid: f.pid, x: f.x + f.facing * 30, y: f.y - 40 });
        return;
      }
      if (f.cd.scratch > 0 || f.st < SCRATCH_COST) return;
      f.st -= SCRATCH_COST;
      f.cd.scratch = ACTION_CD;

      // 老吴基础伤害 +1；其余猫使用标准基础伤害
      let dmg = SCRATCH_BASE + (f.char === 'laowu' ? 1 : 0) + f.rage * RAGE_DMG;

      // 老吴·一动不动：消耗全部凝视层数，每层 +4
      if (f.char === 'laowu' && f.gaze > 0) {
        dmg += f.gaze * 4;
        f.gaze = 0;
        f.gazeTimer = 0;
      }
      // 耄耋·龙相：消耗全部层数，每层 +6；满 3 层触发强化表现
      if (f.char === 'maodie' && f.dragon > 0) {
        dmg += f.dragon * 6;
        if (f.dragon >= 3) this.pushFx({ kind: 'empower', pid: f.pid });
        f.dragon = 0;
        f.hissCount = 0;
        f.empowered = false;
      }
      // 王之登场：开局首次抓挠额外 +4
      if (f.char === 'wang' && f.firstHitLeft > 0 && !f.firstHitUsed) {
        dmg += 4;
        f.firstHitUsed = true;
      }
      // 被蔑视 / 鬼脸削弱时自身伤害降低
      if (f.weakLeft > 0) dmg *= (1 - f.weakRate);
      this.pushFx({ kind: 'slash', pid: f.pid, x: f.x + f.facing * 40, y: f.y - 56 });

      const dx = Math.abs(foe.x - f.x);
      const dy = Math.abs(foe.y - f.y);
      const reachX = REACH_X * (f.reachLeft > 0 ? 0.75 : 1); // 被鬼脸吓到时会手短
      // 距离甜区：贴脸（<55）伤害 -20%，爪尖命中打满
      if (dx < 55) dmg *= 0.8;
      if (dx <= reachX && dy <= REACH_Y) {
        // 老吴·宿敌：对奶牛猫伤害 ×1.5
        if (f.char === 'laowu' && foe.char === 'maimao') dmg *= 1.5;
        // 丑橘·耐看：挨挠越多越抗挠（每层 -3%，最多 5 层）
        if (foe.char === 'chouju') dmg *= (1 - Math.min(5, foe.tank) * 0.03);
        const dealt = round1(dmg);
        this.damage(foe, dealt, f, { blockable: true });
        if (foe.char === 'chouju') foe.tank = Math.min(5, foe.tank + 1);
        this.pushFx({ kind: 'dmg', pid: foe.pid, x: foe.x, y: foe.y - 100, amount: dealt });
      } else {
        // 空挥硬直：没挠到会有收招惩罚
        f.recoverLeft = Math.max(f.recoverLeft, WHIFF_RECOVER);
      }
      return;
    }

    if (act === 'hiss') {
      if (f.cd.hiss > 0 || f.st < HISS_COST) return;
      f.st -= HISS_COST;
      f.cd.hiss = ACTION_CD;
      // 基米·隔窗对峙：与对手贴近时哈气更激动，怒气 ×1.5
      const close = Math.abs(foe.x - f.x) <= 160;
      const gain = (f.char === 'maimao' && close) ? HISS_RAGE * 1.5 : HISS_RAGE;
      f.rage = Math.min(MAX_RAGE, f.rage + gain);
      // 耄耋·龙相：每次哈气叠 1 层（最多 3 层），抓挠时消耗
      if (f.char === 'maodie') {
        f.dragon = Math.min(3, f.dragon + 1);
        f.hissCount = f.dragon;
        f.empowered = f.dragon >= 3;
      }
      this.pushFx({ kind: 'hiss', pid: f.pid, x: f.x + f.facing * 34, y: f.y - 66 });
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

      // 分段消耗：怒气 ≥30 时消耗 30 点，主动技升级为强化版
      const boost = f.rage >= 30;
      if (boost) f.rage -= 30;
      const tag = boost ? '·强化' : '';

      if (f.char === 'maimao') {
        // 基米·嗷呜冲锋：向对手冲刺，撞上就挠一爪并积累怒气
        f.cd.skill = 9000;
        f.dashLeft = 320;
        f.dashHit = false;
        f.dashPower = boost ? 10 : 6;
        f.dashDir = foe.x >= f.x ? 1 : -1;
        this.pushFx({ kind: 'line', pid: f.pid, text: '老吴！！' + tag });
        return;
      }

      if (f.char === 'laowu') {
        // 老吴·隔窗凝视：盯得对手发毛，伤害降低；强化后削弱更多、持续更久
        f.cd.skill = 13000;
        foe.weakLeft = boost ? 5000 : 4000;
        foe.weakRate = boost ? 0.35 : 0.25;
        f.speedLeft = boost ? 5000 : 4000;
        f.speedRate = 0.8;
        this.pushFx({ kind: 'line', pid: f.pid, text: '……' + tag });
        return;
      }

      if (f.char === 'wang') {
        // 王之蔑视：削弱对手；强化后削弱更多、持续更久
        f.cd.skill = 12000;
        foe.weakLeft = boost ? 5000 : 4000;
        foe.weakRate = boost ? 0.4 : 0.3;
        f.vulnLeft = 2000;
        f.vulnRate = 0.25;
        this.pushFx({ kind: 'line', pid: f.pid, text: '呵。' + tag });
        return;
      }

      if (f.char === 'maodie') {
        // 耄耋·登神长阶：获得龙相层数，强化后直接叠满并减伤更多
        f.cd.skill = 12000;
        f.dragon = Math.min(3, f.dragon + (boost ? 3 : 2));
        f.hissCount = f.dragon;
        f.empowered = f.dragon >= 3;
        f.shieldLeft = boost ? 2500 : 2000;
        f.shieldRate = boost ? 0.3 : 0.2;
        this.pushFx({ kind: 'line', pid: f.pid, text: '登神长阶！' + tag });
        return;
      }

      if (f.char === 'chouju') {
        // 丑橘·灵魂鬼脸：缩短对手攻击距离；强化后更久并附带一点伤害
        f.cd.skill = 11000;
        foe.reachLeft = boost ? 5000 : 4000;
        if (boost && Math.abs(foe.x - f.x) <= 140) {
          this.damage(foe, 4, f, { overhead: true });
          this.pushFx({ kind: 'dmg', pid: foe.pid, x: foe.x, y: foe.y - 100, amount: 4 });
        }
        this.pushFx({ kind: 'line', pid: f.pid, text: '略～' + tag });
        return;
      }
    }
  }

  // 人机：服务器侧简单 AI，复用与真人相同的输入/动作接口
  aiControl(f, foe, dt) {
    if (!foe || this.state !== 'playing') return;
    f.aiTimer -= dt;
    f.aiAct -= dt;

    const dx = foe.x - f.x;
    const adx = Math.abs(dx);
    f.input.left = false;
    f.input.right = false;
    // 人机偶尔架起格挡
    if (f.aiGuardLeft > 0) {
      f.aiGuardLeft -= dt;
      f.input.guard = true;
    } else {
      f.input.guard = false;
    }

    // 保持中近距离：太远逼近，贴脸时小幅后撤
    if (adx > 100) {
      if (dx > 0) f.input.right = true; else f.input.left = true;
    } else if (adx < 62) {
      if (dx > 0) f.input.left = true; else f.input.right = true;
    }

    if (f.aiTimer <= 0) {
      f.aiTimer = 260 + Math.random() * 420;
      if (f.onGround && Math.random() < 0.18) f.input.jump = true;
      // 对手在上方平台时尝试起跳追上去
      if (f.onGround && foe.y < f.y - 30 && adx < 220 && Math.random() < 0.45) f.input.jump = true;
    }

    if (f.aiAct > 0) return;
    f.aiAct = 240 + Math.random() * 320;

    const canScratch = f.cd.scratch <= 0 && f.st >= SCRATCH_COST && adx <= REACH_X - 5;
    const canGum = f.cd.gum <= 0 && f.hp <= 55;
    const canHiss = f.cd.hiss <= 0 && f.st >= HISS_COST;
    const canSkill = f.cd.skill <= 0;

    if (Math.random() < 0.05) f.aiGuardLeft = 250 + Math.random() * 150;
    if (f.hp < 40 && f.cd.dodge <= 0 && adx < 130 && Math.random() < 0.18) this.action(f, 'dodge');

    if (canScratch && Math.random() < 0.85) this.action(f, 'scratch');
    else if (canGum && Math.random() < 0.5) this.action(f, 'gum');
    else if (canSkill && ((f.char === 'maimao' && adx > 180) || adx <= 200) && Math.random() < 0.45) this.action(f, 'skill');
    else if (canHiss && adx > 110 && Math.random() < 0.35) this.action(f, 'hiss');
  }

  update(dt) {
    const sec = dt / 1000;
    const fs = this.list();

    if (this.state === 'playing') {
      for (const f of fs) if (f.ai) this.aiControl(f, this.foeOf(f), dt);
    }

    for (const f of fs) {
      const foe = this.foeOf(f);

      // 状态计时
      for (const k of ['weakLeft', 'shieldLeft', 'vulnLeft', 'reachLeft', 'firstHitLeft', 'speedLeft', 'stunLeft', 'recoverLeft', 'dropTimer']) {
        if (f[k] > 0) f[k] = Math.max(0, f[k] - dt);
      }

      // 格挡：站定按住「防」消耗体力换减伤；刚架起瞬间可完美格挡
      f.guarding = !!f.input.guard && f.onGround && f.stunLeft <= 0 && f.recoverLeft <= 0 && f.rollLeft <= 0 && f.st > 0;
      if (f.guarding) {
        f.guardTime += dt;
        f.st = Math.max(0, f.st - GUARD_DRAIN * sec);
        if (f.st <= 0) f.guarding = false;
      } else {
        f.guardTime = 0;
      }

      // 移动
      let dir = 0;
      if (f.input.left) dir -= 1;
      if (f.input.right) dir += 1;
      let spd = MOVE_SPEED;
      if (f.speedLeft > 0) spd *= f.speedRate;
      if (f.guarding) spd *= GUARD_SLOW;
      if (f.stunLeft > 0 || f.recoverLeft > 0) spd = 0;
      if (f.char === 'maimao' && foe && Math.abs(foe.x - f.x) > 400) spd *= 1.1; // 隔窗对峙：离远了更急
      if (f.char === 'wang' && f.firstHitLeft > 0) spd *= 1.1;                    // 王之登场

      if (f.rollLeft > 0) {
        f.rollLeft -= dt;
        f.vx = f.rollDir * 430;
      } else if (f.dashLeft > 0) {
        f.dashLeft -= dt;
        f.vx = f.dashDir * 640;
      } else if (f.diveLeft > 0) {
        f.diveLeft -= dt;
        f.vx = f.facing * 320;
      } else {
        f.vx = dir * spd;
      }

      if (f.input.jump && f.onGround && f.stunLeft <= 0 && f.recoverLeft <= 0 && f.rollLeft <= 0) {
        if (f.guarding && f.y < this.scene.ground - 1) {
          // 按住「防」+ 跳：从单向平台下穿
          f.dropTimer = 250;
          f.onGround = false;
          f.y += 2;
          f.vy = 80;
        } else {
          f.vy = this.scene.jumpVy;
          f.onGround = false;
        }
      }
      f.input.jump = false; // 跳跃为边沿触发
      const prevY = f.y;
      f.vy += this.scene.gravity * sec;
      f.x += f.vx * sec;
      f.x = clamp(f.x, WALL_PAD, this.scene.w - WALL_PAD);
      f.y += f.vy * sec;

      // 老吴·一动不动：站定 1 秒叠 1 层凝视（最多 3 层）
      if (f.char === 'laowu' && dir === 0 && f.dashLeft <= 0) {
        f.gazeTimer += dt;
        if (f.gazeTimer >= 1000) {
          f.gaze = Math.min(3, f.gaze + 1);
          f.gazeTimer -= 1000;
        }
      } else if (f.char === 'laowu') {
        f.gazeTimer = 0;
      }

      // 基米·嗷呜冲锋命中判定
      if (f.dashLeft > 0 && !f.dashHit && foe) {
        if (Math.abs(foe.x - f.x) <= 60 && Math.abs(foe.y - f.y) <= 90) {
          f.dashHit = true;
          const dashDmg = f.dashPower || 6;
          this.damage(foe, dashDmg, f);
          f.rage = Math.min(MAX_RAGE, f.rage + 15);
          this.pushFx({ kind: 'dmg', pid: foe.pid, x: foe.x, y: foe.y - 100, amount: dashDmg });
        }
      } else if (f.dashLeft <= 0) {
        f.dashHit = false;
      }

      // 空中飞扑命中判定（过顶攻击，不可格挡）
      if (f.diveLeft > 0 && !f.diveHit && foe) {
        if (Math.abs(foe.x - f.x) <= 62 && Math.abs(foe.y - f.y) <= 90) {
          f.diveHit = true;
          this.damage(foe, 8, f, { overhead: true });
          this.pushFx({ kind: 'dmg', pid: foe.pid, x: foe.x, y: foe.y - 100, amount: 8 });
        }
      } else if (f.diveLeft <= 0) {
        f.diveHit = false;
      }

      // 落地判定：下落时吸附到最高的可站表面（单向平台或地面）
      let landY = null;
      if (f.vy >= 0) {
        if (f.y >= this.scene.ground) landY = this.scene.ground;
        if (f.dropTimer <= 0) {
          for (const p of this.scene.platforms) {
            if (f.x < p.x - FOOT_PAD || f.x > p.x + p.w + FOOT_PAD) continue;
            if (prevY <= p.y + 0.5 && f.y >= p.y && (landY === null || p.y < landY)) landY = p.y;
          }
        }
      }
      if (landY !== null) {
        f.y = landY;
        f.vy = 0;
        f.onGround = true;
        // 飞扑落地进入收招硬直
        if (f.diveLeft > 0) {
          f.diveLeft = 0;
          f.recoverLeft = Math.max(f.recoverLeft, DIVE_RECOVER);
        }
      } else {
        f.onGround = false;
      }

      // 冷却
      for (const k in f.cd) f.cd[k] = Math.max(0, f.cd[k] - dt);
      if (f.hurt > 0) f.hurt -= dt;

      // 体力自然恢复
      f.st = Math.min(MAX_ST, f.st + ST_REGEN * sec);

      // 嚼口香糖：每秒 +1.5 血 +1.5 体力（10s 共 15/15，受击会打断）
      if (f.gumLeft > 0 && this.state === 'playing') {
        f.gumLeft = Math.max(0, f.gumLeft - dt);
        f.hp = Math.min(MAX_HP, f.hp + 1.5 * sec);
        f.st = Math.min(MAX_ST, f.st + 1.5 * sec);
      }
    }

    // 自动面向对手
    if (fs.length === 2) {
      fs[0].facing = fs[1].x >= fs[0].x ? 1 : -1;
      fs[1].facing = fs[0].x >= fs[1].x ? 1 : -1;

      // 角色互推，避免完全重叠
      const [a, b] = fs;
      const minD = 58;
      const d = b.x - a.x;
      if (Math.abs(d) < minD) {
        const push = (minD - Math.abs(d)) / 2 * (d < 0 ? -1 : 1);
        a.x = clamp(a.x - push, WALL_PAD, this.scene.w - WALL_PAD);
        b.x = clamp(b.x + push, WALL_PAD, this.scene.w - WALL_PAD);
      }
    }

    if (this.state !== 'playing') return;

    // 丑橘被动：自己嚼口香糖时，对方每秒 -1 血
    for (const f of fs) {
      if (f.char === 'chouju' && f.gumLeft > 0) {
        const foe = this.foeOf(f);
        if (foe) this.damage(foe, 1.0 * sec, f, { noInterrupt: true });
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
        gaze: f.gaze,
        dragon: f.dragon,
        tank: f.tank,
        guard: f.guarding,
        stun: f.stunLeft > 0,
        roll: f.rollLeft > 0,
        dive: f.diveLeft > 0,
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
    this.sceneId = null;              // 房主选定的地形 id；null = 随机
  }

  addPlayer(pid, ws, as) {
    const seat = this.players.size;
    this.players.set(pid, { seat, as, char: null, ws, name: ws.playerName || '玩家', isAI: false });
  }

  // 格斗人机：占一个座位，无 ws，由服务器侧 AI 驱动
  addAI() {
    const pid = 'ai_' + randId(4);
    this.players.set(pid, { seat: this.players.size, as: 2, char: null, ws: null, name: '电脑猫', isAI: true });
    return pid;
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
      sceneId: this.sceneId,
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
    if (ps.length !== 2) return false;
    if (!ps.every(p => p.char || p.isAI)) return false;
    // 人机在开战前自动选一个与真人不同的角色
    const human = ps.find(p => !p.isAI);
    for (const p of ps) {
      if (p.isAI && !p.char) {
        const pool = CHAR_IDS.filter(id => !human || id !== human.char);
        p.char = pool[Math.floor(Math.random() * pool.length)];
      }
    }
    return ps.every(p => p.char);
  }

  start() {
    const raw = [...this.players.entries()].map(([pid, p]) => ({
      pid, char: p.char, side: p.as, name: p.name, ai: !!p.isAI,
    }));
    const entries = dedupeNames(raw).map(e => ({
      pid: e.pid, char: e.char, side: e.side, playerName: e.displayName, ai: !!e.ai,
    }));
    this.match = new Match(entries, this.sceneId);
    this.state = 'playing';
    this.broadcast({
      type: 'start',
      world: {
        w: this.match.scene.w, h: WORLD_H, ground: this.match.scene.ground,
        scene: this.match.scene.id, sceneName: this.match.scene.name,
        platforms: this.match.scene.platforms,
      },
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
      if (!p.ws || p.ws.readyState !== 1) continue;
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
        const vsAI = mode === 'fight' && !!msg.ai;
        room.addPlayer(playerId, ws, 1);
        if (vsAI) room.addAI();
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
      case 'map': {
        // 格斗房主在等待阶段自由选图；sceneId = 'random' 或 null 表示随机
        if (!myRoom || myRoom.mode !== 'fight' || myRoom.state !== 'waiting') return;
        if (myRoom.seatOf(playerId) !== 0) return;
        const sid = msg.sceneId;
        if (sid === 'random' || sid === null || sid === undefined) myRoom.sceneId = null;
        else if (sid === 0 || sid === 1 || sid === 2) myRoom.sceneId = sid;
        else return;
        myRoom.broadcastRoom();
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
        f.input.guard = !!msg.guard;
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
    if ([...room.players.values()].every(p => p.isAI)) {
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
