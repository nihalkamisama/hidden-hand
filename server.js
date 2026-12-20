'use strict';
/* Hidden Hand: authoritative game server. No dependencies, Node 18+.
   The server owns every secret (the card, the category, who the imposter is).
   Each player is sent only their own view, so the imposter's browser never receives the deck. */
const http = require('http');
const fs = require('fs');
const path = require('path');

const E = process.env;
const PORT = E.PORT !== undefined ? +E.PORT : 3000;
const TOTAL = 10;
const T = {
  clue: +E.CLUE_MS || 45000,
  vote: +E.VOTE_MS || 60000,
  guess: +E.GUESS_MS || 40000,
  result: +E.RESULT_MS || 25000
};
const BOT_BASE = E.BOT_DELAY_MS !== undefined ? +E.BOT_DELAY_MS : 900;
const BOT_JIT = BOT_BASE ? 1400 : 0;

const RAW = {
  Animals: ['🦊|Fox|cunning,orange,forest', '🐘|Elephant|heavy,trunk,memory', '🐧|Penguin|cold,waddle,formal', '🦉|Owl|night,wise,silent', '🐙|Octopus|arms,ink,deep', '🦒|Giraffe|tall,spots,neck', '🐢|Turtle|slow,shell,ancient', '🦈|Shark|fin,teeth,ocean', '🦘|Kangaroo|hop,pouch,outback', '🐝|Bee|buzz,sting,hive'],
  Food: ['🍕|Pizza|slice,cheese,round', '🍣|Sushi|raw,rice,roll', '🌮|Taco|folded,spicy,crunchy', '🍩|Donut|hole,sweet,glazed', '🍔|Burger|stacked,bun,grill', '🍦|Ice cream|melts,cone,cold', '🥑|Avocado|green,toast,pit', '🍿|Popcorn|movie,pop,butter', '🥐|Croissant|flaky,French,morning', '🍜|Noodles|slurp,broth,long'],
  Places: ['🏖️|Beach|sand,waves,sunny', '🏔️|Mountain|peak,climb,snow', '🏰|Castle|stone,king,tower', '🎡|Carnival|wheel,lights,rides', '🏜️|Desert|dry,dunes,hot', '🌋|Volcano|lava,erupt,ash', '🗼|Tower|tall,city,view', '🏝️|Island|remote,palm,boat', '🛖|Cabin|cozy,woods,fire', '🚉|Station|platform,train,ticket'],
  Objects: ['🎸|Guitar|strings,loud,band', '⏰|Clock|ticks,hands,time', '🔑|Key|lock,metal,small', '🎈|Balloon|float,pop,party', '🧲|Magnet|pull,stick,poles', '🔭|Telescope|far,stars,lens', '🪁|Kite|wind,string,sky', '🎲|Dice|roll,luck,six', '🧭|Compass|north,needle,lost', '🔦|Flashlight|beam,dark,batteries']
};
const CATS = Object.keys(RAW).map(n => ({
  n,
  cards: RAW[n].map(s => { const a = s.split('|'); return { e: a[0], n: a[1], w: a[2].split(',') }; })
}));
const BOT_NAMES = ['Pixel', 'Juno', 'Moth', 'Rook', 'Sable'];
const GENERIC = ['classic', 'popular', 'familiar', 'simple', 'common', 'everyday', 'famous', 'typical'];

const rnd = n => Math.floor(Math.random() * n);
const pick = a => a[rnd(a.length)];
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);

const rooms = new Map();

/* ---------- rooms and players ---------- */
function newCode() {
  const a = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  for (;;) {
    let s = '';
    for (let i = 0; i < 4; i++) s += a[rnd(a.length)];
    if (!rooms.has(s)) return s;
  }
}
function mkRoom(code, hostId) {
  return {
    code, hostId, phase: 'lobby', round: 0, total: TOTAL,
    players: new Map(), seq: 0, scores: {}, hist: [], impQ: null, used: [],
    cat: 0, card: 0, imp: null, order: [], turn: 0,
    clues: {}, votes: {}, guessText: null, acc: '', tally: null, result: null,
    deadline: 0, timer: null, conns: new Map(), last: Date.now()
  };
}
function addPlayer(room, id, name, bot) {
  const taken = new Set([...room.players.values()].map(p => p.color));
  let color = 0;
  while (taken.has(color)) color++;
  room.players.set(id, { id, name, bot: !!bot, color: color % 5, joined: ++room.seq, connected: true });
}
const humans = room => [...room.players.values()].filter(p => !p.bot);
function ensureHost(room) {
  const h = room.players.get(room.hostId);
  if (h && (h.connected || !humans(room).some(p => p.connected))) return;
  const next = humans(room).filter(p => p.connected).sort((a, b) => a.joined - b.joined)[0];
  if (next) room.hostId = next.id;
}
function deleteRoom(room) {
  clearTimeout(room.timer);
  for (const set of room.conns.values()) for (const res of set) { try { res.end(); } catch (e) { /* closed */ } }
  rooms.delete(room.code);
}

