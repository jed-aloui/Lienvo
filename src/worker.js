// Lienvo sur Cloudflare Workers : pages statiques + appairage (Durable Object).
// La vidéo et les fichiers ne passent jamais ici : ils vont en pair à pair (WebRTC).
import { DurableObject } from 'cloudflare:workers';

const TTL = 5 * 60 * 1000;  // validité d'un code
const MAX_FAILS = 8;        // essais ratés par IP et par minute

const APP_ORIGIN = 'https://lienvo.jed-aloui.xyz';

function secureHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), fullscreen=(self)',
    'Cache-Control': 'no-store',
    ...extra
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET') {
      return new Response(JSON.stringify({ service: 'lienvo-signaling', status: 'ok' }), {
        headers: secureHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      });
    }
    if (url.pathname !== '/ws') return new Response('Not found', { status: 404, headers: secureHeaders() });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket attendu', { status: 426, headers: secureHeaders() });
    const origin = request.headers.get('Origin');
    let allowed = false;
    try { allowed = new URL(origin).origin === APP_ORIGIN; } catch {}
    if (!allowed) return new Response('Origine refusée', { status: 403, headers: secureHeaders() });
    return env.HUB.get(env.HUB.idFromName('global')).fetch(request);
  }
};

// STUN Cloudflare, plus TURN Cloudflare (TURN_KEY_ID + TURN_API_TOKEN) ou TURN générique (TURN_URL, TURN_USER, TURN_PASS)
async function iceConfig(env) {
  const iceServers = [{ urls: 'stun:stun.cloudflare.com:3478' }];
  let turnStatus = 'not_configured';
  if (env.TURN_KEY_ID && env.TURN_API_TOKEN) {
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: 7200 })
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
  fails = new Map(); // ip -> { n, until }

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

  locked(ip) {
    const f = this.fails.get(ip);
    if (!f) return false;
    if (Date.now() > f.until) { this.fails.delete(ip); return false; }
    return f.n >= MAX_FAILS;
  }
  fail(ip) {
    const now = Date.now();
    let f = this.fails.get(ip);
    if (!f || now >= f.until) {
      f = { n: 0, until: now + 60000 };
      this.fails.set(ip, f);
      setTimeout(() => {
        if (this.fails.get(ip) === f && Date.now() >= f.until) this.fails.delete(ip);
      }, 60000);
    }
    f.n++;
    this.fails.set(ip, f);
    if (this.fails.size > 4096) {
      for (const [key, value] of this.fails) {
        if (Date.now() >= value.until) this.fails.delete(key);
        if (this.fails.size <= 3072) break;
      }
    }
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
    } else if (m.type === 'signal' && c.peer && m.data && typeof m.data === 'object' && !Array.isArray(m.data)) {
      const hasSdp = typeof m.data.sdp === 'object' && m.data.sdp !== null;
      const hasCandidate = typeof m.data.candidate === 'object' && m.data.candidate !== null;
      if (hasSdp !== hasCandidate) this.send(c.peer, { type: 'signal', data: m.data });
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
