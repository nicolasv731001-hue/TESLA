const http = require('http');
const KEY = process.env.RELAY_SECRET || '';
if (!/^[A-Za-z0-9_-]{20,}$/.test(KEY)) throw new Error('RELAY_SECRET : 20 lettres ou chiffres minimum');
const viewers = new Set();
let gestures = [];

const page = `<!doctype html><meta name=viewport content="width=device-width">
<body style="margin:0;background:#000;text-align:center">
<img id=v draggable=false src="/video/${KEY}" style="max-width:100vw;max-height:100vh;touch-action:none">
<script>let a,t;function at(e){let r=v.getBoundingClientRect();return[(e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height]}
v.onpointerdown=e=>{v.setPointerCapture(e.pointerId);a=at(e);t=Date.now()};
v.onpointerup=e=>{if(a)fetch('/g/${KEY}?'+[...a,...at(e),Date.now()-t]);a=null}</script>`;

http.createServer((req, res) => {
  const [path, query] = req.url.split('?');
  if (req.method === 'POST' && path === '/up' && req.headers['x-key'] === KEY) {
    const chunks = [];
    let size = 0;
    req.on('data', c => { size += c.length; if (size > 2e6) req.destroy(); else chunks.push(c); });
    req.on('end', () => {
      const img = Buffer.concat(chunks);
      for (const v of viewers) {
        if (v.writableLength > 1e6) continue;
        v.write(`--img\r\nContent-Type: image/jpeg\r\nContent-Length: ${img.length}\r\n\r\n`);
        v.write(img);
        v.write('\r\n');
      }
      res.end(gestures.join('\n'));
      gestures = [];
    });
  } else if (path === `/v/${KEY}`) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer' });
    res.end(page);
  } else if (path === `/video/${KEY}`) {
    res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=img', 'Cache-Control': 'no-store' });
    viewers.add(res);
    res.on('close', () => viewers.delete(res));
  } else if (path === `/g/${KEY}` && /^(-?[\d.e-]+,){4}\d+$/.test(query || '')) {
    if (gestures.length < 20) gestures.push(query);
    res.end('ok');
  } else {
    res.writeHead(404);
    res.end();
  }
}).listen(process.env.PORT || 3000);
