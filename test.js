'use strict';
/* Usage: node test.js A  (two humans + a bot, 10 hands, leak checks)
          node test.js B  (one idle human + 2 bots, timeouts must carry the match to the end) */
const mode = process.argv[2] || 'A';
if (mode === 'A') Object.assign(process.env, { BOT_DELAY_MS: '0', RESULT_MS: '150', CLUE_MS: '20000', VOTE_MS: '20000', GUESS_MS: '20000' });
else Object.assign(process.env, { BOT_DELAY_MS: '0', RESULT_MS: '120', CLUE_MS: '120', VOTE_MS: '120', GUESS_MS: '120' });

const http = require('http');
const assert = require('assert');
const { server, rooms, CATS } = require('./server.js');

const ALL_NAMES = [];
CATS.forEach(c => c.cards.forEach(card => ALL_NAMES.push(card.n.toLowerCase())));
const CAT_NAMES = CATS.map(c => c.n.toLowerCase());

let port;
function post(p, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ port, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, res => {
      let s = ''; res.on('data', d => s += d); res.on('end', () => { let j = {}; try { j = JSON.parse(s); } catch (e) { /* none */ } resolve({ status: res.statusCode, body: j }); });
    });
    req.on('error', reject); req.end(data);
  });
}
function sse(code, pid, onView) {
  const req = http.get({ port, path: `/api/events?code=${code}&pid=${pid}`, headers: { Accept: 'text/event-stream' } }, res => {
    let buf = '';
    res.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const m = chunk.split('\n').find(l => l.startsWith('data: '));
        if (m) onView(JSON.parse(m.slice(6)), m.slice(6));
      }
    });
  });
  req.on('error', () => {});
  return req;
}

const fail = msg => { console.error('FAIL', msg); process.exit(1); };
const watchdog = setTimeout(() => fail('timeout in mode ' + mode), mode === 'A' ? 90000 : 60000);

server.listen(0, async () => {
  port = server.address().port;
  const hostPid = 'host_aaaaaaaa', guestPid = 'guest_bbbbbbb';
  const created = await post('/api/create', { pid: hostPid, name: 'Hana', practice: false });
  const code = created.body.code;
  if (!code) fail('create failed');
  const room = rooms.get(code);

  if (mode === 'A') {
    assert.strictEqual((await post('/api/join', { code, pid: guestPid, name: 'Gus' })).status, 200);
    assert.strictEqual((await post('/api/act', { code, pid: guestPid, type: 'start' })).status, 400, 'guest must not start');
    assert.strictEqual((await post('/api/act', { code, pid: hostPid, type: 'addbot' })).status, 200);
  } else {
    assert.strictEqual((await post('/api/act', { code, pid: hostPid, type: 'addbot' })).status, 200);
    assert.strictEqual((await post('/api/act', { code, pid: hostPid, type: 'addbot' })).status, 200);
  }

  let leaks = 0, impViews = 0, crewViews = 0, finalRows = null, doneFinal = false;
  const impSeen = {};
  const acted = new Set();

  function onView(pid, v, raw) {
    const inHand = ['clue', 'vote', 'guess'].includes(v.phase);
    if (inHand) {
      if (v.isImp) {
        impViews++;
        if ('deck' in v || 'cat' in v || 'card' in v) { leaks++; console.error('LEAK keys in imposter view', Object.keys(v)); }
        const lower = raw.toLowerCase();
        ALL_NAMES.concat(CAT_NAMES).forEach(n => { if (lower.includes('"' + n + '"')) { leaks++; console.error('LEAK name in imposter view:', n); } });
      } else crewViews++;
      if ('imp' in v) { leaks++; console.error('LEAK imp key in live hand'); }
      if ('reveal' in v) { leaks++; console.error('LEAK reveal before result'); }
    }
    if (mode !== 'A' || pid === 'x') return;
    const me = v.me, key = k => `${pid}:${v.round}:${k}`;
    if (v.phase === 'clue') {
      const n = v.order.length;
      if (v.order[v.turn % n] === me && !acted.has(key('c' + v.turn))) {
        acted.add(key('c' + v.turn));
        post('/api/act', { code, pid, type: 'clue', word: 'w' + v.round + 'x' + v.turn + pid.slice(0, 1) });
      }
    }
    if (v.phase === 'vote' && !v.myVote && !acted.has(key('v'))) {
      acted.add(key('v'));
      const other = v.players.find(p => p.id !== me && v.order.includes(p.id));
      post('/api/act', { code, pid, type: 'vote', id: other.id });
    }
    if (v.phase === 'guess' && v.isImp && !acted.has(key('g'))) {
      acted.add(key('g'));
      const truth = CATS[room.cat].cards[room.card].n;
      post('/api/act', { code, pid, type: 'guess', text: v.round % 2 ? truth.toUpperCase() : 'banana' });
    }
    if (v.phase === 'final' && pid === hostPid && !doneFinal) {
      doneFinal = true;
      finalRows = v;
      finish(v);
    }
  }

  const reqs = [sse(code, hostPid, (v, raw) => onView(hostPid, v, raw))];
  if (mode === 'A') reqs.push(sse(code, guestPid, (v, raw) => onView(guestPid, v, raw)));
  else {
    // idle human: only watches, never acts
    reqs[0].destroy();
    reqs[0] = sse(code, hostPid, (v, raw) => {
      onView(hostPid, v, raw);
      if (v.phase === 'final' && !doneFinal) { doneFinal = true; finish(v); }
    });
  }

  await new Promise(r => setTimeout(r, 100));
  const started = await post('/api/act', { code, pid: hostPid, type: 'start' });
  if (started.status !== 200) fail('start failed ' + JSON.stringify(started.body));

  async function finish(v) {
    try {
      assert.strictEqual(leaks, 0, 'secret leaks found');
      assert.strictEqual(v.hist.length, mode === 'A' ? 10 : v.hist.length, 'expected 10 hands');
      if (mode === 'A') {
        const impCount = {};
        v.hist.forEach(h => { impCount[h.imp] = (impCount[h.imp] || 0) + 1; });
        const counts = Object.values(impCount);
        assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'imposter turns must be fair: ' + JSON.stringify(impCount));
        assert.ok(impViews > 0 && crewViews > 0, 'saw both kinds of view');
      }
      const sum = Object.values(v.scores).reduce((a, b) => a + b, 0);
      const hsum = v.hist.reduce((a, h) => a + Object.values(h.gain).reduce((p, q) => p + q, 0), 0);
      assert.strictEqual(sum, hsum, 'scores must equal sum of hand gains');
      assert.strictEqual((await post('/api/act', { code, pid: hostPid, type: 'again' })).status, 200);
      await new Promise(r => setTimeout(r, 100));
      assert.strictEqual(room.phase, 'lobby');
      assert.strictEqual(room.round, 0);
      console.log(`PASS mode ${mode}: hands=${v.hist.length} impViews=${impViews} crewViews=${crewViews} scores=${JSON.stringify(v.scores)}`);
      clearTimeout(watchdog);
      reqs.forEach(r => r.destroy());
      process.exit(0);
    } catch (e) { fail(e.message); }
  }
});
