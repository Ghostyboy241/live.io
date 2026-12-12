// live.io lobby server. Env: PORT (default 8080), REGION = I | F | A | C | L (lobby code prefix)
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const REGION = (process.env.REGION || 'L').toUpperCase().slice(0, 1);
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const FIELDS = ['x', 'y', 'pos', 'data1', 'data2', 'data3', 'data4', 'data5'];
const MAX_CUSTOM = 50;
const MAX_MSG_PER_SEC = 90;

const lobbies = new Map();
let nextId = 1;

// short-code registry for PC-hosted servers behind a Cloudflare tunnel: code -> { url, t }
const regs = new Map();
const TUNNEL_RE = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/;
const CODE_RE = /^[A-HJ-NP-Z2-9]{5}$/;
const REG_TTL = 10 * 60 * 1000;

const blank = () => { const o = {}; for (const f of FIELDS) o[f] = 0; return o; };
const clean = v => (typeof v === 'number' && isFinite(v)) ? v : String(v).slice(0, 20000);
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };

function makeCode() {
  for (;;) {
    let c = REGION;
    for (let i = 0; i < 4; i++) c += ALPHA[Math.floor(Math.random() * ALPHA.length)];
    if (!lobbies.has(c)) return c;
  }
}

function makeRegCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 5; i++) c += ALPHA[Math.floor(Math.random() * ALPHA.length)];
    if (!regs.has(c)) return c;
  }
}

function leave(ws) {
  const l = ws.lobby;
  if (!l) return;
  l.players[ws.slot - 1] = null;
  if (l.everFull) l.locked = true;
  const other = l.players[2 - ws.slot];
  if (other) send(other, { t: 'peer', present: false });
  else l.emptyAt = Date.now();
  ws.lobby = null;
  ws.slot = 0;
}

function enter(ws, l) {
  if (l.locked) return send(ws, { t: 'error', code: 'lobby closed' });
  if (l.players.indexOf(null) === -1) return send(ws, { t: 'error', code: 'lobby full' });
  leave(ws);
  const i = l.players.indexOf(null);
  l.players[i] = ws;
  l.emptyAt = 0;
  ws.lobby = l;
  ws.slot = i + 1;
  if (l.players.indexOf(null) === -1) l.everFull = true;
  const other = l.players[1 - i];
  send(ws, { t: 'joined', code: l.code, id: l.id, slot: ws.slot, peer: !!other, data: l.data, cdata: l.cdata });
  if (other) send(other, { t: 'peer', present: true });
}

// apply a {name: value} object of custom data to a player's store, returns what was applied
function applyCustom(l, slot, obj) {
  if (!obj || typeof obj !== 'object') return null;
  const store = l.cdata[slot - 1];
  const out = {};
  let n = 0;
  for (const k of Object.keys(obj)) {
    if (n++ >= MAX_CUSTOM) break;
    const key = k.slice(0, 40);
    if (!key) continue;
    if (!(key in store) && Object.keys(store).length >= MAX_CUSTOM) continue;
    const v = clean(obj[k]);
    store[key] = v;
    out[key] = v;
  }
  return Object.keys(out).length ? out : null;
}

const server = http.createServer((req, res) => {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const path = (req.url || '').split('?')[0];

  if (req.method === 'POST' && path === '/reg') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024) req.destroy(); });
    req.on('end', () => {
      let j = null;
      try { j = JSON.parse(body); } catch (e) {}
      const url = j && String(j.url || '').replace(/\/+$/, '');
      if (!url || !TUNNEL_RE.test(url)) { res.writeHead(400); return res.end('bad url'); }
      let code = j.code && CODE_RE.test(String(j.code)) ? String(j.code) : null;
      if (code && regs.has(code) && regs.get(code).url !== url) code = null;
      if (!code) {
        if (regs.size >= 500) { res.writeHead(503); return res.end('full'); }
        code = makeRegCode();
      }
      regs.set(code, { url, t: Date.now() });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code }));
    });
    return;
  }

  if (req.method === 'GET' && path.startsWith('/r/')) {
    const e = regs.get(path.slice(3).toUpperCase());
    if (!e) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ url: e.url }));
  }

  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('live.io ' + REGION + ' lobbies=' + lobbies.size);
});
const wss = new WebSocketServer({ server, maxPayload: 65536 });

wss.on('connection', ws => {
  ws.isAlive = true;
  ws.lobby = null;
  ws.slot = 0;
  ws.winStart = Date.now();
  ws.winCount = 0;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', raw => {
    const now = Date.now();
    if (now - ws.winStart > 1000) { ws.winStart = now; ws.winCount = 0; }
    if (++ws.winCount > MAX_MSG_PER_SEC) return;
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;

    switch (m.t) {
      case 'ping':
        send(ws, { t: 'pong', ts: m.ts });
        break;
      case 'create': {
        const code = makeCode();
        const l = { code, id: nextId++, players: [null, null], data: [blank(), blank()], cdata: [Object.create(null), Object.create(null)], emptyAt: 0, everFull: false, locked: false };
        lobbies.set(code, l);
        enter(ws, l);
        break;
      }
      case 'join': {
        const l = lobbies.get(String(m.code || '').trim().toUpperCase());
        if (!l) return send(ws, { t: 'error', code: 'lobby not found' });
        enter(ws, l);
        break;
      }
      case 'leave':
        leave(ws);
        break;
      case 'set': {
        const l = ws.lobby;
        if (!l) return;
        const peerWs = l.players[2 - ws.slot];
        if (m.d && typeof m.d === 'object') {
          const out = {};
          for (const f of FIELDS) if (f in m.d) out[f] = clean(m.d[f]);
          Object.assign(l.data[ws.slot - 1], out);
          if (Object.keys(out).length) send(peerWs, { t: 'data', slot: ws.slot, d: out });
        }
        const own = applyCustom(l, ws.slot, m.c);
        if (own) send(peerWs, { t: 'datacs', slot: ws.slot, c: own });
        const oth = applyCustom(l, 3 - ws.slot, m.oc);
        if (oth) send(peerWs, { t: 'datacs', slot: 3 - ws.slot, c: oth });
        break;
      }
      case 'setc': {
        if (!ws.lobby) return;
        const k = String(m.k === undefined ? '' : m.k).slice(0, 40);
        if (!k) return;
        const target = m.o ? 3 - ws.slot : ws.slot;
        const store = ws.lobby.cdata[target - 1];
        if (!(k in store) && Object.keys(store).length >= MAX_CUSTOM) return;
        const v = clean(m.v === undefined ? '' : m.v);
        store[k] = v;
        send(ws.lobby.players[2 - ws.slot], { t: 'datac', slot: target, k, v });
        break;
      }
      case 'get':
        if (ws.lobby) send(ws, { t: 'snapshot', data: ws.lobby.data, cdata: ws.lobby.cdata });
        break;
    }
  });

  ws.on('close', () => leave(ws));
  ws.on('error', () => {});
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
  const now = Date.now();
  for (const [code, l] of lobbies) if (l.emptyAt && now - l.emptyAt > 60000) lobbies.delete(code);
  for (const [code, e] of regs) if (now - e.t > REG_TTL) regs.delete(code);
}, 30000);

server.listen(PORT, () => console.log('live.io ' + REGION + ' on :' + PORT));
