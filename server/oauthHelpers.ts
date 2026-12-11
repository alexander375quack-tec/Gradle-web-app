import crypto from 'crypto';
import type { Request, Response } from 'express';

const STATE_COOKIE_NAME = 'oauth_state_nonce';
const SESSION_COOKIE_NAME = 'gh_oauth_session';
const STATE_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PENDING_STATES = 1000;
const MAX_SESSIONS = 5000;

interface PendingStateEntry {
  nonceHash: string;
  createdAt: number;
}

export interface OAuthSessionEntry {
  accessToken: string;
  scope: string;
  login: string;
  createdAt: number;
}

const g = globalThis as unknown as {
  __gradleStudioOAuthPendingStates?: Map<string, PendingStateEntry>;
  __gradleStudioOAuthSessions?: Map<string, OAuthSessionEntry>;
};

const pendingStates = (g.__gradleStudioOAuthPendingStates ??= new Map<
  string,
  PendingStateEntry
>());
const sessions = (g.__gradleStudioOAuthSessions ??= new Map<
  string,
  OAuthSessionEntry
>());

function hashNonce(nonce: string): string {
  return crypto.createHash('sha256').update(nonce, 'utf8').digest('hex');
}

function pruneExpiredStates(now: number): void {
  for (const [key, entry] of pendingStates.entries()) {
    if (now - entry.createdAt > STATE_TTL_MS) {
      pendingStates.delete(key);
    }
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
}

function pruneExpiredSessions(now: number): void {
  for (const [key, entry] of sessions.entries()) {
    if (now - entry.createdAt > SESSION_TTL_MS) {
      sessions.delete(key);
    }
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
}

export function resolveAppBaseUrl(req?: Request): string {
  const configured = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      // Ignore malformed APP_URL and fall back to request host if available
    }
  }
  if (req) {
    const host = req.get('host');
    if (host) {
      const proto = req.protocol === 'http' || req.protocol === 'https' ? req.protocol : 'https';
      return `${proto}://${host}`;
    }
  }
  return '';
}

export function getRedirectUri(callbackPath: string, req?: Request): string {
  const base = resolveAppBaseUrl(req);
  const cleanPath = callbackPath.startsWith('/') ? callbackPath : `/${callbackPath}`;
  return `${base}${cleanPath}`;
}

export function isAllowedRequestOrigin(req: Request): boolean {
  const originHeader = req.headers.origin;
  if (typeof originHeader !== 'string' || !originHeader.trim()) {
    return false;
  }
  const baseUrl = resolveAppBaseUrl(req);
  if (!baseUrl) return false;
  try {
    const expectedOrigin = new URL(baseUrl).origin;
    const incomingOrigin = new URL(originHeader).origin;
    return incomingOrigin === expectedOrigin;
  } catch {
    return false;
  }
}

export function createOAuthState(res: Response): string {
  const now = Date.now();
  pruneExpiredStates(now);

  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: hashNonce(nonce),
    createdAt: now,
  });

  res.cookie(STATE_COOKIE_NAME, nonce, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    maxAge: STATE_TTL_MS,
    path: '/auth/callback',
  });

  return state;
}

export function consumeOAuthState(
  req: Request,
  res: Response,
  state: unknown
): boolean {
  const rawNonce = (req.cookies as Record<string, unknown> | undefined)?.[
    STATE_COOKIE_NAME
  ];

  res.clearCookie(STATE_COOKIE_NAME, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/auth/callback',
  });

  if (typeof state !== 'string' || !state) return false;
  const entry = pendingStates.get(state);
  pendingStates.delete(state);
  if (!entry) return false;

  if (Date.now() - entry.createdAt > STATE_TTL_MS) return false;
  if (typeof rawNonce !== 'string' || !rawNonce) return false;

  const incomingHash = Buffer.from(hashNonce(rawNonce), 'hex');
  const expectedHash = Buffer.from(entry.nonceHash, 'hex');
  if (incomingHash.length !== expectedHash.length) return false;

  return crypto.timingSafeEqual(incomingHash, expectedHash);
}

export function createSession(res: Response, entry: Omit<OAuthSessionEntry, 'createdAt'>): string {
  const now = Date.now();
  pruneExpiredSessions(now);

  const sessionId = crypto.randomBytes(32).toString('hex');
  sessions.set(sessionId, {
    ...entry,
    createdAt: now,
  });

  res.cookie(SESSION_COOKIE_NAME, sessionId, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    maxAge: SESSION_TTL_MS,
    path: '/',
  });

  return sessionId;
}

export function getSession(req: Request): { sessionId: string; entry: OAuthSessionEntry } | null {
  const raw = (req.cookies as Record<string, unknown> | undefined)?.[
    SESSION_COOKIE_NAME
  ];
  if (typeof raw !== 'string' || !raw) return null;
  const entry = sessions.get(raw);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > SESSION_TTL_MS) {
    sessions.delete(raw);
    return null;
  }
  return { sessionId: raw, entry };
}

export function destroySession(req: Request, res: Response): void {
  const raw = (req.cookies as Record<string, unknown> | undefined)?.[
    SESSION_COOKIE_NAME
  ];
  if (typeof raw === 'string' && raw) {
    sessions.delete(raw);
  }
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/',
  });
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderOAuthCallbackHtml(options: {
  status: 'success' | 'error';
  message: string;
  openerOrigin: string;
}): string {
  const eventType =
    options.status === 'success' ? 'OAUTH_AUTH_SUCCESS' : 'OAUTH_AUTH_ERROR';
  const payloadJson = JSON.stringify({
    type: eventType,
    message: options.message,
  });
  const targetOriginJson = JSON.stringify(options.openerOrigin || '*');
  const safeMsg = escapeHtml(options.message);
  const titleText =
    options.status === 'success'
      ? 'Autenticación con GitHub completada'
      : 'Error en autenticación con GitHub';

  return `<!DOCTYPE html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(titleText)}</title>
    <style>
      body {
        font-family: system-ui, -apple-system, sans-serif;
        background: #0f172a;
        color: #e2e8f0;
        display: flex;
        align-items: center;
        justify-content: center;
        min-height: 100vh;
        margin: 0;
        padding: 24px;
      }
      .card {
        max-width: 420px;
        width: 100%;
        background: #1e293b;
        border: 1px solid #334155;
        border-radius: 12px;
        padding: 24px;
        text-align: center;
      }
      h1 {
        font-size: 16px;
        margin: 0 0 8px 0;
      }
      p {
        font-size: 13px;
        color: #94a3b8;
        margin: 0 0 18px 0;
        line-height: 1.5;
      }
      button {
        background: #059669;
        color: #ffffff;
        border: 0;
        border-radius: 8px;
        padding: 9px 16px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${escapeHtml(titleText)}</h1>
      <p>${safeMsg}</p>
      <button type="button" onclick="window.close()">Cerrar ventana</button>
    </div>
    <script>
      (function () {
        var payload = ${payloadJson};
        var targetOrigin = ${targetOriginJson};
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(payload, targetOrigin);
          }
        } catch (e) {}
        setTimeout(function () {
          try { window.close(); } catch (e) {}
        }, 450);
      })();
    </script>
  </body>
</html>`;
}
