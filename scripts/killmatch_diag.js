/* 诊断：单局 AI 对战，每 2s 打印心跳（回合数/阶段/待响应/存活血量），判断是否推进 */
const { KillMatch } = require('../killmatch.js');

const seats = [0, 1, 2, 3].map(k => ({ pid: null, name: 'AI' + k, isAI: true }));
const m = new KillMatch(seats);
let lastTurns = -1, stallTicks = 0;
const t0 = Date.now();
const hb = setInterval(() => {
  const turns = m.log.filter(l => l.kind === 'turn').length;
  const alive = m.seats.filter(s => s.alive).map(s => `seat${s.seat}(${s.identity.slice(0, 3)})hp${s.hp}`).join(' ');
  console.log(`[${Math.round((Date.now()-t0)/1000)}s] turn#${turns} phase=${m.phase} turnSeat=${m.turn} pending=${m.pending?m.pending.kind+':ask'+m.pending.askSeat:'-'} | ${alive}`);
  if (turns === lastTurns) stallTicks++; else stallTicks = 0;
  lastTurns = turns;
}, 2000);
m.onEnd = (r) => {
  clearInterval(hb);
  console.log('结束:', r.text, '用时', Date.now()-t0, 'ms');
  m.destroy();
  process.exit(0);
};
setTimeout(() => {
  clearInterval(hb);
  console.log('90s 未结束，强制停止。stallTicks=', stallTicks);
  m.destroy();
  process.exit(0);
}, 90000);
