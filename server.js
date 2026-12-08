import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { WebSocketServer } from 'ws';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
};

let CATEGORIES = {};
try {
  CATEGORIES = JSON.parse(await readFile(path.join(__dirname, 'categories.json'), 'utf8'));
} catch (err) {
  console.error('Could not load categories.json:', err.message);
}

function pickCategory(prev, room = null) {
  const known = { ...CATEGORIES, ...(room?.customCategories || {}) };
  let names = room && Array.isArray(room.enabledCategories) ? room.enabledCategories : Object.keys(known);
  names = names.filter((n) => known[n]);
  if (names.length === 0) return null;
  if (prev && names.length > 1) {
    const others = names.filter((n) => n !== prev);
    return others[Math.floor(Math.random() * others.length)];
  }
  return names[Math.floor(Math.random() * names.length)];
}

const rooms = new Map();

function randomCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
  } while (rooms.has(code));
  return code;
}

function normalize(text) {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '').trim();
}

function wordsOf(text) {
  return text.toLowerCase().match(/[a-z0-9]+/g) || [];
}

function isSolve(question, word) {
  const normQ = normalize(question);
  const normWord = normalize(word);
  if (normQ === normWord) return true;
  if (!normQ || !normWord) return false;

  const qt = wordsOf(question);
  const wt = wordsOf(word);
  for (let i = 0; i + wt.length <= qt.length; i++) {
    let ok = true;
    for (let j = 0; j < wt.length; j++) {
      if (qt[i + j] !== wt[j]) { ok = false; break; }
    }
    if (ok) return true;
  }

  if (normWord.length >= 6 && normQ.includes(normWord)) return true;
  return false;
}

function isOnline(player) {
  return player.ws.readyState === 1;
}

function playerOf(room, ws) {
  return room.players.find((p) => p.ws === ws);
}

function isLeader(room, player) {
  return (room.leaders || [room.hostId]).includes(player.id);
}

