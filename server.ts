import 'dotenv/config';
import { execFile } from 'child_process';
import cookieParser from 'cookie-parser';
import express from 'express';
import fs from 'fs/promises';
import http from 'http';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import {
  consumeOAuthState,
  createOAuthState,
  createSession,
  destroySession,
  getRedirectUri,
  getSession,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  resolveAppBaseUrl,
} from './server/oauthHelpers.ts';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const ALLOWED_REMOTE_TASKS = new Set([
  'assembleDebug',
  'assembleRelease',
  'bundleDebug',
  'build',
  'jar',
]);

async function commandExists(cmd: string): Promise<boolean> {
  try {
    await execFileAsync('which', [cmd], { timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

function parseSafeRemoteCompilerUrl(rawUrl: string | undefined): URL | null {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === '169.254.169.254' ||
      host === 'metadata.google.internal' ||
      host.startsWith('fe80:')
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function findOutputArtifacts(
  dir: string,
  baseDir: string,
  results: Array<{ path: string; kind: 'apk' | 'bundle' | 'jar'; sizeBytes: number; binaryBase64: string }>
): Promise<void> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.resolve(dir, entry.name);
    if (!fullPath.startsWith(baseDir + path.sep)) continue;
    if (entry.isDirectory()) {
      await findOutputArtifacts(fullPath, baseDir, results);
    } else if (
      entry.isFile() &&
      (entry.name.endsWith('.apk') || entry.name.endsWith('.aab') || entry.name.endsWith('.jar'))
    ) {
      const rel = path.relative(baseDir, fullPath).replace(/\\/g, '/');
      if (rel.includes('/build/outputs/') || rel.includes('/build/libs/') || rel.startsWith('build/')) {
        const buf = await fs.readFile(fullPath);
        const kind: 'apk' | 'bundle' | 'jar' = entry.name.endsWith('.apk')
          ? 'apk'
          : entry.name.endsWith('.aab')
          ? 'bundle'
          : 'jar';
        results.push({
          path: rel,
          kind,
          sizeBytes: buf.length,
          binaryBase64: buf.toString('base64'),
        });
      }
    }
  }
}

interface MavenDoc {
  id: string;
  g: string;
  a: string;
  latestVersion?: string;
  v?: string;
  p?: string;
  timestamp?: number;
  versionCount?: number;
}

const GITHUB_OWNER_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/;
const GITHUB_REPO_RE = /^[a-zA-Z0-9._-]{1,100}$/;
const GITHUB_BRANCH_RE = /^[a-zA-Z0-9._/-]{1,80}$/;

function isSafeBranchName(branch: string): boolean {
  if (!GITHUB_BRANCH_RE.test(branch)) return false;
  if (branch.startsWith('/') || branch.endsWith('/') || branch.includes('..') || branch.includes('//')) {
    return false;
  }
  return true;
}

function githubHeaders(accessToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Gradle-Studio/1.0',
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  return headers;
}

async function githubFetchJson<T>(
  url: string,
  accessToken?: string,
  init?: RequestInit
): Promise<{ ok: boolean; status: number; data: T }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        ...githubHeaders(accessToken),
        ...(init?.headers ?? {}),
      },
    });
    const data = (await resp.json().catch(() => ({}))) as T;
    return { ok: resp.ok, status: resp.status, data };
  } finally {
    clearTimeout(timeout);
  }
}

function isAllowedGitHubDownloadHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === 'github.com' ||
    h === 'api.github.com' ||
    h === 'codeload.github.com' ||
    h.endsWith('.githubusercontent.com')
  );
}

function parseGitHubRepoInput(raw: string): {
  owner: string;
  repo: string;
  branch?: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const shortMatch = trimmed.match(/^([a-zA-Z0-9-]+)\/([a-zA-Z0-9._-]+?)(?:\.git)?$/);
  if (shortMatch) {
    const [, owner, repo] = shortMatch;
    if (GITHUB_OWNER_RE.test(owner) && GITHUB_REPO_RE.test(repo)) {
      return { owner, repo };
    }
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') {
      return null;
    }
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length < 2) return null;
    const owner = decodeURIComponent(segments[0]);
    const repo = decodeURIComponent(segments[1]).replace(/\.git$/i, '');
    if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_REPO_RE.test(repo)) {
      return null;
    }
    let branch: string | undefined;
    if (segments[2] === 'tree' && segments.length >= 4) {
      const candidate = decodeURIComponent(segments.slice(3).join('/'));
      if (isSafeBranchName(candidate)) {
        branch = candidate;
      }
    }
    return { owner, repo, branch };
  } catch {
    return null;
  }
}

const SKIPPED_REPO_DIRS = new Set([
  '.git',
  'node_modules',
  'build',
  '.gradle',
  '.idea',
  '.vscode',
  'out',
  'target',
  '__MACOSX',
]);

const BINARY_EXT_RE =
  /\.(jar|aar|apk|aab|class|dex|keystore|jks|png|jpe?g|gif|webp|ico|svg|pdf|zip|tar|gz|tgz|bz2|xz|7z|exe|bin|so|dll|dylib|woff2?|ttf|otf|eot|mp3|mp4|wav|ogg|webm|mov|avi|db|sqlite|lockb)$/i;

function shouldSkipRepoPath(relPath: string): boolean {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean) return true;
  const segments = clean.split('/');
  const fileName = segments[segments.length - 1] ?? '';
  if (fileName === '.DS_Store' || fileName === 'Thumbs.db' || fileName.startsWith('._')) {
    return true;
  }
  for (let i = 0; i < segments.length - 1; i++) {
    if (SKIPPED_REPO_DIRS.has(segments[i])) {
      return true;
    }
  }
  return BINARY_EXT_RE.test(clean);
}

