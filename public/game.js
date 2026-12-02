/* ============================================================
   基米斗 · 在线对战 — 格斗模式客户端
   服务器权威：客户端只发移动/动作，渲染服务器快照
   ============================================================ */

(() => {
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  // 画布逻辑尺寸随屏幕方向自适应：手机竖屏用更窄更高的画布，角色与场地更大
  let W = canvas.width, H = canvas.height;
  function fitCanvas() {
    const portraitPhone = window.innerWidth <= 720 && window.innerHeight >= window.innerWidth;
    const w = portraitPhone ? 720 : 1200;
    const h = portraitPhone ? 760 : 700;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    W = canvas.width;
    H = canvas.height;
  }
  fitCanvas();
  let fitTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(fitCanvas, 150);
  });
  window.addEventListener('orientationchange', () => setTimeout(fitCanvas, 200));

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
    maimao: { name: '奶牛猫', passive: '主动·嗷呜冲锋：冲向对手并积攒怒气；被动·隔窗对峙：近身时怒气更快' },
    laowu: { name: '老吴', passive: '主动·隔窗凝视：削弱对手伤害；被动·一动不动：站定叠凝视，抓挠消耗增伤' },
    wang: { name: '王之蔑视', passive: '主动·王之蔑视：削弱对手后自身虚弱；被动·王之登场：开局加速与首击加成' },
    maodie: { name: '耄耋', passive: '主动·登神长阶：获得 2 层龙相；被动·龙相：哈气叠层，抓挠消耗增伤' },
    chouju: { name: '丑橘', passive: '主动·灵魂鬼脸：缩短对手攻击距离；被动·耐看：越挨挠越抗挠' },
  };
  const SKILL_NAME = {
    maimao: '嗷呜冲锋', laowu: '隔窗凝视', wang: '王之蔑视', maodie: '登神长阶', chouju: '灵魂鬼脸',
  };
  // 各角色主动技冷却（与服务端一致），用于按钮冷却遮罩
  const SKILL_CD_MS = { maimao: 9000, laowu: 13000, wang: 12000, maodie: 12000, chouju: 11000 };
  const CHAR_ORDER = ['maimao', 'laowu', 'wang', 'maodie', 'chouju'];

  const HEARTBEAT_MS = 8000;
  const FIGHTER_H = 128;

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
  let world = { w: 1200, h: 700, ground: 540, scene: 0, platforms: [] };
  let camX = 0;   // 镜头横向偏移（世界坐标）

  // 与服务端 SCENES 对齐：三套场景的程序化背景配色（地形/手感差异由服务端 scene 参数决定）
  const SCENES = [
    { name: '草原擂台', skyTop: '#ffd9a0', skyBottom: '#ff9f8c', far: '#86b36a', far2: '#5e9a4a', ground: '#6fb04a', groundTop: '#9ad874', shadow: 'rgba(120,70,40,0.28)' },
    { name: '雪地高台', skyTop: '#bcdcff', skyBottom: '#eef7ff', far: '#cfe0f0', far2: '#a9c4dd', ground: '#eef4fa', groundTop: '#ffffff', shadow: 'rgba(90,110,140,0.25)' },
    { name: '熔岩深坑', skyTop: '#2a0a12', skyBottom: '#6e1818', far: '#3a1410', far2: '#24100c', ground: '#2b1410', groundTop: '#5a2418', shadow: 'rgba(0,0,0,0.45)' },
  ];

  // 每个角色的攻击表现配色：毛(前臂)、肉垫、利爪、挥弧主色/辅色
  // 让抓挠的爪子长在猫自己身上、颜色跟立绘配套，而不是凭空多一只手
  const CHAR_VFX = {
    maimao: { fur: '#3a3a3a', pad: '#f6c6a8', claw: '#ffffff', glow: '#e8f0ff', glow2: '#9bb8e0' },
    laowu:  { fur: '#e8913a', pad: '#f6c6a8', claw: '#fff3e0', glow: '#ffd166', glow2: '#ff7a59' },
    wang:   { fur: '#e8e8e8', pad: '#f6c6a8', claw: '#ffffff', glow: '#ffe9a8', glow2: '#ffd166' },
    maodie: { fur: '#e0a040', pad: '#f6c6a8', claw: '#fff3e0', glow: '#ffd166', glow2: '#c9b6ff' },
    chouju: { fur: '#f0d8b0', pad: '#ffe4c4', claw: '#ffffff', glow: '#ffe9a8', glow2: '#ffb347' },
  };
  const DEFAULT_VFX = CHAR_VFX.laowu;
  function charVfx(char) { return CHAR_VFX[char] || DEFAULT_VFX; }

  const SPRITES = {};
  const SPRITES_BODY = {};   // 立绘去掉前腿后的「身体层」（攻击时用，让原前爪消失，杜绝第三只手）
  const SPRITES_PAW = {};    // 从立绘抠出的前腿部件 {canvas,w,h,pivotX,pivotY,pivotCX,pivotCY}
  // 前腿部件区域（cutout 画布坐标系，左上为原点）：裁切矩形 + 肩膀支点。
  // 已逐角色截图校准：挥击时原前爪在身体层消失、真腿绕肩旋转，落地帧与缺口吻合。
  const PAW_REGIONS = {
    maimao: { x: 0,   y: 280, w: 90, h: 136, pivotX: 46,  pivotY: 283 },
    laowu:  { x: 80,  y: 312, w: 78, h: 150, pivotX: 118, pivotY: 314 },
    wang:   { x: 48,  y: 285, w: 62, h: 125, pivotX: 78,  pivotY: 287 },
    maodie: { x: 118, y: 268, w: 44, h: 102, pivotX: 136, pivotY: 272 },
    chouju: { x: 45,  y: 175, w: 52, h: 88,  pivotX: 70,  pivotY: 178 },
  };
  let stageImg = null;
  const view = {};
  let fxList = [];
  let particles = [];          // 独立粒子层（火花/碎屑/气泡），用 dt 更新
  let shake = { t: 0, mag: 0, ox: 0, oy: 0 };  // 屏幕震动
  let hitFlash = 0;            // 命中白闪剩余毫秒
  let attackAnim = {};         // pid -> { t: 剩余ms, total, kind } 攻击动作动画（客户端本地驱动）

  const keys = { left: false, right: false, guard: false };
  const lastDirTap = { left: 0, right: 0 };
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
    if (maxX <= minX || maxY <= minY) return { canvas: c, w: S, h: S, full: c, offX: 0, offY: 0 };

    const w = maxX - minX + 1, h = maxY - minY + 1;
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    out.getContext('2d').drawImage(c, minX, minY, w, h, 0, 0, w, h);
    // full：去背景后、裁切前的 512 全图 + bbox 偏移；供干净部件对齐裁切复用
    return { canvas: out, w, h, full: c, offX: minX, offY: minY };
  }

  // 把立绘的前腿抠成独立部件 + 生成「无前腿身体层」。
  // 攻击时画身体层（原前爪消失）+ 旋转抠出的真前腿部件，从根上杜绝第三只手
  function splitPawParts(id) {
    const sp = SPRITES[id];
    const r = PAW_REGIONS[id];
    window['__split_' + id] = { hasSp: !!sp, spW: sp && sp.w, hasR: !!r, rKeys: r && Object.keys(r) };
    if (!sp || !r) return;
    // 部件：裁切前腿区域
    const pc = document.createElement('canvas');
    pc.width = r.w; pc.height = r.h;
    pc.getContext('2d').drawImage(sp.canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    SPRITES_PAW[id] = {
      canvas: pc, w: r.w, h: r.h,
      pivotX: r.pivotX - r.x, pivotY: r.pivotY - r.y, // 支点在部件画布内
      pivotCX: r.pivotX, pivotCY: r.pivotY,            // 支点在 cutout 全图坐标
    };
    // 身体层：复制立绘，用前腿部件的形状当蒙版精确擦除（destination-out），
    // 缺口与抠出的前腿严丝合缝，不会留下生硬方洞
    const bc = document.createElement('canvas');
    bc.width = sp.w; bc.height = sp.h;
    const bg = bc.getContext('2d');
    bg.drawImage(sp.canvas, 0, 0);
    bg.globalCompositeOperation = 'destination-out';
    bg.drawImage(pc, r.x, r.y);
    SPRITES_BODY[id] = { canvas: bc, w: sp.w, h: sp.h };
  }

  // 干净部件缓存版本号：Ardot 重新导出 <id>_body.png / <id>_paw.png 后，递增此值强制刷新
  const CLEAN_PARTS_V = '1';
  // 主立绘/舞台缓存版本号：替换 fighter/*.png 或 stage.jpg 后递增强制刷新
  const SPRITE_V = '2';
  // 优先加载 Ardot 导出的干净部件（根除运行时矩形抠图的碎片）：
  //   <id>_body.png — 同帧导出、前腿图层已隐藏（前腿处透明）
  //   <id>_paw.png  — 同帧导出、仅前腿图层可见（其余透明）
  // 两者必须与 <id>.png 同源同尺寸同定位（同一 Ardot 帧 scale=1 导出），
  // 代码按 cutout 算出的同一 bbox 对齐裁切，使 PAW_REGIONS 的 pivot 完全复用、无需重校。
  // 任一加载失败 → 返回 null，调用方回退到 splitPawParts 运行时抠图，现有表现不变。
  function loadCleanParts(id) {
    return new Promise((resolve) => {
      const sp = SPRITES[id];
      const r = PAW_REGIONS[id];
      if (!sp || !r || !sp.full) { resolve(null); return; }
      const bodyImg = new Image();
      const pawImg = new Image();
      let done = 0, failed = false;
      const finish = () => { if (++done === 2) build(); };
      const onErr = () => { failed = true; finish(); };
      bodyImg.onload = finish; bodyImg.onerror = onErr;
      pawImg.onload = finish;  pawImg.onerror = onErr;
      bodyImg.src = 'assets/fighter/' + id + '_body.png?v=' + CLEAN_PARTS_V;
      pawImg.src = 'assets/fighter/' + id + '_paw.png?v=' + CLEAN_PARTS_V;

      function build() {
        if (failed) { resolve(null); return; }
        try {
          // 与 cutout 同源画布（去背景后的全图），按同一 bbox 裁切 → 与 SPRITES[id] 严丝合缝
          const FW = sp.full.width, FH = sp.full.height;
          const { offX, offY, w, h } = sp;
          const bodyFull = document.createElement('canvas');
          bodyFull.width = FW; bodyFull.height = FH;
          bodyFull.getContext('2d').drawImage(bodyImg, 0, 0, FW, FH);
          const pawFull = document.createElement('canvas');
          pawFull.width = FW; pawFull.height = FH;
          pawFull.getContext('2d').drawImage(pawImg, 0, 0, FW, FH);

          const body = document.createElement('canvas'); body.width = w; body.height = h;
          body.getContext('2d').drawImage(bodyFull, offX, offY, w, h, 0, 0, w, h);
          const paw = document.createElement('canvas'); paw.width = w; paw.height = h;
          paw.getContext('2d').drawImage(pawFull, offX, offY, w, h, 0, 0, w, h);

          SPRITES_BODY[id] = { canvas: body, w, h };
          // paw 画布现在是 cutout bbox 全图尺寸，pivot 局部坐标 == 全局坐标
          SPRITES_PAW[id] = {
            canvas: paw, w, h,
            pivotX: r.pivotX, pivotY: r.pivotY,
            pivotCX: r.pivotX, pivotCY: r.pivotY,
            clean: true,
          };
          resolve(SPRITES_PAW[id]);
        } catch (e) { resolve(null); }
      }
    });
  }

  (async () => {
    try {
      await Promise.all(CHAR_ORDER.map(async (id) => {
        const img = await loadImage('assets/fighter/' + id + '.png?v=' + SPRITE_V);
        SPRITES[id] = cutout(img);
        const clean = await loadCleanParts(id); // 成功则覆盖 BODY/PAW；失败回退抠图
        if (!clean) splitPawParts(id);
      }));
      stageImg = await loadImage('assets/fighter/stage.jpg?v=' + SPRITE_V);
      refreshCharCardImages();
      if (window.JimiApp && typeof window.JimiApp._spriteReady === 'function') window.JimiApp._spriteReady();
    } catch (e) {
      console.warn(e && e.message, e && e.stack);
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

  // ---------- 调试入口（控制台直接调用，用于校准 PAW_REGIONS 抠图）----------
  // dump(char): 导出「无前腿身体层」和「前腿部件」为 dataURL，新标签打开即可看抠得对不对
  // preview(char): 在主画布中央循环播放该角色抓挠动画，截图看挥击是否穿帮
  window.JimiDebug = {
    _raf: null,
    // 报告每个角色是否用上了 Ardot 干净部件（true）还是回退运行时抠图（false）
    cleanStatus() {
      const out = {};
      for (const id of CHAR_ORDER) out[id] = !!(SPRITES_PAW[id] && SPRITES_PAW[id].clean);
      return out;
    },
    dump(char) {
      const b = SPRITES_BODY[char], p2 = SPRITES_PAW[char];
      return {
        body: b ? b.canvas.toDataURL('image/png') : null,
        paw: p2 ? p2.canvas.toDataURL('image/png') : null,
        region: PAW_REGIONS[char] || null,
      };
    },
    preview(char) {
      this.stop();
      const sp = SPRITES[char];
      if (!sp) { console.warn('sprite not ready:', char); return; }
      showScreen('game');
      const pid = '__dbg';
      let last = performance.now();
      attackAnim[pid] = { t: 320, total: 320, kind: 'scratch' };
      view[pid] = { x: W / 2, y: world.ground, ready: true };
      const p = { char, x: W / 2, y: world.ground, facing: 1, moving: false, onGround: true, hurt: 0, gum: 0 };
      const loop = (now) => {
        const dt = now - last; last = now;
        const a = attackAnim[pid];
        if (this._freeze != null) attackAnim[pid] = { t: Math.round(320 * (1 - this._freeze)), total: 320, kind: 'scratch' };
        else if (!a || a.t <= 0) attackAnim[pid] = { t: 320, total: 320, kind: 'scratch' };
        else a.t = Math.max(0, a.t - dt);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, W, H);
        const sc = SCENES[world.scene] || SCENES[0];
        ctx.fillStyle = sc.sky; ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = sc.ground; ctx.fillRect(0, world.ground, W, H - world.ground);
        drawFighter(pid, p, now);
        this._raf = requestAnimationFrame(loop);
      };
      this._raf = requestAnimationFrame(loop);
    },
    stop() { if (this._raf) cancelAnimationFrame(this._raf); this._raf = null; },
    freeze(prog) { this._freeze = prog; },
    unfreeze() { this._freeze = null; },
    resplit(char) { splitPawParts(char); },
    setRegion(char, region) {
      PAW_REGIONS[char] = Object.assign({}, PAW_REGIONS[char], region);
      splitPawParts(char);
      return PAW_REGIONS[char];
    },
    // 显示某角色 cutout 大图 + 50px 坐标网格 + 当前 region 框/支点，截图可读坐标校准 PAW_REGIONS
    grid(char) {
      this.stop();
      const sp = SPRITES[char]; if (!sp) { console.warn('sprite not ready:', char); return; }
      const scale = 2;
      const c = document.createElement('canvas');
      c.width = Math.max(sp.w * scale, 1050); c.height = Math.max(sp.h * scale, 800);
      c.style.cssText = 'position:fixed;top:0;left:0;background:#1a1a1a;z-index:99999;display:block;cursor:crosshair';
      document.body.appendChild(c);
      const g = c.getContext('2d');
      g.fillStyle = '#1a1a1a'; g.fillRect(0, 0, c.width, c.height);
      const tile = 16;
      for (let y = 0; y < c.height; y += tile) for (let x = 0; x < c.width; x += tile) {
        g.fillStyle = (((x / tile) + (y / tile)) % 2) ? '#ddd' : '#fff';
        g.fillRect(x, y, tile, tile);
      }
      g.drawImage(sp.canvas, 0, 0, sp.w * scale, sp.h * scale);
      g.strokeStyle = 'rgba(0,120,255,0.5)'; g.lineWidth = 1;
      g.fillStyle = 'rgba(0,120,255,0.95)'; g.font = '11px monospace';
      for (let x = 0; x <= sp.w; x += 50) { g.beginPath(); g.moveTo(x * scale, 0); g.lineTo(x * scale, sp.h * scale); g.stroke(); g.fillText(x, x * scale + 2, 12); }
      for (let y = 0; y <= sp.h; y += 50) { g.beginPath(); g.moveTo(0, y * scale); g.lineTo(sp.w * scale, y * scale); g.stroke(); g.fillText(y, 2, y * scale + 11); }
      const r = PAW_REGIONS[char];
      if (r) { g.strokeStyle = 'red'; g.lineWidth = 2; g.strokeRect(r.x * scale, r.y * scale, r.w * scale, r.h * scale); g.fillStyle = 'red'; g.beginPath(); g.arc(r.pivotX * scale, r.pivotY * scale, 6, 0, Math.PI * 2); g.fill(); }
    },
    // 返回带坐标网格的 cutout 图 dataURL（不操作 DOM，避开页面重绘），用于存文件校准
    gridDataURL(char) {
      const sp = SPRITES[char]; if (!sp) return null;
      const scale = 2;
      const c = document.createElement('canvas');
      c.width = sp.w * scale; c.height = sp.h * scale;
      const g = c.getContext('2d');
      const tile = 16;
      for (let y = 0; y < c.height; y += tile) for (let x = 0; x < c.width; x += tile) {
        g.fillStyle = (((x / tile) + (y / tile)) % 2) ? '#ddd' : '#fff';
        g.fillRect(x, y, tile, tile);
      }
      g.drawImage(sp.canvas, 0, 0, sp.w * scale, sp.h * scale);
      g.strokeStyle = 'rgba(0,120,255,0.6)'; g.lineWidth = 1;
      g.fillStyle = 'rgba(0,80,200,0.95)'; g.font = 'bold 13px monospace';
      for (let x = 0; x <= sp.w; x += 50) { g.beginPath(); g.moveTo(x * scale, 0); g.lineTo(x * scale, sp.h * scale); g.stroke(); g.fillText(x, x * scale + 2, 14); }
      for (let y = 0; y <= sp.h; y += 50) { g.beginPath(); g.moveTo(0, y * scale); g.lineTo(sp.w * scale, y * scale); g.stroke(); g.fillText(y, 2, y * scale + 13); }
      const r = PAW_REGIONS[char];
      if (r) { g.strokeStyle = 'red'; g.lineWidth = 3; g.strokeRect(r.x * scale, r.y * scale, r.w * scale, r.h * scale); g.fillStyle = 'red'; g.beginPath(); g.arc(r.pivotX * scale, r.pivotY * scale, 7, 0, Math.PI * 2); g.fill(); }
      return c.toDataURL('image/png');
    },
    info(char) {
      const sp = SPRITES[char]; const r = PAW_REGIONS[char]; const paw = SPRITES_PAW[char];
      return { w: sp && sp.w, h: sp && sp.h, region: r, pawClean: paw && paw.clean, pawW: paw && paw.w, pawH: paw && paw.h };
    },
    showParts(char) {
      document.querySelectorAll('.dbgparts').forEach(e => e.remove());
      const wrap = document.createElement('div');
      wrap.className = 'dbgparts';
      wrap.style.cssText = 'position:fixed;right:8px;top:8px;background:#1a1a1a;padding:8px;z-index:99999;color:#eee;font:12px sans-serif;border:1px solid #555;';
      const mk = (label, img) => {
        const d = document.createElement('div'); d.style.marginBottom = '6px';
        const t = document.createElement('div'); t.textContent = label; d.appendChild(t);
        if (img && img.canvas) { const c = document.createElement('canvas'); c.width = img.canvas.width; c.height = img.canvas.height; c.getContext('2d').drawImage(img.canvas, 0, 0); c.style.maxWidth = '220px'; c.style.background = 'repeating-conic-gradient(#444 0% 25%, #666 0% 50%) 50% / 12px 12px'; c.style.border = '1px solid #777'; d.appendChild(c); }
        else t.textContent += ' (无)';
        return d;
      };
      wrap.appendChild(mk('BODY 去前腿: ' + char, SPRITES_BODY[char]));
      wrap.appendChild(mk('PAW 前腿: ' + char, SPRITES_PAW[char]));
      document.body.appendChild(wrap);
    },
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
        const tools = $('room-tools');
        if (tools) tools.classList.toggle('hidden', msg.mode === 'kill');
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

    // 地图选择：房主可改，其他人只读
    const picker = $('map-picker');
    if (picker) {
      const canPick = mySeat === 0 && roomState.state === 'waiting';
      for (const btn of picker.querySelectorAll('.map-btn')) {
        const v = btn.dataset.scene;
        const active = v === 'random'
          ? (roomState.sceneId === null || roomState.sceneId === undefined)
          : Number(v) === roomState.sceneId;
        btn.classList.toggle('active', active);
        btn.disabled = !canPick;
      }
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
    const tools = $('room-tools');
    if (tools) tools.classList.add('hidden');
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
    camX = 0;
    fxList = [];
    attackAnim = {};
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

    // 主动技按钮：五只猫都有专属技能
    const hasSkill = !!mine;
    $('btn-skill').classList.toggle('hidden-skill', !hasSkill);
    if (mine) {
      const label = $('btn-skill').querySelector('b');
      if (label) label.textContent = SKILL_NAME[mine.char] || '主动技';
    }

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
      const aiBtn = document.getElementById('btn-create-ai');
      if (aiBtn) aiBtn.classList.toggle('hidden', selectedMode !== 'fight');
    });
  }
  document.getElementById('btn-create').addEventListener('click', () => send({ type: 'create', mode: selectedMode }));
  document.getElementById('btn-create-ai').addEventListener('click', () => send({ type: 'create', mode: 'fight', ai: true }));
  document.getElementById('btn-random-char').addEventListener('click', () => {
    const id = CHAR_ORDER[Math.floor(Math.random() * CHAR_ORDER.length)];
    send({ type: 'pick', char: id });
  });
  for (const btn of document.querySelectorAll('#map-picker .map-btn')) {
    btn.addEventListener('click', () => {
      const v = btn.dataset.scene;
      send({ type: 'map', sceneId: v === 'random' ? 'random' : Number(v) });
    });
  }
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

  // ---------- 音效 ----------
  const SFX = {
    hiss: ['assets/audio/hiss_1.wav', 'assets/audio/hiss_2.wav'],
    scratch: ['assets/audio/scratch_1.wav', 'assets/audio/scratch_2.wav'],
    gum: ['assets/audio/gum.wav'],
  };
  // 不同音效音量平衡：短促动作音适中，持续背景音更低避免盖过其他音效
  const SFX_VOLUME = { hiss: 0.85, scratch: 0.7, gum: 0.5 };
  const sfxCache = {};
  function loadSfx() {
    for (const [name, urls] of Object.entries(SFX)) {
      sfxCache[name] = urls.map((u) => {
        const a = new Audio();
        a.src = u;
        a.preload = 'auto';
        return a;
      });
    }
  }
  function playSfx(name) {
    const arr = sfxCache[name];
    if (!arr || !arr.length) return;
    const a = arr[(Math.random() * arr.length) | 0];
    try {
      a.currentTime = 0;
      a.volume = SFX_VOLUME[name] != null ? SFX_VOLUME[name] : 0.8;
      const p = a.play();
      if (p && p.catch) p.catch(() => {});
    } catch (e) {}
  }
  // 浏览器自动播放策略：首次用户交互后静音解锁音频
  function unlockAudio() {
    for (const arr of Object.values(sfxCache)) {
      for (const a of arr) {
        a.muted = true;
        const p = a.play();
        if (p && p.then) p.then(() => { a.pause(); a.currentTime = 0; a.muted = false; }).catch(() => { a.muted = false; });
      }
    }
    window.removeEventListener('pointerdown', unlockAudio);
    window.removeEventListener('keydown', unlockAudio);
  }
  window.addEventListener('pointerdown', unlockAudio);
  window.addEventListener('keydown', unlockAudio);
  loadSfx();

  // ---------- 输入：键盘 ----------
  const MOVE_KEYS = { a: 'left', arrowleft: 'left', d: 'right', arrowright: 'right' };
  const ACT_KEYS = { j: 'scratch', k: 'hiss', l: 'gum', u: 'skill' };

  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (MOVE_KEYS[k] || ACT_KEYS[k] || k === ' ' || k === 'shift') e.preventDefault();
    if (MOVE_KEYS[k]) {
      keys[MOVE_KEYS[k]] = true;
      // 双击方向：翻滚
      if (!e.repeat) {
        const dir = MOVE_KEYS[k];
        const now = performance.now();
        if (now - lastDirTap[dir] < 280) doAction('dodge');
        lastDirTap[dir] = now;
      }
    }
    if (k === 'shift') keys.guard = true; // 格挡（按住）
    if (k === ' ') jumpQueued = true; // 跳跃：空格
    if (!e.repeat && ACT_KEYS[k]) doAction(ACT_KEYS[k]);
  });
  window.addEventListener('keyup', (e) => {
    const k = e.key.toLowerCase();
    if (MOVE_KEYS[k]) keys[MOVE_KEYS[k]] = false;
    if (k === 'shift') keys.guard = false;
  });
  window.addEventListener('blur', () => { keys.left = false; keys.right = false; keys.guard = false; });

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
      else {
        keys[dir] = true;
        // 双击方向：翻滚
        const now = performance.now();
        if (now - lastDirTap[dir] < 280) doAction('dodge');
        lastDirTap[dir] = now;
      }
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
  // 格挡：按住
  const guardBtn = document.getElementById('btn-guard');
  if (guardBtn) {
    const on = (e) => { e.preventDefault(); keys.guard = true; };
    const off = (e) => { e.preventDefault(); keys.guard = false; };
    guardBtn.addEventListener('pointerdown', on);
    guardBtn.addEventListener('pointerup', off);
    guardBtn.addEventListener('pointerleave', off);
    guardBtn.addEventListener('pointercancel', off);
  }
  for (const btn of document.querySelectorAll('[data-act]')) {
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      doAction(btn.dataset.act);
    });
  }

  setInterval(() => {
    if (!running) return;
    send({ type: 'input', left: keys.left, right: keys.right, jump: jumpQueued, guard: keys.guard });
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
      $('rage-badge-a').textContent = '怒气 ' + Math.round(left.rage) + ' · 伤害 +' + (left.rage * 0.15).toFixed(1);
    }
    if (right) {
      setBar('hp-b', right.hp, 100);
      setBar('st-b', right.st, 100);
      setBar('rage-b', right.rage, 100);
      $('rage-badge-b').textContent = '怒气 ' + Math.round(right.rage) + ' · 伤害 +' + (right.rage * 0.15).toFixed(1);
    }

    // 技能冷却 / 怒气强化状态
    if (me) {
      for (const btn of document.querySelectorAll('[data-act]')) {
        const act = btn.dataset.act;
        const remain = me.cd[act] || 0;
        const mask = btn.querySelector('.cd');
        const cdMax = act === 'gum' ? 15000 : act === 'skill' ? (SKILL_CD_MS[me.char] || 12000) : 1000;
        if (mask) mask.style.height = Math.min(100, (remain / cdMax) * 100) + '%';
        const noSt = (act === 'scratch' || act === 'hiss') && me.st < 4;
        btn.classList.toggle('disabled', remain > 0 || noSt);
        btn.classList.toggle('ready', remain <= 0 && !noSt);
        if (act === 'skill') {
          const canBoost = me.rage >= 30 && remain <= 0;
          btn.classList.toggle('boost', canBoost);
          const label = btn.querySelector('b');
          if (label) label.textContent = SKILL_NAME[me.char] || '主动技';
        }
      }
    }
  }

  // ---------- 特效：粒子层（独立于 fx 事件，用 dt 更新）----------
  function spawnParticles(arr) {
    const now = performance.now();
    for (const p of arr) particles.push(Object.assign({ born: now }, p));
    if (particles.length > 240) particles.splice(0, particles.length - 240);
  }

  function updateParticles(dt) {
    const now = performance.now();
    const k = dt / 1000;
    const out = [];
    for (const p of particles) {
      if (now - p.born >= p.life) continue;
      p.x += (p.vx || 0) * k;
      p.y += (p.vy || 0) * k;
      if (p.gravity) p.vy = (p.vy || 0) + p.gravity * k;
      if (p.drag) { p.vx *= p.drag; p.vy *= p.drag; }
      out.push(p);
    }
    particles = out;
  }

  function drawParticles() {
    if (!particles.length) return;
    const now = performance.now();
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const p of particles) {
      const t = (now - p.born) / p.life;
      const alpha = Math.max(0, 1 - t);
      if (p.kind === 'spark') {
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.5, p.size * (1 - t * 0.6)), 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'puff') {
        ctx.globalAlpha = alpha * 0.5;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (1 + t * 1.6), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // ---------- 屏幕震动 ----------
  function addShake(mag, dur) {
    shake.mag = Math.max(shake.mag, mag);
    shake.t = Math.max(shake.t, dur);
  }
  function updateShake(dt) {
    if (shake.t <= 0) { shake.ox = 0; shake.oy = 0; return; }
    shake.t = Math.max(0, shake.t - dt);
    const k = Math.max(0, shake.t / 220);
    const m = shake.mag * k;
    shake.ox = (Math.random() * 2 - 1) * m;
    shake.oy = (Math.random() * 2 - 1) * m;
    if (shake.t === 0) { shake.mag = 0; shake.ox = 0; shake.oy = 0; }
  }

  // ---------- 命中白闪 ----------
  function addHitFlash() { hitFlash = 130; }
  function updateHitFlash(dt) { hitFlash = Math.max(0, hitFlash - dt); }

  // 攻击动作动画：每帧递减，到期自动清除
  function updateAttackAnim(dt) {
    for (const pid in attackAnim) {
      const a = attackAnim[pid];
      a.t -= dt;
      if (a.t <= 0) delete attackAnim[pid];
    }
  }
  // 由 fx 事件驱动：收到 slash / hiss 时（与服务器挥招同步）启动对应 pid 的动作动画
  function triggerAttackAnim(pid, kind, dur) {
    attackAnim[pid] = { t: dur, total: dur, kind };
  }
  function drawHitFlash() {
    if (hitFlash <= 0) return;
    ctx.save();
    ctx.globalAlpha = (hitFlash / 130) * 0.16;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  // ---------- 特效事件入口：按 kind 派发粒子 / 震动 / 闪屏 ----------
  function addFx(ev) {
    const life = ev.kind === 'line' ? 1700 : ev.kind === 'dmg' ? 950 : 450;
    fxList.push(Object.assign({}, ev, { born: performance.now(), life }));
    if (fxList.length > 40) fxList.shift();

    if (ev.kind === 'slash') {
      triggerAttackAnim(ev.pid, 'scratch', 320); // 前爪抬起挥下动作动画
      playSfx('scratch');
      // 挥招：爪尖甩火花，颜色按攻击角色配套
      const vfx = charVfx(charOf(ev.pid));
      const facing = facingOf(ev.pid) || 1;
      const sparks = [];
      for (let i = 0; i < 7; i++) {
        const ang = (facing > 0 ? -0.6 : Math.PI + 0.6) + (Math.random() - 0.5) * 1.3;
        const sp = 130 + Math.random() * 230;
        sparks.push({
          kind: 'spark', x: ev.x + facing * 60, y: ev.y,
          vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 40,
          life: 300 + Math.random() * 180, size: 2 + Math.random() * 2.5,
          color: Math.random() < 0.5 ? vfx.glow : vfx.claw,
          drag: 0.92, gravity: 520,
        });
      }
      spawnParticles(sparks);
    } else if (ev.kind === 'dmg') {
      // 命中：冲击火花 + 震动 + 白闪
      const sparks = [];
      const palette = ['#ffd166', '#ff5a5a', '#ffffff', '#ff9f43'];
      for (let i = 0; i < 15; i++) {
        const ang = Math.random() * Math.PI * 2;
        const sp = 150 + Math.random() * 320;
        sparks.push({
          kind: 'spark', x: ev.x, y: ev.y,
          vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 70,
          life: 300 + Math.random() * 240, size: 2 + Math.random() * 3,
          color: palette[(Math.random() * palette.length) | 0],
          drag: 0.9, gravity: 640,
        });
      }
      spawnParticles(sparks);
      addShake(8, 200);
      addHitFlash();
    } else if (ev.kind === 'hiss') {
      triggerAttackAnim(ev.pid, 'hiss', 300); // 哈气动作动画
      playSfx('hiss');
      // 哈气：紫色扩散碎屑
      const sparks = [];
      for (let i = 0; i < 10; i++) {
        const ang = Math.random() * Math.PI * 2;
        const sp = 60 + Math.random() * 150;
        sparks.push({
          kind: 'spark', x: ev.x, y: ev.y,
          vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 30,
          life: 380 + Math.random() * 200, size: 2 + Math.random() * 2,
          color: '#c9b6ff', drag: 0.94, gravity: 0,
        });
      }
      spawnParticles(sparks);
    } else if (ev.kind === 'empower') {
      // 强化：金色上升粒子
      const sparks = [];
      for (let i = 0; i < 12; i++) {
        sparks.push({
          kind: 'spark', x: ev.x + (Math.random() - 0.5) * 54, y: ev.y - 120 - Math.random() * 60,
          vx: (Math.random() - 0.5) * 40, vy: -70 - Math.random() * 90,
          life: 500 + Math.random() * 220, size: 2 + Math.random() * 2.5,
          color: Math.random() < 0.5 ? '#ffd166' : '#ffffff',
          drag: 0.96, gravity: 0,
        });
      }
      spawnParticles(sparks);
    } else if (ev.kind === 'gum') {
      playSfx('gum');
      spawnParticles([{
        kind: 'puff', x: ev.x, y: ev.y - 120, vx: 0, vy: -40,
        life: 600, size: 11, color: '#8ce27a', drag: 0.96, gravity: 0,
      }]);
    }
  }

  // ---------- 特效绘制 ----------
  function drawFx(now) {
    fxList = fxList.filter(f => now - f.born < f.life);
    ctx.save();
    ctx.textAlign = 'center';
    for (const f of fxList) {
      const p = (now - f.born) / f.life;
      const alpha = 1 - p;
      if (f.kind === 'dmg') {
        drawHitImpact(f, p, alpha);
        drawDamageNumber(f, p, alpha);
      } else if (f.kind === 'slash') {
        drawSlash(f, p, alpha);
      } else if (f.kind === 'hiss') {
        drawHiss(f, p, alpha);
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

  // 挥招：多层发光月牙弧（外发光 + 主弧 + 亮芯），颜色按攻击角色配套，朝向对手
  function drawSlash(f, p, alpha) {
    const facing = facingOf(f.pid) || 1;
    const vfx = charVfx(charOf(f.pid));
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const base = facing > 0 ? -0.95 : Math.PI - 0.95;
    const a0 = base + p * 0.6;
    const a1 = a0 + 1.9;
    // 外发光
    ctx.globalAlpha = alpha * 0.5;
    ctx.strokeStyle = vfx.glow2;
    ctx.lineWidth = 16;
    ctx.beginPath(); ctx.arc(f.x, f.y, 66, a0, a1); ctx.stroke();
    // 主弧
    ctx.globalAlpha = alpha * 0.95;
    ctx.strokeStyle = vfx.glow;
    ctx.lineWidth = 8;
    ctx.beginPath(); ctx.arc(f.x, f.y, 66, a0, a1); ctx.stroke();
    // 亮芯
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = vfx.claw;
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(f.x, f.y, 66, a0, a1); ctx.stroke();
    ctx.restore();
  }

  // 命中：扩散冲击环 + 中心径向爆闪
  function drawHitImpact(f, p, alpha) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const r = 10 + p * 82;
    ctx.globalAlpha = alpha * 0.8;
    ctx.strokeStyle = '#fff2c2';
    ctx.lineWidth = 6 * (1 - p * 0.5);
    ctx.beginPath(); ctx.arc(f.x, f.y, r, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = alpha * 0.5;
    ctx.strokeStyle = '#ff7a59';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(f.x, f.y, r * 0.7, 0, Math.PI * 2); ctx.stroke();
    const grd = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, 42 * (1 - p * 0.5));
    grd.addColorStop(0, 'rgba(255,255,255,' + (alpha * 0.9) + ')');
    grd.addColorStop(1, 'rgba(255,180,80,0)');
    ctx.globalAlpha = 1;
    ctx.fillStyle = grd;
    ctx.beginPath(); ctx.arc(f.x, f.y, 42 * (1 - p * 0.5), 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  // 伤害数字：前 1/4 生命放大回弹，再上升淡出
  function drawDamageNumber(f, p, alpha) {
    const pop = p < 0.25 ? 1 + (0.25 - p) * 2.4 : 1;
    ctx.save();
    ctx.translate(f.x, f.y - 40 - p * 46);
    ctx.scale(pop, pop);
    ctx.globalAlpha = alpha;
    ctx.font = '900 34px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#2f2a44';
    ctx.strokeText('-' + f.amount, 0, 0);
    ctx.fillStyle = '#ff5a5a';
    ctx.fillText('-' + f.amount, 0, 0);
    ctx.restore();
  }

  // 哈气：紫色同心冲击波
  function drawHiss(f, p, alpha) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 3; i++) {
      const r = 18 + p * 46 + i * 12;
      ctx.globalAlpha = alpha * (i === 0 ? 0.75 : 0.5);
      ctx.strokeStyle = i === 0 ? '#e6dcff' : '#b79bff';
      ctx.lineWidth = i === 0 ? 5 : 3;
      ctx.beginPath(); ctx.arc(f.x, f.y, r, 0, Math.PI * 2); ctx.stroke();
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
  function charOf(pid) {
    const p = snap && snap.players[pid];
    return p ? p.char : null;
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
  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  // 远景装饰：草原远山 / 雪山 / 火山（沿地图宽度 ww 平铺）
  function drawSceneBackdrop(s, gy, ww) {
    const now = performance.now();
    if (world.scene === 1) {
      const step = 250;
      ctx.fillStyle = s.far2;
      for (let x = step / 2; x < ww + step; x += step) {
        const h = 160 + ((x * 0.37) % 60);
        ctx.beginPath();
        ctx.moveTo(x - 95, gy); ctx.lineTo(x, gy - h); ctx.lineTo(x + 95, gy);
        ctx.closePath(); ctx.fill();
      }
      ctx.fillStyle = s.far;
      for (let x = step; x < ww + step * 2; x += step) {
        const h = 130 + ((x * 0.53) % 50);
        ctx.beginPath();
        ctx.moveTo(x - 85, gy); ctx.lineTo(x, gy - h); ctx.lineTo(x + 85, gy);
        ctx.closePath(); ctx.fill();
      }
    } else if (world.scene === 2) {
      const step = 300;
      for (let x = step / 2; x < ww + step; x += step) {
        const h = 170 + ((x * 0.31) % 50);
        const glow = ctx.createRadialGradient(x, gy - h, 2, x, gy - h, 70);
        glow.addColorStop(0, 'rgba(255,140,40,0.55)');
        glow.addColorStop(1, 'rgba(255,140,40,0)');
        ctx.fillStyle = glow;
        ctx.fillRect(x - 80, gy - h - 60, 160, 120);
        ctx.fillStyle = s.far2;
        ctx.beginPath();
        ctx.moveTo(x - 100, gy); ctx.lineTo(x - 14, gy - h);
        ctx.lineTo(x + 14, gy - h); ctx.lineTo(x + 100, gy);
        ctx.closePath(); ctx.fill();
      }
    } else {
      ctx.fillStyle = s.far2;
      for (let x = 0; x < ww + 340; x += 340) {
        ctx.beginPath();
        ctx.ellipse(x, gy, 170, 90, 0, Math.PI, 0);
        ctx.fill();
      }
      ctx.fillStyle = s.far;
      for (let x = 200; x < ww + 520; x += 320) {
        ctx.beginPath();
        ctx.ellipse(x, gy, 150, 70, 0, Math.PI, 0);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      const clouds = Math.ceil(ww / 240);
      for (let i = 0; i < clouds; i++) {
        const cx = ((i * 263 + now * 0.006) % (ww + 200)) - 100;
        const cy = 50 + (i % 2) * 30;
        ctx.beginPath();
        ctx.ellipse(cx, cy, 38, 16, 0, 0, Math.PI * 2);
        ctx.ellipse(cx + 26, cy + 4, 28, 13, 0, 0, Math.PI * 2);
        ctx.ellipse(cx - 24, cy + 6, 24, 11, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // 氛围粒子：雪地飘雪 / 熔岩火星
  function drawAmbient() {
    const now = performance.now();
    if (world.scene === 1) {
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      for (let i = 0; i < 60; i++) {
        ctx.fillRect((i * 97 + now * 0.03) % W, (i * 53 + now * 0.05) % H, 2, 2);
      }
    } else if (world.scene === 2) {
      for (let i = 0; i < 40; i++) {
        const x = (i * 79 + now * 0.04) % W;
        const y = H - ((i * 61 + now * 0.08) % H);
        const a = 0.3 + ((i * 13) % 7) / 10;
        ctx.fillStyle = 'rgba(255,' + (120 + (i % 4) * 30) + ',40,' + a + ')';
        ctx.fillRect(x, y, 2.5, 2.5);
      }
    }
  }

  // 世界层（调用前已按镜头平移）：背景 / 地面，按地图实际宽度绘制
  function drawStage() {
    const s = SCENES[world.scene] || SCENES[0];
    const gy = world.ground;
    const ww = world.w || W;

    drawSceneBackdrop(s, gy, ww);

    // 地面 + 顶线高光
    ctx.fillStyle = s.ground;
    ctx.fillRect(0, gy, ww, H - gy);
    ctx.fillStyle = s.groundTop;
    ctx.fillRect(0, gy - 3, ww, 4);
    // 地面阴影带
    const sg = ctx.createLinearGradient(0, gy - 10, 0, gy + 40);
    sg.addColorStop(0, s.shadow);
    sg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = sg;
    ctx.fillRect(0, gy - 10, ww, 50);

    drawPlatforms(s);
  }

  // 悬空平台：台面高光 + 主体 + 底部阴影，颜色跟随地形
  function drawPlatforms(s) {
    for (const p of (world.platforms || [])) {
      ctx.fillStyle = 'rgba(0,0,0,0.16)';
      roundRect(ctx, p.x + 6, p.y + 15, p.w - 12, 7, 4);
      ctx.fill();
      ctx.fillStyle = s.ground;
      roundRect(ctx, p.x, p.y, p.w, 18, 5);
      ctx.fill();
      ctx.fillStyle = s.groundTop;
      roundRect(ctx, p.x, p.y, p.w, 8, 4);
      ctx.fill();
    }
  }

  // 场景名标签（固定在屏幕左上，不随镜头移动）
  function drawSceneLabel() {
    const s = SCENES[world.scene] || SCENES[0];
    ctx.save();
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    roundRect(ctx, 10, 10, 116, 26, 6);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = '900 14px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('地形 · ' + s.name, 18, 23);
    ctx.restore();
  }

  // 攻击动作动画：scratch=猫自己的前爪「抬起→挥下→收回」，hiss=身体前倾
  // （已处于角色局部坐标系，朝右为前；w 为立绘绘制宽度，用于贴合前爪锚点）
  function drawAttackAnim(anim, vfx, w, char, sp) {
    const prog = 1 - anim.t / anim.total; // 0 -> 1
    ctx.save();
    if (anim.kind === 'scratch') {
      // 优先用从立绘抠出的真前腿部件旋转挥击；无部件时兜底用手绘假爪
      if (char && SPRITES_PAW[char]) drawPawPart(prog, char, sp, w);
      else drawScratchMotion(prog, vfx, w);
    } else if (anim.kind === 'hiss') {
      const k = Math.sin(prog * Math.PI); // 0 -> 1 -> 0
      ctx.translate(10 * k, 0); // 身体前倾
    }
    ctx.restore();
  }

  // 用从立绘抠出的真前腿部件，绕肩膀支点做「举起→挥下→收回」旋转（取代手绘假爪）
  function drawPawPart(prog, char, sp, w) {
    const paw = SPRITES_PAW[char];
    const body = SPRITES[char];
    if (!paw || !body) return;
    const h = FIGHTER_H;
    const s = w / body.w;                  // cutout坐标 → 局部绘制坐标 的缩放比
    const plx = -w / 2 + paw.pivotCX * s;  // 支点（肩膀）在角色局部坐标系的位置
    const ply = -h + paw.pivotCY * s;
    // 角度：0 = 前腿落地朝下；负 = 向后上方举起；正 = 向前下方挥出
    let ang;
    if (prog < 0.34) {
      ang = -1.3 * easeOutQuad(prog / 0.34);
    } else if (prog < 0.72) {
      ang = -1.3 + 2.7 * easeInQuad((prog - 0.34) / 0.38);
    } else {
      ang = 1.4 * (1 - easeOutQuad((prog - 0.72) / 0.28));
    }
    ctx.save();
    ctx.translate(plx, ply);
    ctx.rotate(ang);
    ctx.scale(s, s);
    ctx.drawImage(paw.canvas, -paw.pivotX, -paw.pivotY);
    ctx.restore();
  }

  // 抓挠肢体动画：前腿根部锚点在猫身体前侧，爪尖做「蓄力抬起→向前挥下→收回落地」三段运动；
  // 前臂从锚点连到爪尖（用角色毛色），表示这是猫自己抬起的前腿，不再是凭空多一只手
  function drawScratchMotion(prog, vfx, w) {
    const h = FIGHTER_H;
    const rootX = w * 0.20;   // 前腿根部（身体前侧）
    const rootY = -h * 0.34;
    const baseX = w * 0.28;   // 前爪落地原位
    const baseY = -h * 0.10;
    let px, py, ang;
    if (prog < 0.34) {
      // 蓄力：前爪从落地原位向后上方抬起
      const t = easeOutQuad(prog / 0.34);
      px = baseX - 22 * t;
      py = baseY - 52 * t;
      ang = -1.45 + t * 0.25;
    } else if (prog < 0.72) {
      // 挥击：从后上快速向前下方划出
      const t = easeInQuad((prog - 0.34) / 0.38);
      const sx = baseX - 22, sy = baseY - 52;
      const ex = baseX + 46, ey = baseY - 2;
      px = sx + (ex - sx) * t;
      py = sy + (ey - sy) * t;
      ang = -1.2 + t * 2.3;
    } else {
      // 收回：回到落地原位（放下）
      const t = (prog - 0.72) / 0.28;
      const sx = baseX + 46, sy = baseY - 2;
      px = sx + (baseX - sx) * t;
      py = sy + (baseY - sy) * t;
      ang = 1.1 - t * 1.3;
    }
    // 前臂：锚点 -> 爪尖（角色毛色），明确连在猫身体上
    ctx.strokeStyle = vfx.fur;
    ctx.lineWidth = 13;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(rootX, rootY);
    ctx.lineTo(px, py);
    ctx.stroke();
    // 挥击瞬间叠加三道爪痕光迹
    const swiping = prog >= 0.34 && prog <= 0.80;
    drawPaw(px, py, ang, vfx, swiping);
  }

  // 画一只爪垫 + 三根利爪（局部坐标，沿 ang 方向）；swiping 时叠加爪痕光迹
  function drawPaw(px, py, ang, vfx, swiping) {
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(ang);
    if (swiping) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = vfx.glow;
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      for (let i = -1; i <= 1; i++) {
        ctx.beginPath();
        ctx.moveTo(-22, i * 7);
        ctx.lineTo(18, i * 7);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    // 爪垫
    ctx.fillStyle = vfx.pad;
    ctx.beginPath();
    ctx.ellipse(0, 0, 11, 8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = 2;
    ctx.stroke();
    // 三根利爪：沿挥动方向扇出
    for (let i = -1; i <= 1; i++) {
      const ca = i * 0.22;
      ctx.strokeStyle = vfx.claw;
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(ca) * 20, Math.sin(ca) * 20);
      ctx.stroke();
    }
    ctx.restore();
  }

  function easeOutQuad(t) { return 1 - (1 - t) * (1 - t); }
  function easeInQuad(t) { return t * t; }

  // 脚下最近的落脚面（平台优先于地面），用于影子与腾空高度
  function surfaceBelow(x, y) {
    let sy = world.ground;
    for (const p of (world.platforms || [])) {
      if (x < p.x - 26 || x > p.x + p.w + 26) continue;
      if (p.y >= y - 2 && p.y < sy) sy = p.y;
    }
    return sy;
  }

  function drawFighter(pid, p, now) {
    const sp = SPRITES[p.char];
    let v = view[pid];
    if (!v) { v = view[pid] = { x: p.x, y: p.y, ready: false }; }
    v.x += (p.x - v.x) * 0.4;
    v.y += (p.y - v.y) * 0.4;
    if (Math.abs(p.x - v.x) < 0.5 && Math.abs(p.y - v.y) < 0.5) v.ready = true;

    const x = v.x, y = v.y;
    const surfaceY = surfaceBelow(x, y);
    const air = Math.max(0, surfaceY - y);

    // 影子
    ctx.save();
    const shrink = Math.max(0.45, 1 - air / 320);
    ctx.globalAlpha = 0.22 * shrink;
    ctx.fillStyle = '#3a2418';
    ctx.beginPath();
    ctx.ellipse(x, surfaceY + 2, 42 * shrink, 10 * shrink, 0, 0, Math.PI * 2);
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
    if (p.roll) ctx.globalAlpha = 0.6; // 翻滚时半透明，表现无敌帧
    ctx.translate(x, y + bob);
    // 新立绘源图朝左，facing=1 表示朝右，故 facing>0 时水平翻转显示
    ctx.scale(p.facing > 0 ? -1 : 1, 1);
    // 抓挠时画「无前腿身体层」：原前爪消失，再叠加挥动的前腿部件——不再出现第三只手
    const anim = attackAnim[pid];
    const scratching = !!(anim && anim.kind === 'scratch');
    const base = scratching ? (SPRITES_BODY[p.char] || sp) : sp;
    ctx.drawImage(base.canvas, -w / 2, -h, w, h);
    if (p.hurt) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.45;
      ctx.drawImage(base.canvas, -w / 2, -h, w, h);
    }
    // 攻击动作动画（前爪抬起挥下 / 哈气前倾），在角色局部坐标系内绘制，已按 facing 翻转
    if (anim) drawAttackAnim(anim, charVfx(p.char), w, p.char, sp);
    ctx.restore();

    // 格挡：身前蓝色护盾弧
    if (p.guard) {
      ctx.save();
      ctx.globalAlpha = 0.8;
      ctx.strokeStyle = '#6cc7ff';
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      const cx = x + p.facing * 8;
      const cy = y - h * 0.48;
      const a0 = p.facing > 0 ? -0.95 : Math.PI - 0.95;
      ctx.beginPath();
      ctx.arc(cx, cy, h * 0.42, a0, a0 + 1.9);
      ctx.stroke();
      ctx.restore();
    }
    // 眩晕：头顶「晕」
    if (p.stun) {
      ctx.save();
      ctx.font = '900 18px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffd166';
      ctx.strokeStyle = 'rgba(47,42,68,0.75)';
      ctx.lineWidth = 3;
      const sx = x + Math.sin(now / 150) * 8;
      ctx.strokeText('晕', sx, y - h - 56);
      ctx.fillText('晕', sx, y - h - 56);
      ctx.restore();
    }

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

    // 机制层数角标：凝视 / 龙相 / 耐看
    const tags = [];
    if (p.gaze) tags.push('凝视×' + p.gaze);
    if (p.dragon) tags.push('龙相×' + p.dragon);
    if (p.tank) tags.push('耐看×' + p.tank);
    if (tags.length) {
      ctx.save();
      ctx.font = '900 11px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(47,42,68,0.75)';
      ctx.fillStyle = '#fff';
      const ty = y - FIGHTER_H - 54;
      ctx.strokeText(tags.join('  '), x, ty);
      ctx.fillText(tags.join('  '), x, ty);
      ctx.restore();
    }
  }

  // 镜头：双方能同屏时以中点为视口中心；拉开太远时跟随自己。地图窄于视口时固定
  function updateCamera(dt) {
    const ww = world.w || W;
    let target = 0;
    if (ww > W && snap && snap.players) {
      const xs = Object.keys(snap.players).map(pid => snap.players[pid].x);
      if (xs.length) {
        const minX = Math.min.apply(null, xs);
        const maxX = Math.max.apply(null, xs);
        let center;
        if (maxX - minX <= W - 160) {
          center = (minX + maxX) / 2;
        } else {
          const me = snap.players[myPid];
          center = me ? me.x : (minX + maxX) / 2;
        }
        target = Math.max(0, Math.min(ww - W, center - W / 2));
      }
    }
    camX += (target - camX) * Math.min(1, dt / 90);
    if (Math.abs(target - camX) < 0.2) camX = target;
  }

  function draw(now) {
    ctx.save();
    ctx.translate(shake.ox, shake.oy);   // 命中屏幕震动

    // 天空铺满视口（不随镜头移动）
    const s = SCENES[world.scene] || SCENES[0];
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, s.skyTop);
    sky.addColorStop(1, s.skyBottom);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.translate(-camX, 0);   // 镜头跟随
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
    drawParticles();   // 粒子层在最上层
    ctx.restore();

    drawAmbient();     // 天气粒子固定在屏幕上
    drawSceneLabel();  // 场景名固定在左上角
    ctx.restore();

    drawHitFlash();    // 全屏白闪不随震动偏移
  }

  function loop(now) {
    if (!lastT) lastT = now;
    const dt = Math.min(50, now - lastT);
    lastT = now;
    updateParticles(dt);
    updateShake(dt);
    updateHitFlash(dt);
    updateAttackAnim(dt);
    updateCamera(dt);
    draw(now);
    requestAnimationFrame(loop);
  }

  // ---------- 启动 ----------
  connect();
  requestAnimationFrame(loop);
})();
