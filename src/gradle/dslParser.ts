import {
  CustomGradleTask,
  DependencyScope,
  Diagnostic,
  GradleDependency,
  GradlePlugin,
  ParsedGradleProject,
  ParsedModule,
  ProjectFile,
} from './types';

function checkBalancedBraces(content: string, filePath: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const stack: Array<{ char: string; line: number; col: number }> = [];
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;

  const lines = content.split('\n');
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    inLineComment = false;
    for (let colIdx = 0; colIdx < line.length; colIdx++) {
      const ch = line[colIdx];
      const next = line[colIdx + 1] ?? '';

      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          colIdx++;
        }
        continue;
      }
      if (inLineComment) continue;

      if (!inSingleQuote && !inDoubleQuote) {
        if (ch === '/' && next === '/') {
          inLineComment = true;
          continue;
        }
        if (ch === '/' && next === '*') {
          inBlockComment = true;
          colIdx++;
          continue;
        }
      }

      if (ch === '\\' && (inSingleQuote || inDoubleQuote)) {
        colIdx++;
        continue;
      }

      if (ch === "'" && !inDoubleQuote) {
        inSingleQuote = !inSingleQuote;
        continue;
      }
      if (ch === '"' && !inSingleQuote) {
        inDoubleQuote = !inDoubleQuote;
        continue;
      }

      if (inSingleQuote || inDoubleQuote) continue;

      if (ch === '{' || ch === '(') {
        stack.push({ char: ch, line: lineIdx + 1, col: colIdx + 1 });
      } else if (ch === '}' || ch === ')') {
        const expected = ch === '}' ? '{' : '(';
        const last = stack.pop();
        if (!last || last.char !== expected) {
          diagnostics.push({
            severity: 'error',
            file: filePath,
            line: lineIdx + 1,
            column: colIdx + 1,
            message: `Error de sintaxis en script Gradle: '${ch}' inesperado sin apertura '${expected}'.`,
            source: 'gradle',
          });
          return diagnostics;
        }
      }
    }

    if (inSingleQuote || inDoubleQuote) {
      diagnostics.push({
        severity: 'error',
        file: filePath,
        line: lineIdx + 1,
        column: line.length,
        message: 'Literal de cadena sin cerrar en script Gradle.',
        source: 'gradle',
      });
      return diagnostics;
    }
  }

  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    diagnostics.push({
      severity: 'error',
      file: filePath,
      line: unclosed.line,
      column: unclosed.col,
      message: `Bloque '${unclosed.char}' sin cerrar en script Gradle.`,
      source: 'gradle',
    });
  }

  return diagnostics;
}

function extractBlock(content: string, blockName: string): { body: string; startLine: number } | null {
  const regex = new RegExp(`(^|\\n)\\s*${blockName}\\s*\\{`);
  const match = regex.exec(content);
  if (!match) return null;

  const openBraceIdx = content.indexOf('{', match.index);
  if (openBraceIdx === -1) return null;

  const startLine = content.slice(0, openBraceIdx).split('\n').length;
  let depth = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = openBraceIdx; i < content.length; i++) {
    const ch = content[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return {
            body: content.slice(openBraceIdx + 1, i),
            startLine,
          };
        }
      }
    }
  }
  return null;
}

function parsePlugins(content: string): GradlePlugin[] {
  const block = extractBlock(content, 'plugins');
  if (!block) return [];

  const plugins: GradlePlugin[] = [];
  const lines = block.body.split('\n');
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//')) return;

    const idMatch = trimmed.match(/id\s*\(?\s*['"]([^'"]+)['"]\s*\)?/);
    if (idMatch) {
      const versionMatch = trimmed.match(/version\s*\(?\s*['"]([^'"]+)['"]\s*\)?/);
      const applyFalse = /apply\s+false|apply\(false\)/.test(trimmed);
      plugins.push({
        id: idMatch[1],
        version: versionMatch?.[1],
        apply: !applyFalse,
        line: block.startLine + idx,
      });
      return;
    }

    // Short form in Groovy: `java`, `application`, `groovy`, `java-library`
    if (/^(java|application|java-library|groovy|war|checkstyle|jacoco)$/.test(trimmed)) {
      plugins.push({
        id: trimmed,
        apply: true,
        line: block.startLine + idx,
      });
    }

    // Kotlin DSL shorthand: `java`, `application`, `kotlin("jvm")`
    const kotlinShortcut = trimmed.match(/^kotlin\s*\(\s*["']([^"']+)["']\s*\)/);
    if (kotlinShortcut) {
      plugins.push({
        id: `org.jetbrains.kotlin.${kotlinShortcut[1]}`,
        apply: true,
        line: block.startLine + idx,
      });
    }
  });

  return plugins;
}

