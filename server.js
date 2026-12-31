// Seep relay + static file server. Zero dependencies, Node 16+.
// Serves the game files and relays messages between players. It never inspects game data.
// Local:  node server.js        (PORT env var overrides the default 8000)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT) || 8000;
const STATIC = {
  '/': 'index.html', '/index.html': 'index.html', '/style.css': 'style.css',
  '/engine.js': 'engine.js', '/host.js': 'host.js', '/ui.js': 'ui.js'
};
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript' };
const TOKEN_RE = /^[A-Za-z0-9]{6,40}$/;
const CODE_RE = /^[A-Z]{4}$/;

// rooms: code -> { hostToken, clients: Map(token -> { token, res, online, last }) }
const rooms = new Map();

function lanAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach((name) => {
    (ifs[name] || []).forEach((a) => {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254')) out.push(a.address);
    });
  });
  return out;
}

function deliver(client, msg, store) {
  if (store) client.last = msg;
  if (client.online && client.res) client.res.write('data: ' + msg + '\n\n');
}

function presence(room, token, online) {
  const host = room.clients.get(room.hostToken);
  if (token !== room.hostToken && host) {
    deliver(host, JSON.stringify({ type: 'presence', token: token, online: online }), false);
  }
  if (token === room.hostToken) {
    room.clients.forEach((c) => {
      if (c.token !== token) deliver(c, JSON.stringify({ type: 'host-status', online: online }), false);
    });
  }
}

function text(res, code, body, type) {
  res.writeHead(code, { 'Content-Type': (type || 'text/plain') + '; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, cb) {
  let size = 0;
  const chunks = [];
  req.on('data', (c) => {
    size += c.length;
    if (size > 200000) { req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', () => cb(Buffer.concat(chunks).toString('utf8')));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const q = url.searchParams;

  if (p === '/api/room') {
    const code = q.get('code') || '', token = q.get('token') || '';
    if (!CODE_RE.test(code) || !TOKEN_RE.test(token)) return text(res, 400, 'bad');
    const existing = rooms.get(code);
    if (existing) return text(res, existing.hostToken === token ? 200 : 409, existing.hostToken === token ? 'ok' : 'conflict');
    rooms.set(code, { hostToken: token, clients: new Map() });
    return text(res, 200, 'ok');
  }

  if (p === '/api/check') {
    return rooms.has(q.get('room') || '') ? text(res, 200, 'ok') : text(res, 404, 'no such room');
  }

  if (p === '/api/info') return text(res, 200, JSON.stringify(lanAddresses()), 'application/json');

  if (p === '/api/send' && req.method === 'POST') {
    const room = rooms.get(q.get('room') || '');
    const token = q.get('token') || '', to = q.get('to') || '';
    return readBody(req, (body) => {
      body = body.replace(/[\r\n]+/g, ' ');
      if (body.charAt(0) !== '{') return text(res, 400, 'bad body');
      const me = room && room.clients.get(token);
      if (!room || !me) return text(res, 404, 'unknown');
      if (token === room.hostToken) {
        room.clients.forEach((c) => {
          if (c.token === room.hostToken) return;
          if (to === '*' || to === c.token) deliver(c, body, true);
        });
      } else {
        const host = room.clients.get(room.hostToken);
        if (host) deliver(host, '{"type":"from","token":"' + token + '","msg":' + body + '}', false);
      }
      text(res, 200, 'ok');
    });
  }

  if (p === '/api/events') {
    const roomCode = q.get('room') || '', token = q.get('token') || '';
    const room = rooms.get(roomCode);
    if (!room || !TOKEN_RE.test(token)) return text(res, 404, 'no such room');
    let me = room.clients.get(token);
    if (!me) { me = { token: token, res: null, online: false, last: null }; room.clients.set(token, me); }
    if (me.res) { try { me.res.end(); } catch (e) { /* ignore */ } }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive', 'X-Accel-Buffering': 'no'
    });
    res.write(': connected\n\n');
    me.res = res;
    me.online = true;
    if (token !== room.hostToken) {
      const host = room.clients.get(room.hostToken);
      res.write('data: ' + JSON.stringify({ type: 'host-status', online: !!(host && host.online) }) + '\n\n');
    }
    if (me.last) res.write('data: ' + me.last + '\n\n');
    presence(room, token, true);
    req.on('close', () => {
      if (me.res === res) { me.online = false; me.res = null; presence(room, token, false); }
    });
    return;
  }

  const file = STATIC[p];
  if (!file) return text(res, 404, 'not found');
  fs.readFile(path.join(__dirname, file), (err, data) => {
    if (err) return text(res, 404, 'not found');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] + '; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

// Keep idle SSE connections alive through proxies.
setInterval(() => {
  rooms.forEach((room) => room.clients.forEach((c) => { if (c.online && c.res) c.res.write(': ping\n\n'); }));
}, 15000);

server.listen(PORT, '0.0.0.0', () => {
  console.log('Seep server running on port ' + PORT);
  console.log('Open http://localhost:' + PORT);
  lanAddresses().forEach((ip) => console.log('Players on your Wi-Fi: http://' + ip + ':' + PORT));
});
