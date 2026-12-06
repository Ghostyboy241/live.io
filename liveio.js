// live.io - TurboWarp extension (unsandboxed). Fill in the server URLs below after deploying.
(function (Scratch) {
  'use strict';
  if (!Scratch.extensions.unsandboxed) throw new Error('live.io must run unsandboxed');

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
      this.resetLobby();
      setInterval(() => this.sendPing(), 2000);
    }

    blank() { const o = {}; for (const f of FIELDS) o[f] = 0; return o; }
    resetLobby() { this.code = ''; this.id = 0; this.slot = 0; this.peer = false; this.data = [this.blank(), this.blank()]; }
    tx(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
    sendPing() { this.tx({ t: 'ping', ts: Date.now() }); }

    close() {
      if (this.ws) { const w = this.ws; this.ws = null; this.connKey = null; try { w.close(); } catch (e) {} }
      this.resetLobby();
      this.ping = 0;
    }

    open(key) {
      if (this.ws && this.ws.readyState === 1 && this.connKey === key) return Promise.resolve(true);
      this.close();
      return new Promise(res => {
        let ws;
        try { ws = new WebSocket(SERVERS[key].url); } catch (e) { this.err = 'bad server url'; return res(false); }
        const t = setTimeout(() => { this.err = 'connection timeout'; try { ws.close(); } catch (e) {} res(false); }, 7000);
        ws.onopen = () => { clearTimeout(t); this.ws = ws; this.connKey = key; this.region = key; this.sendPing(); res(true); };
        ws.onerror = () => { this.err = 'connection failed'; };
        ws.onclose = () => {
          clearTimeout(t);
          if (this.ws === ws) { this.ws = null; this.connKey = null; this.resetLobby(); this.ping = 0; }
          res(false);
        };
        ws.onmessage = e => this.onMsg(e.data);
      });
    }

    request(msg) {
      return new Promise(res => {
        if (this.pending) this.pending(false);
        const t = setTimeout(() => { this.pending = null; this.err = 'request timeout'; res(false); }, 7000);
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
          this.tx({ t: 'set', d: this.buf });
          this.err = '';
          if (this.pending) this.pending(true);
          break;
        case 'peer': this.peer = !!m.present; break;
        case 'data': if (m.slot === 1 || m.slot === 2) Object.assign(this.data[m.slot - 1], m.d); break;
        case 'snapshot':
          for (let i = 0; i < 2; i++) if (i !== this.slot - 1) Object.assign(this.data[i], m.data[i]);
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
          { opcode: 'getData', blockType: R, text: 'get data player [PLAYER] [FIELD]', arguments: { PLAYER: { type: STR, menu: 'players', defaultValue: '1' }, FIELD: { type: STR, menu: 'fields', defaultValue: 'x' } } }
        ]
      };
    }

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

    leaveLobby() { this.tx({ t: 'leave' }); this.resetLobby(); }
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
        this.tx({ t: 'set', d: { [f]: a.VALUE } });
      }
    }

    sendMine() {
      if (!this.slot) return;
      this.data[this.slot - 1] = Object.assign({}, this.buf);
      this.tx({ t: 'set', d: this.buf });
    }

    getOther() { this.tx({ t: 'get' }); }

    getData(a) {
      const p = Number(a.PLAYER);
      if (p !== 1 && p !== 2) return '';
      const v = this.data[p - 1][lc(a.FIELD)];
      return v === undefined ? 0 : v;
    }
  }

  Scratch.extensions.register(new LiveIO());
})(Scratch);