/* ---------- views: what each player is allowed to see ---------- */
function view(room, pid) {
  const inHand = ['clue', 'vote', 'guess', 'result'].includes(room.phase);
  const isImp = inHand && room.imp === pid;
  const v = {
    code: room.code, hostId: room.hostId, phase: room.phase, round: room.round, total: room.total,
    remaining: room.deadline ? Math.max(0, room.deadline - Date.now()) : 0,
    me: pid, order: inHand ? room.order : [], turn: room.turn,
    scores: room.scores, hist: room.hist,
    players: [...room.players.values()].sort((a, b) => a.joined - b.joined).map(p => ({
      id: p.id, name: p.name, bot: p.bot, color: p.color, connected: p.connected,
      clues: inHand ? (room.clues[p.id] || []) : [],
      voted: inHand ? !!room.votes[p.id] : false
    }))
  };
  if (inHand) {
    v.isImp = isImp;
    if (!isImp) {
      v.cat = CATS[room.cat].n;
      v.deck = CATS[room.cat].cards.map(c => ({ e: c.e, n: c.n }));
      v.card = room.card;
    }
    if (room.phase === 'vote') v.myVote = room.votes[pid] || '';
    if (room.phase === 'guess') v.acc = room.acc;
    if (room.phase === 'result') {
      v.reveal = {
        imp: room.imp, cat: CATS[room.cat].n,
        deck: CATS[room.cat].cards.map(c => ({ e: c.e, n: c.n })), card: room.card,
        acc: room.acc, result: room.result
      };
    }
  }
  return v;
}
function broadcast(room) {
  room.last = Date.now();
  for (const [pid, set] of room.conns) {
    if (!set.size) continue;
    const data = 'data: ' + JSON.stringify(view(room, pid)) + '\n\n';
    for (const res of set) { try { res.write(data); } catch (e) { /* closed */ } }
  }
}

/* ---------- timers and bots ---------- */
function setTimer(room, ms, fn) {
  clearTimeout(room.timer);
  room.deadline = ms ? Date.now() + ms : 0;
  room.timer = ms ? setTimeout(() => {
    room.timer = null;
    try { fn(room); } catch (e) { console.error(e); }
    broadcast(room);
  }, ms) : null;
}
function botLater(room, check, fn) {
  setTimeout(() => {
    if (!rooms.has(room.code) || !check()) return;
    try { fn(); } catch (e) { console.error(e); }
    broadcast(room);
  }, BOT_BASE + rnd(BOT_JIT || 1));
}
const usedWords = room => { const u = []; for (const id of room.order) (room.clues[id] || []).forEach(w => u.push(w.toLowerCase())); return u; };
function botClue(room, id) {
  const used = usedWords(room), card = CATS[room.cat].cards[room.card];
  let pool = (id === room.imp ? GENERIC : card.w).filter(w => !used.includes(w.toLowerCase()));
  if (!pool.length) pool = GENERIC.filter(w => !used.includes(w));
  return pick(pool.length ? pool : GENERIC);
}
function botVote(room, id) {
  const others = room.order.filter(x => x !== id && room.players.has(x));
  if (!others.length) return '';
  if (id === room.imp) return pick(others);
  const card = CATS[room.cat].cards[room.card];
  let best = null, bs = -1;
  others.forEach(x => {
    let s = Math.random();
    (room.clues[x] || []).forEach(w => {
      w = w.toLowerCase();
      if (GENERIC.includes(w)) s += 2;
      if (card.w.includes(w)) s -= 1;
    });
    if (s > bs) { bs = s; best = x; }
  });
  return best;
}
/* A bot imposter is blind too: it searches every category, and only sometimes trusts its best match. */
function botGuess(room) {
  const words = [];
  room.order.forEach(id => { if (id !== room.imp) (room.clues[id] || []).forEach(w => words.push(w.toLowerCase())); });
  let best = null, bs = -1;
  const all = [];
  CATS.forEach(c => c.cards.forEach(card => {
    all.push(card);
    const s = words.filter(w => card.w.includes(w)).length + Math.random() * 0.4;
    if (s > bs) { bs = s; best = card; }
  }));
  return (Math.random() < 0.45 ? best : pick(all)).n;
}

