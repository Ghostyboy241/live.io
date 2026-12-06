// Farmer Multiplayer - TurboWarp unsandboxed extension (PeerJS / WebRTC, host-authoritative lobby)
(function (Scratch) {
  'use strict';
  if (!Scratch.extensions.unsandboxed) {
    // Sandbox'ta çalışamaz: projenin takılmaması için boş eklenti kaydet.
    class Stub {
      getInfo() {
        return { id: 'mpnet', name: 'Multiplayer', blocks: [
          { opcode: 'gameStarted', blockType: Scratch.BlockType.COMMAND, text: 'net game started' },
          { opcode: 'pinfo', blockType: Scratch.BlockType.REPORTER, text: 'net player [N] [F]', arguments: { N: { type: Scratch.ArgumentType.NUMBER, defaultValue: 1 }, F: { type: Scratch.ArgumentType.STRING, defaultValue: 'x' } } },
          { opcode: 'role', blockType: Scratch.BlockType.REPORTER, text: 'net role' }] };
      }
      gameStarted() {} pinfo() { return 0; } role() { return 0; }
    }
    Scratch.extensions.register(new Stub());
    return;
  }
  const vm = Scratch.vm, rt = vm.runtime;
  const PEER_SRC = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';
  const num = (v) => { v = Number(v && v.value !== undefined ? v.value : v); return isFinite(v) ? v : 0; };
  const stage = () => rt.getTargetForStage();
  const gvar = (n) => stage().lookupVariableByNameAndType(n, '');
  const gget = (n) => { const v = gvar(n); return v ? v.value : 0; };
  const gset = (n, x) => { const v = gvar(n); if (v) v.value = x; };
  const glist = (n) => stage().lookupVariableByNameAndType(n, 'list');
  const lv = (t, n) => { for (const id in t.variables) { const v = t.variables[id]; if (v.name === n && v.type !== 'list') return v; } return null; };
  const llist = (t, n) => { for (const id in t.variables) { const v = t.variables[id]; if (v.name === n && v.type === 'list') return v; } return null; };
  const orig = (name) => rt.targets.find((t) => t.isOriginal && t.sprite && t.sprite.name === name);
  const clones = (name) => rt.targets.filter((t) => !t.isOriginal && t.sprite && t.sprite.name === name);
  const hat = (name, target) => rt.startHats('event_whenbroadcastreceived', { BROADCAST_OPTION: name }, target);
  const FAM = (t) => (t <= 2 ? t : t <= 7 ? 3 : t <= 11 ? 4 : t <= 15 ? 5 : t <= 19 ? 6 : t <= 24 ? 7 : t <= 30 ? 8 : 9);
  const COUNTERS = ['Money', 'sold_wheat', 'sold_carrot', 'sold_tomato', 'sold_elite', 'sold_golden_wheat', 'sold_phantom', 'sold_dull_wheat'];
  const totalExp = () => { const L = Math.max(0, Math.floor(num(gget('level')))); return num(gget('exp')) + (L === 0 ? 0 : 50 + 75 * (L - 1) * L); };

  const S = {
    role: 0, nick: 'Çiftçi', peer: null, conns: new Map(), hostConn: null, code: '', myIdx: 0,
    roster: [], gameOn: false, ready: false, pend: [], players: {}, hostDays: null, nextIdx: 1,
    K: { tiles: new Map(), chests: new Set(), slots: new Map(), sprs: new Set(), cnt: {}, exp: 0, days: null },
    creating: [], settle: new Set(), lastCreate: 0, pendSlots: new Map(), lastTilesSync: 0, snapBusy: false
  };

  // ---------- UI ----------
  let ui = null, panel = null;
  const css = 'font-family:system-ui,Arial,sans-serif;color:#fff;';
  function el(tag, style, text) { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text) e.textContent = text; return e; }
  function btn(label, fn) {
    const b = el('button', 'display:block;width:100%;margin:8px 0;padding:12px;font-size:17px;border:0;border-radius:8px;background:#3fa34d;color:#fff;cursor:pointer;', label);
    b.onclick = fn; return b;
  }
  function root() { return document.body; }
  function showMenu() {
    if (ui) ui.remove();
    ui = el('div', 'position:fixed;inset:0;z-index:99999;background:rgba(15,25,15,.94);display:flex;align-items:center;justify-content:center;' + css);
    const box = el('div', 'width:min(380px,90vw);background:#1d2b1d;border:2px solid #3fa34d;border-radius:14px;padding:22px;');
    box.append(el('div', 'font-size:24px;font-weight:700;margin-bottom:14px;text-align:center;', '🌾 Farmer Multiplayer'));
    box.append(el('div', 'font-size:14px;margin-bottom:4px;', 'Takma ad (nickname)'));
    const nick = el('input', 'width:100%;box-sizing:border-box;padding:10px;font-size:16px;border-radius:6px;border:0;margin-bottom:10px;');
    nick.maxLength = 14; nick.placeholder = 'Nickname';
    try { nick.value = localStorage.getItem('farmerNick') || ''; } catch (e) {}
    box.append(nick);
    const msg = el('div', 'min-height:20px;font-size:14px;color:#ffd27a;margin:6px 0;');
    const getNick = () => {
      let n = nick.value.trim().replace(/[<>]/g, '');
      if (!n) { msg.textContent = 'Önce bir takma ad yaz.'; return null; }
      S.nick = n; try { localStorage.setItem('farmerNick', n); } catch (e) {}
      return n;
    };
    const codeIn = el('input', 'display:none;width:100%;box-sizing:border-box;padding:10px;font-size:18px;border-radius:6px;border:0;margin:6px 0;text-transform:uppercase;letter-spacing:3px;text-align:center;');
    codeIn.placeholder = 'LOBİ KODU'; codeIn.maxLength = 6;
    box.append(btn('Tek oyunculu', () => { if (getNick()) closeMenu(); }));
    box.append(btn('Lobi kur (Host)', () => { if (getNick()) startHost(msg); }));
    const joinBtn = btn('Lobiye katıl', () => {
      if (!getNick()) return;
      if (codeIn.style.display === 'none') { codeIn.style.display = 'block'; codeIn.focus(); joinBtn.textContent = 'Bağlan'; return; }
      const c = codeIn.value.trim().toUpperCase();
      if (c.length < 4) { msg.textContent = 'Lobi kodunu yaz.'; return; }
      startGuest(c, msg);
    });
    box.append(joinBtn, codeIn, msg);
    ui.append(box); root().append(ui);
  }
  function closeMenu() { if (ui) { ui.remove(); ui = null; } }
  function setStatus(t) {
    if (!panel) { panel = el('div', 'position:fixed;top:6px;right:6px;z-index:99998;background:rgba(0,0,0,.6);padding:6px 10px;border-radius:8px;font-size:13px;line-height:1.35;pointer-events:none;' + css); root().append(panel); }
    panel.textContent = ''; String(t).split('\n').forEach((l) => panel.append(el('div', '', l)));
  }
  function refreshPanel() {
    if (S.role === 0) return;
    const names = S.roster.map((p) => p.nick + (p.i === 0 ? ' 👑' : '') + (p.i === S.myIdx ? ' (sen)' : ''));
    setStatus((S.role === 1 ? 'Lobi kodu: ' + S.code : 'Lobi: ' + S.code) + '\nOyuncular (' + names.length + '): ' + names.join(', '));
  }

  // ---------- network ----------
  function loadPeer() {
    return new Promise((res, rej) => {
      if (window.Peer) return res();
      const s = document.createElement('script'); s.src = PEER_SRC; s.onload = () => res(); s.onerror = () => rej(new Error('PeerJS yüklenemedi (internet?)'));
      document.head.append(s);
    });
  }
  const bcast = (m, except) => { for (const [c] of S.conns) if (c !== except && c.open) c.send(m); };
  const out = (m) => {
    if (S.role === 1) bcast(m);
    else if (S.role === 2 && S.hostConn && S.hostConn.open) S.hostConn.send(m);
  };
  function rosterMsg() { return { t: 'roster', list: S.roster }; }
  function pushRoster() { refreshPanel(); bcast(rosterMsg()); }
  async function startHost(msg) {
    msg.textContent = 'Lobi kuruluyor...';
    try { await loadPeer(); } catch (e) { msg.textContent = e.message; return; }
    const tryOpen = (n) => {
      const code = Array.from({ length: 5 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)]).join('');
      const peer = new window.Peer('frm-' + code);
      peer.on('open', () => {
        S.peer = peer; S.role = 1; S.code = code; S.myIdx = 0; S.roster = [{ i: 0, nick: S.nick }];
        gset('net role', 1); closeMenu(); refreshPanel();
      });
      peer.on('error', (e) => { if (e.type === 'unavailable-id' && n < 5) tryOpen(n + 1); else msg.textContent = 'Hata: ' + e.type; });
      peer.on('connection', onHostConn);
    };
    tryOpen(0);
  }
  function onHostConn(conn) {
    let info = null;
    conn.on('data', (m) => {
      if (m.t === 'hello') {
        if (S.roster.length >= 8) { conn.send({ t: 'full' }); return; }
        info = { idx: S.nextIdx++, nick: String(m.nick || 'Oyuncu').slice(0, 14) };
        S.conns.set(conn, info); S.roster.push({ i: info.idx, nick: info.nick });
        conn.send({ t: 'you', i: info.idx }); pushRoster();
        if (S.ready) sendSnapshot(conn); else conn.send({ t: 'wait' });
        return;
      }
      if (!info) return;
      m.i = info.idx; onMsg(m, conn);
    });
    conn.on('close', () => {
      const inf = S.conns.get(conn); S.conns.delete(conn);
      if (inf) { S.roster = S.roster.filter((p) => p.i !== inf.idx); delete S.players[inf.idx]; pushRoster(); }
    });
  }
  async function startGuest(code, msg) {
    msg.textContent = 'Bağlanılıyor...';
    try { await loadPeer(); } catch (e) { msg.textContent = e.message; return; }
    const peer = new window.Peer();
    S.peer = peer;
    peer.on('error', (e) => { msg.textContent = 'Hata: ' + e.type + (e.type === 'peer-unavailable' ? ' (kod yanlış / host kapalı)' : ''); });
    peer.on('open', () => {
      const conn = peer.connect('frm-' + code, { reliable: true });
      const to = setTimeout(() => { msg.textContent = 'Bağlantı zaman aşımı.'; }, 15000);
      conn.on('open', () => {
        clearTimeout(to); S.hostConn = conn; S.role = 2; S.code = code; gset('net role', 2);
        conn.send({ t: 'hello', nick: S.nick });
        msg.textContent = 'Bağlandı! Host oyunu başlatınca dünya yüklenecek...';
        setStatus('Lobi: ' + code + '\nHost bekleniyor...');
      });
      conn.on('data', (m) => onMsg(m, conn));
      conn.on('close', () => { setStatus('Host ayrıldı. Bağlantı koptu.'); S.role = 3; });
    });
  }

  // ---------- message handling ----------
  const RELAY = new Set(['tile', 'tiles', 'chest', 'cs', 'spr', 'cnt', 'day', 'pos']);
  function onMsg(m, from) {
    switch (m.t) {
      case 'you': S.myIdx = m.i; return;
      case 'full': setStatus('Lobi dolu.'); return;
      case 'wait': setStatus('Lobi: ' + S.code + '\nHost oyunu başlatınca yüklenecek...'); return;
      case 'roster': S.roster = m.list; refreshPanel(); return;
      case 'snap': loadSnapshot(m); return;
      case 'pos': {
        const p = S.players[m.i] || (S.players[m.i] = { sx: m.x, sy: m.y });
        p.x = m.x; p.y = m.y; p.d = m.d; p.seen = Date.now(); if (p.sx === undefined) { p.sx = m.x; p.sy = m.y; }
        break;
      }
      default:
        if (!S.ready) S.pend.push(m); else applyEvent(m);
    }
    if (S.role === 1 && RELAY.has(m.t)) bcast(m, from);
  }

  // ---------- snapshot ----------
  async function sendSnapshot(conn) {
    if (S.snapBusy) { setTimeout(() => sendSnapshot(conn), 700); return; }
    S.snapBusy = true;
    try {
      gset('net snap ready', 0); hat('net snapshot');
      for (let i = 0; i < 100 && num(gget('net snap ready')) !== 1; i++) await new Promise((r) => setTimeout(r, 50));
      const l = glist('TOTAL SAVE CODE');
      const data = l && l.value[0] ? String(l.value[0]) : '';
      const msg = { t: 'snap', data, days: gget('Days') };
      if (conn) { if (conn.open) conn.send(msg); } else bcast(msg);
    } finally { S.snapBusy = false; }
  }
  function loadSnapshot(m) {
    if (S.gameOn && S.ready) return;
    const l = glist('TOTAL SAVE CODE'); if (!l) return;
    l.value = [m.data];
    gset('☁ which turn', 13);
    S.hostDays = Number(m.days) || 0;
    setStatus('Lobi: ' + S.code + '\nDünya yükleniyor...');
    hat('loading');
  }

  // ---------- world access ----------
  function tiles() {
    const m = new Map();
    for (const t of clones('ground')) {
      const x = num(lv(t, 'x')), y = num(lv(t, 'y'));
      if (!x && !y) continue;
      m.set(x + ',' + y, { t, x, y, ty: t.currentCostume + 1, g: num(lv(t, 'growth%')), h: num(lv(t, 'hydrated%')) });
    }
    return m;
  }
  const byPos = (name, x, y) => clones(name).find((t) => num(lv(t, 'x')) === x && num(lv(t, 'y')) === y);
  function queueCreate(sprite, hatName, x, y, after) { S.creating.push({ sprite, hatName, x, y, after }); }
  function pumpCreate() {
    if (!S.creating.length || Date.now() - S.lastCreate < 150) return;
    const c = S.creating.shift(); const o = orig(c.sprite); if (!o) return;
    gset('put X', c.x); gset('put Y', c.y); hat(c.hatName, o); S.lastCreate = Date.now();
    if (c.after) setTimeout(c.after, 600);
  }
  function setTile(t, ty, g, h) {
    const gv = lv(t, 'growth%'), hv = lv(t, 'hydrated%');
    if (gv) gv.value = g; if (hv) hv.value = h; t.setCostume(Math.max(0, ty - 1));
  }
  function delTile(t) {
    const slot = num(lv(t, 'ground_slot')) - 1;
    for (const n of ['ground type :', 'ground growth :', 'ground x :', 'ground y :', 'ground hydration :']) {
      const l = glist(n); if (l && slot >= 0 && slot < l.value.length) l.value[slot] = 0;
    }
    rt.disposeTarget(t); rt.stopForTarget(t);
  }
  function applyTile(m) {
    const k = m.x + ',' + m.y;
    if (m.ty === 0) {
      S.K.tiles.delete(k); const t = byPos('ground', m.x, m.y); if (t) delTile(t); return;
    }
    S.K.tiles.set(k, { ty: m.ty, g: m.g, h: m.h });
    const t = byPos('ground', m.x, m.y);
    if (t) setTile(t, m.ty, m.g, m.h);
    else {
      S.settle.add(k);
      queueCreate('ground', 'net_make_ground', m.x, m.y, () => { const t2 = byPos('ground', m.x, m.y); if (t2) setTile(t2, m.ty, m.g, m.h); setTimeout(() => S.settle.delete(k), 500); });
    }
  }
  function applyEvent(m) {
    switch (m.t) {
      case 'tile': applyTile(m); break;
      case 'tiles': // host drift correction
        if (S.role !== 2) break;
        for (const a of m.list) {
          const [x, y, ty, g, h] = a, k = x + ',' + y, t = byPos('ground', x, y);
          if (t) { const gv = lv(t, 'growth%'), hv = lv(t, 'hydrated%'); if (gv) gv.value = g; if (hv) hv.value = h; const kn = S.K.tiles.get(k); if (kn) { kn.h = h; kn.g = g; } }
          else if (!S.K.tiles.has(k)) applyTile({ x, y, ty, g, h });
        }
        break;
      case 'chest': {
        const k = m.x + ',' + m.y; if (S.K.chests.has(k)) break;
        S.K.chests.add(k); queueCreate('chest', 'net_make_chest', m.x, m.y); break;
      }
      case 'cs': applySlot(m.k, m.c); break;
      case 'spr': {
        const k = m.x + ',' + m.y;
        if (m.a) { if (!S.K.sprs.has(k)) { S.K.sprs.add(k); queueCreate('sprinkler', 'net_make_sprinkler', m.x, m.y); } }
        else {
          S.K.sprs.delete(k); const t = byPos('sprinkler', m.x, m.y);
          if (t) {
            const i = num(lv(t, 'sprinkler type'));
            for (const n of ['sprinkler X :', 'sprinkler Y :']) { const l = glist(n); if (l && i >= 1 && i <= l.value.length) l.value.splice(i - 1, 1); }
            rt.disposeTarget(t); rt.stopForTarget(t);
          }
        }
        break;
      }
      case 'cnt': {
        if (m.n === 'xp') { gset('exp', num(gget('exp')) + m.d); S.K.exp += m.d; }
        else { gset(m.n, num(gget(m.n)) + m.d); S.K.cnt[m.n] = (S.K.cnt[m.n] || 0) + m.d; }
        break;
      }
      case 'day':
        if (S.role === 2) { S.hostDays = m.v; gset('Days', m.v); S.K.days = m.v; }
        break;
    }
  }
  function applySlot(k, c) {
    S.K.slots.set(k, c);
    const t = clones('chest_inventory').find((x) => num(lv(x, 'Slot FOR SAVE')) === k);
    if (!t) { S.pendSlots.set(k, c); return; }
    const l = llist(t, 'chest inventory'), sl = num(lv(t, 'slot'));
    if (l && sl >= 1) { while (l.value.length < sl) l.value.push(''); l.value[sl - 1] = c === 1 ? '' : c; }
    t.setCostume(Math.max(0, c - 1)); S.pendSlots.delete(k);
  }

  // ---------- change detection (local -> network) ----------
  function diffAll() {
    const K = S.K;
    // tiles
    const cur = tiles();
    for (const [k, c] of cur) {
      if (S.settle.has(k)) continue;
      const kn = K.tiles.get(k);
      if (!kn) { out({ t: 'tile', x: c.x, y: c.y, ty: c.ty, g: c.g, h: c.h }); K.tiles.set(k, { ty: c.ty, g: c.g, h: c.h }); continue; }
      const fc = FAM(c.ty) !== FAM(kn.ty) || (c.ty < kn.ty), wet = c.h > kn.h + 1;
      if (fc || wet) out({ t: 'tile', x: c.x, y: c.y, ty: c.ty, g: c.g, h: c.h });
      kn.ty = c.ty; kn.g = c.g; kn.h = c.h;
    }
    for (const k of [...K.tiles.keys()]) {
      if (cur.has(k) || S.settle.has(k)) { delete K.tiles.get(k).miss; continue; }
      const kn = K.tiles.get(k); kn.miss = (kn.miss || 0) + 1;
      if (kn.miss > 8) { const [x, y] = k.split(',').map(Number); K.tiles.delete(k); out({ t: 'tile', x, y, ty: 0, g: 0, h: 0 }); }
    }
    // chests
    for (const t of clones('chest')) {
      const x = num(lv(t, 'x')), y = num(lv(t, 'y')); if (!x && !y) continue; const k = x + ',' + y;
      if (!K.chests.has(k)) { K.chests.add(k); out({ t: 'chest', x, y }); }
    }
    for (const t of clones('chest_inventory')) {
      const idx = num(lv(t, 'Slot FOR SAVE')); if (!idx) continue; const c = t.currentCostume + 1;
      if (S.pendSlots.has(idx)) { applySlot(idx, S.pendSlots.get(idx)); continue; }
      if (!K.slots.has(idx)) { K.slots.set(idx, c); continue; }
      if (K.slots.get(idx) !== c) { K.slots.set(idx, c); out({ t: 'cs', k: idx, c }); }
    }
    // sprinklers
    const sp = new Set();
    for (const t of clones('sprinkler')) {
      const x = num(lv(t, 'x')), y = num(lv(t, 'y')); if (!x && !y) continue; const k = x + ',' + y; sp.add(k);
      if (!K.sprs.has(k)) { K.sprs.add(k); out({ t: 'spr', x, y, a: 1 }); }
    }
    for (const k of [...K.sprs]) if (!sp.has(k)) {
      const pend = S.creating.some((c) => c.sprite === 'sprinkler' && c.x + ',' + c.y === k);
      if (pend) continue;
      const t0 = K.sprMiss || (K.sprMiss = {}); t0[k] = (t0[k] || 0) + 1;
      if (t0[k] > 8) { const [x, y] = k.split(',').map(Number); K.sprs.delete(k); delete t0[k]; out({ t: 'spr', x, y, a: 0 }); }
    }
    // counters (deltas)
    for (const n of COUNTERS) {
      const v = num(gget(n)), d = v - (K.cnt[n] === undefined ? v : K.cnt[n]);
      K.cnt[n] = v; if (d) out({ t: 'cnt', n, d });
    }
    const te = totalExp(), de = te - K.exp; K.exp = te; if (de) out({ t: 'cnt', n: 'xp', d: de });
    // days
    const dy = num(gget('Days'));
    if (S.role === 1) { if (K.days !== null && dy !== K.days) out({ t: 'day', v: dy }); K.days = dy; }
    else if (S.role === 2 && S.hostDays !== null && dy !== S.hostDays) gset('Days', S.hostDays);
    // host drift snapshot of tiles
    if (S.role === 1 && S.conns.size && Date.now() - S.lastTilesSync > 10000) {
      S.lastTilesSync = Date.now();
      const list = []; for (const [k, c] of cur) list.push([c.x, c.y, c.ty, c.g, c.h]);
      bcast({ t: 'tiles', list });
    }
  }

  function baseline() {
    const K = S.K;
    K.tiles.clear(); for (const [k, c] of tiles()) K.tiles.set(k, { ty: c.ty, g: c.g, h: c.h });
    K.chests.clear(); for (const t of clones('chest')) { const x = num(lv(t, 'x')), y = num(lv(t, 'y')); if (x || y) K.chests.add(x + ',' + y); }
    K.slots.clear(); for (const t of clones('chest_inventory')) { const i = num(lv(t, 'Slot FOR SAVE')); if (i) K.slots.set(i, t.currentCostume + 1); }
    K.sprs.clear(); for (const t of clones('sprinkler')) { const x = num(lv(t, 'x')), y = num(lv(t, 'y')); if (x || y) K.sprs.add(x + ',' + y); }
    for (const n of COUNTERS) K.cnt[n] = num(gget(n));
    K.exp = totalExp(); K.days = num(gget('Days'));
    if (S.role === 2) S.hostDays = K.days;
  }

  function onGameStarted() {
    if (S.role === 0 || S.role === 3) { S.gameOn = true; return; }
    if (S.gameOn) return; S.gameOn = true;
    if (S.role === 2) { closeMenu(); setTimeout(() => { const l = glist('inventory'); if (l) l.value = l.value.map(() => ''); }, 1500); }
    setTimeout(() => {
      baseline(); S.ready = true; refreshPanel();
      const p = S.pend; S.pend = []; for (const m of p) applyEvent(m);
      if (S.role === 1) { S.lastTilesSync = Date.now(); sendSnapshot(null); }
    }, 3500);
  }

  // ---------- loops ----------
  setInterval(() => {
    if (S.role !== 1 && S.role !== 2) return;
    if (S.ready) { try { pumpCreate(); diffAll(); } catch (e) { console.warn('[mp] diff', e); } }
  }, 120);
  setInterval(() => { if (S.role === 1 || S.role === 2) pumpCreate(); }, 60);
  setInterval(() => {
    if ((S.role !== 1 && S.role !== 2) || !S.gameOn) return;
    const man = orig('man'); if (!man) return;
    out({ t: 'pos', x: num(lv(man, 'x')), y: num(lv(man, 'y')), d: num(gget('Players turn')) });
  }, 100);
  setInterval(() => {
    for (const k in S.players) { const p = S.players[k]; if (p.x === undefined) continue; p.sx += (p.x - p.sx) * 0.35; p.sy += (p.y - p.sy) * 0.35; }
  }, 33);
  rt.on('PROJECT_START', () => { if (!S.peer && S.role === 0 && !ui) showMenu(); });
  rt.on('PROJECT_STOP_ALL', () => {});

  class Net {
    getInfo() {
      return {
        id: 'mpnet', name: 'Multiplayer',
        blocks: [
          { opcode: 'gameStarted', blockType: Scratch.BlockType.COMMAND, text: 'net game started' },
          { opcode: 'pinfo', blockType: Scratch.BlockType.REPORTER, text: 'net player [N] [F]', arguments: { N: { type: Scratch.ArgumentType.NUMBER, defaultValue: 1 }, F: { type: Scratch.ArgumentType.STRING, defaultValue: 'x' } } },
          { opcode: 'role', blockType: Scratch.BlockType.REPORTER, text: 'net role' }
        ]
      };
    }
    gameStarted() { onGameStarted(); }
    role() { return S.role; }
    pinfo(a) {
      const n = Math.floor(Number(a.N)), f = String(a.F), p = S.players[n];
      const on = S.role >= 1 && S.role <= 2 && n !== S.myIdx && p && p.x !== undefined && Date.now() - p.seen < 4000 && S.roster.some((r) => r.i === n);
      if (f === 'on') return on ? 1 : 0;
      if (!p) return 0;
      if (f === 'x') return p.sx; if (f === 'y') return p.sy; if (f === 'd') return p.d;
      if (f === 'name') { const r = S.roster.find((q) => q.i === n); return r ? r.nick : ''; }
      return 0;
    }
  }
  Scratch.extensions.register(new Net());
})(Scratch);
