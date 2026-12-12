// live.io v6 - TurboWarp extension (unsandboxed).
(function (Scratch) {
  'use strict';
  if (!Scratch.extensions.unsandboxed) throw new Error('live.io must run unsandboxed');

  const VERSION = 6;
  const SERVERS = {
    istanbul: { name: 'EU Istanbul', url: 'wss://REPLACE-istanbul.example.com', L: 'I' },
    frankfurt: { name: 'EU Frankfurt', url: 'wss://liveio-frankfurt.onrender.com', L: 'F' },
    arizona: { name: 'USA Arizona', url: 'wss://REPLACE-arizona.example.com', L: 'A' },
    china: { name: 'China', url: 'wss://REPLACE-china.example.com', L: 'C' },
    local: { name: 'Local test', url: 'ws://localhost:8080', L: 'L' }
  };
  const FIELDS = ['x', 'y', 'pos', 'data1', 'data2', 'data3', 'data4', 'data5'];
  const byLetter = {};
  for (const k in SERVERS) byLetter[SERVERS[k].L] = k;
  const lc = s => String(s).trim().toLowerCase();
  const STR = Scratch.ArgumentType.STRING;

  class LiveIO {
    constructor() {
      this.region = 'frankfurt';
      this.ws = null;
      this.connKey = null;
      this.pending = null;
      this.ping = 0;
      this.err = '';
      this.status = {};
      setTimeout(() => this.probe(this.region), 500);
      this.buf = this.blank();
      this.cbuf = new Map();
      this.clearQ();
      this.resetLobby();
      setInterval(() => this.sendPing(), 2000);
      setInterval(() => this.flush(), 25);
    }

    blank() { const o = {}; for (const f of FIELDS) o[f] = 0; return o; }
    clearQ() { this.qd = {}; this.qc = new Map(); this.qo = new Map(); }
    resetLobby() { this.code = ''; this.id = 0; this.slot = 0; this.peer = false; this.data = [this.blank(), this.blank()]; this.cdata = [new Map(), new Map()]; this.clearQ(); }
    tx(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
    sendPing() { this.tx({ t: 'ping', ts: Date.now() }); }

    // sends all pending set/custom values in ONE message (last value of each name wins)
    flush() {
      if (!this.slot || !(this.ws && this.ws.readyState === 1)) return;
      const hasD = Object.keys(this.qd).length, hasC = this.qc.size, hasO = this.qo.size;
      if (!hasD && !hasC && !hasO) return;
      const m = { t: 'set' };
      if (hasD) m.d = this.qd;
      if (hasC) m.c = Object.fromEntries(this.qc);
      if (hasO) m.oc = Object.fromEntries(this.qo);
      this.clearQ();
      this.tx(m);
    }

    close() {
      if (this.ws) { const w = this.ws; this.ws = null; this.connKey = null; try { w.close(); } catch (e) {} }
      this.resetLobby();
      this.ping = 0;
    }

    open(key) {
      if (this.ws && this.ws.readyState === 1 && this.connKey === key) return Promise.resolve(true);
      this.close();
      return new Promise(res => {
        let ws, opened = false;
        try { ws = new WebSocket(SERVERS[key].url); } catch (e) { this.err = 'bad server url: ' + SERVERS[key].url; return res(false); }
        const t = setTimeout(() => { this.err = 'connection timeout'; try { ws.close(); } catch (e) {} res(false); }, 15000);
        ws.onopen = () => { opened = true; clearTimeout(t); this.ws = ws; this.connKey = key; this.region = key; this.sendPing(); res(true); };
        ws.onerror = () => { this.err = 'connection failed'; };
        ws.onclose = e => {
          clearTimeout(t);
          if (this.ws === ws) { this.ws = null; this.connKey = null; this.resetLobby(); this.ping = 0; }
          else if (!opened) this.err = 'connection failed (code ' + (e && e.code) + ')';
          res(false);
        };
        ws.onmessage = e => this.onMsg(e.data);
      });
    }

    request(msg) {
      return new Promise(res => {
        if (this.pending) this.pending(false);
        const t = setTimeout(() => { this.pending = null; this.err = 'request timeout'; res(false); }, 10000);
        this.pending = ok => { clearTimeout(t); this.pending = null; res(ok); };
        this.tx(msg);
      });
    }

    onMsg(d) {
      let m;
      try { m = JSON.parse(d); } catch (e) { return; }
      switch (m.t) {
        case 'joined':
          this.code = m.code; this.id = m.id; this.slot = m.slot; this.peer = !!m.peer;
          this.data = [Object.assign(this.blank(), m.data[0]), Object.assign(this.blank(), m.data[1])];
          this.data[this.slot - 1] = Object.assign({}, this.buf);
          this.cdata = [new Map(Object.entries((m.cdata && m.cdata[0]) || {})), new Map(Object.entries((m.cdata && m.cdata[1]) || {}))];
          this.cdata[this.slot - 1] = new Map(this.cbuf);
          this.err = '';
          if (this.pending) this.pending(true);
          this.qd = Object.assign({}, this.buf);
          this.qc = new Map(this.cbuf);
          this.flush();
          break;
        case 'peer': this.peer = !!m.present; break;
        case 'data': if (m.slot === 1 || m.slot === 2) Object.assign(this.data[m.slot - 1], m.d); break;
        case 'datac':
          if (m.slot === 1 || m.slot === 2) {
            this.cdata[m.slot - 1].set(String(m.k), m.v);
            if (m.slot === this.slot) this.cbuf.set(String(m.k), m.v);
          }
          break;
        case 'datacs':
          if ((m.slot === 1 || m.slot === 2) && m.c) {
            for (const k in m.c) {
              this.cdata[m.slot - 1].set(k, m.c[k]);
              if (m.slot === this.slot) this.cbuf.set(k, m.c[k]);
            }
          }
          break;
        case 'snapshot':
          for (let i = 0; i < 2; i++) {
            if (i === this.slot - 1) continue;
            Object.assign(this.data[i], m.data[i]);
            if (m.cdata && m.cdata[i]) for (const k in m.cdata[i]) this.cdata[i].set(k, m.cdata[i][k]);
          }
          break;
        case 'error': this.err = m.code; if (this.pending) this.pending(false); break;
        case 'pong': this.ping = Math.max(1, Date.now() - m.ts); break;
      }
    }

    probe(key) {
      return new Promise(res => {
        let ws, done = false;
        const t0 = Date.now();
        const fin = s => { if (done) return; done = true; clearTimeout(t); try { ws.close(); } catch (e) {} this.status[key] = s; res(s); };
        const t = setTimeout(() => fin('not working'), 20000);
        try { ws = new WebSocket(SERVERS[key].url); } catch (e) { return fin('not working'); }
        ws.onopen = () => ws.send(JSON.stringify({ t: 'ping', ts: Date.now() }));
        ws.onmessage = () => { const d = Date.now() - t0; fin(d < 200 ? 'very good' : d < 500 ? 'good' : 'bad'); };
        ws.onerror = () => fin('not working');
        ws.onclose = () => fin('not working');
      });
    }

    getInfo() {
      const C = Scratch.BlockType.COMMAND, R = Scratch.BlockType.REPORTER, B = Scratch.BlockType.BOOLEAN;
      return {
        id: 'liveio',
        name: 'live.io',
        color1: '#2e7d32',
        menus: {
          servers: { acceptReporters: true, items: Object.keys(SERVERS).map(k => ({ text: SERVERS[k].name, value: k })) },
          players: { acceptReporters: true, items: ['1', '2'] },
          fields: {
            acceptReporters: true,
            items: [
              { text: 'X', value: 'x' }, { text: 'Y', value: 'y' }, { text: 'pos', value: 'pos' },
              { text: 'Data1', value: 'data1' }, { text: 'Data2', value: 'data2' }, { text: 'Data3', value: 'data3' },
              { text: 'Data4', value: 'data4' }, { text: 'Data5', value: 'data5' }
            ]
          }
        },
        blocks: [
          { opcode: 'selectServer', blockType: C, text: 'select server [SERVER]', arguments: { SERVER: { type: STR, menu: 'servers', defaultValue: 'frankfurt' } } },
          { opcode: 'serverName', blockType: R, text: 'server' },
          { opcode: 'checkStatus', blockType: C, text: 'check server status' },
          { opcode: 'serverStatus', blockType: R, text: 'server status' },
          { opcode: 'createLobby', blockType: C, text: 'create lobby on [SERVER]', arguments: { SERVER: { type: STR, menu: 'servers', defaultValue: 'frankfurt' } } },
          { opcode: 'joinLobby', blockType: C, text: 'join lobby [CODE]', arguments: { CODE: { type: STR, defaultValue: 'FABCD' } } },
          { opcode: 'leaveLobby', blockType: C, text: 'leave lobby' },
          { opcode: 'lobbyCode', blockType: R, text: 'lobby code' },
          { opcode: 'myLobby', blockType: R, text: 'my lobby#' },
          { opcode: 'myPlayer', blockType: R, text: 'my player' },
          { opcode: 'otherPlayer', blockType: R, text: 'other player' },
          { opcode: 'otherHere', blockType: B, text: 'other player here?' },
          { opcode: 'inLobby', blockType: B, text: 'in lobby?' },
          { opcode: 'connected', blockType: B, text: 'connected?' },
          { opcode: 'getPing', blockType: R, text: 'ping (ms)' },
          { opcode: 'lastError', blockType: R, text: 'last error' },
          '---',
          { opcode: 'setMy', blockType: C, text: 'set my [FIELD] to [VALUE]', arguments: { FIELD: { type: STR, menu: 'fields', defaultValue: 'x' }, VALUE: { type: STR, defaultValue: '0' } } },
          { opcode: 'sendMine', blockType: C, text: 'send my player data' },
          { opcode: 'getOther', blockType: C, text: 'get data from other player' },
          { opcode: 'getData', blockType: R, text: 'get data player [PLAYER] [FIELD]', arguments: { PLAYER: { type: STR, menu: 'players', defaultValue: '1' }, FIELD: { type: STR, menu: 'fields', defaultValue: 'x' } } },
          '---',
          { opcode: 'setMyCustom', blockType: C, text: 'set my custom [NAME] to [VALUE]', arguments: { NAME: { type: STR, defaultValue: 'name' }, VALUE: { type: STR, defaultValue: '0' } } },
          { opcode: 'setOtherCustom', blockType: C, text: 'set other player custom [NAME] to [VALUE]', arguments: { NAME: { type: STR, defaultValue: 'name' }, VALUE: { type: STR, defaultValue: '0' } } },
          { opcode: 'getDataCustom', blockType: R, text: 'get data player [PLAYER] custom [NAME]', arguments: { PLAYER: { type: STR, menu: 'players', defaultValue: '1' }, NAME: { type: STR, defaultValue: 'name' } } },
          '---',
          { opcode: 'setLocalAddress', blockType: C, text: 'set Local test address to [ADDRESS]', arguments: { ADDRESS: { type: STR, defaultValue: 'ABCDE' } } },
          { opcode: 'localAddress', blockType: R, text: 'Local test address' },
          { opcode: 'version', blockType: R, text: 'live.io version' }
        ]
      };
    }

    version() { return 'v' + VERSION; }
    selectServer(a) { const k = lc(a.SERVER); if (SERVERS[k]) { this.region = k; this.probe(k); } }
    async checkStatus() { await this.probe(this.region); }
    serverStatus() { return this.status[this.region] || 'unknown'; }
    serverName() { return SERVERS[this.region].name; }

    async createLobby(a) {
      const k = SERVERS[lc(a.SERVER)] ? lc(a.SERVER) : this.region;
      this.region = k;
      if (!(await this.open(k))) return;
      await this.request({ t: 'create' });
    }

    async joinLobby(a) {
      const code = String(a.CODE).trim().toUpperCase();
      const k = byLetter[code[0]];
      if (!k) { this.err = 'invalid code'; return; }
      this.region = k;
      if (!(await this.open(k))) return;
      await this.request({ t: 'join', code });
    }

    leaveLobby() { this.close(); }
    lobbyCode() { return this.code; }
    myLobby() { return this.id; }
    myPlayer() { return this.slot; }
    otherPlayer() { return this.slot ? 3 - this.slot : 0; }
    otherHere() { return this.peer; }
    inLobby() { return this.slot > 0; }
    connected() { return !!(this.ws && this.ws.readyState === 1); }
    getPing() { return this.ping; }
    lastError() { return this.err; }

    setMy(a) {
      const f = lc(a.FIELD);
      if (FIELDS.indexOf(f) < 0) return;
      this.buf[f] = a.VALUE;
      if (this.slot) {
        this.data[this.slot - 1][f] = a.VALUE;
        this.qd[f] = a.VALUE;
      }
    }

    sendMine() {
      if (!this.slot) return;
      this.data[this.slot - 1] = Object.assign({}, this.buf);
      this.cdata[this.slot - 1] = new Map(this.cbuf);
      this.qd = Object.assign({}, this.buf);
      this.qc = new Map(this.cbuf);
      this.flush();
    }

    getOther() { this.flush(); this.tx({ t: 'get' }); }

    getData(a) {
      const p = Number(a.PLAYER);
      if (p !== 1 && p !== 2) return '';
      const v = this.data[p - 1][lc(a.FIELD)];
      return v === undefined ? 0 : v;
    }

    setMyCustom(a) {
      const k = String(a.NAME).trim().slice(0, 40);
      if (!k) return;
      this.cbuf.set(k, a.VALUE);
      if (this.slot) {
        this.cdata[this.slot - 1].set(k, a.VALUE);
        this.qc.set(k, a.VALUE);
      }
    }

    setOtherCustom(a) {
      const k = String(a.NAME).trim().slice(0, 40);
      if (!k || !this.slot) return;
      this.cdata[2 - this.slot].set(k, a.VALUE);
      this.qo.set(k, a.VALUE);
    }

    getDataCustom(a) {
      const p = Number(a.PLAYER);
      if (p !== 1 && p !== 2) return '';
      const v = this.cdata[p - 1].get(String(a.NAME).trim().slice(0, 40));
      return v === undefined ? 0 : v;
    }

    // accepts: empty (localhost), a 5-character code from host.js (resolved via the Frankfurt registry),
    // a full https/wss address, a domain, or an IPv4 address
    async setLocalAddress(a) {
      let s = String(a.ADDRESS).trim().replace(/\/+$/, '');
      let url = 'ws://localhost:8080';
      if (/^[A-Za-z2-9]{5}$/.test(s)) {
        try {
          const base = SERVERS.frankfurt.url.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
          const r = await fetch(base + '/r/' + s.toUpperCase());
          if (!r.ok) { this.err = 'host code not found'; return; }
          s = String((await r.json()).url || '');
        } catch (e) { this.err = 'host code lookup failed'; return; }
      }
      if (s) {
        s = s.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
        if (!/^wss?:\/\//i.test(s)) {
          const isIp = /^(\d{1,3}\.){3}\d{1,3}(:\d+)?$/.test(s) || /^localhost(:\d+)?$/i.test(s);
          s = isIp ? 'ws://' + (/:\d+$/.test(s) ? s : s + ':8080') : 'wss://' + s;
        }
        try {
          const u = new URL(s);
          if ((u.protocol === 'ws:' || u.protocol === 'wss:') && u.hostname) url = s;
        } catch (e) {}
      }
      SERVERS.local.url = url;
      this.err = '';
      delete this.status.local;
      if (this.connKey === 'local') this.close();
      if (this.region === 'local') this.probe('local');
    }

    localAddress() { return SERVERS.local.url; }
  }

  Scratch.extensions.register(new LiveIO());
})(Scratch);
