// Lecteur IPTV – serveur : fichiers statiques + relais (proxy) pour playlists et flux.
// Aucune dépendance : Node.js 18+ suffit.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const dns = require('dns').promises;
const net = require('net');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { Readable } = require('stream');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const AUTH_USER = process.env.APP_USER || '';
const AUTH_PASS = process.env.APP_PASS || '';
const ALLOW_PRIVATE = process.env.ALLOW_PRIVATE === '1';
const UA = process.env.UPSTREAM_UA ||
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAX_REDIRECTS = 5;
const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const MAX_TC = Number(process.env.MAX_TRANSCODES) || 2;   // conversions simultanées (machine gratuite = peu)
let activeTc = 0;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json'
};

function send(res, code, msg) {
  if (res.headersSent) return res.end();
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(msg);
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function authorized(req) {
  if (!AUTH_USER && !AUTH_PASS) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const [u, ...p] = Buffer.from(h.slice(6), 'base64').toString().split(':');
  return safeEqual(u, AUTH_USER) && safeEqual(p.join(':'), AUTH_PASS);
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === '::1' || x === '::') return true;
    if (x.startsWith('::ffff:')) return isPrivateIp(x.slice(7));
    return x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe8') ||
      x.startsWith('fe9') || x.startsWith('fea') || x.startsWith('feb');
  }
  return true;
}

async function checkTarget(url) {
  if (!/^https?:$/.test(url.protocol)) throw Object.assign(new Error('Protocole non autorisé'), { code: 400 });
  if (ALLOW_PRIVATE) return;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (addrs.some(a => isPrivateIp(a.address))) {
    throw Object.assign(new Error('Adresse privée refusée (ALLOW_PRIVATE=1 pour l\'autoriser)'), { code: 403 });
  }
}

const prox = u => '/api/proxy?url=' + encodeURIComponent(u);

function rewritePlaylist(text, base) {
  const fix = x => { try { return prox(new URL(x, base).href); } catch { return x; } };
  return text.split(/\r?\n/).map(line => {
    if (!line.trim()) return line;
    if (line.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_, x) => `URI="${fix(x)}"`);
    return fix(line.trim());
  }).join('\n');
}

async function proxy(req, res, reqUrl) {
  const target = reqUrl.searchParams.get('url');
  let current;
  try { current = new URL(target); } catch { return send(res, 400, 'URL invalide'); }

  const ac = new AbortController();
  res.on('close', () => ac.abort());

  const headers = { 'User-Agent': UA, Accept: '*/*' };
  if (req.headers.range) headers.Range = req.headers.range;

  let upstream;
  try {
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      await checkTarget(current);
      upstream = await fetch(current, { headers, signal: ac.signal, redirect: 'manual' });
      if (upstream.status >= 300 && upstream.status < 400 && upstream.headers.get('location')) {
        current = new URL(upstream.headers.get('location'), current);
        upstream.body && upstream.body.cancel().catch(() => {});
        if (i === MAX_REDIRECTS) return send(res, 502, 'Trop de redirections');
        continue;
      }
      break;
    }
  } catch (e) {
    if (ac.signal.aborted) return res.end();
    return send(res, e.code === 400 || e.code === 403 ? e.code : 502, 'Relais : ' + (e.cause && e.cause.code || e.message));
  }

  const ct = upstream.headers.get('content-type') || 'application/octet-stream';
  const isHls = /mpegurl/i.test(ct) || /\.m3u8$/i.test(current.pathname);

  if (isHls) {
    try {
      const text = await upstream.text();
      // Réécrit uniquement les vrais flux HLS (#EXT-X-…), pas les listes de chaînes M3U.
      const isStream = text.trimStart().startsWith('#EXTM3U') && text.includes('#EXT-X-');
      const body = isStream ? rewritePlaylist(text, current.href) : text;
      res.writeHead(upstream.status, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' });
      return res.end(body);
    } catch { return send(res, 502, 'Lecture de la playlist impossible'); }
  }

  const out = { 'Content-Type': ct, 'Cache-Control': /^image\//.test(ct) ? 'public, max-age=86400' : 'no-store' };
  for (const h of ['content-length', 'content-range', 'accept-ranges']) {
    const v = upstream.headers.get(h);
    if (v) out[h] = v;
  }
  res.writeHead(upstream.status, out);
  if (!upstream.body) return res.end();
  const stream = Readable.fromWeb(upstream.body);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

// Suit les redirections nous-mêmes (en vérifiant chaque étape) avant de donner l'adresse finale à ffmpeg.
async function resolveFinal(target) {
  let current;
  try { current = new URL(target); } catch { throw Object.assign(new Error('URL invalide'), { code: 400 }); }
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    await checkTarget(current);
    const r = await fetch(current, { headers: { 'User-Agent': UA, Range: 'bytes=0-0' }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    r.body && r.body.cancel().catch(() => {});
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { current = new URL(r.headers.get('location'), current); continue; }
    return current.href;
  }
  throw Object.assign(new Error('Trop de redirections'), { code: 502 });
}
const FF_IN = ['-protocol_whitelist', 'http,https,tcp,tls,crypto', '-user_agent', UA];

async function probe(req, res, u) {
  if (!HAS_FFMPEG) return send(res, 501, 'ffmpeg absent');
  try {
    const final = await resolveFinal(u.searchParams.get('url'));
    const p = spawn('ffprobe', ['-v', 'error', '-analyzeduration', '3000000', '-probesize', '3000000', ...FF_IN,
      '-show_entries', 'format=duration,format_name:stream=codec_type,codec_name', '-of', 'json', final]);
    let out = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), 15000);
    p.stdout.on('data', d => { out += d; });
    res.on('close', () => p.kill('SIGKILL'));
    p.on('close', () => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out), st = j.streams || [];
        const v = (st.find(x => x.codec_type === 'video') || {}).codec_name || '';
        const a = (st.find(x => x.codec_type === 'audio') || {}).codec_name || '';
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ v, a, container: (j.format || {}).format_name || '', duration: Number((j.format || {}).duration) || 0 }));
      } catch { send(res, 502, 'Analyse impossible'); }
    });
  } catch (e) { send(res, e.code === 400 || e.code === 403 ? e.code : 502, 'Analyse : ' + e.message); }
}

