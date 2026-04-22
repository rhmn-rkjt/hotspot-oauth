export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/auth/start") {
      return handleAuthStart(request, env);
    }

    if (url.pathname === "/auth/callback") {
      return handleAuthCallback(request, env);
    }

    return json(
      {
        ok: true,
        message: "Worker is running",
        endpoints: ["GET /auth/start", "GET /auth/callback"],
      },
      200
    );
  },
};

async function handleAuthStart(request, env) {
  assertEnv(env, [
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "WORKER_BASE_URL",
    "STATE_SECRET",
  ]);

  const reqUrl = new URL(request.url);

  // Parameters forwarded from MikroTik login page.
  const context = {
    dst: reqUrl.searchParams.get("dst") || "",
    linkLoginOnly: reqUrl.searchParams.get("link-login-only") || "",
    linkOrigEsc: reqUrl.searchParams.get("link-orig-esc") || "",
    macEsc: reqUrl.searchParams.get("mac-esc") || "",
    ipEsc: reqUrl.searchParams.get("ip-esc") || "",
    t: Date.now(),
  };

  if (!context.linkLoginOnly) {
    return json(
      {
        error:
          "Missing link-login-only. Make sure button URL includes MikroTik variables.",
      },
      400
    );
  }

  const state = await signState(context, env.STATE_SECRET);

  const callbackUrl = `${trimSlash(env.WORKER_BASE_URL)}/auth/callback`;
  const googleAuthUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  googleAuthUrl.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  googleAuthUrl.searchParams.set("redirect_uri", callbackUrl);
  googleAuthUrl.searchParams.set("response_type", "code");
  googleAuthUrl.searchParams.set("scope", "openid email profile");
  googleAuthUrl.searchParams.set("state", state);
  googleAuthUrl.searchParams.set("prompt", "select_account");

  return Response.redirect(googleAuthUrl.toString(), 302);
}

async function handleAuthCallback(request, env) {
  assertEnv(env, [
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "WORKER_BASE_URL",
    "STATE_SECRET",
    "MIKROTIK_BASE_URL",
    "MIKROTIK_USER",
    "MIKROTIK_PASS",
    "MIKROTIK_HOTSPOT_PROFILE",
  ]);

  const reqUrl = new URL(request.url);
  const code = reqUrl.searchParams.get("code");
  const state = reqUrl.searchParams.get("state");
  const oauthError = reqUrl.searchParams.get("error");

  if (oauthError) {
    return json({ error: `Google OAuth error: ${oauthError}` }, 400);
  }

  if (!code || !state) {
    return json({ error: "Missing code/state" }, 400);
  }

  let context;
  try {
    context = await verifyState(state, env.STATE_SECRET);
  } catch (error) {
    return json({ error: `Invalid state: ${error.message}` }, 400);
  }

  const maxStateAgeMs = 5 * 60 * 1000;
  if (Date.now() - Number(context.t || 0) > maxStateAgeMs) {
    return json({ error: "State expired. Please retry login." }, 400);
  }

  const callbackUrl = `${trimSlash(env.WORKER_BASE_URL)}/auth/callback`;
  const tokenData = await exchangeCodeForToken({
    code,
    callbackUrl,
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
  });

  if (!tokenData.id_token) {
    return json({ error: "Missing id_token from Google" }, 400);
  }

  const tokenInfo = await verifyGoogleIdToken(tokenData.id_token);

  if (tokenInfo.aud !== env.GOOGLE_CLIENT_ID) {
    return json({ error: "Token audience mismatch" }, 401);
  }

  if (!tokenInfo.email_verified || tokenInfo.email_verified === "false") {
    return json({ error: "Google email not verified" }, 401);
  }

  if (env.ALLOWED_DOMAIN) {
    const emailDomain = (tokenInfo.email || "").split("@")[1] || "";
    if (emailDomain.toLowerCase() !== env.ALLOWED_DOMAIN.toLowerCase()) {
      return json({ error: "Email domain is not allowed" }, 403);
    }
  }

  const credentials = makeHotspotCredentials(tokenInfo.email);

  await grantHotspotAccess({
    env,
    username: credentials.username,
    password: credentials.password,
    email: tokenInfo.email,
  });

  const redirectUrl = buildMikrotikLoginUrl({
    linkLoginOnly: context.linkLoginOnly,
    username: credentials.username,
    password: credentials.password,
    dst: context.dst,
  });

  return Response.redirect(redirectUrl, 302);
}

