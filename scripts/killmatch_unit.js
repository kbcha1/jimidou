/* 基米杀引擎确定性单元验证（白盒，停用内部定时器手动驱动）
 * 覆盖：杀/闪/伤害、濒死求桃/死亡、反贼奖惩、三阵营胜负、5 武将技能。
 */
const { KillMatch } = require('../killmatch.js');

let pass = 0, fail = 0;
function assert(cond, msg) {
  if (cond) { pass++; console.log('  ✓', msg); }
  else { fail++; console.log('  ✗', msg); }
}
function mk(type, id) { return { id, type }; }

function newMatch(identities, generals) {
  const m = new KillMatch([0, 1, 2, 3].map(k => ({ pid: null, name: 'P' + k, isAI: true })));
  m.destroy(); // 停掉内部定时器，手动驱动
  m.seats.forEach((s, i) => { s.identity = identities[i]; s.general = generals[i]; });
  // 直接进入对局状态
  m.seats.forEach(s => { s.maxHp = s.identity === 'lord' ? 5 : 4; s.hp = s.maxHp; s.hand = []; s.alive = true; s.shaUsed = 0; });
  m.phase = 'play'; m.pending = null;
  return m;
}
function setTurn(m, seat) { m.turn = seat; m.seats[seat].shaUsed = 0; m.phase = 'play'; m.pending = null; }

console.log('--- A. 杀 / 闪 / 伤害 ---');
{
  const m = newMatch(['lord', 'rebel', 'loyal', 'spy'], ['laowu', 'maimao', 'maodie', 'chouju']);
  setTurn(m, 0);
  m.seats[1].hp = 2;
  m.seats[0].hand = [mk('sha', 'sha_a')];
  m.play(0, 'sha_a', 1);
  assert(!!m.pending && m.pending.kind === 'dodge' && m.pending.target === 1, '出杀后打开闪窗口');
  m.skipRespond(1);
  assert(m.seats[1].hp === 1, '不出闪 → 目标 -1 血');
  // 出闪抵消
  m.seats[1].hp = 2; m.seats[1].hand = [mk('shan', 'shan_x')];
  m.seats[0].hand = [mk('sha', 'sha_b')]; m.seats[0].shaUsed = 0;
  m.play(0, 'sha_b', 1);
  m.respond(1, 'shan_x');
  assert(m.pending === null && m.seats[1].hp === 2, '出闪 → 伤害被抵消');
}

console.log('--- B. 濒死求桃 / 死亡亮身份 / 反贼奖惩 ---');
{
  const m = newMatch(['lord', 'rebel', 'loyal', 'spy'], ['laowu', 'maimao', 'maodie', 'chouju']);
  setTurn(m, 0);
  m.seats[1].hp = 1;
  m.seats[1].hand = [mk('tao', 'tao_save')];
  m.seats[0].hand = [mk('sha', 's1')];
  m.play(0, 's1', 1); m.skipRespond(1); // 进入濒死求桃
  assert(!!m.pending && m.pending.kind === 'peach' && m.pending.target === 1, '体力归0 → 求桃窗口');
  // 询问顺序从 turn(0) 开始：0 无桃跳过 → 轮到 1 自己出桃
  m.skipRespond(0);
  m.respond(1, 'tao_save');
  assert(m.pending === null && m.seats[1].alive && m.seats[1].hp === 1, '被桃救回 → 存活');
  // 再杀一次，无人救 → 死亡，反贼奖惩
  m.seats[0].hand = [mk('sha', 's2')]; m.seats[0].shaUsed = 0;
  const before = m.seats[0].hand.length;
  m.play(0, 's2', 1); m.skipRespond(1); // dodge 无
  // 求桃窗口：依次问 0、1、2、3，都跳过
  while (m.pending) { m.skipRespond(m.pending.askSeat); }
  assert(m.seats[1].alive === false, '无人救 → 死亡');
  assert(m.seats[0].hand.length === before - 1 + 3, '击杀反贼 → 击杀者摸 3 张');
}

console.log('--- C. 三阵营胜负判定 ---');
{
  // 主忠胜：主存活，反内已死
  const m1 = newMatch(['lord', 'rebel', 'loyal', 'spy'], ['laowu', 'maimao', 'maodie', 'chouju']);
  m1.seats[1].alive = false; m1.seats[3].alive = false;
  m1._checkWin();
  assert(m1.result && m1.result.winner === 'loyal', '主忠胜：主存活且反内全灭');

  // 反贼胜：主死，仍有反贼存活
  const m2 = newMatch(['lord', 'rebel', 'loyal', 'spy'], ['laowu', 'maimao', 'maodie', 'chouju']);
  m2.seats[0].alive = false;
  m2._checkWin();
  assert(m2.result && m2.result.winner === 'rebel', '反贼胜：主死且反贼存活');

  // 内奸胜：主死，无反贼存活，仅内奸存活
  const m3 = newMatch(['lord', 'rebel', 'loyal', 'spy'], ['laowu', 'maimao', 'maodie', 'chouju']);
  m3.seats[0].alive = false; m3.seats[1].alive = false; m3.seats[2].alive = false;
  m3._checkWin();
  assert(m3.result && m3.result.winner === 'spy', '内奸胜：主死且仅内奸存活');
}

