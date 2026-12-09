import 'dotenv/config';
import { execFile } from 'child_process';
import express from 'express';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';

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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '12mb' }));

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

  if (IS_PROD) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Gradle Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
