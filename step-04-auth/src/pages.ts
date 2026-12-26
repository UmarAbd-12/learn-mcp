function htmlPage(title: string, body: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title} — Stockroom MCP</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 16px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 24px; width: 100%; max-width: 400px; box-shadow: 0 10px 25px rgba(0,0,0,0.3); }
    h1 { font-size: 1.25rem; margin: 0 0 8px; }
    p { color: #94a3b8; font-size: 0.9rem; margin: 0 0 16px; }
    label { display: block; font-size: 0.85rem; margin: 12px 0 4px; color: #cbd5e1; }
    input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; font-size: 0.95rem; }
    button { width: 100%; margin-top: 16px; padding: 10px 14px; border-radius: 8px; border: none; background: #3b82f6; color: white; font-weight: 600; font-size: 0.95rem; cursor: pointer; }
    button.secondary { background: #334155; margin-top: 8px; }
    .tabs { display: flex; gap: 8px; margin-bottom: 12px; }
    .tab { flex: 1; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 8px; color: #94a3b8; cursor: pointer; font-weight: 600; }
    .tab.active { background: #3b82f6; color: white; border-color: #3b82f6; }
    .err { color: #fca5a5; font-size: 0.85rem; margin-top: 10px; min-height: 1.2em; }
    .pw-wrap { position: relative; display: flex; align-items: center; }
    .pw-wrap input { padding-right: 42px; }
    .pw-toggle { position: absolute; right: 6px; width: auto; margin-top: 0; padding: 6px; background: transparent; color: #94a3b8; display: inline-flex; align-items: center; justify-content: center; border-radius: 6px; }
    .pw-toggle:hover { color: #f8fafc; background: rgba(148, 163, 184, 0.12); }
  </style>
</head>
<body>
  <div class="card">
    ${body}
  </div>
</body>
</html>`;
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

export function renderSignInPage(): Response {
  return htmlPage(
    "Sign In",
    `<h1>Sign in to Stockroom MCP</h1>
    <p>Sign in or create an account to connect Claude or ChatGPT.</p>
    <div class="tabs">
      <button type="button" class="tab active" id="tab-in">Sign in</button>
      <button type="button" class="tab" id="tab-up">Create account</button>
    </div>
    <form id="auth-form">
      <div id="name-wrap" style="display:none">
        <label for="name">Name</label>
        <input id="name" type="text" placeholder="Alex" />
      </div>
      <label for="email">Email</label>
      <input id="email" type="email" required placeholder="alex@stockroom.example" />
      <label for="password">Password</label>
      <div class="pw-wrap">
        <input id="password" type="password" required minlength="8" placeholder="Minimum 8 characters" />
        <button type="button" class="pw-toggle" id="toggle-pw" aria-label="Show password" aria-pressed="false" title="Show password">
          <svg id="eye-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
            <circle cx="12" cy="12" r="3"></circle>
          </svg>
        </button>
      </div>
      <button type="submit" id="submit-btn">Sign in</button>
      <div class="err" id="err"></div>
    </form>
    <script>
      let mode = 'signin';
      const tabIn = document.getElementById('tab-in');
      const tabUp = document.getElementById('tab-up');
      const nameWrap = document.getElementById('name-wrap');
      const submitBtn = document.getElementById('submit-btn');
      const errEl = document.getElementById('err');
      const pwInput = document.getElementById('password');
      const togglePw = document.getElementById('toggle-pw');

      togglePw.onclick = () => {
        const show = pwInput.type === 'password';
        pwInput.type = show ? 'text' : 'password';
        togglePw.setAttribute('aria-pressed', String(show));
        togglePw.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
        togglePw.title = show ? 'Hide password' : 'Show password';
        togglePw.innerHTML = show
          ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>'
          : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
      };

      tabIn.onclick = () => { mode = 'signin'; tabIn.classList.add('active'); tabUp.classList.remove('active'); nameWrap.style.display = 'none'; submitBtn.textContent = 'Sign in'; };
      tabUp.onclick = () => { mode = 'signup'; tabUp.classList.add('active'); tabIn.classList.remove('active'); nameWrap.style.display = 'block'; submitBtn.textContent = 'Create account'; };

      document.getElementById('auth-form').onsubmit = async (e) => {
        e.preventDefault();
        errEl.textContent = '';
        const email = document.getElementById('email').value;
        const password = document.getElementById('password').value;
        const name = document.getElementById('name').value || email.split('@')[0];
        const endpoint = mode === 'signin' ? '/api/auth/sign-in/email' : '/api/auth/sign-up/email';
        const body = mode === 'signin' ? { email, password } : { name, email, password };
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          credentials: 'include'
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          errEl.textContent = data.message || 'Authentication failed';
          return;
        }
        const params = new URLSearchParams(window.location.search);
        const next = params.get('redirect_to') || '/api/auth/oauth2/authorize' + window.location.search;
        window.location.href = window.location.search ? '/api/auth/oauth2/authorize' + window.location.search : '/';
      };
    </script>`,
  );
}

export function renderConsentPage(requestUrl: string): Response {
  const url = new URL(requestUrl);
  const scope = url.searchParams.get("scope") || "openid profile email";
  const clientId = url.searchParams.get("client_id") || "MCP Client";

  return htmlPage(
    "Authorize Access",
    `<h1>Authorize Stockroom MCP</h1>
    <p><strong>${clientId.replace(/</g, "&lt;")}</strong> is requesting access with scopes: <code>${scope.replace(/</g, "&lt;")}</code></p>
    <button id="allow-btn">Allow access</button>
    <button class="secondary" id="deny-btn">Deny</button>
    <div class="err" id="err"></div>
    <script>
      async function submitConsent(accept) {
        const res = await fetch('/api/auth/oauth2/consent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            accept,
            oauth_query: window.location.search.slice(1),
          }),
          credentials: 'include'
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          document.getElementById('err').textContent = data.message || 'Consent failed';
          return;
        }
        if (data.redirectURI || data.url) {
          window.location.href = data.redirectURI || data.url;
        }
      }
      document.getElementById('allow-btn').onclick = () => submitConsent(true);
      document.getElementById('deny-btn').onclick = () => submitConsent(false);
    </script>`,
  );
}
