/* 基米杀引擎独立验证：纯 AI 串行跑多局，统计完赛率与胜负分布，无异常即通过。
 * 用法: node scripts/killmatch_sim.js [局数]
 */
const { KillMatch } = require('../killmatch.js');

const N = parseInt(process.argv[2] || '6', 10);
const TIMEOUT = 120000;
let wins = { loyal: 0, rebel: 0, spy: 0 };
let crashes = 0;
const summaries = [];

function runOne(i) {
  return new Promise((resolve) => {
    const seats = [0, 1, 2, 3].map(k => ({ pid: null, name: 'AI' + k, isAI: true }));
    let m;
    try { m = new KillMatch(seats); } catch (e) { crashes++; console.log(`局${i} 构造异常:`, e.message); return resolve(); }
    const t0 = Date.now();
    let settled = false;
    const done = (ok, result) => {
      if (settled) return; settled = true;
      clearTimeout(timer); m.destroy();
      if (ok) {
        wins[result.winner] = (wins[result.winner] || 0) + 1;
        const turns = m.log.filter(l => l.kind === 'turn').length;
        summaries.push(`局${i}: ${result.text.padEnd(7)} 回合=${turns} 用时=${Date.now() - t0}ms`);
      } else {
        crashes++;
        console.log(`局${i} 卡死超时 phase=${m.phase} turn=${m.turn} pending=${JSON.stringify(m.pending)}`);
      }
      resolve();
    };
    m.onEnd = (r) => done(true, r);
    const timer = setTimeout(() => done(false), TIMEOUT);
  });
}

(async () => {
  for (let i = 0; i < N; i++) await runOne(i + 1);
  console.log('====== 基米杀引擎模拟结果 ======');
  console.log(`总局数=${N}  完赛=${N - crashes}  异常/卡死=${crashes}`);
  console.log('胜负分布:', wins);
  summaries.forEach(s => console.log(s));
  if (crashes === 0) console.log('PASS: 全部完赛，零异常。');
  else console.log('FAIL: 存在异常或卡死。');
  process.exit(crashes === 0 ? 0 : 1);
})();