/* ---------- game flow ---------- */
function buildQueue(ids, total) {
  let q = [];
  while (q.length < total) {
    const s = shuffle(ids);
    if (q.length && ids.length > 1 && s[0] === q[q.length - 1]) [s[0], s[1]] = [s[1], s[0]];
    q = q.concat(s);
  }
  return q.slice(0, total);
}
function startRound(room) {
  const ids = [...room.players.keys()];
  if (ids.length < 3) return 'You need at least 3 players.';
  const first = room.round === 0, round = room.round + 1;
  if (round > room.total) { toFinal(room); return null; }
  if (first || !room.impQ) room.impQ = buildQueue(ids, room.total);
  if (first) { room.used = []; room.scores = {}; room.hist = []; }
  let cat, card, tries = 0;
  do { cat = rnd(CATS.length); card = rnd(10); tries++; } while (room.used.includes(cat + ':' + card) && tries < 80);
  room.used.push(cat + ':' + card);
  let imp = room.impQ[round - 1];
  if (!room.players.has(imp)) imp = pick(ids);
  Object.assign(room, {
    round, cat, card, imp, order: shuffle(ids), turn: 0,
    clues: {}, votes: {}, guessText: null, acc: '', tally: null, result: null, phase: 'clue'
  });
  clueTurn(room);
  return null;
}
function clueTurn(room) {
  const n = room.order.length;
  if (room.turn >= n * 2) return toVote(room);
  const id = room.order[room.turn % n], t = room.turn, r = room.round;
  setTimer(room, T.clue, rm => { rm.turn++; clueTurn(rm); });
  const p = room.players.get(id);
  if (p && p.bot) {
    botLater(room, () => room.phase === 'clue' && room.round === r && room.turn === t, () => {
      pushClue(room, id, botClue(room, id));
      room.turn++;
      clueTurn(room);
    });
  }
}
function pushClue(room, id, w) { (room.clues[id] = room.clues[id] || []).push(w); }
function toVote(room) {
  room.phase = 'vote';
  room.votes = {};
  const r = room.round;
  setTimer(room, T.vote, resolveVotes);
  for (const p of room.players.values()) {
    if (!p.bot) continue;
    botLater(room, () => room.phase === 'vote' && room.round === r && !room.votes[p.id], () => castVote(room, p.id, botVote(room, p.id)));
  }
}
function castVote(room, id, target) {
  room.votes[id] = target;
  if (room.order.every(x => room.votes[x])) resolveVotes(room);
}
function resolveVotes(room) {
  if (room.phase !== 'vote') return;
  const tally = {};
  room.order.forEach(id => {
    const v = room.votes[id];
    if (v && v !== id && room.players.has(v)) tally[v] = (tally[v] || 0) + 1;
  });
  let max = 0, top = [];
  Object.keys(tally).forEach(k => { if (tally[k] > max) { max = tally[k]; top = [k]; } else if (tally[k] === max) top.push(k); });
  room.tally = tally;
  room.acc = top.length === 1 ? top[0] : '';
  if (room.acc === room.imp) {
    room.phase = 'guess';
    const r = room.round;
    setTimer(room, T.guess, rm => finishRound(rm, false));
    const ip = room.players.get(room.imp);
    if (ip && ip.bot) {
      botLater(room, () => room.phase === 'guess' && room.round === r, () => {
        room.guessText = botGuess(room);
        finishRound(room, matches(room.guessText, CATS[room.cat].cards[room.card].n));
      });
    }
  } else {
    finishRound(room, false);
  }
}
const norm = s => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
function lev(a, b) {
  const m = a.length, n = b.length, d = [];
  for (let i = 0; i <= m; i++) { d[i] = [i]; }
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}
function matches(text, name) {
  const a = norm(text), b = norm(name);
  if (!a) return false;
  if (a === b || a + 's' === b || a === b + 's') return true;
  return b.length >= 5 && lev(a, b) <= 1;
}
/* Scoring. Crew: +3 for voting for the imposter, +1 more if the crew wins the hand.
   Imposter: +4 for escaping, +3 for stealing the card after being caught, +1 per voter fooled. */
