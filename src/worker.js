// Lienvo - Worker de signalisation WebRTC et authentification.
import { DurableObject } from 'cloudflare:workers';

const TTL = 5 * 60 * 1000;
const MAX_FAILS = 8;
const SESSION_TTL = 8 * 60 * 60 * 1000;
const WS_TOKEN_TTL = 2 * 60 * 1000;
const APP_ORIGIN = 'https://lienvo-sdk-7789.vercel.app';
const ALLOWED_ORIGINS = new Set([
  APP_ORIGIN,
  'https://lienvo.jed-aloui.xyz',
  'https://lienvo-seven.vercel.app',
  'https://lienvo-git-main-sdk-7789.vercel.app'
]);
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function b64url(bytes) {
  let s = '';
  for (const byte of bytes) s += String.fromCharCode(byte);
  return btoa(s).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
function unb64url(value) {
  const s = value.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(s + '='.repeat((4 - s.length % 4) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function randomToken(size = 32) {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return b64url(bytes);
}
async function sha256(value) {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
}
function equalText(a, b) {
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}
function cookieValue(request, name) {
  const prefix = name + '=';
  const item = (request.headers.get('Cookie') || '').split(';').map(v => v.trim()).find(v => v.startsWith(prefix));
  return item ? item.slice(prefix.length) : '';
}
function setCookie(name, value, maxAge) {
  return name + '=' + value + '; Path=/; Max-Age=' + maxAge + '; HttpOnly; Secure; SameSite=Strict';
}
function deleteCookie(name) {
  return name + '=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict';
}
function normalizeTeacherPassword(value) {
  return String(value || '').toUpperCase().replace(/[\s-]/g, '');
}
function formatTeacherPassword(value) {
  return value.slice(0, 4) + '-' + value.slice(4, 8) + '-' + value.slice(8, 12);
}
function makeTeacherPassword() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let result = '';
  for (const byte of bytes) result += PASSWORD_ALPHABET[byte & 31];
  return result;
}
async function lookupTeacherPassword(password, pepper) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(password));
  return b64url(new Uint8Array(signature));
}
function apiJson(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      ...headers
    }
  });
}
function validOrigin(request) {
  const origin = request.headers.get('Origin');
  return !!origin && ALLOWED_ORIGINS.has(origin);
}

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
    if (url.pathname.startsWith('/admin-api/') || url.pathname.startsWith('/teacher-api/')) {
      return env.HUB.get(env.HUB.idFromName('global')).fetch(request);
    }
    if (url.pathname !== '/ws') return secure(new Response('Not found', { status: 404 }));
    if (request.headers.get('Upgrade') !== 'websocket') return secure(new Response('WebSocket attendu', { status: 426 }));
    const origin = request.headers.get('Origin');
    if (!origin || !ALLOWED_ORIGINS.has(origin)) return secure(new Response('Origine refusée', { status: 403 }));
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

async function iceConfig(env) {
  const iceServers = [{ urls: 'stun:stun.cloudflare.com:3478' }];
  let turnStatus = 'not_configured';
  if (env.TURN_KEY_ID && env.TURN_API_TOKEN) {
    try {
      const r = await fetch('https://rtc.live.cloudflare.com/v1/turn/keys/' + env.TURN_KEY_ID + '/credentials/generate-ice-servers', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.TURN_API_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: 86400 })
      });
      if (!r.ok) {
        turnStatus = 'upstream_' + r.status;
      } else {
        const payload = await r.json();
        const supplied = Array.isArray(payload.iceServers) ? payload.iceServers : [];
        const relays = supplied.filter(server => {
          const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
          return !!server.username && !!server.credential && urls.some(value => typeof value === 'string' && /^turns?:/i.test(value));
        });
        if (relays.length) {
          iceServers.push(...relays.map(s => ({ ...s, urls: [].concat(s.urls).filter(u => !/:53(\?|$)/.test(u)) })));
          turnStatus = 'ready';
        } else turnStatus = 'invalid_response';
      }
    } catch { turnStatus = 'network_error'; }
  } else if (env.TURN_URL) {
    iceServers.push({ urls: env.TURN_URL.split(','), username: env.TURN_USER, credential: env.TURN_PASS });
    turnStatus = env.TURN_USER && env.TURN_PASS ? 'ready' : 'incomplete_config';
  }
  return { iceServers, turnStatus };
}

