import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileCode2,
  GitBranch,
  GitCommitHorizontal,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import { ProjectFile } from '../gradle/types';
import {
  ANDROID_WORKFLOW_PATH,
  JVM_WORKFLOW_PATH,
  listWorkflowPaths,
} from '../gradle/workflows';
import { isTrustedOAuthOrigin } from '../lib/oauthOrigin';

interface GitHubUser {
  login: string;
  name: string;
  avatarUrl: string;
  htmlUrl: string;
}

interface AuthStatusResponse {
  connected: boolean;
  configured: boolean;
  redirectUri?: string;
  scope?: string;
  user: GitHubUser | null;
}

interface GitHubRepoItem {
  id: number;
  name: string;
  owner: string;
  fullName: string;
  private: boolean;
  defaultBranch: string;
  htmlUrl: string;
}

interface WorkflowRunItem {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  event: string;
  headBranch: string;
  htmlUrl: string;
  createdAt: string;
}

interface PushResultState {
  repoFullName: string;
  branch: string;
  commitUrl: string;
  actionsUrl: string;
  pushedCount: number;
  pushedWorkflows: string[];
}

interface GitHubPanelProps {
  files: ProjectFile[];
  projectName: string;
  isAndroid: boolean;
  autoWorkflows: boolean;
  onToggleAutoWorkflows: (enabled: boolean) => void;
  onEnsureWorkflowNow: (forceRegenerate?: boolean) => ProjectFile[];
  onPushFilesPreparation: () => ProjectFile[];
  onOpenFileInEditor: (path: string) => void;
}

function isSafeGitHubUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'github.com' || parsed.hostname.endsWith('.github.com') || parsed.hostname === 'avatars.githubusercontent.com')
    );
  } catch {
    return false;
  }
}