function parseRepositories(content: string): string[] {
  const block = extractBlock(content, 'repositories');
  if (!block) return [];

  const repos: string[] = [];
  if (/mavenCentral\s*\(\s*\)/.test(block.body)) repos.push('mavenCentral');
  if (/google\s*\(\s*\)/.test(block.body)) repos.push('google');
  if (/gradlePluginPortal\s*\(\s*\)/.test(block.body)) repos.push('gradlePluginPortal');
  if (/mavenLocal\s*\(\s*\)/.test(block.body)) repos.push('mavenLocal');

  const customMavenMatches = block.body.matchAll(/url\s*=?\s*(?:uri\s*\(\s*)?['"]([^'"]+)['"]/g);
  for (const m of customMavenMatches) {
    repos.push(m[1]);
  }
  return repos;
}

function parseDependencies(content: string, filePath: string, errors: Diagnostic[]): GradleDependency[] {
  const block = extractBlock(content, 'dependencies');
  if (!block) return [];

  const validScopes = new Set<DependencyScope>([
    'implementation',
    'api',
    'compileOnly',
    'runtimeOnly',
    'testImplementation',
    'testRuntimeOnly',
    'annotationProcessor',
  ]);

  const deps: GradleDependency[] = [];
  const lines = block.body.split('\n');

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*')) return;

    const lineNumber = block.startLine + idx;
    const scopeMatch = trimmed.match(/^([a-zA-Z]+)\s*(\(|\s)/);
    if (!scopeMatch) return;

    const scope = scopeMatch[1] as DependencyScope;
    if (!validScopes.has(scope)) {
      errors.push({
        severity: 'warning',
        file: filePath,
        line: lineNumber,
        column: 1,
        message: `Configuración de dependencia desconocida o no estándar '${scope}'.`,
        source: 'gradle',
      });
      return;
    }

    const projectMatch = trimmed.match(/project\s*\(\s*['"]([^'"]+)['"]\s*\)/);
    if (projectMatch) {
      deps.push({
        scope,
        projectPath: projectMatch[1],
        raw: trimmed,
        line: lineNumber,
      });
      return;
    }

    const coordMatch = trimmed.match(/['"]([^:'"]+):([^:'"]+)(?::([^'"]+))?['"]/);
    if (coordMatch) {
      deps.push({
        scope,
        group: coordMatch[1],
        artifact: coordMatch[2],
        version: coordMatch[3] ?? 'BOM',
        raw: trimmed,
        line: lineNumber,
      });
      return;
    }

    // Also allow map notation: group: '...', name: '...', version: '...'
    const groupMap = trimmed.match(/group\s*:\s*['"]([^'"]+)['"]/);
    const nameMap = trimmed.match(/name\s*:\s*['"]([^'"]+)['"]/);
    const verMap = trimmed.match(/version\s*:\s*['"]([^'"]+)['"]/);
    if (groupMap && nameMap) {
      deps.push({
        scope,
        group: groupMap[1],
        artifact: nameMap[1],
        version: verMap?.[1] ?? 'latest',
        raw: trimmed,
        line: lineNumber,
      });
      return;
    }

    errors.push({
      severity: 'error',
      file: filePath,
      line: lineNumber,
      column: 1,
      message: `Formato inválido de coordenada Maven en '${trimmed}'. Usa 'grupo:artefacto:version'.`,
      source: 'gradle',
    });
  });

  return deps;
}

function parseCustomTasks(content: string): CustomGradleTask[] {
  const tasks: CustomGradleTask[] = [];
  const registerRegex = /tasks\.register\s*\(\s*['"]([^'"]+)['"]\s*\)\s*\{/g;
  let match: RegExpExecArray | null;

  while ((match = registerRegex.exec(content)) !== null) {
    const taskName = match[1];
    const openBraceIdx = content.indexOf('{', match.index);
    const startLine = content.slice(0, openBraceIdx).split('\n').length;

    let depth = 0;
    let endIdx = openBraceIdx;
    for (let i = openBraceIdx; i < content.length; i++) {
      if (content[i] === '{') depth++;
      else if (content[i] === '}') {
        depth--;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      }
    }

    const body = content.slice(openBraceIdx + 1, endIdx);
    const groupMatch = body.match(/group\s*=\s*['"]([^'"]+)['"]/);
    const descMatch = body.match(/description\s*=\s*['"]([^'"]+)['"]/);
    const dependsMatches = [...body.matchAll(/dependsOn\s*\(?\s*['"]([^'"]+)['"]\s*\)?/g)].map(
      (m) => m[1]
    );
    const printMessages = [...body.matchAll(/println\s*\(?\s*['"]([^'"]+)['"]\s*\)?/g)].map(
      (m) => m[1]
    );

    tasks.push({
      name: taskName,
      group: groupMatch?.[1] ?? 'Custom',
      description: descMatch?.[1] ?? `Tarea personalizada ${taskName}`,
      dependsOn: dependsMatches,
      printMessages,
      line: startLine,
    });
  }

  return tasks;
}

function parseModule(
  modulePath: string,
  buildFile: ProjectFile
): ParsedModule {
  const dsl: 'groovy' | 'kotlin' = buildFile.path.endsWith('.kts') ? 'kotlin' : 'groovy';
  const dirPrefix = modulePath ? `${modulePath.replace(/^:/, '').replace(/:/g, '/')}/` : '';
  const content = buildFile.content;
  const configErrors = checkBalancedBraces(content, buildFile.path);

  const plugins = parsePlugins(content);
  const repositories = parseRepositories(content);
  const dependencies = parseDependencies(content, buildFile.path, configErrors);
  const customTasks = parseCustomTasks(content);

  const groupMatch = content.match(/group\s*=\s*['"]([^'"]+)['"]/);
  const versionMatch = content.match(/version\s*=\s*['"]([^'"]+)['"]/);
  const javaVersionMatch =
    content.match(/JavaLanguageVersion\.of\s*\(\s*(\d+)\s*\)/) ??
    content.match(/VERSION_(\d+)/) ??
    content.match(/sourceCompatibility\s*=\s*['"]?(\d+)['"]?/);
  const mainClassMatch =
    content.match(/mainClass\.set\s*\(\s*['"]([^'"]+)['"]\s*\)/) ??
    content.match(/mainClass\s*=\s*['"]([^'"]+)['"]/);

  const androidBlock = extractBlock(content, 'android');
  let androidConfig: ParsedModule['androidConfig'] = null;
  if (androidBlock) {
    const ns = androidBlock.body.match(/namespace\s*=\s*['"]([^'"]+)['"]/)?.[1];
    const compileSdk = Number(androidBlock.body.match(/compileSdk\s*=?\s*(\d+)/)?.[1]) || undefined;
    const appId = androidBlock.body.match(/applicationId\s*=\s*['"]([^'"]+)['"]/)?.[1];
    const minSdk = Number(androidBlock.body.match(/minSdk\s*=?\s*(\d+)/)?.[1]) || undefined;
    const targetSdk = Number(androidBlock.body.match(/targetSdk\s*=?\s*(\d+)/)?.[1]) || undefined;
    const versionName = androidBlock.body.match(/versionName\s*=\s*['"]([^'"]+)['"]/)?.[1];
    androidConfig = {
      namespace: ns,
      compileSdk,
      applicationId: appId,
      minSdk,
      targetSdk,
      versionName,
    };
  }

  // Validate repositories when external dependencies exist
  const hasExternalDeps = dependencies.some((d) => !d.projectPath);
  if (hasExternalDeps && repositories.length === 0) {
    configErrors.push({
      severity: 'error',
      file: buildFile.path,
      line: 1,
      column: 1,
      message:
        'Se declararon dependencias externas pero falta el bloque repositories { mavenCentral() }.',
      source: 'gradle',
    });
  }

  return {
    modulePath,
    dirPrefix,
    buildFilePath: buildFile.path,
    dsl,
    plugins,
    repositories,
    dependencies,
    group: groupMatch?.[1] ?? 'com.ejemplo',
    version: versionMatch?.[1] ?? '1.0.0',
    javaVersion: Number(javaVersionMatch?.[1]) || 21,
    mainClass: mainClassMatch?.[1] ?? null,
    androidConfig,
    customTasks,
    configErrors,
  };
}

export function parseGradleProject(files: ProjectFile[]): ParsedGradleProject {
  const settingsFile =
    files.find((f) => f.path === 'settings.gradle.kts') ??
    files.find((f) => f.path === 'settings.gradle');

  const propsFile = files.find((f) => f.path === 'gradle.properties');
  const properties: Record<string, string> = {};
  if (propsFile) {
    for (const line of propsFile.content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        properties[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
      }
    }
  }

  const settingsErrors: Diagnostic[] = [];
  let rootProjectName = 'mi-proyecto-gradle';
  const includedModules: string[] = [];

  if (settingsFile) {
    settingsErrors.push(...checkBalancedBraces(settingsFile.content, settingsFile.path));
    const nameMatch = settingsFile.content.match(/rootProject\.name\s*=\s*['"]([^'"]+)['"]/);
    if (nameMatch) {
      rootProjectName = nameMatch[1];
    }
    const includeMatches = settingsFile.content.matchAll(/include\s*\(?([^)\n]+)\)?/g);
    for (const m of includeMatches) {
      const items = m[1].matchAll(/['"]([^'"]+)['"]/g);
      for (const item of items) {
        const normalized = item[1].startsWith(':') ? item[1] : `:${item[1]}`;
        if (!includedModules.includes(normalized)) {
          includedModules.push(normalized);
        }
      }
    }
  }

  const modules: ParsedModule[] = [];
  const rootBuild =
    files.find((f) => f.path === 'build.gradle.kts') ??
    files.find((f) => f.path === 'build.gradle');

  if (rootBuild) {
    modules.push(parseModule('', rootBuild));
  }

  for (const mod of includedModules) {
    const prefix = mod.replace(/^:/, '').replace(/:/g, '/');
    const modBuild =
      files.find((f) => f.path === `${prefix}/build.gradle.kts`) ??
      files.find((f) => f.path === `${prefix}/build.gradle`);

    if (modBuild) {
      modules.push(parseModule(mod, modBuild));
    } else {
      settingsErrors.push({
        severity: 'error',
        file: settingsFile?.path ?? 'settings.gradle',
        line: 1,
        column: 1,
        message: `El módulo '${mod}' está declarado en settings.gradle pero falta '${prefix}/build.gradle(.kts)'.`,
        source: 'gradle',
      });
    }
  }

  return {
    rootProjectName,
    includedModules,
    modules,
    properties,
    settingsErrors,
  };
}

export function insertDependencyIntoBuildGradle(
  content: string,
  dsl: 'groovy' | 'kotlin',
  scope: DependencyScope,
  coordinate: string
): string {
  const lineToInsert =
    dsl === 'kotlin' ? `    ${scope}("${coordinate}")` : `    ${scope} '${coordinate}'`;

  const block = extractBlock(content, 'dependencies');
  if (!block) {
    const separator = content.endsWith('\n') ? '\n' : '\n\n';
    return `${content}${separator}dependencies {\n${lineToInsert}\n}\n`;
  }

  if (content.includes(coordinate)) {
    return content;
  }

  const regex = /(^|\n)\s*dependencies\s*\{/;
  const match = regex.exec(content);
  if (!match) return content;

  const openBraceIdx = content.indexOf('{', match.index);
  let depth = 0;
  let closeBraceIdx = -1;
  for (let i = openBraceIdx; i < content.length; i++) {
    if (content[i] === '{') depth++;
    else if (content[i] === '}') {
      depth--;
      if (depth === 0) {
        closeBraceIdx = i;
        break;
      }
    }
  }

  if (closeBraceIdx === -1) return content;

  const beforeClose = content.slice(0, closeBraceIdx).replace(/\s+$/, '');
  const afterClose = content.slice(closeBraceIdx);
  return `${beforeClose}\n${lineToInsert}\n${afterClose}`;
}