function finishRound(room, correct) {
  if (room.phase !== 'vote' && room.phase !== 'guess') return;
  if (room.guessText == null) room.guessText = '';
  const caught = room.acc === room.imp, stole = caught && !!correct, impWin = !caught || stole;
  const gain = {}, why = {}, hit = [];
  let fooled = 0;
  room.order.forEach(id => {
    if (id === room.imp) return;
    const v = room.votes[id] || '';
    let g = 0; const w = [];
    if (v === room.imp) { g += 3; w.push('Spotted the imposter +3'); hit.push(id); }
    else if (v && v !== id) fooled++;
    if (!impWin) { g += 1; w.push('Crew win +1'); }
    gain[id] = g; why[id] = w.join(', ') || 'No points';
  });
  let ig = 0; const iw = [];
  if (!caught) { ig += 4; iw.push('Escaped +4'); } else if (stole) { ig += 3; iw.push('Stole the card +3'); }
  if (fooled) { ig += fooled; iw.push('Fooled ' + fooled + (fooled > 1 ? ' voters' : ' voter') + ' +' + fooled); }
  gain[room.imp] = ig; why[room.imp] = iw.join(', ') || 'No points';
  Object.keys(gain).forEach(id => { room.scores[id] = (room.scores[id] || 0) + gain[id]; });
  room.hist = room.hist.concat([{ r: room.round, imp: room.imp, gain, hit }]);
  room.result = { caught, stole, impWin, gain, why, guess: room.guessText, tally: room.tally, votes: Object.assign({}, room.votes) };
  room.phase = 'result';
  setTimer(room, T.result, rm => { if (rm.round >= rm.total) toFinal(rm); else startRound(rm); });
}
function toFinal(room) { room.phase = 'final'; setTimer(room, 0, null); }
function toLobby(room) {
  clearTimeout(room.timer);
  Object.assign(room, { phase: 'lobby', round: 0, scores: {}, hist: [], impQ: null, used: [], result: null, tally: null, acc: '', deadline: 0, timer: null, order: [], clues: {}, votes: {} });
}

/* ---------- actions ---------- */
function act(room, pid, b) {
  const me = room.players.get(pid);
  if (!me) return 'You are not in this room.';
  const host = room.hostId === pid, ph = room.phase;
  switch (b.type) {
    case 'start':
      if (!host || ph !== 'lobby') return 'Only the host can deal.';
      return startRound(room);
    case 'addbot': {
      if (!host || ph !== 'lobby') return 'Only the host can add bots in the lobby.';
      if (room.players.size >= 5) return 'The table is full.';
      const used = [...room.players.values()].map(p => p.name);
      addPlayer(room, 'bot_' + Math.random().toString(36).slice(2, 7), BOT_NAMES.find(n => !used.includes(n)) || 'Bot', true);
      return null;
    }
    case 'rmbot':
      if (!host || ph !== 'lobby') return 'Only the host can remove bots in the lobby.';
      if (room.players.get(b.id) && room.players.get(b.id).bot) room.players.delete(b.id);
      return null;
    case 'leave':
      if (ph === 'lobby') {
        room.players.delete(pid);
        if (!humans(room).length) { deleteRoom(room); return null; }
        ensureHost(room);
      }
      return null;
    case 'clue': {
      if (ph !== 'clue') return 'Clues are closed.';
      const n = room.order.length;
      if (room.order[room.turn % n] !== pid) return 'It is not your turn.';
      const w = clean(b.word, 18).toLowerCase();
      if (!/^[\p{L}\p{N}-]{1,18}$/u.test(w)) return 'Use one word, up to 18 letters.';
      const nm = CATS[room.cat].cards[room.card].n.toLowerCase();
      if (room.imp !== pid && (w === nm || (w.length >= 3 && nm.includes(w)) || (nm.length >= 3 && w.includes(nm)))) return 'You cannot say the name of your card.';
      if (usedWords(room).includes(w)) return 'Someone already played that word.';
      pushClue(room, pid, w);
      room.turn++;
      clueTurn(room);
      return null;
    }
    case 'vote':
      if (ph !== 'vote') return 'Voting is closed.';
      if (!room.order.includes(pid)) return 'You are not in this hand.';
      if (room.votes[pid]) return 'You already voted.';
      if (b.id === pid || !room.players.has(b.id)) return 'Pick another player.';
      castVote(room, pid, b.id);
      return null;
    case 'guess': {
      if (ph !== 'guess' || room.imp !== pid) return 'Not your guess to make.';
      const text = clean(b.text, 30);
      if (!text) return 'Type the name of the card.';
      room.guessText = text;
      finishRound(room, matches(text, CATS[room.cat].cards[room.card].n));
      return null;
    }
    case 'skip':
      if (!host || ph !== 'clue') return 'Only the host can skip a turn.';
      room.turn++; clueTurn(room); return null;
    case 'close':
      if (!host || ph !== 'vote') return 'Only the host can close voting.';
      resolveVotes(room); return null;
    case 'next':
      if (!host || ph !== 'result') return 'Only the host can deal the next hand.';
      if (room.round >= room.total) toFinal(room); else return startRound(room);
      return null;
    case 'final':
      if (!host || !['clue', 'vote', 'guess', 'result'].includes(ph)) return 'Only the host can end the match.';
      toFinal(room); return null;
    case 'again':
      if (!host || ph !== 'final') return 'Only the host can start a new match.';
      toLobby(room); return null;
    default:
      return 'Unknown action.';
  }
}