export const GitHubPanel: React.FC<GitHubPanelProps> = ({
  files,
  projectName,
  isAndroid,
  autoWorkflows,
  onToggleAutoWorkflows,
  onEnsureWorkflowNow,
  onPushFilesPreparation,
  onOpenFileInEditor,
}) => {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);
  const [isConnecting, setIsConnecting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [copiedCallback, setCopiedCallback] = useState(false);

  const [repos, setRepos] = useState<GitHubRepoItem[]>([]);
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);

  const [pushMode, setPushMode] = useState<'existing' | 'create'>('create');
  const [selectedRepoFullName, setSelectedRepoFullName] = useState('');
  const [newRepoName, setNewRepoName] = useState(() =>
    (projectName || 'gradle-studio-app').replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 60)
  );
  const [newRepoPrivate, setNewRepoPrivate] = useState(false);
  const [newRepoDescription, setNewRepoDescription] = useState(
    'Proyecto Gradle con compilación automática en GitHub Actions'
  );
  const [branch, setBranch] = useState('main');
  const [commitMessage, setCommitMessage] = useState(
    'Sincronizar proyecto Gradle y workflows de GitHub Actions'
  );
  const [isPushing, setIsPushing] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [pushResult, setPushResult] = useState<PushResultState | null>(null);

  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRunItem[]>([]);
  const [isLoadingRuns, setIsLoadingRuns] = useState(false);
  const [runsError, setRunsError] = useState<string | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const workflowPaths = useMemo(() => listWorkflowPaths(files), [files]);
  const expectedWorkflowPath = isAndroid ? ANDROID_WORKFLOW_PATH : JVM_WORKFLOW_PATH;

  useEffect(() => {
    setNewRepoName(
      (projectName || 'gradle-studio-app').replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 60)
    );
  }, [projectName]);

  const fetchAuthStatus = useCallback(async () => {
    setIsLoadingAuth(true);
    try {
      const resp = await fetch('/api/auth/status');
      if (resp.ok) {
        const data = (await resp.json()) as AuthStatusResponse;
        setAuthStatus(data);
      }
    } catch {
      // Keep prior state
    } finally {
      setIsLoadingAuth(false);
    }
  }, []);

  const fetchRepos = useCallback(async () => {
    setIsLoadingRepos(true);
    try {
      const resp = await fetch('/api/github/repos');
      if (!resp.ok) return;
      const data = (await resp.json()) as { repos?: GitHubRepoItem[] };
      const list = Array.isArray(data.repos) ? data.repos : [];
      setRepos(list);
      if (list.length > 0 && !selectedRepoFullName) {
        setSelectedRepoFullName(list[0].fullName);
        setBranch(list[0].defaultBranch || 'main');
      }
    } finally {
      setIsLoadingRepos(false);
    }
  }, [selectedRepoFullName]);

  const fetchWorkflowRuns = useCallback(async (owner: string, repo: string) => {
    if (!owner || !repo) return;
    setIsLoadingRuns(true);
    setRunsError(null);
    try {
      const resp = await fetch(
        `/api/github/workflows?owner=${encodeURIComponent(owner)}&repo=${encodeURIComponent(repo)}`
      );
      const data = (await resp.json().catch(() => ({}))) as {
        runs?: WorkflowRunItem[];
        error?: string;
      };
      if (!resp.ok) {
        setRunsError(data.error ?? 'No se pudieron obtener las ejecuciones de GitHub Actions.');
        setWorkflowRuns([]);
        return;
      }
      setWorkflowRuns(Array.isArray(data.runs) ? data.runs : []);
    } catch {
      setRunsError('Error de red al consultar GitHub Actions.');
    } finally {
      setIsLoadingRuns(false);
    }
  }, []);

  useEffect(() => {
    void fetchAuthStatus();
  }, [fetchAuthStatus]);

  useEffect(() => {
    if (authStatus?.connected) {
      void fetchRepos();
    } else {
      setRepos([]);
      setWorkflowRuns([]);
    }
  }, [authStatus?.connected, fetchRepos]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (popupRef.current && event.source !== popupRef.current) return;

      const payload = event.data as { type?: unknown; message?: unknown } | null;
      if (!payload || typeof payload !== 'object') return;

      if (payload.type === 'OAUTH_AUTH_SUCCESS') {
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        popupRef.current = null;
        setIsConnecting(false);
        setAuthError(null);
        void fetchAuthStatus();
      } else if (payload.type === 'OAUTH_AUTH_ERROR') {
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        popupRef.current = null;
        setIsConnecting(false);
        setAuthError(
          typeof payload.message === 'string'
            ? payload.message
            : 'No se pudo completar la autenticación con GitHub.'
        );
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
      }
    };
  }, [fetchAuthStatus]);

  const handleConnectGitHub = async () => {
    setAuthError(null);
    setIsConnecting(true);
    try {
      const resp = await fetch('/api/auth/url');
      const data = (await resp.json().catch(() => ({}))) as {
        url?: string;
        error?: string;
      };
      if (!resp.ok || !data.url) {
        setAuthError(
          data.error ?? 'No se pudo iniciar el flujo OAuth de GitHub.'
        );
        setIsConnecting(false);
        return;
      }

      const popup = window.open(
        data.url,
        'oauth_popup',
        'width=620,height=740,menubar=no,toolbar=no,status=no'
      );
      if (!popup || popup.closed) {
        setAuthError(
          'El navegador bloqueó la ventana emergente de GitHub. Permite popups para este sitio e inténtalo de nuevo.'
        );
        setIsConnecting(false);
        return;
      }

      popupRef.current = popup;
      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = window.setInterval(() => {
        if (!popupRef.current || popupRef.current.closed) {
          if (pollTimerRef.current) {
            window.clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          popupRef.current = null;
          setIsConnecting(false);
          void fetchAuthStatus();
        }
      }, 500);
    } catch {
      setAuthError('Error de red al solicitar URL de autenticación.');
      setIsConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setPushResult(null);
    setRepos([]);
    setWorkflowRuns([]);
    await fetchAuthStatus();
  };

  const handlePushToGitHub = async (e: React.FormEvent) => {
    e.preventDefault();
    setPushError(null);
    setPushResult(null);
    setIsPushing(true);

    try {
      // Automatically ensure .github/workflows/*.yml and gradlew wrapper are included
      const filesToPush = onPushFilesPreparation();

      const selectedRepo = repos.find((r) => r.fullName === selectedRepoFullName);
      if (pushMode === 'existing' && !selectedRepo) {
        setPushError('Selecciona un repositorio de destino.');
        setIsPushing(false);
        return;
      }

      const resp = await fetch('/api/github/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: pushMode,
          owner: pushMode === 'existing' ? selectedRepo?.owner : undefined,
          repo: pushMode === 'existing' ? selectedRepo?.name : undefined,
          newRepoName: pushMode === 'create' ? newRepoName.trim() : undefined,
          newRepoPrivate,
          newRepoDescription,
          branch: branch.trim() || 'main',
          commitMessage: commitMessage.trim(),
          files: filesToPush.map((f) => ({ path: f.path, content: f.content })),
        }),
      });

      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        owner?: string;
        repo?: string;
        repoFullName?: string;
        branch?: string;
        commitUrl?: string;
        actionsUrl?: string;
        pushedCount?: number;
        pushedWorkflows?: string[];
      };

      if (!resp.ok || !data.ok) {
        setPushError(data.error ?? 'No se pudo subir el proyecto a GitHub.');
        return;
      }

      setPushResult({
        repoFullName: data.repoFullName ?? '',
        branch: data.branch ?? branch,
        commitUrl: data.commitUrl ?? '',
        actionsUrl: data.actionsUrl ?? '',
        pushedCount: data.pushedCount ?? filesToPush.length,
        pushedWorkflows: Array.isArray(data.pushedWorkflows) ? data.pushedWorkflows : [],
      });

      await fetchRepos();
      if (data.owner && data.repo) {
        await fetchWorkflowRuns(data.owner, data.repo);
      }
    } catch {
      setPushError('Error de red al sincronizar archivos con GitHub.');
    } finally {
      setIsPushing(false);
    }
  };

  const selectedRepoObj = repos.find((r) => r.fullName === selectedRepoFullName);

  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-6 bg-white dark:bg-slate-950">
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <GitBranch className="w-5 h-5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            Integración con GitHub y Workflows automáticos
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Conecta tu cuenta mediante OAuth, genera automáticamente archivos de GitHub Actions (<span className="font-mono">.github/workflows/</span>) y compila tu proyecto en la nube.
          </p>
        </div>
      </div>

      {/* Section 1: Automatic Workflows Management (always available even offline) */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              Archivos de workflow automáticos (.github/workflows/)
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 max-w-2xl leading-5">
              {isAndroid
                ? `Proyecto Android detectado: se añade ${ANDROID_WORKFLOW_PATH} con JDK 17 + Android SDK para compilar APK Debug real.`
                : `Proyecto Gradle JVM detectado: se añade ${JVM_WORKFLOW_PATH} para compilar, probar y empaquetar artefactos automáticamente.`}
            </p>
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoWorkflows}
              onChange={(e) => onToggleAutoWorkflows(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-700 text-emerald-600 focus:ring-emerald-600"
            />
            Añadir workflows automáticamente
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            {workflowPaths.length > 0 ? (
              workflowPaths.map((wfPath) => (
                <button
                  key={wfPath}
                  type="button"
                  onClick={() => onOpenFileInEditor(wfPath)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-emerald-600/30 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs font-mono text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100/80 dark:hover:bg-emerald-950/60 transition-colors"
                >
                  <FileCode2 className="w-3.5 h-3.5" aria-hidden="true" />
                  {wfPath}
                </button>
              ))
            ) : (
              <span className="text-xs text-slate-500 dark:text-slate-400">
                No hay archivos en <span className="font-mono">.github/workflows/</span> todavía.
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onEnsureWorkflowNow(true);
                onOpenFileInEditor(expectedWorkflowPath);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <Plus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              {workflowPaths.includes(expectedWorkflowPath)
                ? 'Regenerar y abrir workflow'
                : 'Añadir archivo de workflow ahora'}
            </button>
          </div>
        </div>
      </section>

      {/* Section 2: GitHub OAuth 2.0 Connection */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            {authStatus?.connected && authStatus.user?.avatarUrl && isSafeGitHubUrl(authStatus.user.avatarUrl) ? (
              <img
                src={authStatus.user.avatarUrl}
                alt={authStatus.user.login}
                className="w-10 h-10 rounded-full border border-slate-200 dark:border-slate-700"
              />
            ) : (
              <div className="w-10 h-10 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center">
                <ShieldCheck className="w-5 h-5 text-slate-600 dark:text-slate-300" aria-hidden="true" />
              </div>
            )}
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {isLoadingAuth
                  ? 'Verificando sesión de GitHub...'
                  : authStatus?.connected && authStatus.user
                  ? `Conectado como @${authStatus.user.login}`
                  : 'Cuenta de GitHub no conectada'}
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {authStatus?.connected
                  ? 'Permisos activos: lectura de usuario, repositorios y creación automática de workflows.'
                  : 'Inicia sesión mediante OAuth 2.0 (scopes: read:user, repo, workflow).'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {authStatus?.connected ? (
              <button
                type="button"
                onClick={() => void handleDisconnect()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                Desconectar
              </button>
            ) : (
              <button
                type="button"
                disabled={isConnecting || isLoadingAuth}
                onClick={() => void handleConnectGitHub()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 transition-colors"
              >
                <GitBranch className="w-3.5 h-3.5" aria-hidden="true" />
                {isConnecting ? 'Esperando autorización...' : 'Conectar con GitHub'}
              </button>
            )}
          </div>
        </div>

        {authStatus && !authStatus.connected && (
          <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 text-xs text-slate-700 dark:text-slate-300 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                Authorization callback URL activa para este entorno:
              </span>
              <button
                type="button"
                onClick={() => {
                  const target =
                    authStatus.redirectUri || `${window.location.origin}/auth/callback`;
                  void navigator.clipboard?.writeText(target).then(() => {
                    setCopiedCallback(true);
                    window.setTimeout(() => setCopiedCallback(false), 1800);
                  });
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                {copiedCallback ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-600" aria-hidden="true" />
                    Copiada
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" aria-hidden="true" />
                    Copiar URL
                  </>
                )}
              </button>
            </div>
            <div className="font-mono text-[11px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-2.5 py-1.5 rounded break-all select-all">
              {authStatus.redirectUri || `${window.location.origin}/auth/callback`}
            </div>
            {!authStatus.configured && (
              <p className="text-amber-800 dark:text-amber-300 leading-5">
                Añade <code className="font-mono">GITHUB_CLIENT_ID</code> y{' '}
                <code className="font-mono">GITHUB_CLIENT_SECRET</code> en{' '}
                <strong>Settings &gt; Secrets</strong> de la app.
              </p>
            )}
          </div>
        )}

        {authError && (
          <div className="p-3 rounded-md border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200">
            {authError}
          </div>
        )}
      </section>

      {/* Section 3: Push Project + Workflows to GitHub & Actions Runs */}
      {authStatus?.connected && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handlePushToGitHub}
            className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4"
          >
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <UploadCloud className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              Subir proyecto y workflows a GitHub
            </h2>

            <div className="flex items-center gap-2 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg">
              <button
                type="button"
                onClick={() => setPushMode('create')}
                className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  pushMode === 'create'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Crear nuevo repositorio
              </button>
              <button
                type="button"
                onClick={() => setPushMode('existing')}
                className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  pushMode === 'existing'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Repositorio existente ({repos.length})
              </button>
            </div>

            {pushMode === 'create' ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Nombre del nuevo repositorio
                  </label>
                  <input
                    type="text"
                    required
                    value={newRepoName}
                    onChange={(e) => setNewRepoName(e.target.value)}
                    placeholder="mi-app-android"
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Descripción
                  </label>
                  <input
                    type="text"
                    value={newRepoDescription}
                    onChange={(e) => setNewRepoDescription(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newRepoPrivate}
                    onChange={(e) => setNewRepoPrivate(e.target.checked)}
                    className="rounded border-slate-300 dark:border-slate-700 text-emerald-600"
                  />
                  Repositorio privado
                </label>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Repositorio destino
                  </label>
                  <button
                    type="button"
                    onClick={() => void fetchRepos()}
                    className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
                  >
                    <RefreshCw className={`w-3 h-3 ${isLoadingRepos ? 'animate-spin' : ''}`} aria-hidden="true" />
                    Actualizar lista
                  </button>
                </div>
                <select
                  value={selectedRepoFullName}
                  onChange={(e) => {
                    const nextFull = e.target.value;
                    setSelectedRepoFullName(nextFull);
                    const found = repos.find((r) => r.fullName === nextFull);
                    if (found) {
                      setBranch(found.defaultBranch || 'main');
                      void fetchWorkflowRuns(found.owner, found.name);
                    }
                  }}
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                >
                  {repos.length === 0 && <option value="">Sin repositorios disponibles</option>}
                  {repos.map((r) => (
                    <option key={r.id} value={r.fullName}>
                      {r.fullName} {r.private ? '(privado)' : '(público)'}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Rama
                </label>
                <input
                  type="text"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Mensaje del commit
                </label>
                <input
                  type="text"
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
              <GitCommitHorizontal className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
              <span>
                Se incluirán automáticamente <span className="font-mono">{expectedWorkflowPath}</span> y Gradle Wrapper en el commit.
              </span>
            </div>

            <button
              type="submit"
              disabled={isPushing}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors"
            >
              <UploadCloud className="w-4 h-4" aria-hidden="true" />
              {isPushing
                ? 'Subiendo proyecto y workflows...'
                : 'Subir código y workflows a GitHub'}
            </button>

            {pushError && (
              <div className="p-3 rounded-md border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200">
                {pushError}
              </div>
            )}

            {pushResult && (
              <div className="p-4 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs text-emerald-900 dark:text-emerald-200 space-y-2">
                <div className="font-semibold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  Sincronizado en {pushResult.repoFullName} ({pushResult.branch}) · {pushResult.pushedCount} archivos
                </div>
                {pushResult.pushedWorkflows.length > 0 && (
                  <div className="font-mono text-[11px]">
                    Workflows añadidos: {pushResult.pushedWorkflows.join(', ')}
                  </div>
                )}
                <div className="flex flex-wrap gap-3 pt-1">
                  {isSafeGitHubUrl(pushResult.commitUrl) && (
                    <a
                      href={pushResult.commitUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium underline hover:no-underline"
                    >
                      Ver commit
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  )}
                  {isSafeGitHubUrl(pushResult.actionsUrl) && (
                    <a
                      href={pushResult.actionsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium underline hover:no-underline"
                    >
                      Abrir GitHub Actions (descargar APK/JAR)
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            )}
          </form>

          {/* Workflow Runs Panel */}
          <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Play className="w-4 h-4 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                Ejecuciones de GitHub Actions
              </h2>
              {selectedRepoObj && (
                <button
                  type="button"
                  disabled={isLoadingRuns}
                  onClick={() =>
                    void fetchWorkflowRuns(selectedRepoObj.owner, selectedRepoObj.name)
                  }
                  className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingRuns ? 'animate-spin' : ''}`} aria-hidden="true" />
                  Actualizar
                </button>
              )}
            </div>

            {runsError && (
              <div className="p-3 rounded-md border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200">
                {runsError}
              </div>
            )}

            {workflowRuns.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-5">
                {selectedRepoObj || pushResult
                  ? 'No hay ejecuciones recientes para mostrar todavía. Tras hacer push, el workflow comenzará en unos segundos.'
                  : 'Selecciona un repositorio existente o sube un nuevo proyecto para ver las ejecuciones de CI/CD.'}
              </p>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
                {workflowRuns.map((run) => {
                  const isSuccess = run.conclusion === 'success';
                  const isFailure = run.conclusion === 'failure';
                  return (
                    <li key={run.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 dark:text-slate-100 truncate flex items-center gap-1.5">
                          {isSuccess ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                          ) : isFailure ? (
                            <XCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" aria-hidden="true" />
                          ) : (
                            <RefreshCw className="w-3.5 h-3.5 text-amber-500 animate-spin shrink-0" aria-hidden="true" />
                          )}
                          <span className="truncate">{run.name}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                          {run.headBranch} · {run.status}
                          {run.conclusion ? ` (${run.conclusion})` : ''}
                        </div>
                      </div>
                      {isSafeGitHubUrl(run.htmlUrl) && (
                        <a
                          href={run.htmlUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          Ver
                          <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