console.log('--- D. 武将技能 ---');
{
  // 饱腹（maodie）：手牌上限 hp+1
  const m = newMatch(['lord', 'rebel', 'loyal', 'spy'], ['laowu', 'maimao', 'maodie', 'chouju']);
  setTurn(m, 2); // maodie seat2, hp 4 → 上限 5? 验证 hp=1 时上限 2
  m.seats[2].hp = 1;
  m.seats[2].hand = [mk('sha', 'a'), mk('sha', 'b'), mk('sha', 'c')];
  m.endTurn(2); // 触发弃牌阶段
  assert(m.seats[2].hand.length === 2, '饱腹：hp1 时手牌上限为 2（hp+1）');

  // 夜行（laowu）：一回合可出 2 杀
  const m2 = newMatch(['lord', 'rebel', 'loyal', 'spy'], ['laowu', 'maimao', 'maodie', 'chouju']);
  setTurn(m2, 0);
  m2.seats[1].hp = 4; m2.seats[1].hand = []; // 无闪
  m2.seats[0].hand = [mk('sha', 'k1'), mk('sha', 'k2')];
  m2.play(0, 'k1', 1); m2.skipRespond(1);
  const hpAfter1 = m2.seats[1].hp;
  m2.play(0, 'k2', 1); m2.skipRespond(1);
  assert(m2.seats[1].hp === hpAfter1 - 1, '夜行：同一回合第二张杀生效');

  // 蓬松（chouju）：摸牌阶段摸 3
  const m3 = newMatch(['lord', 'rebel', 'loyal', 'spy'], ['laowu', 'maimao', 'maodie', 'chouju']);
  m3.turn = 3; m3.phase = 'play';
  const drawLogBefore = m3.log.filter(l => l.kind === 'draw' && l.reason === '摸牌').reduce((a, l) => a + l.count, 0);
  m3._beginTurn(); // chouju 回合开始
  const drawLogAfter = m3.log.filter(l => l.kind === 'draw' && l.reason === '摸牌').reduce((a, l) => a + l.count, 0);
  assert(drawLogAfter - drawLogBefore === 3, '蓬松：摸牌阶段摸 3 张');

  // 奶香（maimao）：回复后摸 1
  const m4 = newMatch(['lord', 'rebel', 'loyal', 'spy'], ['laowu', 'maimao', 'maodie', 'chouju']);
  setTurn(m4, 1);
  m4.seats[1].hp = 1; m4.seats[1].hand = [mk('tao', 't1')];
  const before = m4.seats[1].hand.length;
  m4.play(1, 't1'); // 吃桃回血
  assert(m4.seats[1].hp === 2 && m4.seats[1].hand.length === before, '奶香：回血后摸 1 张（手牌数不变：用掉1摸回1）');

  // 高贵（wang）：顺/拆前须弃 1 张「其他」手牌，否则无效
  const m5 = newMatch(['lord', 'rebel', 'loyal', 'spy'], ['laowu', 'maimao', 'wang', 'chouju']);
  setTurn(m5, 0);
  m5.seats[2].hand = [mk('sha', 'victim_card')]; // wang 有手牌
  m5.seats[0].hand = [mk('shunshou', 'ss1'), mk('sha', 'cost_card')]; // 攻击者另有 1 张作费用
  m5.play(0, 'ss1', 2); // 对 wang 用顺手 → 攻击者先弃 cost_card，顺手仍生效
  assert(m5.seats[0].hand.length === 1, '高贵：攻击者弃费 + 出顺手，最终获得偷走的 1 张牌');
  assert(m5.seats[2].hand.length === 0, '高贵：弃费后顺手生效，wang 手牌被牵走');
  // 攻击者无手牌时顺拆无效
  const m6 = newMatch(['lord', 'rebel', 'loyal', 'spy'], ['laowu', 'maimao', 'wang', 'chouju']);
  setTurn(m6, 0);
  m6.seats[2].hand = [mk('sha', 'x')];
  m6.seats[0].hand = []; // 攻击者空手牌
  // 用一张只在手牌里的牌不可能，改为直接塞入后 play：play 会先消耗该牌，攻击者此时手牌为0 → 高贵判无效
  m6.seats[0].hand = [mk('shunshou', 'ss2')];
  m6.play(0, 'ss2', 2);
  assert(m6.seats[2].hand.length === 1, '高贵：攻击者无牌可弃时顺拆无效，目标手牌保留');
}

console.log(`\n====== 单元验证结果：通过 ${pass} / 失败 ${fail} ======`);
process.exit(fail === 0 ? 0 : 1);
