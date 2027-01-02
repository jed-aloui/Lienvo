// Lienvo sur Cloudflare Workers : pages statiques + appairage (Durable Object).
// La vidéo et les fichiers ne passent jamais ici : ils vont en pair à pair (WebRTC).
import { DurableObject } from 'cloudflare:workers';

const TTL = 5 * 60 * 1000;  // validité d'un code
const MAX_FAILS = 8;        // essais ratés par IP et par minute

const APP_ORIGIN = 'https://lienvo-sdk-7789.vercel.app';
const ALLOWED_ORIGINS = new Set([
  APP_ORIGIN,
  'https://lienvo.jed-aloui.xyz',
  'https://lienvo-seven.vercel.app',
  'https://lienvo-git-main-sdk-7789.vercel.app'
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET') {
      return secure(new Response(JSON.stringify({ service: 'lienvo-signaling', status: 'ok' }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }));
    }
    if (url.pathname === '/' && request.method === 'GET') return Response.redirect(APP_ORIGIN + '/', 302);
    if (url.pathname === '/p' && request.method === 'GET') {
      const target = new URL('/phone.html', APP_ORIGIN);
      target.search = url.search;
      return Response.redirect(target.href, 302);
    }
    if (url.pathname.startsWith('/admin/')) return env.HUB.get(env.HUB.idFromName('global')).fetch(request);\n    if (url.pathname !== '/ws') return secure(new Response('Not found', { status: 404 }));
    if (request.headers.get('Upgrade') !== 'websocket') return secure(new Response('WebSocket attendu', { status: 426 }));
    const origin = request.headers.get('Origin');
    let requestOrigin = '';
    try { requestOrigin = origin ? new URL(origin).origin : ''; } catch {}
    if (!ALLOWED_ORIGINS.has(requestOrigin)) return secure(new Response('Origine refusée', { status: 403 }));
    return env.HUB.get(env.HUB.idFromName('global')).fetch(request);
  }
};

function secure(response) {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), fullscreen=(self)');
  headers.set('Cache-Control', 'no-store');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
// STUN Cloudflare, plus TURN Cloudflare (TURN_KEY_ID + TURN_API_TOKEN) ou TURN générique (TURN_URL, TURN_USER, TURN_PASS)
async function iceConfig(env) {
  const iceServers = [{ urls: 'stun:stun.cloudflare.com:3478' }];
  let turnStatus = 'not_configured';
  if (env.TURN_KEY_ID && env.TURN_API_TOKEN) {
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: 86400 })
      });
      if (!r.ok) {
        turnStatus = `upstream_${r.status}`;
      } else {
        const payload = await r.json();
        const supplied = Array.isArray(payload.iceServers) ? payload.iceServers : [];
        const relays = supplied.filter(server => {
          const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
          return !!server.username && !!server.credential && urls.some(value => typeof value === 'string' && /^turns?:/i.test(value));
        });
        if (relays.length) {
          // les navigateurs bloquent le port 53 : on retire ces adresses
          iceServers.push(...relays.map(s => ({ ...s, urls: [].concat(s.urls).filter(u => !/:53(\?|$)/.test(u)) })));
          turnStatus = 'ready';
        } else {
          turnStatus = 'invalid_response';
        }
      }
    } catch {
      turnStatus = 'network_error';
    }
  } else if (env.TURN_URL) {
    iceServers.push({ urls: env.TURN_URL.split(','), username: env.TURN_USER, credential: env.TURN_PASS });
    turnStatus = env.TURN_USER && env.TURN_PASS ? 'ready' : 'incomplete_config';
  }
  return { iceServers, turnStatus };
}

export class Hub extends DurableObject {
  rooms = new Map(); // code -> { pc, timer }
  fails = new Map(); // ip -> { n, until }\n  adminFails = new Map(); // ip -> { n, until }

  async fetch(request) {
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const c = { ws: server, ip: request.headers.get('cf-connecting-ip') || '?', role: null, peer: null, code: null };
    server.addEventListener('message', e => this.onMessage(c, e.data));
    server.addEventListener('close', () => this.leave(c));
    server.addEventListener('error', () => this.leave(c));
    return new Response(null, { status: 101, webSocket: client });
  }

  send(c, m) { try { c.ws.send(JSON.stringify(m)); } catch {} }

