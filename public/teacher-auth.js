(() => {
  let pending = null;
  let overlay = null;

  async function readSession() {
    const response = await fetch('/teacher-api/session', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store'
    });
    if (!response.ok) throw new Error('Le service de connexion ne répond pas correctement.');
    return response.json();
  }

  function showGate(message) {
    if (!overlay) {
      const style = document.createElement('style');
      style.textContent = [
        '#lienvo-auth-gate{position:fixed;inset:0;z-index:99999;display:grid;place-items:center;min-height:100dvh;padding:1.25rem;box-sizing:border-box;background:radial-gradient(ellipse at 50% 0%,#1d3558 0%,#101d33 42%,#08111f 100%);font-family:inherit;color:#f8fafc}',
        '#lienvo-auth-card{box-sizing:border-box;width:min(100%,27rem);padding:clamp(1.4rem,5vw,2rem);border:1px solid #ffffff20;border-radius:22px;background:#f8fafc;color:#101827;box-shadow:0 28px 90px #0008}',
        '#lienvo-auth-card h2{margin:.35rem 0 .65rem;font-size:1.7rem;letter-spacing:-.035em}',
        '#lienvo-auth-card p{color:#536174;line-height:1.55}',
        '#lienvo-auth-card label{display:block;margin:1.2rem 0 .45rem;font-weight:700}',
        '#lienvo-auth-password{box-sizing:border-box;width:100%;padding:.85rem 1rem;border:1px solid #cbd4df;border-radius:10px;font:700 1.15rem/1.3 ui-monospace,monospace;letter-spacing:.08em;text-transform:uppercase}',
        '#lienvo-auth-submit{width:100%;margin-top:1rem;padding:.9rem 1rem;border:0;border-radius:10px;background:#172b4d;color:#fff;font:700 1rem system-ui,sans-serif;cursor:pointer}',
        '#lienvo-auth-submit:disabled{opacity:.55;cursor:wait}',
        '#lienvo-auth-admin{display:block;margin-top:.85rem;padding:.75rem 1rem;border:1px solid #cbd4df;border-radius:10px;color:#172b4d;text-align:center;text-decoration:none;font-weight:700}',
        '#lienvo-auth-error{min-height:1.4em;color:#b42318!important;font-weight:650;font-size:.92rem}'
      ].join('');
      document.head.append(style);
      overlay = document.createElement('div');
      overlay.id = 'lienvo-auth-gate';
      overlay.innerHTML = '<section id="lienvo-auth-card" role="dialog" aria-modal="true" aria-labelledby="lienvo-auth-title"><div style="font-size:.76rem;font-weight:800;letter-spacing:.12em;color:#52637b">LIENVO · ACCÈS PROFESSEUR</div><h2 id="lienvo-auth-title">Connexion requise</h2><p>Saisis le mot de passe personnel qui t’a été remis par l’administrateur.</p><form id="lienvo-auth-form"><label for="lienvo-auth-password">Mot de passe professeur</label><input id="lienvo-auth-password" type="password" autocomplete="current-password" autocapitalize="characters" spellcheck="false" maxlength="20" required><button id="lienvo-auth-submit" type="submit">Se connecter</button><a id="lienvo-auth-admin" href="/admin">Administration · Connexion admin</a><p id="lienvo-auth-error" role="alert"></p></form></section>';
      document.body.append(overlay);
      const input = document.getElementById('lienvo-auth-password');
      const form = document.getElementById('lienvo-auth-form');
      const submit = document.getElementById('lienvo-auth-submit');
      const error = document.getElementById('lienvo-auth-error');
      form.addEventListener('submit', async event => {
        event.preventDefault();
        submit.disabled = true;
        submit.textContent = 'Vérification…';
        error.textContent = '';
        try {
          const response = await fetch('/teacher-api/login', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: input.value })
          });
          const result = await response.json();
          if (!response.ok || !result.ok) throw new Error(result.error || 'Connexion refusée.');
          input.value = '';
          const session = await readSession();
          if (!session.authenticated || !session.wsToken) throw new Error('La session n’a pas pu être ouverte. Réessaie.');
          overlay.remove();
          overlay = null;
          const resolve = pending;
          pending = null;
          if (resolve) resolve(session.wsToken);
        } catch (failure) {
          error.textContent = failure.message || 'Impossible de se connecter. Réessaie.';
        } finally {
          if (overlay) {
            submit.disabled = false;
            submit.textContent = 'Se connecter';
            input.focus();
          }
        }
      });
    }
    const error = document.getElementById('lienvo-auth-error');
    error.textContent = message || '';
    document.getElementById('lienvo-auth-password').focus();
  }

  async function getWsToken() {
    try {
      const session = await readSession();
      if (session.authenticated && session.wsToken) return session.wsToken;
      return await new Promise(resolve => {
        pending = resolve;
        showGate('');
      });
    } catch (failure) {
      return await new Promise(resolve => {
        pending = resolve;
        showGate(failure.message || 'Connexion au service indisponible.');
      });
    }
  }

  window.LienvoAuth = { getWsToken };
})();