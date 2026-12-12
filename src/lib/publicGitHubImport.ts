import { ImportedGitHubRepoPayload } from '../gradle/types';

const GITHUB_OWNER_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/;
const GITHUB_REPO_RE = /^[a-zA-Z0-9._-]{1,100}$/;
const GITHUB_BRANCH_RE = /^[a-zA-Z0-9._/-]{1,80}$/;

const BINARY_EXT_RE =
  /\.(jar|aar|apk|aab|class|dex|keystore|jks|png|jpe?g|gif|webp|ico|svg|pdf|zip|tar|gz|bz2|xz|7z|exe|bin|so|dll|dylib|woff2?|ttf|eot|otf|mp3|mp4|wav|ogg|webm|mov|avi|sqlite|db|lockb)$/i;

function isSafeBranchName(branch: string): boolean {
  if (!GITHUB_BRANCH_RE.test(branch)) return false;
  if (
    branch.startsWith('/') ||
    branch.endsWith('/') ||
    branch.includes('..') ||
    branch.includes('//')
  ) {
    return false;
  }
  return true;
}

export function parsePublicGitHubInput(
  input: string
): { owner: string; repo: string; branch?: string } | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (!trimmed.includes('://') && /^[^/\s]+\/[^/\s]+$/.test(trimmed)) {
    const [owner, rawRepo] = trimmed.split('/');
    const repo = rawRepo.replace(/\.git$/i, '');
    if (GITHUB_OWNER_RE.test(owner) && GITHUB_REPO_RE.test(repo)) {
      return { owner, repo };
    }
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') return null;

  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;

  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_REPO_RE.test(repo)) return null;

  let branch: string | undefined;
  if (parts[2] === 'tree' && parts[3]) {
    const candidate = parts.slice(3).join('/');
    if (isSafeBranchName(candidate)) {
      branch = candidate;
    }
  }

  return { owner, repo, branch };
}

function shouldSkipPath(relPath: string): boolean {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean) return true;
  const segments = clean.split('/');
  if (segments.includes('..')) return true;
  const fileName = segments[segments.length - 1] ?? '';
  if (
    fileName === '.DS_Store' ||
    fileName === 'Thumbs.db' ||
    fileName.startsWith('._')
  ) {
    return true;
  }
  if (
    segments.includes('__MACOSX') ||
    segments.includes('.git') ||
    segments.includes('.gradle') ||
    segments.includes('.idea') ||
    segments.includes('.vscode') ||
    segments.includes('build') ||
    segments.includes('node_modules') ||
    segments.includes('dist') ||
    segments.includes('out') ||
    segments.includes('target')
  ) {
    return true;
  }
  return BINARY_EXT_RE.test(clean);
}