async function exchangeCodeForToken({ code, callbackUrl, clientId, clientSecret }) {
  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: callbackUrl,
    grant_type: "authorization_code",
  });

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error_description || data.error || "Token exchange failed");
  }

  return data;
}

async function verifyGoogleIdToken(idToken) {
  const response = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
  );
  const data = await response.json();

  if (!response.ok || data.error_description) {
    throw new Error(data.error_description || "Invalid Google id_token");
  }

  return data;
}

async function grantHotspotAccess({ env, username, password, email }) {
  // RouterOS REST API endpoint for Hotspot users.
  const endpoint = `${trimSlash(env.MIKROTIK_BASE_URL)}/rest/ip/hotspot/user`;

  const payload = {
    name: username,
    password,
    profile: env.MIKROTIK_HOTSPOT_PROFILE,
    comment: `oauth:${email}`,
    disabled: false,
  };

  const response = await fetch(endpoint, {
    method: "PUT",
    headers: {
      Authorization: `Basic ${base64(`${env.MIKROTIK_USER}:${env.MIKROTIK_PASS}`)}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`MikroTik grant failed: ${response.status} ${text}`);
  }
}

function makeHotspotCredentials(email) {
  const prefix = (email || "guest").split("@")[0].replace(/[^a-zA-Z0-9]/g, "");
  const nonce = crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
  const username = `g_${prefix.slice(0, 10)}_${nonce.slice(0, 5)}`;
  const password = randomString(12);

  return { username, password };
}

function buildMikrotikLoginUrl({ linkLoginOnly, username, password, dst }) {
  const loginUrl = new URL(linkLoginOnly);
  loginUrl.searchParams.set("username", username);
  loginUrl.searchParams.set("password", password);
  if (dst) {
    loginUrl.searchParams.set("dst", dst);
  }
  return loginUrl.toString();
}

async function signState(payload, secret) {
  const encodedPayload = base64Url(JSON.stringify(payload));
  const signature = await hmacSha256Base64Url(secret, encodedPayload);
  return `${encodedPayload}.${signature}`;
}

async function verifyState(state, secret) {
  const [encodedPayload, signature] = state.split(".");
  if (!encodedPayload || !signature) {
    throw new Error("Malformed state");
  }

  const expected = await hmacSha256Base64Url(secret, encodedPayload);
  if (!timingSafeEqual(expected, signature)) {
    throw new Error("State signature mismatch");
  }

  const jsonPayload = base64UrlDecode(encodedPayload);
  return JSON.parse(jsonPayload);
}

async function hmacSha256Base64Url(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(message)
  );

  return arrayBufferToBase64Url(signature);
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) {
    return false;
  }

  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function randomString(length) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let result = "";
  for (let i = 0; i < length; i += 1) {
    result += chars[bytes[i] % chars.length];
  }
  return result;
}

function arrayBufferToBase64Url(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return base64UrlFromBase64(btoa(binary));
}

function base64Url(input) {
  return base64UrlFromBase64(btoa(input));
}

function base64UrlDecode(input) {
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  return atob(padded);
}

function base64UrlFromBase64(base64) {
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64(input) {
  return btoa(input);
}

function trimSlash(value) {
  return (value || "").replace(/\/$/, "");
}

function assertEnv(env, keys) {
  const missing = keys.filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing Worker environment variables: ${missing.join(", ")}`);
  }
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}
