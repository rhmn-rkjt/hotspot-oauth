# Cloudflare Worker Template for MikroTik OAuth Redirect

This template enables Google OAuth for MikroTik Hotspot login without Firebase Functions.

## 1) Prerequisites

- Cloudflare account
- Node.js + npm installed
- Wrangler CLI installed globally:

```bash
npm install -g wrangler
```

- RouterOS v7 with REST API reachable from internet over HTTPS
- Google OAuth client created in Google Cloud Console

## 2) Prepare Worker project

From this folder:

```bash
cd worker-template
npm init -y
```

Copy config file:

```bash
copy wrangler.toml.example wrangler.toml
```

Edit values in `wrangler.toml`:

- `WORKER_BASE_URL`
- `GOOGLE_CLIENT_ID`
- `ALLOWED_DOMAIN` (optional)
- `MIKROTIK_BASE_URL`
- `MIKROTIK_HOTSPOT_PROFILE`

Set Worker secrets:

```bash
wrangler secret put GOOGLE_CLIENT_SECRET
wrangler secret put STATE_SECRET
wrangler secret put MIKROTIK_USER
wrangler secret put MIKROTIK_PASS
```

## 3) Configure Google OAuth redirect URI

Add this redirect URI in Google Cloud Console OAuth client:

- `https://<your-worker-domain>/auth/callback`

It must match `WORKER_BASE_URL` exactly.

## 4) Deploy Worker

```bash
wrangler deploy
```

## 5) Activate MikroTik login button

Use snippet in `mikrotik-login-button-snippet.html` inside your MikroTik `login.html`.

When user clicks button:

1. Browser opens Worker `/auth/start`
2. Worker redirects to Google login
3. Google returns to Worker `/auth/callback`
4. Worker grants temporary hotspot access on MikroTik
5. Worker redirects user to `$(link-login-only)` with generated `username/password`

## 6) Security notes

- Never expose MikroTik password in login page or client-side JS.
- Always keep MikroTik and Worker on HTTPS.
- Consider short `session-timeout` profile for OAuth users.
- Add rate limiting in Worker if public usage is high.

## 7) Common failures

- MikroTik REST endpoint not publicly reachable from Worker.
- Invalid TLS certificate on MikroTik endpoint.
- Wrong OAuth callback URL.
- Wrong login method/profile in MikroTik Hotspot setup.
