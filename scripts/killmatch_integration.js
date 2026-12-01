/* 基米杀服务端集成冒烟：起 server，1 真人（bot 驱动）创建并开始基米杀，AI 补位，验证协议流与完赛。 */
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 8011;
const child = spawn(process.execPath, ['server.js'], {
  cwd: 'c:\\workspace-game',
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOut = '';
child.stdout.on('data', d => { serverOut += d.toString(); });
child.stderr.on('data', d => { serverOut += d.toString(); });

const t0 = Date.now();
let gotKillStart = false, events = 0;
const timer = setTimeout(() => { console.log('TIMEOUT 未完成'); finish(1); }, 180000);

function finish(code) {
  clearTimeout(timer);
  try { child.kill(); } catch (_) {}
  console.log('--- server 输出末尾 ---');
  console.log(serverOut.split('\n').slice(-15).join('\n'));
  process.exit(code);
}

function pickTarget(view, mySeat) {
  const t = view.seats.find(s => s.seat !== mySeat && s.alive);
  return t ? t.seat : -1;
}

function drive(ws, view) {
  const me = view.mySeat;
  if (view.phase === 'pick' && view.availableGenerals.length) {
    ws.send(JSON.stringify({ type: 'pick', char: view.availableGenerals[0].id }));
    return;
  }
  if (view.phase === 'ended') return;
  // 响应窗口
  if (view.pending && view.pending.askSeat === me) {
    if (view.respondable && view.respondable.length) {
      ws.send(JSON.stringify({ type: 'respond', cardId: view.respondable[0] }));
    } else {
      ws.send(JSON.stringify({ type: 'respond', cardId: null }));
    }
    return;
  }
  // 我的回合出牌
  if (view.turnSeat === me && view.phase === 'play' && !view.pending) {
    if (view.playable && view.playable.length) {
      const cardId = view.playable[0];
      const card = (view.myHand || []).find(c => c.id === cardId);
      const needTarget = card && ['sha', 'shunshou', 'chaiqiao'].includes(card.type);
      const target = needTarget ? pickTarget(view, me) : -1;
      ws.send(JSON.stringify({ type: 'play', cardId, target }));
    } else {
      ws.send(JSON.stringify({ type: 'end_turn' }));
    }
  }
}

setTimeout(() => {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
  let mySeat = -1;
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    switch (msg.type) {
      case 'connected': console.log('connected:', msg.name); break;
      case 'lobby':
        console.log('lobby rooms=', msg.rooms.length, 'killChars=', (msg.killChars || []).map(c => c.name).join('/'));
        ws.send(JSON.stringify({ type: 'create', mode: 'kill' }));
        break;
      case 'joined':
        console.log('joined:', msg);
        mySeat = msg.mySeat;
        setTimeout(() => ws.send(JSON.stringify({ type: 'start_kill' })), 300);
        break;
      case 'kill_start':
        gotKillStart = true;
        console.log('kill_start mySeat=', msg.mySeat);
        break;
      case 'kill_state': {
        if (msg.view.mySeat !== undefined) mySeat = msg.view.mySeat;
        const v = msg.view;
        console.log(`[st] phase=${v.phase} turn=${v.turnSeat} my=${v.mySeat} pend=${v.pending ? v.pending.kind + ':ask' + v.pending.askSeat : '-'} hand=${(v.myHand || []).length} play=${(v.playable || []).length} resp=${(v.respondable || []).length} availG=${(v.availableGenerals || []).length}`);
        drive(ws, msg.view);
        break;
      }
      case 'kill_event': events++; break;
      case 'kill_end':
        console.log(`\n完赛：${msg.result.text}（${Date.now() - t0}ms，事件数=${events}）`);
        console.log(`gotKillStart=${gotKillStart}`);
        finish(0);
        break;
      case 'error':
        console.log('ERROR:', msg.message); finish(2); break;
    }
  });
  ws.on('error', (e) => { console.log('ws error', e.message); finish(3); });
}, 1200);