async function downloadGitHubZipball(
  owner: string,
  repo: string,
  branch: string,
  accessToken?: string
): Promise<{ ok: boolean; status: number; buffer?: Buffer; error?: string }> {
  const maxBytes = 20 * 1024 * 1024;
  let currentUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
    repo
  )}/zipball/${encodeURIComponent(branch)}`;

  for (let hop = 0; hop < 4; hop++) {
    const parsed = new URL(currentUrl);
    if (parsed.protocol !== 'https:' || !isAllowedGitHubDownloadHost(parsed.hostname)) {
      return { ok: false, status: 400, error: 'Host de descarga de GitHub no permitido.' };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const headers: Record<string, string> = {
        'User-Agent': 'Gradle-Studio/1.0',
        Accept: 'application/vnd.github+json',
      };
      if (accessToken && parsed.hostname.toLowerCase() === 'api.github.com') {
        headers.Authorization = `Bearer ${accessToken}`;
      }

      const resp = await fetch(currentUrl, {
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });

      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get('location');
        if (!location) {
          return { ok: false, status: 502, error: 'Redirección de descarga sin destino.' };
        }
        const nextUrl = new URL(location, currentUrl);
        if (nextUrl.protocol !== 'https:' || !isAllowedGitHubDownloadHost(nextUrl.hostname)) {
          return { ok: false, status: 400, error: 'Destino de descarga fuera de GitHub.' };
        }
        currentUrl = nextUrl.toString();
        continue;
      }

      if (!resp.ok) {
        return {
          ok: false,
          status: resp.status,
          error: `GitHub respondió con estado ${resp.status} al descargar el repositorio.`,
        };
      }

      const contentLength = Number(resp.headers.get('content-length') || 0);
      if (contentLength > maxBytes) {
        return {
          ok: false,
          status: 413,
          error: 'El repositorio supera el límite de 20 MB para abrirlo en el navegador.',
        };
      }

      const arrBuf = await resp.arrayBuffer();
      if (arrBuf.byteLength > maxBytes) {
        return {
          ok: false,
          status: 413,
          error: 'El repositorio supera el límite de 20 MB para abrirlo en el navegador.',
        };
      }

      return { ok: true, status: 200, buffer: Buffer.from(arrBuf) };
    } finally {
      clearTimeout(timeout);
    }
  }

  return { ok: false, status: 502, error: 'Demasiadas redirecciones al descargar desde GitHub.' };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(cookieParser());
  app.use(express.json({ limit: '12mb' }));

  // GitHub OAuth 2.0 status
  app.get('/api/auth/status', async (req, res) => {
    const clientId = (process.env.GITHUB_CLIENT_ID ?? '').trim();
    const clientSecret = (process.env.GITHUB_CLIENT_SECRET ?? '').trim();
    const configured = Boolean(clientId && clientSecret);
    const redirectUri = getRedirectUri('/auth/callback', req);

    const session = getSession(req);
    if (!session) {
      res.json({ connected: false, configured, redirectUri, user: null });
      return;
    }

    try {
      const gh = await githubFetchJson<{
        login?: string;
        name?: string | null;
        avatar_url?: string;
        html_url?: string;
      }>('https://api.github.com/user', session.entry.accessToken);

      if (!gh.ok || !gh.data.login) {
        destroySession(req, res);
        res.json({ connected: false, configured, redirectUri, user: null });
        return;
      }

      res.json({
        connected: true,
        configured,
        redirectUri,
        scope: session.entry.scope,
        user: {
          login: gh.data.login,
          name: gh.data.name ?? gh.data.login,
          avatarUrl: gh.data.avatar_url ?? '',
          htmlUrl: gh.data.html_url ?? `https://github.com/${gh.data.login}`,
        },
      });
    } catch {
      res.json({
        connected: true,
        configured,
        redirectUri,
        scope: session.entry.scope,
        user: {
          login: session.entry.login,
          name: session.entry.login,
          avatarUrl: '',
          htmlUrl: `https://github.com/${session.entry.login}`,
        },
      });
    }
  });

  // GitHub OAuth 2.0 authorization URL generator
  app.get('/api/auth/url', (req, res) => {
    const clientId = (process.env.GITHUB_CLIENT_ID ?? '').trim();
    const clientSecret = (process.env.GITHUB_CLIENT_SECRET ?? '').trim();
    const redirectUri = getRedirectUri('/auth/callback', req);

    if (!clientId || !clientSecret) {
      res.status(400).json({
        error:
          'GITHUB_CLIENT_ID y GITHUB_CLIENT_SECRET no están configurados en las variables secretas de la app.',
        configured: false,
        redirectUri,
      });
      return;
    }

    const state = createOAuthState(res);
    const authUrl = new URL('https://github.com/login/oauth/authorize');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('scope', 'read:user repo workflow');
    authUrl.searchParams.set('state', state);

    res.json({
      url: authUrl.toString(),
      redirectUri,
    });
  });

  // GitHub OAuth 2.0 callback handler
  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const openerOrigin = resolveAppBaseUrl(req);
    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
    const oauthErrorDesc =
      typeof req.query.error_description === 'string'
        ? req.query.error_description
        : '';

    if (oauthError) {
      res.status(400).send(
        renderOAuthCallbackHtml({
          status: 'error',
          message: oauthErrorDesc || `GitHub rechazó la autorización (${oauthError}).`,
          openerOrigin,
        })
      );
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';

    if (!consumeOAuthState(req, res, state)) {
      res.status(400).send(
        renderOAuthCallbackHtml({
          status: 'error',
          message: 'Estado OAuth inválido o expirado. Vuelve a intentar conectar GitHub.',
          openerOrigin,
        })
      );
      return;
    }

    const clientId = (process.env.GITHUB_CLIENT_ID ?? '').trim();
    const clientSecret = (process.env.GITHUB_CLIENT_SECRET ?? '').trim();
    if (!code || !clientId || !clientSecret) {
      res.status(400).send(
        renderOAuthCallbackHtml({
          status: 'error',
          message: 'Falta el código de autorización o la configuración de GitHub OAuth.',
          openerOrigin,
        })
      );
      return;
    }

    try {
      const redirectUri = getRedirectUri('/auth/callback', req);
      const tokenController = new AbortController();
      const tokenTimeout = setTimeout(() => tokenController.abort(), 12000);
      let tokenData: {
        access_token?: string;
        scope?: string;
        error?: string;
        error_description?: string;
      } = {};

      try {
        const tokenResp = await fetch('https://github.com/login/oauth/access_token', {
          method: 'POST',
          signal: tokenController.signal,
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': 'Gradle-Studio/1.0',
          },
          body: JSON.stringify({
            client_id: clientId,
            client_secret: clientSecret,
            code,
            redirect_uri: redirectUri,
          }),
        });
        tokenData = (await tokenResp.json().catch(() => ({}))) as typeof tokenData;
      } finally {
        clearTimeout(tokenTimeout);
      }

      if (!tokenData.access_token) {
        res.status(500).send(
          renderOAuthCallbackHtml({
            status: 'error',
            message:
              tokenData.error_description ||
              tokenData.error ||
              'No se pudo intercambiar el código por un token de GitHub.',
            openerOrigin,
          })
        );
        return;
      }

      const userResp = await githubFetchJson<{ login?: string }>(
        'https://api.github.com/user',
        tokenData.access_token
      );
      const login = userResp.ok && userResp.data.login ? userResp.data.login : 'github-user';

      createSession(res, {
        accessToken: tokenData.access_token,
        scope: tokenData.scope ?? 'read:user repo workflow',
        login,
      });

      res.status(200).send(
        renderOAuthCallbackHtml({
          status: 'success',
          message: `Cuenta @${login} conectada correctamente. Ya puedes sincronizar código y workflows.`,
          openerOrigin,
        })
      );
    } catch {
      res.status(500).send(
        renderOAuthCallbackHtml({
          status: 'error',
          message: 'Error inesperado al completar la autenticación con GitHub.',
          openerOrigin,
        })
      );
    }
  });

  // Disconnect GitHub session
  app.post('/api/auth/logout', (req, res) => {
    if (!isAllowedRequestOrigin(req)) {
      res.status(403).json({ error: 'Origen de solicitud no permitido.' });
      return;
    }
    destroySession(req, res);
    res.json({ ok: true });
  });

  // List authenticated user's GitHub repositories
  app.get('/api/github/repos', async (req, res) => {
    const session = getSession(req);
    if (!session) {
      res.status(401).json({ error: 'Debes conectar tu cuenta de GitHub primero.' });
      return;
    }

    try {
      const gh = await githubFetchJson<
        Array<{
          id: number;
          name: string;
          full_name: string;
          description?: string | null;
          private: boolean;
          default_branch: string;
          html_url: string;
          updated_at?: string;
          owner?: { login?: string };
        }>
      >(
        'https://api.github.com/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator',
        session.entry.accessToken
      );

      if (!gh.ok || !Array.isArray(gh.data)) {
        res.status(gh.status || 502).json({
          error: 'No se pudieron obtener los repositorios desde GitHub.',
          repos: [],
        });
        return;
      }

      const repos = gh.data.map((r) => ({
        id: r.id,
        name: r.name,
        owner: r.owner?.login ?? r.full_name.split('/')[0] ?? '',
        fullName: r.full_name,
        description: r.description ?? '',
        private: Boolean(r.private),
        defaultBranch: r.default_branch || 'main',
        htmlUrl: r.html_url,
        updatedAt: r.updated_at ?? '',
      }));

      res.json({ repos });
    } catch {
      res.status(504).json({ error: 'Error de red al consultar GitHub.', repos: [] });
    }
  });

  // List branches for a GitHub repository
  app.get('/api/github/branches', async (req, res) => {
    const session = getSession(req);
    const owner = String(req.query.owner ?? '').trim();
    const repo = String(req.query.repo ?? '').trim();

    if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_REPO_RE.test(repo)) {
      res.status(400).json({ error: 'Parámetros owner o repo inválidos.', branches: [] });
      return;
    }

    const token = session?.entry.accessToken;
    const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

    try {
      const [repoResp, branchesResp] = await Promise.all([
        githubFetchJson<{ default_branch?: string; private?: boolean; html_url?: string; message?: string }>(
          base,
          token
        ),
        githubFetchJson<Array<{ name: string; commit?: { sha?: string }; protected?: boolean }>>(
          `${base}/branches?per_page=100`,
          token
        ),
      ]);

      if (!repoResp.ok) {
        const status = !token && (repoResp.status === 404 || repoResp.status === 401) ? 401 : repoResp.status;
        res.status(status).json({
          error:
            !token && (repoResp.status === 404 || repoResp.status === 401)
              ? 'Repositorio no encontrado o privado. Conecta tu cuenta de GitHub.'
              : repoResp.data.message || 'No se pudo consultar el repositorio.',
          branches: [],
        });
        return;
      }

      const branches = Array.isArray(branchesResp.data)
        ? branchesResp.data.map((b) => ({
            name: b.name,
            sha: b.commit?.sha ?? '',
            protected: Boolean(b.protected),
          }))
        : [];

      res.json({
        defaultBranch: repoResp.data.default_branch || branches[0]?.name || 'main',
        private: Boolean(repoResp.data.private),
        htmlUrl: repoResp.data.html_url || `https://github.com/${owner}/${repo}`,
        branches,
      });
    } catch {
      res.status(504).json({ error: 'Error de red al obtener ramas desde GitHub.', branches: [] });
    }
  });

  // Open / import a GitHub repository into the editor workspace
  app.post('/api/github/import', async (req, res) => {
    if (!isAllowedRequestOrigin(req)) {
      res.status(403).json({ error: 'Origen de solicitud no permitido.' });
      return;
    }

    const session = getSession(req);
    const token = session?.entry.accessToken;
    const body = req.body as {
      owner?: unknown;
      repo?: unknown;
      repoUrl?: unknown;
      branch?: unknown;
    };

    let targetOwner = typeof body.owner === 'string' ? body.owner.trim() : '';
    let targetRepo = typeof body.repo === 'string' ? body.repo.trim() : '';
    let urlBranch: string | undefined;

    if (typeof body.repoUrl === 'string' && body.repoUrl.trim()) {
      const parsedInput = parseGitHubRepoInput(body.repoUrl);
      if (!parsedInput) {
        res.status(400).json({
          error: 'URL o nombre inválido. Usa el formato usuario/repositorio o https://github.com/usuario/repositorio.',
        });
        return;
      }
      targetOwner = parsedInput.owner;
      targetRepo = parsedInput.repo;
      urlBranch = parsedInput.branch;
    }

    if (!GITHUB_OWNER_RE.test(targetOwner) || !GITHUB_REPO_RE.test(targetRepo)) {
      res.status(400).json({ error: 'Propietario o nombre de repositorio inválido.' });
      return;
    }

    const requestedBranch =
      typeof body.branch === 'string' && body.branch.trim()
        ? body.branch.trim()
        : urlBranch;

    if (requestedBranch && !isSafeBranchName(requestedBranch)) {
      res.status(400).json({ error: 'Nombre de rama inválido.' });
      return;
    }

    const repoApiBase = `https://api.github.com/repos/${encodeURIComponent(
      targetOwner
    )}/${encodeURIComponent(targetRepo)}`;

    try {
      const repoInfo = await githubFetchJson<{
        name?: string;
        full_name?: string;
        private?: boolean;
        default_branch?: string;
        html_url?: string;
        size?: number;
        owner?: { login?: string };
        message?: string;
      }>(repoApiBase, token);

      if (!repoInfo.ok || !repoInfo.data.name) {
        const needsAuth = !token && (repoInfo.status === 404 || repoInfo.status === 401 || repoInfo.status === 403);
        res.status(needsAuth ? 401 : repoInfo.status || 404).json({
          error: needsAuth
            ? 'No se pudo acceder al repositorio. Si es privado, conecta tu cuenta de GitHub primero.'
            : repoInfo.data.message || 'Repositorio no encontrado en GitHub.',
        });
        return;
      }

      const resolvedOwner = repoInfo.data.owner?.login ?? targetOwner;
      const resolvedRepo = repoInfo.data.name;
      const defaultBranch = repoInfo.data.default_branch || 'main';
      const targetBranch = requestedBranch || defaultBranch;

      const refResp = await githubFetchJson<{ object?: { sha?: string }; message?: string }>(
        `${repoApiBase}/git/ref/heads/${encodeURIComponent(targetBranch)}`,
        token
      );

      if (!refResp.ok || !refResp.data.object?.sha) {
        // Check if repository is completely empty
        const commitsCheck = await githubFetchJson<{ message?: string } | Array<unknown>>(
          `${repoApiBase}/commits?per_page=1`,
          token
        );
        if (commitsCheck.status === 409) {
          res.json({
            ok: true,
            owner: resolvedOwner,
            repo: resolvedRepo,
            fullName: repoInfo.data.full_name || `${resolvedOwner}/${resolvedRepo}`,
            branch: targetBranch,
            defaultBranch,
            commitSha: '',
            htmlUrl: repoInfo.data.html_url || `https://github.com/${resolvedOwner}/${resolvedRepo}`,
            private: Boolean(repoInfo.data.private),
            isEmpty: true,
            files: [],
            skippedCount: 0,
            truncated: false,
          });
          return;
        }

        res.status(refResp.status || 404).json({
          error: refResp.data.message || `No se encontró la rama '${targetBranch}' en el repositorio.`,
        });
        return;
      }

      const zipDownload = await downloadGitHubZipball(resolvedOwner, resolvedRepo, targetBranch, token);
      if (!zipDownload.ok || !zipDownload.buffer) {
        res.status(zipDownload.status || 502).json({
          error: zipDownload.error || 'No se pudo descargar el contenido del repositorio.',
        });
        return;
      }

      const zip = await JSZip.loadAsync(zipDownload.buffer);
      const entries = Object.values(zip.files).filter((e) => !e.dir);

      const importedFiles: Array<{ path: string; content: string }> = [];
      let skippedCount = 0;
      let truncated = false;
      let totalTextBytes = 0;
      const MAX_FILES = 500;
      const MAX_SINGLE_FILE_BYTES = 512 * 1024;
      const MAX_TOTAL_TEXT_BYTES = 8 * 1024 * 1024;

      for (const entry of entries) {
        const rawName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
        const slashIdx = rawName.indexOf('/');
        const relPath = slashIdx >= 0 ? rawName.slice(slashIdx + 1) : rawName;
        if (!relPath || shouldSkipRepoPath(relPath)) {
          skippedCount++;
          continue;
        }

        if (importedFiles.length >= MAX_FILES) {
          truncated = true;
          skippedCount++;
          continue;
        }

        const buf = await entry.async('nodebuffer');
        if (buf.length > MAX_SINGLE_FILE_BYTES || buf.includes(0)) {
          skippedCount++;
          continue;
        }

        if (totalTextBytes + buf.length > MAX_TOTAL_TEXT_BYTES) {
          truncated = true;
          skippedCount++;
          continue;
        }

        const content = buf.toString('utf8').replace(/\r\n?/g, '\n');
        totalTextBytes += buf.length;
        importedFiles.push({ path: relPath, content });
      }

      importedFiles.sort((a, b) => a.path.localeCompare(b.path));

      res.json({
        ok: true,
        owner: resolvedOwner,
        repo: resolvedRepo,
        fullName: repoInfo.data.full_name || `${resolvedOwner}/${resolvedRepo}`,
        branch: targetBranch,
        defaultBranch,
        commitSha: refResp.data.object.sha,
        htmlUrl: repoInfo.data.html_url || `https://github.com/${resolvedOwner}/${resolvedRepo}`,
        private: Boolean(repoInfo.data.private),
        isEmpty: false,
        files: importedFiles,
        skippedCount,
        truncated,
      });
    } catch {
      res.status(504).json({ error: 'Error de red o tiempo de espera al importar el repositorio.' });
    }
  });

  // Push project files + .github/workflows/*.yml atomically to GitHub
  app.post('/api/github/push', async (req, res) => {
    if (!isAllowedRequestOrigin(req)) {
      res.status(403).json({ error: 'Origen de solicitud no permitido.' });
      return;
    }

    const session = getSession(req);
    if (!session) {
      res.status(401).json({ error: 'Debes conectar tu cuenta de GitHub primero.' });
      return;
    }

    const body = req.body as {
      mode?: unknown;
      owner?: unknown;
      repo?: unknown;
      newRepoName?: unknown;
      newRepoPrivate?: unknown;
      newRepoDescription?: unknown;
      branch?: unknown;
      commitMessage?: unknown;
      files?: unknown;
      deletedPaths?: unknown;
    };

    const hasDeletedPaths = Array.isArray(body.deletedPaths) && body.deletedPaths.length > 0;
    if (
      !Array.isArray(body.files) ||
      body.files.length > 600 ||
      (body.files.length === 0 && (!hasDeletedPaths || body.mode === 'create'))
    ) {
      res.status(400).json({ error: 'Se requiere una lista válida de archivos del proyecto.' });
      return;
    }

    const sanitizedFiles: Array<{ path: string; content: string }> = [];
    let totalBytes = 0;
    for (const item of body.files) {
      if (!item || typeof item !== 'object') {
        res.status(400).json({ error: 'Formato de archivo inválido.' });
        return;
      }
      const rawPath = (item as { path?: unknown }).path;
      const rawContent = (item as { content?: unknown }).content;
      if (typeof rawPath !== 'string' || typeof rawContent !== 'string' || rawPath.includes('\0')) {
        res.status(400).json({ error: 'Ruta o contenido de archivo inválido.' });
        return;
      }
      const cleanRel = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!cleanRel || cleanRel.split('/').includes('..') || cleanRel.startsWith('.git/')) {
        res.status(400).json({ error: `Ruta no permitida: '${rawPath}'.` });
        return;
      }
      totalBytes += Buffer.byteLength(rawContent, 'utf8');
      if (totalBytes > 10 * 1024 * 1024) {
        res.status(413).json({ error: 'El proyecto excede el límite de 10 MB.' });
        return;
      }
      sanitizedFiles.push({ path: cleanRel, content: rawContent });
    }

    const commitMessage =
      typeof body.commitMessage === 'string' && body.commitMessage.trim()
        ? body.commitMessage.trim().slice(0, 200)
        : 'Sincronizar proyecto Gradle y workflows de GitHub Actions';

    let targetOwner = '';
    let targetRepo = '';
    let targetBranch =
      typeof body.branch === 'string' && body.branch.trim()
        ? body.branch.trim()
        : 'main';

    if (!isSafeBranchName(targetBranch)) {
      res.status(400).json({ error: 'Nombre de rama inválido.' });
      return;
    }

    const token = session.entry.accessToken;

    try {
      if (body.mode === 'create') {
        const rawNewName =
          typeof body.newRepoName === 'string' ? body.newRepoName.trim() : '';
        if (!GITHUB_REPO_RE.test(rawNewName)) {
          res.status(400).json({
            error:
              'Nombre de repositorio inválido. Usa solo letras, números, puntos, guiones o guiones bajos.',
          });
          return;
        }
        const description =
          typeof body.newRepoDescription === 'string'
            ? body.newRepoDescription.trim().slice(0, 200)
            : 'Proyecto Gradle sincronizado desde Gradle Studio';

        const createResp = await githubFetchJson<{
          name?: string;
          full_name?: string;
          default_branch?: string;
          owner?: { login?: string };
          message?: string;
        }>('https://api.github.com/user/repos', token, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: rawNewName,
            description,
            private: Boolean(body.newRepoPrivate),
            auto_init: true,
          }),
        });

        if (!createResp.ok || !createResp.data.name) {
          res.status(createResp.status || 422).json({
            error:
              createResp.data.message ||
              'No se pudo crear el repositorio en GitHub.',
          });
          return;
        }

        targetOwner = createResp.data.owner?.login ?? session.entry.login;
        targetRepo = createResp.data.name;
        if (createResp.data.default_branch) {
          targetBranch = createResp.data.default_branch;
        }
      } else {
        targetOwner = typeof body.owner === 'string' ? body.owner.trim() : '';
        targetRepo = typeof body.repo === 'string' ? body.repo.trim() : '';
        if (!GITHUB_OWNER_RE.test(targetOwner) || !GITHUB_REPO_RE.test(targetRepo)) {
          res.status(400).json({ error: 'Propietario o repositorio inválido.' });
          return;
        }
      }

      const encodedOwner = encodeURIComponent(targetOwner);
      const encodedRepo = encodeURIComponent(targetRepo);
      const repoApiBase = `https://api.github.com/repos/${encodedOwner}/${encodedRepo}`;

      // Resolve branch HEAD commit SHA (initializing empty repos or creating branch if needed)
      let refResp = await githubFetchJson<{
        object?: { sha?: string };
        message?: string;
      }>(`${repoApiBase}/git/ref/heads/${encodeURIComponent(targetBranch)}`, token);

      if (!refResp.ok || !refResp.data.object?.sha) {
        const repoInfo = await githubFetchJson<{
          default_branch?: string;
          message?: string;
        }>(repoApiBase, token);

        const fallbackBranch = repoInfo.data.default_branch || targetBranch;
        const fallbackRef = await githubFetchJson<{ object?: { sha?: string } }>(
          `${repoApiBase}/git/ref/heads/${encodeURIComponent(fallbackBranch)}`,
          token
        );

        if (fallbackRef.ok && fallbackRef.data.object?.sha) {
          // Create the requested branch from the repo's default branch
          const createBranchResp = await githubFetchJson<{
            object?: { sha?: string };
            message?: string;
          }>(`${repoApiBase}/git/refs`, token, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ref: `refs/heads/${targetBranch}`,
              sha: fallbackRef.data.object.sha,
            }),
          });
          if (!createBranchResp.ok || !createBranchResp.data.object?.sha) {
            res.status(createBranchResp.status || 422).json({
              error:
                createBranchResp.data.message ||
                `No se pudo crear la rama '${targetBranch}' en GitHub.`,
            });
            return;
          }
          refResp = createBranchResp;
        } else {
          // Repository is completely empty: seed initial README.md via Contents API
          const existingReadme = sanitizedFiles.find(
            (f) => f.path.toLowerCase() === 'readme.md'
          );
          const seedContent =
            existingReadme?.content ??
            `# ${targetRepo}\n\nProyecto Gradle con compilación automática en GitHub Actions.\n`;
          const seedResp = await githubFetchJson<{
            commit?: { sha?: string };
            message?: string;
          }>(`${repoApiBase}/contents/README.md`, token, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              message: 'chore: inicializar repositorio',
              content: Buffer.from(seedContent, 'utf8').toString('base64'),
              branch: targetBranch,
            }),
          });

          if (!seedResp.ok) {
            res.status(seedResp.status || 422).json({
              error:
                seedResp.data.message ||
                'No se pudo inicializar el repositorio vacío en GitHub.',
            });
            return;
          }

          refResp = await githubFetchJson<{ object?: { sha?: string }; message?: string }>(
            `${repoApiBase}/git/ref/heads/${encodeURIComponent(targetBranch)}`,
            token
          );
        }
      }

      const baseCommitSha = refResp.data.object?.sha;
      if (!baseCommitSha) {
        res.status(422).json({
          error: 'No se pudo obtener la referencia de commit base del repositorio.',
        });
        return;
      }

      const commitResp = await githubFetchJson<{
        tree?: { sha?: string };
        message?: string;
      }>(`${repoApiBase}/git/commits/${baseCommitSha}`, token);

      const baseTreeSha = commitResp.data.tree?.sha;
      if (!commitResp.ok || !baseTreeSha) {
        res.status(commitResp.status || 422).json({
          error:
            commitResp.data.message ||
            'No se pudo leer el árbol del commit base en GitHub.',
        });
        return;
      }

      const sanitizedFileSet = new Set(sanitizedFiles.map((f) => f.path));
      const sanitizedDeletedPaths: string[] = [];
      if (Array.isArray(body.deletedPaths)) {
        for (const rawDel of body.deletedPaths.slice(0, 500)) {
          if (typeof rawDel !== 'string' || rawDel.includes('\0')) continue;
          const cleanDel = rawDel.replace(/\\/g, '/').replace(/^\/+/, '');
          if (
            !cleanDel ||
            cleanDel.split('/').includes('..') ||
            cleanDel.startsWith('.git/') ||
            sanitizedFileSet.has(cleanDel)
          ) {
            continue;
          }
          sanitizedDeletedPaths.push(cleanDel);
        }
      }

      // Create Git blobs in bounded batches
      const treeEntries: Array<{
        path: string;
        mode: '100644' | '100755';
        type: 'blob';
        sha: string | null;
      }> = [];

      const BATCH_SIZE = 8;
      for (let i = 0; i < sanitizedFiles.length; i += BATCH_SIZE) {
        const batch = sanitizedFiles.slice(i, i + BATCH_SIZE);
        const created = await Promise.all(
          batch.map(async (file) => {
            const blobResp = await githubFetchJson<{ sha?: string; message?: string }>(
              `${repoApiBase}/git/blobs`,
              token,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  content: Buffer.from(file.content, 'utf8').toString('base64'),
                  encoding: 'base64',
                }),
              }
            );
            if (!blobResp.ok || !blobResp.data.sha) {
              throw new Error(
                blobResp.data.message || `Error al subir archivo '${file.path}'.`
              );
            }
            return {
              path: file.path,
              mode: (file.path === 'gradlew' ? '100755' : '100644') as '100644' | '100755',
              type: 'blob' as const,
              sha: blobResp.data.sha as string | null,
            };
          })
        );
        treeEntries.push(...created);
      }

      if (sanitizedDeletedPaths.length > 0 && body.mode !== 'create') {
        const baseTreeResp = await githubFetchJson<{
          tree?: Array<{ path?: string; type?: string }>;
          truncated?: boolean;
        }>(`${repoApiBase}/git/trees/${baseTreeSha}?recursive=1`, token);

        const existingPaths = new Set(
          (baseTreeResp.data.tree ?? [])
            .filter((t) => t.type === 'blob' && typeof t.path === 'string')
            .map((t) => t.path!)
        );
        for (const delPath of sanitizedDeletedPaths) {
          if (
            !baseTreeResp.ok ||
            baseTreeResp.data.truncated ||
            existingPaths.has(delPath)
          ) {
            treeEntries.push({
              path: delPath,
              mode: '100644',
              type: 'blob',
              sha: null,
            });
          }
        }
      }

      if (treeEntries.length === 0) {
        res.status(400).json({
          error: 'No hay cambios válidos para confirmar en el árbol Git de GitHub.',
        });
        return;
      }

      const treeResp = await githubFetchJson<{ sha?: string; message?: string }>(
        `${repoApiBase}/git/trees`,
        token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            base_tree: baseTreeSha,
            tree: treeEntries,
          }),
        }
      );

      if (!treeResp.ok || !treeResp.data.sha) {
        res.status(treeResp.status || 422).json({
          error:
            treeResp.data.message || 'No se pudo construir el árbol Git en GitHub.',
        });
        return;
      }

      const newCommitResp = await githubFetchJson<{
        sha?: string;
        html_url?: string;
        message?: string;
      }>(`${repoApiBase}/git/commits`, token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: commitMessage,
          tree: treeResp.data.sha,
          parents: [baseCommitSha],
        }),
      });

      if (!newCommitResp.ok || !newCommitResp.data.sha) {
        res.status(newCommitResp.status || 422).json({
          error:
            newCommitResp.data.message || 'No se pudo crear el commit en GitHub.',
        });
        return;
      }

      const patchRefResp = await githubFetchJson<{ message?: string }>(
        `${repoApiBase}/git/refs/heads/${encodeURIComponent(targetBranch)}`,
        token,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sha: newCommitResp.data.sha,
            force: false,
          }),
        }
      );

      if (!patchRefResp.ok) {
        const msg = patchRefResp.data.message || 'No se pudo actualizar la rama en GitHub.';
        const workflowHint = msg.toLowerCase().includes('workflow')
          ? ' Verifica que tu conexión OAuth tenga el permiso (scope) workflow habilitado.'
          : '';
        res.status(patchRefResp.status || 422).json({
          error: `${msg}${workflowHint}`,
        });
        return;
      }

      const pushedWorkflows = sanitizedFiles
        .map((f) => f.path)
        .filter((p) => p.startsWith('.github/workflows/'));

      res.json({
        ok: true,
        owner: targetOwner,
        repo: targetRepo,
        repoFullName: `${targetOwner}/${targetRepo}`,
        branch: targetBranch,
        commitSha: newCommitResp.data.sha,
        commitUrl:
          newCommitResp.data.html_url ||
          `https://github.com/${targetOwner}/${targetRepo}/commit/${newCommitResp.data.sha}`,
        actionsUrl: `https://github.com/${targetOwner}/${targetRepo}/actions`,
        repoUrl: `https://github.com/${targetOwner}/${targetRepo}`,
        pushedCount: sanitizedFiles.length,
        pushedWorkflows,
      });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo completar el push hacia GitHub.',
      });
    }
  });

  // Fetch recent GitHub Actions workflow runs for a repository
  app.get('/api/github/workflows', async (req, res) => {
    const session = getSession(req);
    if (!session) {
      res.status(401).json({ error: 'Debes conectar tu cuenta de GitHub primero.' });
      return;
    }

    const owner = String(req.query.owner ?? '').trim();
    const repo = String(req.query.repo ?? '').trim();
    if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_REPO_RE.test(repo)) {
      res.status(400).json({ error: 'Parámetros owner o repo inválidos.' });
      return;
    }

    try {
      const url = `https://api.github.com/repos/${encodeURIComponent(
        owner
      )}/${encodeURIComponent(repo)}/actions/runs?per_page=8`;
      const gh = await githubFetchJson<{
        workflow_runs?: Array<{
          id: number;
          name?: string;
          status?: string;
          conclusion?: string | null;
          event?: string;
          head_branch?: string;
          html_url?: string;
          created_at?: string;
        }>;
        message?: string;
      }>(url, session.entry.accessToken);

      if (!gh.ok) {
        res.status(gh.status || 502).json({
          error: gh.data.message || 'No se pudieron consultar los workflows en GitHub.',
          runs: [],
        });
        return;
      }

      const runs = (gh.data.workflow_runs ?? []).map((r) => ({
        id: r.id,
        name: r.name ?? 'Workflow',
        status: r.status ?? 'unknown',
        conclusion: r.conclusion ?? null,
        event: r.event ?? 'push',
        headBranch: r.head_branch ?? 'main',
        htmlUrl: r.html_url ?? `https://github.com/${owner}/${repo}/actions`,
        createdAt: r.created_at ?? '',
      }));

      res.json({ runs });
    } catch {
      res.status(504).json({
        error: 'Tiempo de espera agotado al consultar GitHub Actions.',
        runs: [],
      });
    }
  });

  // Real Maven Central Search API proxy
  app.get('/api/maven/search', async (req, res) => {
    const query = String(req.query.q ?? '').trim();
    const rows = Math.min(Math.max(Number(req.query.rows) || 15, 1), 30);

    if (!query || query.length < 2) {
      res.status(400).json({ error: 'Ingresa al menos 2 caracteres para buscar en Maven Central.' });
      return;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);

    try {
      const url = new URL('https://search.maven.org/solrsearch/select');
      url.searchParams.set('q', query);
      url.searchParams.set('rows', String(rows));
      url.searchParams.set('wt', 'json');

      const upstream = await fetch(url.toString(), {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Gradle-Studio/1.0',
        },
      });

      if (!upstream.ok) {
        res.status(502).json({
          error: `Maven Central devolvió estado ${upstream.status}`,
          docs: [],
        });
        return;
      }

      const data = (await upstream.json()) as {
        response?: { numFound?: number; docs?: MavenDoc[] };
      };

      const docs = (data.response?.docs ?? []).map((doc) => ({
        id: doc.id,
        group: doc.g,
        artifact: doc.a,
        version: doc.latestVersion ?? doc.v ?? '1.0.0',
        packaging: doc.p ?? 'jar',
        versionCount: doc.versionCount ?? 1,
        updatedAt: doc.timestamp ?? null,
      }));

      res.json({
        numFound: data.response?.numFound ?? docs.length,
        results: docs,
      });
    } catch (err) {
      const message =
        err instanceof Error && err.name === 'AbortError'
          ? 'Tiempo de espera agotado al consultar Maven Central.'
          : 'No se pudo conectar con Maven Central.';
      res.status(504).json({ error: message, results: [] });
    } finally {
      clearTimeout(timeout);
    }
  });

  // Real Maven Central versions lookup for group:artifact
  app.get('/api/maven/versions', async (req, res) => {
    const group = String(req.query.g ?? '').trim();
    const artifact = String(req.query.a ?? '').trim();

    if (!group || !artifact) {
      res.status(400).json({ error: 'Se requieren los parámetros g (group) y a (artifact).' });
      return;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);

    try {
      const url = new URL('https://search.maven.org/solrsearch/select');
      url.searchParams.set('q', `g:"${group}" AND a:"${artifact}"`);
      url.searchParams.set('core', 'gav');
      url.searchParams.set('rows', '15');
      url.searchParams.set('wt', 'json');

      const upstream = await fetch(url.toString(), {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Gradle-Studio/1.0',
        },
      });

      if (!upstream.ok) {
        res.status(502).json({ error: `Maven Central devolvió estado ${upstream.status}`, versions: [] });
        return;
      }

      const data = (await upstream.json()) as {
        response?: { docs?: MavenDoc[] };
      };

      const versions = (data.response?.docs ?? [])
        .map((doc) => doc.v)
        .filter((v): v is string => Boolean(v));

      res.json({ group, artifact, versions });
    } catch {
      res.status(504).json({ error: 'No se pudieron obtener las versiones desde Maven Central.', versions: [] });
    } finally {
      clearTimeout(timeout);
    }
  });

  // Remote Android/Gradle compiler capabilities status
  app.get('/api/remote-compiler/status', async (_req, res) => {
    const remoteUrl = parseSafeRemoteCompilerUrl(process.env.REMOTE_COMPILER_URL);
    const [hasJava, hasGradle, hasAapt2, hasD8, hasApkSigner] = await Promise.all([
      commandExists('java'),
      commandExists('gradle'),
      commandExists('aapt2'),
      commandExists('d8'),
      commandExists('apksigner'),
    ]);

    const hostSdkReady = hasJava && hasGradle;
    const mode = remoteUrl
      ? 'remote-server'
      : hostSdkReady
      ? 'host-sdk'
      : 'unconfigured';

    res.json({
      available: Boolean(remoteUrl || hostSdkReady),
      mode,
      tools: {
        java: hasJava,
        gradle: hasGradle,
        aapt2: hasAapt2,
        d8: hasD8,
        apksigner: hasApkSigner,
      },
    });
  });

  // Secondary Remote Compiler endpoint: forwards to REMOTE_COMPILER_URL or executes host Gradle/Android SDK
  app.post('/api/remote-compiler/build', async (req, res) => {
    const body = req.body as {
      projectName?: unknown;
      task?: unknown;
      files?: unknown;
    };

    const rawTask = typeof body.task === 'string' ? body.task.trim() : 'assembleDebug';
    if (!ALLOWED_REMOTE_TASKS.has(rawTask)) {
      res.status(400).json({
        error: `Tarea no permitida para compilación remota: '${rawTask}'.`,
      });
      return;
    }

    if (!Array.isArray(body.files) || body.files.length === 0 || body.files.length > 600) {
      res.status(400).json({
        error: 'Se requiere una lista válida de archivos del proyecto (entre 1 y 600).',
      });
      return;
    }

    const sanitizedFiles: Array<{ path: string; content: string }> = [];
    let totalBytes = 0;
    for (const item of body.files) {
      if (!item || typeof item !== 'object') {
        res.status(400).json({ error: 'Formato de archivo inválido.' });
        return;
      }
      const p = (item as { path?: unknown }).path;
      const c = (item as { content?: unknown }).content;
      if (typeof p !== 'string' || typeof c !== 'string' || p.includes('\0')) {
        res.status(400).json({ error: 'Ruta o contenido de archivo inválido.' });
        return;
      }
      const cleanRel = p.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!cleanRel || cleanRel.split('/').includes('..')) {
        res.status(400).json({ error: `Ruta no permitida: '${p}'.` });
        return;
      }
      totalBytes += Buffer.byteLength(c, 'utf8');
      if (totalBytes > 10 * 1024 * 1024) {
        res.status(413).json({ error: 'El proyecto excede el límite de 10 MB.' });
        return;
      }
      sanitizedFiles.push({ path: cleanRel, content: c });
    }

    const projectName =
      typeof body.projectName === 'string'
        ? body.projectName.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 60) || 'android-app'
        : 'android-app';

    const remoteUrl = parseSafeRemoteCompilerUrl(process.env.REMOTE_COMPILER_URL);
    if (remoteUrl) {
      const targetEndpoint = new URL('/compile', remoteUrl);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 120000);
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };
        const token = (process.env.REMOTE_COMPILER_TOKEN ?? '').trim();
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }

        const upstream = await fetch(targetEndpoint.toString(), {
          method: 'POST',
          signal: controller.signal,
          headers,
          body: JSON.stringify({
            projectName,
            task: rawTask,
            files: sanitizedFiles,
          }),
        });

        const payload = await upstream.json().catch(() => ({}));
        if (!upstream.ok) {
          res.status(upstream.status).json({
            error:
              typeof (payload as { error?: unknown }).error === 'string'
                ? (payload as { error: string }).error
                : `El servidor compilador remoto respondió con estado ${upstream.status}.`,
            logs: Array.isArray((payload as { logs?: unknown }).logs)
              ? (payload as { logs: string[] }).logs
              : [],
          });
          return;
        }
        res.json({ ...(payload as Record<string, unknown>), mode: 'remote-server' });
        return;
      } catch (err) {
        const msg =
          err instanceof Error && err.name === 'AbortError'
            ? 'Tiempo de espera agotado en el compilador remoto.'
            : 'No se pudo conectar con el servidor compilador remoto.';
        res.status(504).json({ error: msg, logs: [] });
        return;
      } finally {
        clearTimeout(timeout);
      }
    }

    const hasGradle = await commandExists('gradle');
    const hasJava = await commandExists('java');
    if (!hasGradle || !hasJava) {
      res.status(503).json({
        error:
          'No hay un compilador remoto ni Android SDK configurado en este servidor. Configura REMOTE_COMPILER_URL o ejecuta el servidor remoto descargable con Docker/Android SDK.',
        mode: 'unconfigured',
        logs: [],
      });
      return;
    }

    const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gradle-remote-'));
    try {
      for (const file of sanitizedFiles) {
        const dest = path.resolve(workspaceDir, file.path);
        if (!dest.startsWith(workspaceDir + path.sep)) {
          res.status(400).json({ error: `Ruta fuera del espacio de compilación: ${file.path}` });
          return;
        }
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, file.content, 'utf8');
      }

      const { stdout, stderr } = await execFileAsync(
        'gradle',
        [rawTask, '--no-daemon', '--console=plain'],
        { cwd: workspaceDir, timeout: 120000, maxBuffer: 8 * 1024 * 1024 }
      );

      const produced: Array<{
        path: string;
        kind: 'apk' | 'bundle' | 'jar';
        sizeBytes: number;
        binaryBase64: string;
      }> = [];
      await findOutputArtifacts(workspaceDir, workspaceDir, produced);

      const logs = `${stdout}\n${stderr}`
        .split('\n')
        .map((l) => l.trimEnd())
        .filter(Boolean);

      res.json({
        success: true,
        mode: 'host-sdk',
        artifacts: produced,
        logs,
      });
    } catch (err) {
      const execErr = err as { stdout?: string; stderr?: string; message?: string };
      const logs = `${execErr.stdout ?? ''}\n${execErr.stderr ?? execErr.message ?? ''}`
        .split('\n')
        .map((l) => l.trimEnd())
        .filter(Boolean);
      res.status(422).json({
        success: false,
        mode: 'host-sdk',
        error: 'Falló la compilación en el SDK del servidor.',
        logs,
      });
    } finally {
      await fs.rm(workspaceDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  const httpServer = http.createServer(app);

  if (IS_PROD) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          if (
            filePath.endsWith(`${path.sep}sw.js`) ||
            filePath.endsWith(`${path.sep}manifest.webmanifest`)
          ) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: { server: httpServer },
        watch: null,
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Gradle Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