export async function importPublicGitHubRepoFromBrowser(params: {
  owner?: string;
  repo?: string;
  repoUrl?: string;
  branch?: string;
}): Promise<ImportedGitHubRepoPayload> {
  let owner = (params.owner ?? '').trim();
  let repo = (params.repo ?? '').trim();
  let requestedBranch = params.branch?.trim() || undefined;

  if (params.repoUrl?.trim()) {
    const parsed = parsePublicGitHubInput(params.repoUrl);
    if (!parsed) {
      throw new Error(
        'URL o nombre inválido. Usa el formato usuario/repositorio o https://github.com/usuario/repositorio.'
      );
    }
    owner = parsed.owner;
    repo = parsed.repo;
    if (!requestedBranch && parsed.branch) {
      requestedBranch = parsed.branch;
    }
  }

  if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_REPO_RE.test(repo)) {
    throw new Error('Propietario o repositorio inválido.');
  }
  if (requestedBranch && !isSafeBranchName(requestedBranch)) {
    throw new Error('Nombre de rama inválido.');
  }

  const encodedOwner = encodeURIComponent(owner);
  const encodedRepo = encodeURIComponent(repo);
  const apiHeaders = { Accept: 'application/vnd.github+json' };

  const repoResp = await fetch(
    `https://api.github.com/repos/${encodedOwner}/${encodedRepo}`,
    { headers: apiHeaders }
  );
  if (!repoResp.ok) {
    if (repoResp.status === 404) {
      throw new Error(
        'Repositorio no encontrado o privado (en GitHub Pages solo pueden abrirse repositorios públicos).'
      );
    }
    throw new Error('No se pudo consultar el repositorio en GitHub.');
  }

  const repoMeta = (await repoResp.json()) as {
    name?: string;
    full_name?: string;
    default_branch?: string;
    private?: boolean;
    html_url?: string;
    owner?: { login?: string };
  };

  const canonicalOwner = repoMeta.owner?.login ?? owner;
  const canonicalRepo = repoMeta.name ?? repo;
  const defaultBranch = repoMeta.default_branch ?? 'main';
  const targetBranch = requestedBranch ?? defaultBranch;

  const branchResp = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(canonicalOwner)}/${encodeURIComponent(canonicalRepo)}/branches/${encodeURIComponent(targetBranch)}`,
    { headers: apiHeaders }
  );

  if (!branchResp.ok) {
    if (branchResp.status === 404) {
      throw new Error(
        `La rama '${targetBranch}' no existe en ${canonicalOwner}/${canonicalRepo}.`
      );
    }
    throw new Error('No se pudo obtener la información de la rama en GitHub.');
  }

  const branchData = (await branchResp.json()) as {
    commit?: { sha?: string; commit?: { tree?: { sha?: string } } };
  };
  const commitSha = branchData.commit?.sha ?? '';
  const treeSha = branchData.commit?.commit?.tree?.sha ?? commitSha;

  if (!treeSha) {
    return {
      owner: canonicalOwner,
      repo: canonicalRepo,
      fullName: repoMeta.full_name ?? `${canonicalOwner}/${canonicalRepo}`,
      branch: targetBranch,
      defaultBranch,
      commitSha: '',
      htmlUrl:
        repoMeta.html_url ??
        `https://github.com/${canonicalOwner}/${canonicalRepo}`,
      private: Boolean(repoMeta.private),
      files: [],
      skippedCount: 0,
      truncated: false,
    };
  }

  const treeResp = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(canonicalOwner)}/${encodeURIComponent(canonicalRepo)}/git/trees/${encodeURIComponent(treeSha)}?recursive=1`,
    { headers: apiHeaders }
  );
  if (!treeResp.ok) {
    throw new Error('No se pudo leer el árbol de archivos del repositorio.');
  }

  const treeData = (await treeResp.json()) as {
    tree?: Array<{ path?: string; type?: string; size?: number }>;
    truncated?: boolean;
  };

  const blobs = (treeData.tree ?? []).filter(
    (entry) => entry.type === 'blob' && typeof entry.path === 'string'
  );

  const MAX_FILES = 500;
  const MAX_FILE_BYTES = 512 * 1024;
  let skippedCount = 0;
  let truncated = Boolean(treeData.truncated);
  const candidates: string[] = [];

  for (const entry of blobs) {
    const p = entry.path!;
    if (shouldSkipPath(p)) {
      skippedCount += 1;
      continue;
    }
    if (typeof entry.size === 'number' && entry.size > MAX_FILE_BYTES) {
      skippedCount += 1;
      continue;
    }
    if (candidates.length >= MAX_FILES) {
      truncated = true;
      break;
    }
    candidates.push(p);
  }

  const files: Array<{ path: string; content: string }> = [];
  const refForRaw = encodeURIComponent(commitSha || targetBranch);
  const BATCH_SIZE = 10;

  for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
    const batch = candidates.slice(i, i + BATCH_SIZE);
    const loaded = await Promise.all(
      batch.map(async (relPath) => {
        const encodedPath = relPath
          .split('/')
          .map((seg) => encodeURIComponent(seg))
          .join('/');
        const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(canonicalOwner)}/${encodeURIComponent(canonicalRepo)}/${refForRaw}/${encodedPath}`;
        const resp = await fetch(rawUrl);
        if (!resp.ok) return null;
        const buf = await resp.arrayBuffer();
        if (buf.byteLength > MAX_FILE_BYTES) {
          skippedCount += 1;
          return null;
        }
        const bytes = new Uint8Array(buf);
        const sampleLen = Math.min(bytes.length, 4096);
        for (let j = 0; j < sampleLen; j++) {
          if (bytes[j] === 0) {
            skippedCount += 1;
            return null;
          }
        }
        const content = new TextDecoder('utf-8', { fatal: false })
          .decode(bytes)
          .replace(/\r\n?/g, '\n');
        return { path: relPath, content };
      })
    );
    for (const item of loaded) {
      if (item) files.push(item);
    }
  }

  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    owner: canonicalOwner,
    repo: canonicalRepo,
    fullName: repoMeta.full_name ?? `${canonicalOwner}/${canonicalRepo}`,
    branch: targetBranch,
    defaultBranch,
    commitSha,
    htmlUrl:
      repoMeta.html_url ??
      `https://github.com/${canonicalOwner}/${canonicalRepo}`,
    private: Boolean(repoMeta.private),
    files,
    skippedCount,
    truncated,
  };
}