// Conversion à la volée : l'image est recopiée telle quelle, seul le son est converti en AAC
// (et le conteneur est refait pour le navigateur). Peu de calcul, donc compatible avec une petite machine.
async function transcode(req, res, u) {
  if (!HAS_FFMPEG) return send(res, 501, 'ffmpeg absent');
  if (activeTc >= MAX_TC) return send(res, 503, 'Conversion occupée : réessaie dans un instant');
  let final;
  try { final = await resolveFinal(u.searchParams.get('url')); }
  catch (e) { return send(res, e.code === 400 || e.code === 403 ? e.code : 502, 'Conversion : ' + e.message); }
  const live = u.searchParams.get('mode') === 'live';
  const ss = Math.max(0, Number(u.searchParams.get('ss')) || 0);
  const args = ['-hide_banner', '-loglevel', 'error', '-fflags', '+genpts+discardcorrupt', ...FF_IN];
  if (live) args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-analyzeduration', '2000000', '-probesize', '2000000');
  if (ss > 0) args.push('-ss', String(ss));
  args.push('-i', final, '-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn', '-c:v', 'copy', '-c:a', 'aac', '-ac', '2', '-b:a', '192k');
  if (live) args.push('-f', 'mpegts'); else args.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4');
  args.push('pipe:1');
  const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  activeTc++;
  res.writeHead(200, { 'Content-Type': live ? 'video/mp2t' : 'video/mp4', 'Cache-Control': 'no-store' });
  ff.stdout.pipe(res);
  ff.stderr.on('data', d => console.log('[ffmpeg]', String(d).trim().slice(0, 200)));
  res.on('close', () => ff.kill('SIGKILL'));
  ff.on('close', () => { activeTc--; if (!res.writableEnded) res.end(); });
}

function serveStatic(req, res, pathname) {
  // Tous les fichiers sont dans le même dossier : seule la page d'accueil est publique.
  if (pathname !== '/' && pathname !== '/index.html') return send(res, 404, 'Introuvable');
  fs.readFile(path.join(__dirname, 'index.html'), (err, data) => {
    if (err) return send(res, 500, 'index.html manquant');
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

http.createServer((req, res) => {
  if (req.url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Ffmpeg': HAS_FFMPEG ? '1' : '0' }); return res.end('ok'); }
  if (!authorized(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Lecteur IPTV"' });
    return res.end('Authentification requise');
  }
  let u;
  try { u = new URL(req.url, 'http://localhost'); } catch { return send(res, 400, 'Requête invalide'); }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Méthode non autorisée');
  if (u.pathname === '/api/proxy') return proxy(req, res, u).catch(() => send(res, 500, 'Erreur interne'));
  if (u.pathname === '/api/probe') return probe(req, res, u).catch(() => send(res, 500, 'Erreur interne'));
  if (u.pathname === '/api/transcode') return transcode(req, res, u).catch(() => send(res, 500, 'Erreur interne'));
  serveStatic(req, res, u.pathname);
}).listen(PORT, HOST, () => {
  console.log(`Lecteur IPTV prêt : http://localhost:${PORT} (conversion ffmpeg : ${HAS_FFMPEG ? 'oui' : 'non'})`);
  if (!AUTH_USER && !AUTH_PASS) {
    console.log('ATTENTION : aucun mot de passe (APP_USER / APP_PASS). Ne l\'expose pas sur Internet tel quel.');
  }
});
