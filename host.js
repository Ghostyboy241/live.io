// live.io host: runs the lobby server on this PC, opens a free Cloudflare tunnel (no router/port setup),
// and registers a short code at the Frankfurt server so friends only type the code.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');

const REGISTRY = process.env.REGISTRY || 'https://liveio-frankfurt.onrender.com';
const PORT = process.env.PORT || '8080';
process.env.PORT = PORT;
process.env.REGION = 'L';
require('./server.js');

function findCloudflared() {
  const local = path.join(__dirname, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  if (fs.existsSync(local)) return local;
  try { if (spawnSync('cloudflared', ['--version']).status === 0) return 'cloudflared'; } catch (e) {}
  return null;
}

function post(body) {
  return new Promise((resolve, reject) => {
    const u = new URL(REGISTRY + '/reg');
    const data = JSON.stringify(body);
    const req = https.request({ method: 'POST', hostname: u.hostname, path: u.pathname, port: u.port || 443,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }, timeout: 60000 }, res => {
      let b = '';
      res.on('data', c => b += c);
      res.on('end', () => res.statusCode === 200 ? resolve(JSON.parse(b)) : reject(new Error('registry ' + res.statusCode + ' ' + b)));
    });
    req.on('timeout', () => req.destroy(new Error('registry timeout')));
    req.on('error', reject);
    req.end(data);
  });
}

async function register(url, code) {
  for (let i = 0; i < 6; i++) {
    try { return (await post({ url, code })).code; } catch (e) {
      console.log('Kayit denemesi basarisiz (' + e.message + '), tekrar deneniyor...');
      await new Promise(r => setTimeout(r, 5000));
    }
  }
  return null;
}

const cf = findCloudflared();
if (!cf) {
  console.log('cloudflared bulunamadi. start-local.bat ile baslatin (otomatik indirir).');
  process.exit(1);
}
console.log('Tunel aciliyor...');
const child = spawn(cf, ['tunnel', '--url', 'http://localhost:' + PORT, '--no-autoupdate']);
let started = false, code = null, url = null;
const onData = async d => {
  const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
  if (!m || started) return;
  started = true;
  url = m[0];
  code = await register(url, null);
  console.log('\n==============================================');
  if (code) {
    console.log('  ARKADASLARIN ICIN KOD:  ' + code);
    console.log('  Scratch: "set Local test address to [' + code + ']"');
    console.log('  Sen (host) o blogu bos birakabilirsin.');
  } else {
    console.log('  Kod alinamadi. Adres: ' + url);
    console.log('  Scratch: "set Local test address to [' + url + ']"');
  }
  console.log('==============================================\n');
  if (code) setInterval(() => register(url, code).catch(() => {}), 4 * 60 * 1000);
};
child.stdout.on('data', onData);
child.stderr.on('data', onData);
child.on('exit', c => { console.log('Tunel kapandi (kod ' + c + ').'); process.exit(1); });
process.on('SIGINT', () => { child.kill(); process.exit(0); });