  async adminLogin(request) {
    const origin = request.headers.get('Origin');
    if (!origin || !ALLOWED_ORIGINS.has(origin)) return new Response('Forbidden', { status: 403 });
    const ip = request.headers.get('cf-connecting-ip') || '?';
    const now = Date.now();
    const entry = this.adminFails.get(ip);
    if (entry && now < entry.until && entry.n >= 5) return new Response(JSON.stringify({ ok: false, error: 'Trop de tentatives. Réessaie dans une minute.' }), { status: 429, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    let body;
    try { body = await request.json(); } catch { return new Response('Bad request', { status: 400 }); }
    if (typeof body.password !== 'string' || body.password.length > 4096 || !this.env.ADMIN_PASSWORD) return new Response(JSON.stringify({ ok: false }), { status: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    const enc = new TextEncoder();
    const digest = async value => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value)));
    const [a, b] = await Promise.all([digest(body.password), digest(this.env.ADMIN_PASSWORD)]);
    let diff = a.length ^ b.length;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    if (diff !== 0) {
      const current = entry && now < entry.until ? entry : { n: 0, until: now + 60000 };
      current.n++; this.adminFails.set(ip, current);
      return new Response(JSON.stringify({ ok: false, error: 'Mot de passe incorrect.' }), { status: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    }
    this.adminFails.delete(ip);
    const exp = now + 12 * 60 * 60 * 1000;
    const payload = btoa(JSON.stringify({ exp })).replace(/=/g, '').replace(/\\+/g, '-').replace(/\\//g, '_');
    const keyBytes = await digest(this.env.ADMIN_PASSWORD);
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(payload)));
    const signature = btoa(String.fromCharCode(...sig)).replace(/=/g, '').replace(/\\+/g, '-').replace(/\\//g, '_');
    return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'lienvo_admin=' + payload + '.' + signature + '; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Strict', 'Cache-Control': 'no-store' } });
  }

  async adminSession(request) {
    const token = (request.headers.get('Cookie') || '').split(';').map(v => v.trim()).find(v => v.startsWith('lienvo_admin='))?.slice(13);
    if (!token || !this.env.ADMIN_PASSWORD) return new Response(JSON.stringify({ authenticated: false }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    const [payload, signature, extra] = token.split('.');
    if (!payload || !signature || extra) return new Response(JSON.stringify({ authenticated: false }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    try {
      const enc = new TextEncoder();
      const keyBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(this.env.ADMIN_PASSWORD)));
      const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const expected = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(payload)));
      const actual = Uint8Array.from(atob(signature.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - signature.length % 4) % 4)), ch => ch.charCodeAt(0));
      let diff = expected.length ^ actual.length;
      for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ (actual[i] || 0);
      const data = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - payload.length % 4) % 4)));
      const authenticated = diff === 0 && Number.isFinite(data.exp) && data.exp > Date.now();
      return new Response(JSON.stringify({ authenticated }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    } catch {
      return new Response(JSON.stringify({ authenticated: false }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    }
  }

  locked(ip) {
    const f = this.fails.get(ip);
    if (!f) return false;
    if (Date.now() > f.until) { this.fails.delete(ip); return false; }
    return f.n >= MAX_FAILS;
  }
  fail(ip) {
    const f = this.fails.get(ip) || { n: 0, until: Date.now() + 60000 };
    f.n++; this.fails.set(ip, f);
  }

  newCode() {
    let c;
    do {
      const values = new Uint32Array(1);
      crypto.getRandomValues(values);
      if (values[0] >= 4294000000) continue;
      c = String(values[0] % 1e6).padStart(6, '0');
    } while (this.rooms.has(c));
    return c;
  }
  release(c) {
    if (!c.code) return;
    const r = this.rooms.get(c.code);
    if (r) clearTimeout(r.timer);
    this.rooms.delete(c.code);
    c.code = null;
  }
  offerCode(c) {
    this.release(c);
    const code = this.newCode();
    const timer = setTimeout(() => this.offerCode(c), TTL); // expiré : nouveau code automatique
    this.rooms.set(code, { pc: c, timer });
    c.code = code;
    this.send(c, { type: 'code', code, expiresAt: Date.now() + TTL });
  }

  async onMessage(c, raw) {
    if (typeof raw !== 'string' || raw.length > 65536) return;
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.type === 'host' && !c.role) {
      c.role = 'pc'; this.offerCode(c);
    } else if (m.type === 'join' && !c.role) {
      if (this.locked(c.ip)) return this.send(c, { type: 'error', reason: 'locked' });
      const code = String(m.code || '').replace(/\s/g, '');
      if (!/^\d{6}$/.test(code)) { this.fail(c.ip); return this.send(c, { type: 'error', reason: 'invalid' }); }
      const room = this.rooms.get(code);
      if (!room) { this.fail(c.ip); return this.send(c, { type: 'error', reason: 'invalid' }); }
      c.role = 'phone';
      clearTimeout(room.timer);
      this.rooms.delete(code);   // usage unique
      room.pc.code = null;
      room.pc.peer = c; c.peer = room.pc;
      // les identifiants TURN ne sont donnés qu'aux deux appareils appairés
      const ice = await iceConfig(this.env);
      if (c.peer !== room.pc) return;
      this.send(room.pc, { type: 'paired', ...ice });
      this.send(c, { type: 'paired', ...ice });
    } else if (m.type === 'signal' && c.peer) {
      this.send(c.peer, { type: 'signal', data: m.data });
    }
  }

  leave(c) {
    if (c.role === 'pc') this.release(c);
    const p = c.peer;
    if (!p) return;
    c.peer = null; p.peer = null;
    this.send(p, { type: 'peer-left' });
    if (p.role === 'pc') this.offerCode(p);
  }
}