function onlineInOrder(room) {
  return room.players.filter((p) => isOnline(p) && !p.spec);
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function letterPositions(word) {
  const positions = [];
  for (let index = 0; index < word.length; index++) {
    if (/[a-z0-9]/i.test(word[index])) positions.push(index);
  }
  return positions;
}

function chooseLetters(word, existing, count) {
  const revealed = new Set(existing.map((entry) => entry.index));
  const available = shuffle(letterPositions(word).filter((index) => !revealed.has(index)));
  return available.slice(0, count).map((index) => ({ index, letter: word[index] }));
}

function describeLetters(entries) {
  return entries.map(({ index, letter }) => `"${letter}" at position ${index + 1}`).join(', ');
}

function currentBlitzTime(room, playerId, now = Date.now()) {
  const stored = room.blitzRemainingMs[playerId] ?? room.blitzMinutes * 60_000;
  const elapsed = room.phase === 'questioning' && room.turnId === playerId && room.turnStartedAt != null
    ? now - room.turnStartedAt
    : 0;
  return Math.max(0, stored - elapsed);
}

function setBlitzTime(room, playerId, milliseconds, now = Date.now()) {
  const elapsed = room.phase === 'questioning' && room.turnId === playerId && room.turnStartedAt != null
    ? Math.max(0, now - room.turnStartedAt)
    : 0;
  room.blitzRemainingMs[playerId] = Math.max(0, milliseconds) + elapsed;
}

function cycleKey(order) {
  const n = order.length;
  const pairs = [];
  for (let i = 0; i < n; i++) {
    pairs.push(`${order[i].id}>${order[(i + 1) % n].id}`);
  }
  return pairs.sort().join(',');
}

function roundOrder(room) {
  if (!room.seatOrder) return onlineInOrder(room);
  const seen = new Set(room.seatOrder.map((p) => p.id));
  const extra = room.players.filter((p) => isOnline(p) && !seen.has(p.id));
  return [...room.seatOrder, ...extra].filter(isOnline);
}

function targetOf(room, giverId) {
  const order = roundOrder(room);
  const idx = order.findIndex((p) => p.id === giverId);
  if (idx === -1) return null;
  return order[(idx + 1) % order.length];
}

function reviewVoters(room, review) {
  return onlineInOrder(room).filter((p) => p.id !== review.giverId && p.id !== review.targetId);
}

function reviewBatchDone(room) {
  return room.reviews.length > 0 && room.reviews.every((r) => {
    const voters = reviewVoters(room, r);
    return voters.every((v) => v.id in r.votes);
  });
}

function reviewBatchResolve(room) {
  const online = onlineInOrder(room);
  let rejected = 0;
  for (const r of room.reviews) {
    const votes = Object.values(r.votes);
    const yes = votes.filter(Boolean).length;
    const no = votes.length - yes;
    const target = room.players.find((p) => p.id === r.targetId);
    if (votes.length === 0 || yes > no) {
      room.submittedSecrets[r.giverId] = r.word;
      delete room.pendingSecrets[r.giverId];
      pushLog(room, { type: 'system', text: `The room approved a word for ${target?.name}.` });
    } else {
      rejected += 1;
      delete room.pendingSecrets[r.giverId];
      pushLog(room, { type: 'system', text: `The room rejected ${target?.name}'s word (${yes} yes · ${no} no). They'll pick another.` });
    }
  }
  room.reviews = [];
  if (rejected === 0 && Object.keys(room.submittedSecrets).length >= online.length) {
    distributeCards(room);
    return;
  }
  room.phase = 'assigning';
  pushLog(room, {
    type: 'system',
    text: rejected > 0
      ? 'Some words were rejected — those players hand in another word.'
      : 'All words approved — sizing up the table…',
  });
}

function openReviewPhase(room) {
  room.reviews = Object.keys(room.pendingSecrets).map((giverId) => {
    const target = targetOf(room, giverId);
    return {
      id: `${giverId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      giverId,
      targetId: target?.id,
      word: room.pendingSecrets[giverId],
      votes: {},
    };
  });
  room.phase = 'review';
  pushLog(room, { type: 'system', text: 'Everyone handed in a word — the room reviews them for fairness.' });
  if (reviewBatchDone(room)) reviewBatchResolve(room);
}

function publicState(room, forId) {
  const revealAll = room.phase === 'reveal' || room.phase === 'over';
  const viewer = room.players.find((p) => p.id === forId);
  const hideSpectatorCards = viewer?.spec && !room.spectatorCardsVisible;
  const ownWordLetterPositions = room.secrets[forId]
    ? letterPositions(room.secrets[forId].word)
    : [];
  const now = Date.now();
  const order = roundOrder(room);
  const deal = {};
  const n = order.length;
  for (let i = 0; i < n; i++) {
    deal[order[i].id] = order[(i + 1) % n].id;
  }
  let poll = null;
  if (room.poll) {
    const votes = Object.values(room.poll.votes);
    const yes = votes.filter(Boolean).length;
    poll = {
      question: room.poll.question,
      askerId: room.poll.askerId,
      voters: votes.length,
      needed: onlineInOrder(room).filter((p) => p.id !== room.poll.askerId).length,
      myVote: room.poll.askerId === forId ? null : (forId in room.poll.votes ? room.poll.votes[forId] : null),
      openedAt: room.poll.openedAt,
    };
    if (forId !== room.poll.askerId) {
      poll.yesCount = yes;
      poll.noCount = votes.length - yes;
    }
  }

  const state = {
    type: 'state',
    code: room.code,
    chat: room.chat,
    gameMode: room.gameMode,
    blitzMinutes: room.blitzMinutes,
    category: room.category,
    categoryWords: room.category ? (CATEGORIES[room.category] || room.customCategories[room.category] || []) : [],
    categories: {
      all: Object.keys(CATEGORIES),
      custom: Object.keys(room.customCategories || {}),
      enabled: room.enabledCategories || Object.keys({ ...CATEGORIES, ...(room.customCategories || {}) }),
    },
    phase: room.phase,
    round: room.round,
    roundLimit: room.roundLimit,
    roomCodeHidden: room.roomCodeHidden,
    closedToNewPlayers: room.closedToNewPlayers,
    log: room.log.filter((entry) =>
      (!entry.onlyId || entry.onlyId === forId) && (!entry.excludeId || entry.excludeId !== forId)),
    winnerId: room.winnerId,
    gameStartedAt: room.gameStartedAt,
    gameEndedAt: room.gameEndedAt,
    turnStats: room.turnStats,
    hostId: room.hostId,
    myIsLeader: viewer ? isLeader(room, viewer) : false,
    spectatorCardsVisible: !!room.spectatorCardsVisible,
    turnId: room.turnId,
    rotation: room.rotation,
    awaitingAnswer: !!room.poll,
    poll,
    submittedCount: onlineInOrder(room).filter((p) => p.id in room.submittedSecrets).length,
    pendingCount: onlineInOrder(room).filter((p) => p.id in room.pendingSecrets).length,
    readyCount: room.phase === 'lobby' ? onlineInOrder(room).filter((p) => p.id in room.ready).length : 0,
    readyNeeded: room.phase === 'lobby' ? onlineInOrder(room).length : 0,
    myReady: room.phase === 'lobby' && (forId in room.ready),
    mySubmitted: forId in room.submittedSecrets,
    myPending: forId in room.pendingSecrets,
    reviews: room.reviews.map((r) => {
      const voters = onlineInOrder(room).filter((p) => p.id !== r.giverId && p.id !== r.targetId);
      const iAmTarget = r.targetId === forId;
      return {
        id: r.id,
        giverId: r.giverId,
        targetId: r.targetId,
        word: iAmTarget ? null : r.word,
        votersOut: voters.length,
        voted: voters.filter((v) => v.id in r.votes).length,
        myVote: forId in r.votes ? r.votes[forId] : null,
        iAmGiver: r.giverId === forId,
        iAmTarget,
        canVote: !iAmTarget && r.giverId !== forId,
      };
    }),
    players: room.players.map((p) => {
      const s = room.secrets[p.id];
      const revealMine = p.id === forId && s?.resolved;
      const visible = s && !hideSpectatorCards && (revealAll || p.id !== forId || revealMine);
      return {
        id: p.id,
        name: p.name,
        score: p.score,
        online: isOnline(p),
        spec: !!p.spec,
        timeRemainingMs: room.gameMode === 'blitz'
          ? Math.max(0, (room.blitzRemainingMs[p.id] ?? room.blitzMinutes * 60_000)
            - (room.phase === 'questioning' && room.turnId === p.id && room.turnStartedAt != null
              ? now - room.turnStartedAt
              : 0))
          : null,
        timedOut: !!s?.timedOut,
        card: s ? (visible ? s.word : null) : null,
        giverId: s ? s.giverId : null,
        resolved: s ? s.resolved : false,
      };
    }),
    myHasCard: !!room.secrets[forId],
    myTargetId: deal[forId] ?? null,
    myPrivateReveals: (room.privateReveals[forId] || []).map((reveal) => ({
      ...reveal,
      letterIndex: ownWordLetterPositions.indexOf(reveal.index),
    })),
    myOwnerReveals: room.ownerReveals[forId] || [],
    myWordLetterCount: ownWordLetterPositions.length,
    myPowerupsUsed: room.powerupsUsed[forId] || { stealTime: false, bonusTime: false },
  };

  return state;
}

function broadcast(room) {
  for (const p of room.players) {
    if (isOnline(p)) {
      p.ws.send(JSON.stringify(publicState(room, p.id)));
    }
  }
}

function broadcastSound(room, sound) {
  for (const p of room.players) {
    if (isOnline(p)) sendTo(p.ws, { type: 'sound', sound });
  }
}

function sendTo(ws, obj) {
  ws.send(JSON.stringify(obj));
}

function pushLog(room, entry) {
  room.log.push(entry);
}

function removePlayer(room, target, departureText, restartText) {
  const wasActive = !target.spec;
  room.players = room.players.filter((p) => p !== target);
  room.leaders = (room.leaders || [room.hostId]).filter((id) => id !== target.id);
  delete room.ready[target.id];
  delete room.submittedSecrets[target.id];
  delete room.pendingSecrets[target.id];
  delete room.secrets[target.id];
  delete room.turnStats[target.id];
  delete room.blitzRemainingMs[target.id];
  delete room.privateReveals[target.id];
  delete room.publicReveals[target.id];
  delete room.ownerReveals[target.id];
  delete room.powerupsUsed[target.id];
  room.reviews = room.reviews.filter((review) =>
    review.giverId !== target.id && review.targetId !== target.id);
  for (const review of room.reviews) delete review.votes[target.id];
  room.seatOrder = room.seatOrder?.filter((p) => p.id !== target.id) ?? null;
  if (room.turnId === target.id) room.turnId = null;
  if (room.poll) {
    if (room.poll.askerId === target.id) room.poll = null;
    else delete room.poll.votes[target.id];
  }
  if (room.hostId === target.id) {
    room.hostId = room.players.find(isOnline)?.id || room.players[0]?.id || null;
    if (room.hostId && !room.leaders.includes(room.hostId)) room.leaders.push(room.hostId);
  }
  if (room.winnerId === target.id) {
    room.winnerId = null;
    if (room.phase === 'over') room.phase = 'reveal';
  }

  pushLog(room, { type: 'system', text: departureText });
  if (room.players.length === 0) {
    rooms.delete(room.code);
    return false;
  }
  if (wasActive && ['assigning', 'review', 'questioning'].includes(room.phase)) {
    const online = onlineInOrder(room);
    if (online.length < 2) {
      room.phase = 'lobby';
      room.submittedSecrets = {};
      room.pendingSecrets = {};
      room.secrets = {};
      room.reviews = [];
      room.poll = null;
      room.ready = {};
      room.log = [];
      room.gameStartedAt = null;
      room.gameEndedAt = null;
      room.turnStartedAt = null;
      room.turnActionRecorded = false;
      room.turnStats = {};
      pushLog(room, { type: 'system', text: 'Not enough players. Waiting for more.' });
    } else {
      startAssignmentRound(room, restartText);
    }
  }
  return true;
}

function solveAward(room) {
  const n = onlineInOrder(room).length;
  const done = onlineInOrder(room).filter((p) => room.secrets[p.id]?.resolved).length;
  return Math.max(0, n - 1 - done);
}

function activeRoundPlayers(room) {
  return onlineInOrder(room).filter((p) => {
    const secret = room.secrets[p.id];
    return secret && !secret.resolved && !secret.timedOut;
  });
}

function beginTurn(room, playerId) {
  room.turnId = playerId;
  room.turnStartedAt = Date.now();
  room.turnActionRecorded = false;
}

function turnStatsFor(room, playerId) {
  if (!room.turnStats[playerId]) {
    room.turnStats[playerId] = {
      turns: 0,
      totalMs: 0,
      lastMs: 0,
      maxMs: 0,
      questionPresses: 0,
      guessPresses: 0,
    };
  }
  return room.turnStats[playerId];
}

function recordTurnDuration(room, playerId) {
  if (room.turnId !== playerId || room.turnStartedAt == null || room.turnActionRecorded) return;
  const durationMs = Math.max(0, Date.now() - room.turnStartedAt);
  if (room.gameMode === 'blitz') {
    const remaining = room.blitzRemainingMs[playerId] ?? room.blitzMinutes * 60_000;
    room.blitzRemainingMs[playerId] = Math.max(0, remaining - durationMs);
  }
  const stats = turnStatsFor(room, playerId);
  stats.turns += 1;
  stats.totalMs += durationMs;
  stats.lastMs = durationMs;
  stats.maxMs = Math.max(stats.maxMs, durationMs);
  room.turnActionRecorded = true;
}

function expireBlitzTurn(room, now = Date.now()) {
  if (room.gameMode !== 'blitz' || room.phase !== 'questioning'
    || room.turnId == null || room.turnStartedAt == null || room.turnActionRecorded) return false;
  const playerId = room.turnId;
  const remaining = room.blitzRemainingMs[playerId] ?? room.blitzMinutes * 60_000;
  if (now - room.turnStartedAt < remaining) return false;

  const player = room.players.find((p) => p.id === playerId);
  const secret = room.secrets[playerId];
  if (!player || !secret || secret.resolved || secret.timedOut) return false;
  recordTurnDuration(room, playerId);
  secret.timedOut = true;
  const award = room.blitzTimeoutCount;
  room.blitzTimeoutCount += 1;
  player.score += award;
  room.poll = null;
  pushLog(room, {
    type: 'system',
    text: `${player.name} ran out of time and earned ${award} point${award === 1 ? '' : 's'}.`,
  });
  if (activeRoundPlayers(room).length === 0) endRound(room);
  else advanceTurn(room);
  return true;
}

function advanceTurn(room) {
  if (room.turnId != null) recordTurnDuration(room, room.turnId);
  const order = roundOrder(room);
  if (order.length === 0) {
    room.turnId = null;
    room.turnStartedAt = null;
    room.turnActionRecorded = false;
    return;
  }
  if (room.turnId == null) {
    beginTurn(room, order[0].id);
    return;
  }
  const idx = order.findIndex((p) => p.id === room.turnId);
  const n = order.length;
  for (let k = 1; k <= n; k++) {
    const nextIdx = (idx + k + n) % n;
    const next = order[nextIdx];
    if (!room.secrets[next.id]?.resolved && !room.secrets[next.id]?.timedOut) {
      if (idx >= 0 && nextIdx <= idx) room.rotation += 1;
      beginTurn(room, next.id);
      return;
    }
  }
  room.turnId = null;
  room.turnStartedAt = null;
  room.turnActionRecorded = false;
}

function resolvePlayer(room, receiver) {
  const secret = room.secrets[receiver.id];
  const award = solveAward(room) + (room.gameMode === 'blitz' ? 1 : 0);
  secret.resolved = true;
  receiver.score += award;
  const giver = room.players.find((p) => p.id === secret.giverId);
  pushLog(room, {
    type: 'win',
    text: `${receiver.name} guessed "${secret.word}" (given by ${giver.name}) — worth ${award} point${award === 1 ? '' : 's'}.`,
  });
}

function endRound(room) {
  room.turnId = null;
  room.turnStartedAt = null;
  room.turnActionRecorded = false;
  for (const p of onlineInOrder(room)) {
    const giver = room.players.find((g) => g.id === room.secrets[p.id].giverId);
    pushLog(room, {
      type: 'sys',
      text: `${p.name}${room.secrets[p.id].resolved ? ' solved' : room.secrets[p.id].timedOut ? ' timed out on' : ' revealed (last one left)'} "${room.secrets[p.id].word}" (given by ${giver.name}).`,
    });
  }
  if (room.roundLimit !== null && room.round >= room.roundLimit) {
    const players = onlineInOrder(room);
    const highScore = Math.max(...players.map((p) => p.score));
    const leaders = players.filter((p) => p.score === highScore);
    room.winnerId = leaders.length === 1 ? leaders[0].id : null;
    room.phase = 'over';
    room.gameEndedAt = Date.now();
  } else {
    room.phase = 'reveal';
  }
}

function closePoll(room) {
  const p = room.poll;
  const votes = Object.values(p.votes);
  const yes = votes.filter(Boolean).length;
  const no = votes.length - yes;
  const result = yes > no ? true : no > yes ? false : Math.random() < 0.5;
  room.poll = null;
  pushLog(room, { type: 'poll', askerId: p.askerId, yes: result, yesCount: yes, noCount: no });
  advanceTurn(room);
}

function startAssignmentRound(room, msg) {
  const prevCategory = room.category;
  for (const p of room.players) p.spec = false;
  room.round += 1;
  room.rotation = 1;
  room.category = pickCategory(prevCategory, room);
  room.submittedSecrets = {};
  room.pendingSecrets = {};
  room.secrets = {};
  room.reviews = [];
  room.poll = null;
  room.log = [];
  room.winnerId = null;
  room.turnId = null;
  room.turnStartedAt = null;
  room.turnActionRecorded = false;
  const online = onlineInOrder(room);
  room.blitzRemainingMs = Object.fromEntries(online.map((p) => [p.id, room.blitzMinutes * 60_000]));
  room.blitzTimeoutCount = 0;
  room.privateReveals = {};
  room.publicReveals = {};
  room.ownerReveals = {};
  room.powerupsUsed = Object.fromEntries(online.map((p) => [p.id, { stealTime: false, bonusTime: false }]));
  let order = shuffle([...online]);
  if (room.prevCycle && online.length > 2) {
    for (let t = 0; t < 30 && cycleKey(order) === room.prevCycle; t++) {
      order = shuffle([...online]);
    }
  }
  room.seatOrder = order;
  room.prevCycle = cycleKey(order);
  room.phase = 'assigning';
  pushLog(room, {
    type: 'system',
    text: msg || (room.category
      ? `Round ${room.round} — category: ${room.category}. Give a word from it to another player.`
      : `Round ${room.round}: give a word to another player.`),
  });
}

function distributeCards(room) {
  const order = roundOrder(room);
  const n = order.length;
  room.secrets = {};
  for (let i = 0; i < n; i++) {
    const receiver = order[i];
    const giver = order[(i + n - 1) % n];
    room.secrets[receiver.id] = { word: room.submittedSecrets[giver.id], giverId: giver.id, resolved: false };
  }
  room.submittedSecrets = {};
  room.pendingSecrets = {};
  room.reviews = [];
  room.phase = 'questioning';
  room.poll = null;
  beginTurn(room, order[0].id);
  pushLog(room, { type: 'system', text: `Words handed out — each of you is guessing the word someone gave you. ${order[0].name} asks first.` });
}

const httpServer = http.createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent((req.url || '/').split('?')[0]);
    const soundRequest = pathname.startsWith('/sounds/');
    const root = path.join(__dirname, soundRequest ? 'sounds' : 'public');
    const rel = soundRequest
      ? pathname.slice('/sounds/'.length)
      : pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const file = path.normalize(path.join(root, rel));
    if (!file.startsWith(root + path.sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
});

const wss = new WebSocketServer({ server: httpServer });

setInterval(() => {
  for (const room of rooms.values()) {
    if (expireBlitzTurn(room)) broadcast(room);
  }
}, 100);

wss.on('connection', (ws) => {
  sendTo(ws, { type: 'meta', categories: Object.keys(CATEGORIES) });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    const activeRoom = findRoom(ws);
    if (activeRoom && expireBlitzTurn(activeRoom)) broadcast(activeRoom);

    switch (msg.type) {
      case 'create': {
        const name = String(msg.name || '').trim().slice(0, 20);
        if (!name) return sendTo(ws, { type: 'error', message: 'Enter a name.' });
        const player = { id: crypto.randomUUID(), resumeToken: crypto.randomUUID(), name, score: 0, ws };
        const room = {
          code: randomCode(),
          chat: msg.chat === 'voice' ? 'voice' : 'text',
          gameMode: 'standard',
          blitzMinutes: 5,
          players: [player],
          phase: 'lobby',
          round: 0,
          roundLimit: 3,
          roomCodeHidden: false,
          closedToNewPlayers: false,
          rotation: 0,
          log: [],
          winnerId: null,
          turnId: null,
          seatOrder: null,
          prevCycle: null,
          ready: {},
          hostId: player.id,
          leaders: [player.id],
          spectatorCardsVisible: false,
          customCategories: {},
          enabledCategories: Array.isArray(msg.categories) ? msg.categories.filter((c) => typeof c === 'string') : null,
          poll: null,
          category: null,
          gameStartedAt: null,
          gameEndedAt: null,
          turnStartedAt: null,
          turnActionRecorded: false,
          blitzRemainingMs: {},
          blitzTimeoutCount: 0,
          privateReveals: {},
          publicReveals: {},
          ownerReveals: {},
          powerupsUsed: {},
          turnStats: {},
          submittedSecrets: {},
          pendingSecrets: {},
          secrets: {},
          reviews: [],
        };
        rooms.set(room.code, room);
        sendTo(ws, { type: 'joined', id: player.id, resumeToken: player.resumeToken });
        sendTo(ws, publicState(room, player.id));
        break;
      }

      case 'join': {
        const name = String(msg.name || '').trim().slice(0, 20);
        const code = String(msg.code || '').trim().toUpperCase();
        const resumeToken = String(msg.resumeToken || '').trim();
        const room = rooms.get(code);
        if (!name) return sendTo(ws, { type: 'error', message: 'Enter a name.' });
        if (!room) return sendTo(ws, { type: 'error', message: 'No room with that code.' });
        const returningPlayer = room.players.find((p) =>
          (resumeToken && p.resumeToken === resumeToken)
          || (!room.closedToNewPlayers && !isOnline(p) && p.name.toLowerCase() === name.toLowerCase()));
        if (returningPlayer) {
          if (returningPlayer.ws !== ws && returningPlayer.ws.readyState === 1) {
            returningPlayer.ws.close();
          }
          returningPlayer.ws = ws;
          pushLog(room, { type: 'system', text: `${returningPlayer.name} rejoined.` });
          sendTo(ws, { type: 'joined', id: returningPlayer.id, resumeToken: returningPlayer.resumeToken });
          broadcast(room);
          break;
        }
        if (room.closedToNewPlayers) {
          return sendTo(ws, { type: 'error', message: 'This room is closed to new players.' });
        }
        const asPlayer = room.phase === 'lobby';
        if (asPlayer && room.players.filter((p) => !p.spec).length >= 4) {
          return sendTo(ws, { type: 'error', message: 'Room is full (max 4 players).' });
        }
        const player = { id: crypto.randomUUID(), resumeToken: crypto.randomUUID(), name, score: 0, ws, spec: !asPlayer };
        room.players.push(player);
        pushLog(room, { type: 'system', text: asPlayer ? `${name} joined.` : `${name} joined — watching and in next round.` });
        sendTo(ws, { type: 'joined', id: player.id, resumeToken: player.resumeToken });
        broadcast(room);
        break;
      }

      case 'ready': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (room.phase !== 'lobby') return sendTo(ws, { type: 'error', message: 'Game already started.' });
        if (player.spec) return sendTo(ws, { type: 'error', message: 'Spectators can\u0027t ready up.' });
        if (player.id in room.ready) delete room.ready[player.id];
        else room.ready[player.id] = true;
        broadcast(room);
        break;
      }

      case 'leave': {
        const room = findRoom(ws);
        const player = room ? playerOf(room, ws) : null;
        if (!room || !player) return sendTo(ws, { type: 'error', message: 'You are not in a room.' });
        sendTo(ws, { type: 'left' });
        if (removePlayer(room, player, `${player.name} left the room.`, `${player.name} left — pick your cards again.`)) broadcast(room);
        break;
      }

      case 'start': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (room.phase !== 'lobby') return sendTo(ws, { type: 'error', message: 'Game already started.' });
        if (player.id !== room.hostId) return sendTo(ws, { type: 'error', message: 'Only the room host can start.' });
        const online = onlineInOrder(room);
        if (online.length < 2) return sendTo(ws, { type: 'error', message: 'Need at least 2 players.' });
        if (!online.every((p) => p.id in room.ready)) return sendTo(ws, { type: 'error', message: 'Wait until everyone is ready.' });
        room.gameStartedAt = Date.now();
        room.gameEndedAt = null;
        room.turnStats = {};
        startAssignmentRound(room);
        broadcast(room);
        break;
      }

      case 'set-secret': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (player.spec) return sendTo(ws, { type: 'error', message: 'Spectators join in the next round.' });
        if (room.phase !== 'assigning') return sendTo(ws, { type: 'error', message: 'Not choosing secrets right now.' });
        if (player.id in room.pendingSecrets || player.id in room.submittedSecrets) {
          return sendTo(ws, { type: 'error', message: 'Already handed in. Waiting for everyone else.' });
        }
        const secret = String(msg.secret || '').trim().slice(0, 60);
        if (!secret) return sendTo(ws, { type: 'error', message: 'Enter a secret.' });
        const target = targetOf(room, player.id);
        if (!target) return sendTo(ws, { type: 'error', message: 'No target to give a word to.' });
        room.pendingSecrets[player.id] = secret;
        pushLog(room, { type: 'system', text: `${player.name} handed in a word for ${target.name}.` });
        const online = onlineInOrder(room);
        const covered = online.filter((p) => (p.id in room.pendingSecrets) || (p.id in room.submittedSecrets));
        if (covered.length >= online.length) openReviewPhase(room);
        broadcast(room);
        break;
      }

      case 'review-vote': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (room.phase !== 'review') return sendTo(ws, { type: 'error', message: 'No words are being reviewed.' });
        if (player.spec) return sendTo(ws, { type: 'error', message: 'Spectators join in the next round.' });
        const review = room.reviews.find((r) => r.id === msg.id);
        if (!review) return sendTo(ws, { type: 'error', message: 'That review is already closed.' });
        if (player.id === review.giverId || player.id === review.targetId) return sendTo(ws, { type: 'error', message: 'You can\u0027t review that word.' });
        if (player.id in review.votes) return sendTo(ws, { type: 'error', message: 'You already voted on that word.' });
        review.votes[player.id] = !!msg.yes;
        if (reviewBatchDone(room)) reviewBatchResolve(room);
        broadcast(room);
        break;
      }

      case 'turn-choice': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (room.phase !== 'questioning') return sendTo(ws, { type: 'error', message: 'Turn choices are only available during the question round.' });
        if (player.spec) return sendTo(ws, { type: 'error', message: 'Spectators join in the next round.' });
        if (player.id !== room.turnId) return sendTo(ws, { type: 'error', message: 'Not your turn.' });
        if (msg.choice !== 'question' && msg.choice !== 'guess') {
          return sendTo(ws, { type: 'error', message: 'Choose Question or Guess.' });
        }
        const stats = turnStatsFor(room, player.id);
        stats[msg.choice === 'question' ? 'questionPresses' : 'guessPresses'] += 1;
        break;
      }

      case 'question': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (room.phase !== 'questioning') return sendTo(ws, { type: 'error', message: 'Not taking questions.' });
        if (player.spec) return sendTo(ws, { type: 'error', message: 'Spectators join in the next round.' });
        const my = room.secrets[player.id];
        if (!my) return sendTo(ws, { type: 'error', message: 'You have no card.' });
        if (my.resolved) return sendTo(ws, { type: 'error', message: 'Your card is already solved.' });
        if (room.poll) return sendTo(ws, { type: 'error', message: 'Wait for the current poll to close.' });
        if (player.id !== room.turnId) return sendTo(ws, { type: 'error', message: 'Not your turn.' });
        const text = room.chat === 'voice' ? '(over voice chat)' : String(msg.text || '').trim().slice(0, 120);
        if (!text) return sendTo(ws, { type: 'error', message: 'Enter a question.' });
        pushLog(room, { type: 'q', who: player.id, text });
        room.poll = { askerId: player.id, question: text, votes: {}, openedAt: Date.now() };
        broadcast(room);
        break;
      }

      case 'powerup': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (room.gameMode !== 'blitz' || room.phase !== 'questioning') {
          return sendTo(ws, { type: 'error', message: 'Powerups are only available during a Blitz question round.' });
        }
        if (player.spec) return sendTo(ws, { type: 'error', message: 'Spectators can’t use powerups.' });
        const secret = room.secrets[player.id];
        if (!secret || secret.resolved || secret.timedOut) {
          return sendTo(ws, { type: 'error', message: 'Powerups are available until your word is solved or your time runs out.' });
        }

        const now = Date.now();
        const currentTime = currentBlitzTime(room, player.id, now);
        if (currentTime <= 0) return sendTo(ws, { type: 'error', message: 'You have no time left to use a powerup.' });
        const usage = room.powerupsUsed[player.id] || { stealTime: false, bonusTime: false };
        room.powerupsUsed[player.id] = usage;
        if (usage.bonusTime) {
          return sendTo(ws, { type: 'error', message: 'You already used time recharge; you cannot use more powerups this round.' });
        }

        if (msg.powerup === 'reveal-letter') {
          const ownReveals = room.privateReveals[player.id] || [];
          const letterCount = letterPositions(secret.word).length;
          const revealed = chooseLetters(secret.word, ownReveals, 1);
          if (!revealed.length) {
            return sendTo(ws, { type: 'error', message: 'There are no unrevealed letters left in your word.' });
          }
          const revealPercent = Math.floor((100 / letterCount) * 10) / 10;
          const singleRevealCost = Math.ceil(currentTime * revealPercent / 100);
          const flatMaxTimeCost = Math.ceil(room.blitzMinutes * 60_000 * 0.1);
          const cost = singleRevealCost * 2 + flatMaxTimeCost;
          if (cost >= currentTime) return sendTo(ws, { type: 'error', message: 'Not enough time remains to reveal a letter.' });
          setBlitzTime(room, player.id, currentTime - cost, now);
          room.privateReveals[player.id] = [...ownReveals, ...revealed];
          pushLog(room, {
            type: 'powerup',
            text: `You revealed ${describeLetters(revealed)} of your word. Some of your remaining time was used.`,
            onlyId: player.id,
          });
        } else if (msg.powerup === 'steal-time') {
          if (usage.stealTime) return sendTo(ws, { type: 'error', message: 'You already used time theft this round.' });
          const target = room.players.find((p) => p.id === msg.targetId);
          const targetSecret = target && room.secrets[target.id];
          if (!target || target.id === player.id || target.spec || !targetSecret
            || targetSecret.resolved || targetSecret.timedOut || !isOnline(target)) {
            return sendTo(ws, { type: 'error', message: 'Choose an active opponent.' });
          }
          const publicReveals = room.publicReveals[target.id] || [];
          const revealed = chooseLetters(targetSecret.word, publicReveals, 2);
          if (!revealed.length) {
            return sendTo(ws, { type: 'error', message: 'There are no unrevealed letters left in that word.' });
          }
          const targetTime = currentBlitzTime(room, target.id, now);
          if (targetTime <= 0) return sendTo(ws, { type: 'error', message: 'That player has no time left.' });
          const cost = Math.ceil(currentTime * 0.1);
          const taken = Math.ceil(targetTime * 0.2);
          if (cost >= currentTime) return sendTo(ws, { type: 'error', message: 'Not enough time remains to use time theft.' });
          setBlitzTime(room, player.id, currentTime - cost, now);
          setBlitzTime(room, target.id, targetTime - taken, now);
          room.publicReveals[target.id] = [...publicReveals, ...revealed];
          const targetLetterPositions = letterPositions(targetSecret.word);
          const ownerReveals = revealed.map(({ index, letter }) => ({
            index: targetLetterPositions.indexOf(index),
            letter,
          }));
          room.ownerReveals[target.id] = [...(room.ownerReveals[target.id] || []), ...ownerReveals];
          usage.stealTime = true;
          pushLog(room, {
            type: 'powerup',
            text: `${player.name} took 20% of ${target.name}'s remaining time and revealed ${describeLetters(revealed)} of ${target.name}'s word to everyone else.`,
            excludeId: target.id,
          });
          pushLog(room, {
            type: 'powerup',
            text: `${player.name} took 20% of your remaining time. Letters from your word are shown beside your name.`,
            onlyId: target.id,
          });
        } else if (msg.powerup === 'bonus-time') {
          if (usage.bonusTime) return sendTo(ws, { type: 'error', message: 'You already used the time boost this round.' });
          const reveals = onlineInOrder(room).flatMap((target) => {
            const targetSecret = room.secrets[target.id];
            if (!targetSecret) return [];
            const previous = room.publicReveals[target.id] || [];
            const revealed = chooseLetters(targetSecret.word, previous, 2);
            return revealed.length ? [{ target, previous, revealed }] : [];
          });
          if (!reveals.length) {
            return sendTo(ws, { type: 'error', message: 'There are no unrevealed letters left to reveal.' });
          }
          const bonus = Math.floor(room.blitzMinutes * 60_000 * 0.3);
          setBlitzTime(room, player.id, currentTime + bonus, now);
          usage.bonusTime = true;
          for (const { target, previous, revealed } of reveals) {
            room.publicReveals[target.id] = [...previous, ...revealed];
            const targetLetterPositions = letterPositions(room.secrets[target.id].word);
            const ownerReveals = revealed.map(({ index, letter }) => ({
              index: targetLetterPositions.indexOf(index),
              letter,
            }));
            room.ownerReveals[target.id] = [...(room.ownerReveals[target.id] || []), ...ownerReveals];
            pushLog(room, {
              type: 'powerup',
              text: `${player.name} gained 30% more time and revealed ${describeLetters(revealed)} of ${target.name}'s word to everyone except ${target.name}.`,
              excludeId: target.id,
            });
          }
        } else {
          return sendTo(ws, { type: 'error', message: 'Choose a valid powerup.' });
        }
        broadcastSound(room, 'powerup');
        broadcast(room);
        break;
      }

      case 'guess': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (room.phase !== 'questioning') return sendTo(ws, { type: 'error', message: 'Not taking guesses.' });
        if (player.spec) return sendTo(ws, { type: 'error', message: 'Spectators join in the next round.' });
        const my = room.secrets[player.id];
        if (!my) return sendTo(ws, { type: 'error', message: 'You have no card.' });
        if (my.resolved) return sendTo(ws, { type: 'error', message: 'Your card is already solved.' });
        if (room.poll) return sendTo(ws, { type: 'error', message: 'Wait for the current poll to close.' });
        if (player.id !== room.turnId) return sendTo(ws, { type: 'error', message: 'Not your turn.' });
        const guess = String(msg.guess || '').trim().slice(0, 120);
        if (!guess) return sendTo(ws, { type: 'error', message: 'Enter a guess.' });
        recordTurnDuration(room, player.id);
        if (isSolve(guess, my.word)) {
          resolvePlayer(room, player);
          const left = onlineInOrder(room).filter((p) => !room.secrets[p.id]?.resolved).length;
          if (room.gameMode === 'blitz' ? activeRoundPlayers(room).length === 0 : left <= 1) endRound(room);
          else advanceTurn(room);
        } else {
          pushLog(room, { type: 'guess', who: player.id, text: guess });
          advanceTurn(room);
        }
        broadcast(room);
        break;
      }

      case 'skip': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (room.phase !== 'questioning' || !room.poll) return sendTo(ws, { type: 'error', message: 'No poll is open.' });
        if (player.spec) return sendTo(ws, { type: 'error', message: 'Spectators join in the next round.' });
        if (player.id !== room.poll.askerId) return sendTo(ws, { type: 'error', message: 'Only the asker can skip their poll.' });
        if (Date.now() - room.poll.openedAt < 10000) {
          return sendTo(ws, { type: 'error', message: 'The poll needs 10 seconds before it can be skipped.' });
        }
        room.poll = null;
        pushLog(room, { type: 'system', text: `${player.name} skipped their question.` });
        advanceTurn(room);
        broadcast(room);
        break;
      }

      case 'vote': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (room.phase !== 'questioning' || !room.poll) return sendTo(ws, { type: 'error', message: 'No poll is open.' });
        if (player.spec) return sendTo(ws, { type: 'error', message: 'Spectators join in the next round.' });
        if (player.id === room.poll.askerId) return sendTo(ws, { type: 'error', message: 'You are the one asking.' });
        if (player.id in room.poll.votes) return sendTo(ws, { type: 'error', message: 'You already voted.' });
        room.poll.votes[player.id] = !!msg.yes;
        const viewers = onlineInOrder(room).filter((p) => p.id !== room.poll.askerId);
        if (viewers.every((v) => v.id in room.poll.votes)) closePoll(room);
        broadcast(room);
        break;
      }

      case 'next-round': {
        const room = findRoom(ws);
        if (!room) return;
        if (room.phase !== 'reveal') return;
        startAssignmentRound(room);
        broadcast(room);
        break;
      }

      case 'dev-shuffle': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player || !isLeader(room, player)) return sendTo(ws, { type: 'error', message: 'Only a room leader can use dev commands.' });
        if (room.phase !== 'assigning') return sendTo(ws, { type: 'error', message: 'Only shuffle at the start of a round.' });
        if (Object.keys(room.pendingSecrets).length > 0 || Object.keys(room.submittedSecrets).length > 0) {
          return sendTo(ws, { type: 'error', message: 'Wait until everyone picks a word before shuffling.' });
        }
        room.seatOrder = shuffle(onlineInOrder(room));
        pushLog(room, { type: 'system', text: 'Dev: shuffled the table order.' });
        broadcast(room);
        break;
      }

      case 'dev-eye': {
        const room = findRoom(ws);
        const player = room ? playerOf(room, ws) : null;
        if (!player || !isLeader(room, player)) return sendTo(ws, { type: 'error', message: 'Only a room leader can use dev commands.' });
        const secret = room.secrets[player.id];
        sendTo(ws, {
          type: 'eye',
          word: secret ? secret.word : null,
          giverId: secret ? secret.giverId : null,
          phase: room.phase,
        });
        break;
      }

      case 'dev-category': {
        const room = findRoom(ws);
        const player = room ? playerOf(room, ws) : null;
        const requested = String(msg.name || '').trim();
        if (!player || !isLeader(room, player)) return sendTo(ws, { type: 'error', message: 'Only a room leader can use dev commands.' });
        if (room.phase !== 'assigning') {
          return sendTo(ws, { type: 'error', message: 'Set the category during secret assignment.' });
        }
        if (Object.keys(room.pendingSecrets).length || Object.keys(room.submittedSecrets).length) {
          return sendTo(ws, { type: 'error', message: 'The category can only be changed before anyone submits a word.' });
        }
        const category = [...Object.keys(CATEGORIES), ...Object.keys(room.customCategories)]
          .find((name) => name.toLowerCase() === requested.toLowerCase());
        if (!category) {
          return sendTo(ws, { type: 'error', message: `No category named "${requested}" exists.` });
        }
        room.category = category;
        pushLog(room, { type: 'system', text: `${player.name} set the category to ${category}.` });
        sendTo(ws, { type: 'dev-result', message: `Category set to ${category}.` });
        broadcast(room);
        break;
      }

      case 'dev-give-word': {
        const room = findRoom(ws);
        const player = room ? playerOf(room, ws) : null;
        const name = String(msg.name || '').trim();
        const word = String(msg.word || '').trim().slice(0, 60);
        if (!player || !isLeader(room, player)) return sendTo(ws, { type: 'error', message: 'Only a room leader can use dev commands.' });
        if (room.phase !== 'questioning') {
          return sendTo(ws, { type: 'error', message: 'A spectator can only join as a player while a round is being played.' });
        }
        if (!name) return sendTo(ws, { type: 'error', message: 'Enter the spectator name.' });
        if (!word) return sendTo(ws, { type: 'error', message: 'Enter a word to give the spectator.' });
        const target = room.players.find((p) => p.name.toLowerCase() === name.toLowerCase());
        if (!target) return sendTo(ws, { type: 'error', message: `No player named "${name}" is in this room.` });
        if (!target.spec) return sendTo(ws, { type: 'error', message: `${target.name} is not a spectator.` });

        const order = room.seatOrder ? [...room.seatOrder] : [...roundOrder(room)];
        target.spec = false;
        order.push(target);
        room.seatOrder = order;
        room.secrets[target.id] = { word, giverId: player.id, resolved: false };
        if (room.gameMode === 'blitz') {
          room.blitzRemainingMs[target.id] = room.blitzMinutes * 60_000;
          room.powerupsUsed[target.id] = { stealTime: false, bonusTime: false };
          room.privateReveals[target.id] = [];
          room.publicReveals[target.id] = [];
          room.ownerReveals[target.id] = [];
        }
        pushLog(room, { type: 'system', text: `${player.name} brought ${target.name} into the game.` });
        sendTo(ws, { type: 'dev-result', message: `${target.name} is now playing and has a word to guess.` });
        broadcast(room);
        break;
      }

      case 'dev-leader': {
        const room = findRoom(ws);
        const player = room ? playerOf(room, ws) : null;
        const name = String(msg.name || '').trim();
        if (!player || !isLeader(room, player)) return sendTo(ws, { type: 'error', message: 'Only a room leader can promote players.' });
        if (!name) return sendTo(ws, { type: 'error', message: 'Enter a player name to promote.' });
        const target = room.players.find((p) => p.name.toLowerCase() === name.toLowerCase());
        if (!target) return sendTo(ws, { type: 'error', message: `No player named "${name}" is in this room.` });
        if (isLeader(room, target)) return sendTo(ws, { type: 'dev-result', message: `${target.name} is already a leader.` });

        room.leaders = [...(room.leaders || [room.hostId]), target.id];
        room.hostId = target.id;
        pushLog(room, { type: 'system', text: `${target.name} was promoted to room leader.` });
        sendTo(ws, { type: 'dev-result', message: `${target.name} is now a leader with host and dev commands.` });
        broadcast(room);
        break;
      }

      case 'dev-kick': {
        const room = findRoom(ws);
        const player = room ? playerOf(room, ws) : null;
        const name = String(msg.name || '').trim();
        if (!player || !isLeader(room, player)) return sendTo(ws, { type: 'error', message: 'Only a room leader can use dev commands.' });
        if (!name) return sendTo(ws, { type: 'error', message: 'Enter a player name to kick.' });
        const target = room.players.find((p) => p.name.toLowerCase() === name.toLowerCase());
        if (!target) return sendTo(ws, { type: 'error', message: `No player named "${name}" is in this room.` });

        if (isOnline(target)) {
          sendTo(target.ws, { type: 'kicked', message: `You were kicked from room ${room.code}.` });
        }
        sendTo(ws, { type: 'dev-result', message: `Kicked ${target.name}.` });
        if (removePlayer(room, target, `${target.name} was kicked.`, `${target.name} was kicked — pick your cards again.`)) broadcast(room);
        break;
      }

      case 'shuffle': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (room.phase !== 'assigning') return sendTo(ws, { type: 'error', message: 'Only shuffle at the start of a round.' });
        if (Object.keys(room.pendingSecrets).length > 0 || Object.keys(room.submittedSecrets).length > 0) {
          return sendTo(ws, { type: 'error', message: 'Wait until everyone picks a word before shuffling the theme.' });
        }
        const next = pickCategory(room.category, room);
        if (!next) return sendTo(ws, { type: 'error', message: 'No categories loaded.' });
        room.category = next;
        pushLog(room, { type: 'system', text: `${player.name} shuffled the theme to: ${room.category}.` });
        broadcast(room);
        break;
      }

      case 'set-filter': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (room.phase !== 'lobby') return sendTo(ws, { type: 'error', message: 'Settings only before the game starts.' });
        if (player.id !== room.hostId) return sendTo(ws, { type: 'error', message: 'Only the host can change settings.' });
        const known = { ...CATEGORIES, ...room.customCategories };
        const wanted = Array.isArray(msg.categories)
          ? msg.categories.filter((c) => typeof c === 'string' && known[c])
          : [];
        room.enabledCategories = [...new Set(wanted)];
        broadcast(room);
        break;
      }

      case 'add-category': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (room.phase !== 'lobby') return sendTo(ws, { type: 'error', message: 'Settings only before the game starts.' });
        if (player.id !== room.hostId) return sendTo(ws, { type: 'error', message: 'Only the host can change settings.' });
        const requested = Array.isArray(msg.names) ? msg.names : [msg.name];
        const names = [...new Set(requested
          .filter((name) => typeof name === 'string')
          .map((name) => name.trim())
          .filter(Boolean))];
        if (names.length === 0) return sendTo(ws, { type: 'error', message: 'Enter at least one category name.' });
        if (names.some((name) => name.length > 30)) {
          return sendTo(ws, { type: 'error', message: 'Each category name must be 30 characters or fewer.' });
        }
        const knownNames = new Set([...Object.keys(CATEGORIES), ...Object.keys(room.customCategories)].map((name) => name.toLowerCase()));
        const added = names.filter((name) => !knownNames.has(name.toLowerCase()));
        const duplicates = names.filter((name) => knownNames.has(name.toLowerCase()));
        for (const name of added) {
          room.customCategories[name] = [];
          if (room.enabledCategories) room.enabledCategories.push(name);
        }
        if (added.length) {
          pushLog(room, { type: 'system', text: `${player.name} added ${added.length === 1 ? 'a category' : `${added.length} categories`}: ${added.join(', ')}.` });
        }
        if (added.length || duplicates.length) {
          broadcast(room);
          sendTo(ws, {
            type: 'category-result',
            message: [
              added.length ? `Added: ${added.join(', ')}.` : '',
              duplicates.length ? `Already exists: ${duplicates.join(', ')}.` : '',
            ].filter(Boolean).join(' '),
          });
        }
        break;
      }

      case 'remove-category': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player) return;
        if (room.phase !== 'lobby') return sendTo(ws, { type: 'error', message: 'Settings only before the game starts.' });
        if (player.id !== room.hostId) return sendTo(ws, { type: 'error', message: 'Only the host can change settings.' });
        const name = String(msg.name || '').trim();
        if (!(name in room.customCategories)) {
          return sendTo(ws, { type: 'error', message: name in CATEGORIES ? 'Built-in categories can\u0027t be removed.' : 'No such custom category.' });
        }
        delete room.customCategories[name];
        if (room.enabledCategories) room.enabledCategories = room.enabledCategories.filter((n) => n !== name);
        broadcast(room);
        break;
      }

      case 'set-chat': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player || player.id !== room.hostId) return sendTo(ws, { type: 'error', message: 'Only the room host can change settings.' });
        if (room.phase !== 'lobby') return sendTo(ws, { type: 'error', message: 'Only changeable before the game starts.' });
        room.chat = msg.chat === 'voice' ? 'voice' : 'text';
        broadcast(room);
        break;
      }

      case 'set-game-mode': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player || player.id !== room.hostId) {
          return sendTo(ws, { type: 'error', message: 'Only the room host can change settings.' });
        }
        if (room.phase !== 'lobby') return sendTo(ws, { type: 'error', message: 'Game mode can only be changed before the game starts.' });
        if (msg.gameMode !== 'standard' && msg.gameMode !== 'blitz') {
          return sendTo(ws, { type: 'error', message: 'Choose Standard or Blitz.' });
        }
        room.gameMode = msg.gameMode;
        broadcast(room);
        break;
      }

      case 'set-blitz-minutes': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player || player.id !== room.hostId) {
          return sendTo(ws, { type: 'error', message: 'Only the room host can change settings.' });
        }
        if (room.phase !== 'lobby') return sendTo(ws, { type: 'error', message: 'Blitz time can only be changed before the game starts.' });
        const minutes = Number(msg.minutes);
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
          return sendTo(ws, { type: 'error', message: 'Choose a Blitz time between 1 and 60 minutes.' });
        }
        room.blitzMinutes = minutes;
        broadcast(room);
        break;
      }

      case 'set-round-limit': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player || player.id !== room.hostId) {
          return sendTo(ws, { type: 'error', message: 'Only the room host can change settings.' });
        }
        if (room.phase !== 'lobby') return sendTo(ws, { type: 'error', message: 'Round limit can only be changed before the game starts.' });
        const limit = msg.roundLimit === null ? null : Number(msg.roundLimit);
        if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 20)) {
          return sendTo(ws, { type: 'error', message: 'Choose a round limit between 1 and 20, or unlimited.' });
        }
        room.roundLimit = limit;
        broadcast(room);
        break;
      }

      case 'set-room-options': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player || player.id !== room.hostId) {
          return sendTo(ws, { type: 'error', message: 'Only the room host can change room options.' });
        }
        room.roomCodeHidden = !!msg.roomCodeHidden;
        room.closedToNewPlayers = !!msg.closedToNewPlayers;
        broadcast(room);
        break;
      }

      case 'set-spectator-visibility': {
        const room = findRoom(ws);
        if (!room) return;
        const player = playerOf(room, ws);
        if (!player || !isLeader(room, player)) {
          return sendTo(ws, { type: 'error', message: 'Only a room leader can change spectator card visibility.' });
        }
        room.spectatorCardsVisible = !!msg.visible;
        broadcast(room);
        break;
      }

      case 'restart': {
        const room = findRoom(ws);
        if (!room) return;
        if (room.phase !== 'over') return;
        for (const p of room.players) p.score = 0;
        room.round = 0;
        room.gameStartedAt = Date.now();
        room.gameEndedAt = null;
        room.turnStats = {};
        startAssignmentRound(room);
        broadcast(room);
        break;
      }
    }
  });

  ws.on('close', () => {
    const room = findRoom(ws);
    if (!room) return;
    const player = playerOf(room, ws);
    if (!player) return;

    pushLog(room, { type: 'system', text: `${player.name} disconnected.` });
    broadcast(room);
  });
});

function findRoom(ws) {
  for (const room of rooms.values()) {
    if (room.players.some((p) => p.ws === ws)) return room;
  }
  return null;
}

httpServer.listen(PORT, () => {
  console.log(`Guessing game running at http://localhost:${PORT}`);
});