/* ---------- http ---------- */
const INDEX = path.join(__dirname, 'public', 'index.html');
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};
const PID = /^[A-Za-z0-9_-]{8,40}$/;
function json(res, status, obj) {
  res.writeHead(status, Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, HEADERS));
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', d => { s += d; if (s.length > 4096) { reject(new Error('Request too large.')); req.destroy(); } });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(new Error('Bad request.')); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html')) {
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, HEADERS));
      return res.end(fs.readFileSync(INDEX));
    }
    if (req.method === 'GET' && u.pathname === '/healthz') return json(res, 200, { ok: true, rooms: rooms.size });

    if (req.method === 'GET' && u.pathname === '/api/events') {
      const room = rooms.get(String(u.searchParams.get('code') || '').toUpperCase());
      const pid = u.searchParams.get('pid') || '';
      if (!room || !PID.test(pid) || !room.players.has(pid)) return json(res, 404, { error: 'No room with that code.' });
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' }, HEADERS));
      res.write('retry: 2000\n\n');
      if (!room.conns.has(pid)) room.conns.set(pid, new Set());
      room.conns.get(pid).add(res);
      room.players.get(pid).connected = true;
      ensureHost(room);
      broadcast(room);
      const beat = setInterval(() => { try { res.write(': hb\n\n'); } catch (e) { /* closed */ } }, 20000);
      req.on('close', () => {
        clearInterval(beat);
        const set = room.conns.get(pid);
        if (set) { set.delete(res); if (!set.size) room.conns.delete(pid); }
        const p = room.players.get(pid);
        if (p && !(room.conns.get(pid) || { size: 0 }).size) { p.connected = false; ensureHost(room); if (rooms.has(room.code)) broadcast(room); }
      });
      return;
    }

    if (req.method === 'POST' && u.pathname.startsWith('/api/')) {
      const b = await readBody(req);
      const pid = String(b.pid || '');
      if (!PID.test(pid)) return json(res, 400, { error: 'Bad player id.' });
      const name = clean(b.name, 14) || 'Player';

      if (u.pathname === '/api/create') {
        if (rooms.size >= 500) return json(res, 503, { error: 'The server is busy. Try again soon.' });
        const room = mkRoom(newCode(), pid);
        rooms.set(room.code, room);
        addPlayer(room, pid, name, false);
        if (b.practice) for (let i = 0; i < 3; i++) addPlayer(room, 'bot_' + i + Math.random().toString(36).slice(2, 6), BOT_NAMES[i], true);
        return json(res, 200, { code: room.code });
      }
      const room = rooms.get(String(b.code || '').toUpperCase());
      if (!room) return json(res, 404, { error: 'No room with that code.' });
      if (u.pathname === '/api/join') {
        const mine = room.players.get(pid);
        if (mine) mine.name = name;
        else {
          if (room.phase !== 'lobby') return json(res, 400, { error: 'That game has already started.' });
          if (room.players.size >= 5) return json(res, 400, { error: 'That room is full. Five players max.' });
          addPlayer(room, pid, name, false);
        }
        broadcast(room);
        return json(res, 200, { code: room.code });
      }
      if (u.pathname === '/api/act') {
        const err = act(room, pid, b);
        if (rooms.has(room.code)) broadcast(room);
        return err ? json(res, 400, { error: err }) : json(res, 200, { ok: true });
      }
    }
    json(res, 404, { error: 'Not found.' });
  } catch (e) {
    json(res, 400, { error: e.message || 'Bad request.' });
  }
});

setInterval(() => {
  for (const room of rooms.values()) {
    if (!room.conns.size && Date.now() - room.last > 2 * 3600 * 1000) deleteRoom(room);
  }
}, 600000).unref();

if (require.main === module) {
  server.listen(PORT, () => console.log('Hidden Hand is running on port ' + PORT));
}
module.exports = { server, rooms, CATS };