export class Hub extends DurableObject {
  rooms = new Map();
  fails = new Map();
  connections = new Set();
  generating = false;

  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS credentials (id TEXT PRIMARY KEY, label TEXT NOT NULL, salt TEXT NOT NULL, password_hash TEXT NOT NULL, lookup_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, last_used INTEGER, revoked_at INTEGER)');
      ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, role TEXT NOT NULL, credential_id TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)');
      ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS ws_tokens (token_hash TEXT PRIMARY KEY, credential_id TEXT NOT NULL, expires_at INTEGER NOT NULL)');
      ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS login_attempts (ip_hash TEXT PRIMARY KEY, window_start INTEGER NOT NULL, count INTEGER NOT NULL)');
    });
  }

  sql(query, ...values) {
    return this.ctx.storage.sql.exec(query, ...values);
  }

  async takeLoginAttempt(ip) {
    const key = await sha256(ip || '?');
    const now = Date.now();
    const row = this.sql('SELECT window_start, count FROM login_attempts WHERE ip_hash = ?', key).toArray()[0];
    if (!row || now - row.window_start >= 10 * 60 * 1000) {
      this.sql('INSERT INTO login_attempts (ip_hash, window_start, count) VALUES (?, ?, 1) ON CONFLICT(ip_hash) DO UPDATE SET window_start = excluded.window_start, count = 1', key, now);
      return true;
    }
    if (row.count >= 5) return false;
    this.sql('UPDATE login_attempts SET count = count + 1 WHERE ip_hash = ?', key);
    return true;
  }

  async clearLoginAttempts(ip) {
    this.sql('DELETE FROM login_attempts WHERE ip_hash = ?', await sha256(ip || '?'));
  }

  async createSession(role, credentialId = null) {
    const token = randomToken(32);
    const tokenHash = await sha256(token);
    const now = Date.now();
    const expiresAt = now + SESSION_TTL;
    this.sql('INSERT INTO sessions (token_hash, role, credential_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', tokenHash, role, credentialId, now, expiresAt);
    const name = role === 'admin' ? 'lienvo_admin' : 'lienvo_teacher';
    return { token, cookie: setCookie(name, token, SESSION_TTL / 1000), expiresAt };
  }

  async getSession(request, role) {
    const name = role === 'admin' ? 'lienvo_admin' : 'lienvo_teacher';
    const token = cookieValue(request, name);
    if (!token || token.length > 128) return null;
    const tokenHash = await sha256(token);
    const row = this.sql('SELECT token_hash, role, credential_id, expires_at FROM sessions WHERE token_hash = ? AND role = ?', tokenHash, role).toArray()[0];
    if (!row || row.expires_at <= Date.now()) {
      if (row) this.sql('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
      return null;
    }
    if (role === 'teacher') {
      const active = this.sql('SELECT id FROM credentials WHERE id = ? AND revoked_at IS NULL', row.credential_id).toArray()[0];
      if (!active) {
        this.sql('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
        return null;
      }
    }
    return row;
  }

  async makeWsToken(credentialId) {
    const token = randomToken(32);
    const hash = await sha256(token);
    const expiresAt = Date.now() + WS_TOKEN_TTL;
    this.sql('DELETE FROM ws_tokens WHERE expires_at <= ?', Date.now());
    this.sql('INSERT INTO ws_tokens (token_hash, credential_id, expires_at) VALUES (?, ?, ?)', hash, credentialId, expiresAt);
    return token;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/admin-api/')) return this.adminRoute(request, url);
    if (url.pathname.startsWith('/teacher-api/')) return this.teacherRoute(request, url);

    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const c = { ws: server, ip: request.headers.get('cf-connecting-ip') || '?', role: null, peer: null, code: null, authenticated: false, credentialId: null };
    this.connections.add(c);
    server.addEventListener('message', e => this.onMessage(c, e.data));
    server.addEventListener('close', () => { this.connections.delete(c); this.leave(c); });
    server.addEventListener('error', () => { this.connections.delete(c); this.leave(c); });
    return new Response(null, { status: 101, webSocket: client });
  }

  async adminRoute(request, url) {
    if (request.method !== 'GET' && !validOrigin(request)) return apiJson({ error: 'Origine refusée.' }, 403);
    if (url.pathname === '/admin-api/login' && request.method === 'POST') {
      const ip = request.headers.get('cf-connecting-ip') || '?';
      if (!await this.takeLoginAttempt(ip)) return apiJson({ ok: false, error: 'Trop de tentatives. Réessaie dans dix minutes.' }, 429);
      let body;
      try { body = await request.json(); } catch { return apiJson({ ok: false }, 400); }
      const password = typeof body.password === 'string' ? body.password : '';
      if (!password || password.length > 4096 || !this.env.ADMIN_PASSWORD) return apiJson({ ok: false, error: 'Mot de passe incorrect.' }, 401);
      const expected = await sha256(this.env.ADMIN_PASSWORD);
      const supplied = await sha256(password);
      if (!equalText(expected, supplied)) return apiJson({ ok: false, error: 'Mot de passe incorrect.' }, 401);
      await this.clearLoginAttempts(ip);
      const session = await this.createSession('admin');
      return apiJson({ ok: true }, 200, { 'Set-Cookie': session.cookie });
    }
    if (url.pathname === '/admin-api/session' && request.method === 'GET') {
      const session = await this.getSession(request, 'admin');
      return apiJson({ authenticated: !!session });
    }
    if (url.pathname === '/admin-api/logout' && request.method === 'POST') {
      const token = cookieValue(request, 'lienvo_admin');
      if (token) this.sql('DELETE FROM sessions WHERE token_hash = ?', await sha256(token));
      return apiJson({ ok: true }, 200, { 'Set-Cookie': deleteCookie('lienvo_admin') });
    }

    const admin = await this.getSession(request, 'admin');
    if (!admin) return apiJson({ error: 'Authentification administrateur requise.' }, 401);

    if (url.pathname === '/admin-api/credentials/reset' && request.method === 'POST') {
      // Reset complet : invalide tous les accès professeurs, sessions et jetons WebSocket.
      this.sql("DELETE FROM sessions WHERE role = 'teacher'");
      this.sql('DELETE FROM ws_tokens');
      this.sql('DELETE FROM credentials');
      for (const connection of this.connections) {
        if (connection.role === 'teacher' || connection.credentialId) {
          try { connection.ws.close(1008, 'Accès professeur réinitialisés'); } catch {}
          this.leave(connection);
        }
      }
      return apiJson({ ok: true, reset: true });
    }

    if (url.pathname === '/admin-api/credentials' && request.method === 'GET') {
      const rows = this.sql('SELECT id, label, created_at, last_used, revoked_at FROM credentials ORDER BY created_at DESC').toArray();
      const active = rows.filter(row => row.revoked_at === null).length;
      return apiJson({ active, limit: 30, credentials: rows });
    }

    if (url.pathname === '/admin-api/credentials/generate' && request.method === 'POST') {
      if (this.generating) return apiJson({ error: 'Une génération est déjà en cours.' }, 409);
      this.generating = true;
      try {
        const active = this.sql('SELECT COUNT(*) AS n FROM credentials WHERE revoked_at IS NULL').one().n;
        const total = this.sql('SELECT COUNT(*) AS n FROM credentials').one().n;
        const missing = Math.max(0, 30 - active);
        const generated = [];
        for (let i = 0; i < missing; i++) {
          const password = makeTeacherPassword();
          const normalized = normalizeTeacherPassword(formatTeacherPassword(password));
          // Codes uniformément aléatoires (60 bits) : HMAC-SHA-256 avec le secret serveur comme clé.
          const lookupHash = await lookupTeacherPassword(normalized, this.env.ADMIN_PASSWORD);
          const salt = 'hmac-sha256-v1';
          const passwordHash = lookupHash;
          const id = crypto.randomUUID();
          const label = 'Professeur ' + String(total + i + 1).padStart(2, '0');
          const createdAt = Date.now();
          this.sql('INSERT INTO credentials (id, label, salt, password_hash, lookup_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, label, salt, passwordHash, lookupHash, createdAt);
          generated.push({ id, label, password: formatTeacherPassword(password), created_at: createdAt });
        }
        return apiJson({ generated, active: active + generated.length, limit: 30, note: generated.length ? 'Les mots de passe ne seront plus affichés après cette réponse.' : '30 accès actifs existent déjà.' });
      } finally {
        this.generating = false;
      }
    }

    const revokeMatch = url.pathname.match(/^\/admin-api\/credentials\/([a-f0-9-]+)\/revoke$/i);
    if (revokeMatch && request.method === 'POST') {
      const id = revokeMatch[1];
      this.sql('UPDATE credentials SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', Date.now(), id);
      this.sql('DELETE FROM sessions WHERE credential_id = ?', id);
      this.sql('DELETE FROM ws_tokens WHERE credential_id = ?', id);
      for (const connection of this.connections) {
        if (connection.credentialId === id) {
          try { connection.ws.close(1008, 'Accès révoqué'); } catch {}
          this.leave(connection);
        }
      }
      return apiJson({ ok: true });
    }
    return apiJson({ error: 'Route introuvable.' }, 404);
  }

  async teacherRoute(request, url) {
    if (request.method !== 'GET' && !validOrigin(request)) return apiJson({ error: 'Origine refusée.' }, 403);
    if (url.pathname === '/teacher-api/login' && request.method === 'POST') {
      const ip = request.headers.get('cf-connecting-ip') || '?';
      if (!await this.takeLoginAttempt(ip)) return apiJson({ ok: false, error: 'Trop de tentatives. Réessaie dans dix minutes.' }, 429);
      let body;
      try { body = await request.json(); } catch { return apiJson({ ok: false }, 400); }
      const normalized = normalizeTeacherPassword(body && body.password);
      if (!/^[A-Z2-9]{12}$/.test(normalized) || !this.env.ADMIN_PASSWORD) return apiJson({ ok: false, error: 'Mot de passe invalide ou accès révoqué.' }, 401);
      const lookupHash = await lookupTeacherPassword(normalized, this.env.ADMIN_PASSWORD);
      const row = this.sql('SELECT id, salt, password_hash FROM credentials WHERE lookup_hash = ? AND revoked_at IS NULL', lookupHash).toArray()[0];
      if (!row || !equalText(lookupHash, row.password_hash)) {
        return apiJson({ ok: false, error: 'Mot de passe invalide ou accès révoqué.' }, 401);
      }
      await this.clearLoginAttempts(ip);
      this.sql('UPDATE credentials SET last_used = ? WHERE id = ?', Date.now(), row.id);
      const session = await this.createSession('teacher', row.id);
      return apiJson({ ok: true }, 200, { 'Set-Cookie': session.cookie });
    }
    if (url.pathname === '/teacher-api/session' && request.method === 'GET') {
      const session = await this.getSession(request, 'teacher');
      if (!session) return apiJson({ authenticated: false });
      const wsToken = await this.makeWsToken(session.credential_id);
      return apiJson({ authenticated: true, wsToken, expires_at: session.expires_at });
    }
    if (url.pathname === '/teacher-api/logout' && request.method === 'POST') {
      const token = cookieValue(request, 'lienvo_teacher');
      if (token) this.sql('DELETE FROM sessions WHERE token_hash = ?', await sha256(token));
      return apiJson({ ok: true }, 200, { 'Set-Cookie': deleteCookie('lienvo_teacher') });
    }
    return apiJson({ error: 'Route introuvable.' }, 404);
  }

  async onMessage(c, raw) {
    if (typeof raw !== 'string' || raw.length > 65536) return;
    let message;
    try { message = JSON.parse(raw); } catch { return; }

    if (!c.authenticated) {
      if (message.type !== 'auth' || typeof message.token !== 'string' || message.token.length > 128) {
        this.send(c, { type: 'error', reason: 'auth' });
        try { c.ws.close(1008, 'Authentification requise'); } catch {}
        return;
      }
      const tokenHash = await sha256(message.token);
      const row = this.sql('SELECT wt.credential_id FROM ws_tokens wt INNER JOIN credentials cr ON cr.id = wt.credential_id WHERE wt.token_hash = ? AND wt.expires_at > ? AND cr.revoked_at IS NULL', tokenHash, Date.now()).toArray()[0];
      this.sql('DELETE FROM ws_tokens WHERE token_hash = ?', tokenHash);
      if (!row) {
        this.send(c, { type: 'error', reason: 'auth' });
        try { c.ws.close(1008, 'Session expirée'); } catch {}
        return;
      }
      c.authenticated = true;
      c.credentialId = row.credential_id;
      this.send(c, { type: 'authenticated' });
      return;
    }

    if (message.type === 'ping') return;
    if (message.type === 'host' && !c.role) {
      c.role = 'pc';
      this.offerCode(c);
    } else if (message.type === 'join' && !c.role) {
      if (this.locked(c.ip)) return this.send(c, { type: 'error', reason: 'locked' });
      const code = String(message.code || '').replace(/\s/g, '');
      if (!/^\d{6}$/.test(code)) { this.fail(c.ip); return this.send(c, { type: 'error', reason: 'invalid' }); }
      const room = this.rooms.get(code);
      if (!room) { this.fail(c.ip); return this.send(c, { type: 'error', reason: 'invalid' }); }
      c.role = 'phone';
      clearTimeout(room.timer);
      this.rooms.delete(code);
      room.pc.code = null;
      room.pc.peer = c;
      c.peer = room.pc;
      const ice = await iceConfig(this.env);
      if (c.peer !== room.pc) return;
      this.send(room.pc, { type: 'paired', ...ice });
      this.send(c, { type: 'paired', ...ice });
    } else if (message.type === 'signal' && c.peer) {
      this.send(c.peer, { type: 'signal', data: message.data });
    }
  }

  send(c, message) {
    try { c.ws.send(JSON.stringify(message)); } catch {}
  }

  locked(ip) {
    const fail = this.fails.get(ip);
    if (!fail) return false;
    if (Date.now() > fail.until) { this.fails.delete(ip); return false; }
    return fail.n >= MAX_FAILS;
  }
  fail(ip) {
    const fail = this.fails.get(ip) || { n: 0, until: Date.now() + 60000 };
    fail.n++;
    this.fails.set(ip, fail);
  }

  newCode() {
    let code;
    do {
      const values = new Uint32Array(1);
      crypto.getRandomValues(values);
      if (values[0] >= 4294000000) continue;
      code = String(values[0] % 1000000).padStart(6, '0');
    } while (this.rooms.has(code));
    return code;
  }
  release(client) {
    if (!client.code) return;
    const room = this.rooms.get(client.code);
    if (room) clearTimeout(room.timer);
    this.rooms.delete(client.code);
    client.code = null;
  }
  offerCode(client) {
    this.release(client);
    const code = this.newCode();
    const timer = setTimeout(() => this.offerCode(client), TTL);
    this.rooms.set(code, { pc: client, timer });
    client.code = code;
    this.send(client, { type: 'code', code, expiresAt: Date.now() + TTL });
  }
  leave(client) {
    if (client.role === 'pc') this.release(client);
    const peer = client.peer;
    if (!peer) return;
    client.peer = null;
    peer.peer = null;
    this.send(peer, { type: 'peer-left' });
    if (peer.role === 'pc') this.offerCode(peer);
  }
}