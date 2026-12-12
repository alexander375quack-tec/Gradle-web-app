import React, { useState } from 'react';
import { PackagePlus, Search, ShieldCheck } from 'lucide-react';
import {
  DependencyScope,
  DependencyTreeNode,
  ParsedGradleProject,
} from '../gradle/types';

interface MavenResult {
  id: string;
  group: string;
  artifact: string;
  version: string;
  packaging: string;
  versionCount: number;
}

interface DependenciesViewProps {
  parsedProject: ParsedGradleProject;
  dependencyTree: DependencyTreeNode[];
  onAddDependency: (
    buildFilePath: string,
    scope: DependencyScope,
    coordinate: string
  ) => void;
}

export const DependenciesView: React.FC<DependenciesViewProps> = ({
  parsedProject,
  dependencyTree,
  onAddDependency,
}) => {
  const [query, setQuery] = useState('gson');
  const [results, setResults] = useState<MavenResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selectedScope, setSelectedScope] =
    useState<DependencyScope>('implementation');

  const modulesWithBuild = parsedProject.modules;
  const [targetBuildFile, setTargetBuildFile] = useState<string>(
    modulesWithBuild[modulesWithBuild.length - 1]?.buildFilePath ?? 'build.gradle'
  );

  const effectiveTarget = modulesWithBuild.some(
    (m) => m.buildFilePath === targetBuildFile
  )
    ? targetBuildFile
    : modulesWithBuild[modulesWithBuild.length - 1]?.buildFilePath ?? 'build.gradle';

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (q.length < 2) {
      setSearchError('Escribe al menos 2 caracteres para buscar.');
      return;
    }

    setLoading(true);
    setSearchError(null);
    try {
      const resp = await fetch(`/api/maven/search?q=${encodeURIComponent(q)}&rows=12`);
      const data = (await resp.json()) as {
        results?: MavenResult[];
        error?: string;
      };
      if (!resp.ok) {
        setSearchError(data.error ?? 'Error al consultar Maven Central.');
        setResults([]);
      } else {
        setResults(data.results ?? []);
        if ((data.results ?? []).length === 0) {
          setSearchError(`Sin resultados en Maven Central para "${q}".`);
        }
      }
    } catch {
      setSearchError('No fue posible conectar con el servicio de Maven Central.');
      setResults([]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6 sm:space-y-8 bg-white dark:bg-slate-950">
      <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
        <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
          Dependencias y Maven Central
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          Busca artefactos reales en Maven Central e insértalos directamente en tu bloque dependencies.
        </p>
      </div>

      {/* Maven Central Search Panel */}
      <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
        <div className="xl:col-span-3 space-y-4">
          <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar en Maven Central (ej. gson, jackson, guava, okhttp)..."
                className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
              />
            </div>
            <select
              value={selectedScope}
              onChange={(e) => setSelectedScope(e.target.value as DependencyScope)}
              aria-label="Alcance de dependencia"
              className="px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              <option value="implementation">implementation</option>
              <option value="testImplementation">testImplementation</option>
              <option value="api">api</option>
              <option value="compileOnly">compileOnly</option>
              <option value="runtimeOnly">runtimeOnly</option>
            </select>
            <select
              value={effectiveTarget}
              onChange={(e) => setTargetBuildFile(e.target.value)}
              aria-label="Archivo Gradle destino"
              className="px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              {modulesWithBuild.map((m) => (
                <option key={m.buildFilePath} value={m.buildFilePath}>
                  {m.buildFilePath}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={loading}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              {loading ? 'Buscando...' : 'Buscar'}
            </button>
          </form>

          {searchError && (
            <div className="p-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300">
              {searchError}
            </div>
          )}

          {results.length > 0 ? (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
              <table className="w-full min-w-[460px] text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400">
                    <th className="py-2.5 px-4 font-medium">Coordenada Maven</th>
                    <th className="py-2.5 px-4 font-medium">Versión</th>
                    <th className="py-2.5 px-4 text-right font-medium">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {results.map((item) => {
                    const coord = `${item.group}:${item.artifact}:${item.version}`;
                    return (
                      <tr
                        key={item.id}
                        className="hover:bg-slate-50 dark:hover:bg-slate-900/40 transition-colors"
                      >
                        <td className="py-2.5 px-4 font-mono text-slate-900 dark:text-slate-100">
                          <div>{item.artifact}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {item.group} · {item.packaging}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {item.version}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              onAddDependency(effectiveTarget, selectedScope, coord)
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-emerald-600/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-600/10 transition-colors whitespace-nowrap"
                          >
                            <PackagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                            Agregar
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            !loading &&
            !searchError && (
              <div className="p-6 rounded-lg border border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                Presiona Buscar para consultar el repositorio oficial de Maven Central y añadir librerías a{' '}
                <span className="font-mono text-slate-800 dark:text-slate-200">
                  {effectiveTarget}
                </span>
                .
              </div>
            )
          )}
        </div>

        {/* Parsed Configuration & Dependency Tree */}
        <div className="xl:col-span-2 space-y-4">
          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              Árbol de dependencias del proyecto
            </div>
            <div className="font-mono text-xs space-y-3 text-slate-700 dark:text-slate-300">
              {dependencyTree.map((rootNode) => (
                <div key={rootNode.label} className="space-y-1">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    {rootNode.label}
                  </div>
                  {rootNode.children.length === 0 ? (
                    <div className="pl-3 text-slate-500 dark:text-slate-400">
                      (Sin dependencias declaradas)
                    </div>
                  ) : (
                    rootNode.children.map((scopeNode) => (
                      <div key={scopeNode.label} className="pl-3 space-y-0.5">
                        <div className="text-emerald-700 dark:text-emerald-400">
                          +--- {scopeNode.label}
                        </div>
                        {scopeNode.children.map((dep) => (
                          <div key={dep.label} className="pl-5 text-slate-700 dark:text-slate-300">
                            +--- {dep.label}
                          </div>
                        ))}
                      </div>
                    ))
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Configuración DSL detectada
            </div>
            {parsedProject.modules.map((mod) => (
              <div
                key={mod.buildFilePath}
                className="pt-2 border-t border-slate-200 dark:border-slate-800 first:border-t-0 first:pt-0 text-xs space-y-1"
              >
                <div className="font-mono font-medium text-slate-900 dark:text-slate-100">
                  {mod.buildFilePath} · {mod.dsl === 'kotlin' ? 'Kotlin DSL' : 'Groovy DSL'}
                </div>
                <div className="text-slate-600 dark:text-slate-400 tabular-nums">
                  Java Toolchain {mod.javaVersion} · Repositorios:{' '}
                  {mod.repositories.join(', ') || 'Ninguno'}
                </div>
                <div className="text-slate-600 dark:text-slate-400">
                  Plugins: {mod.plugins.map((p) => p.id).join(', ') || 'Ninguno'}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
