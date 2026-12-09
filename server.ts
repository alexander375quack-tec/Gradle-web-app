import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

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
  app.use(express.json({ limit: '5mb' }));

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
