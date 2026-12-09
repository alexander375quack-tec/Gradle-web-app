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
  let inTripleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    inLineComment = false;
    for (let colIdx = 0; colIdx < line.length; colIdx++) {
      const ch = line[colIdx];
      const next = line[colIdx + 1] ?? '';
      const next2 = line[colIdx + 2] ?? '';

      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          colIdx++;
        }
        continue;
      }
      if (inLineComment) continue;

      if (!inSingleQuote && !inDoubleQuote && !inTripleQuote) {
        if (ch === '/' && next === '/') {
          inLineComment = true;
          continue;
        }
        if (ch === '/' && next === '*') {
          inBlockComment = true;
          colIdx++;
          continue;
        }
        if (ch === '"' && next === '"' && next2 === '"') {
          inTripleQuote = true;
          colIdx += 2;
          continue;
        }
      } else if (inTripleQuote) {
        if (ch === '"' && next === '"' && next2 === '"') {
          inTripleQuote = false;
          colIdx += 2;
        }
        continue;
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

function extractTopLevelBlock(
  content: string,
  blockName: string
): { body: string; startLine: number } | null {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTriple = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    const next = content[i + 1] ?? '';
    const next2 = content[i + 2] ?? '';

    if (ch === '\n') {
      inLineComment = false;
      continue;
    }
    if (inLineComment) continue;
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inTriple) {
      if (ch === '"' && next === '"' && next2 === '"') {
        inTriple = false;
        i += 2;
      }
      continue;
    }
    if (ch === '\\' && (inSingle || inDouble)) {
      i++;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '/' && next === '/') {
        inLineComment = true;
        continue;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        i++;
        continue;
      }
      if (ch === '"' && next === '"' && next2 === '"') {
        inTriple = true;
        i += 2;
        continue;
      }
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;

    if (depth === 0) {
      const rest = content.slice(i);
      const match = rest.match(new RegExp(`^${blockName}\\s*\\{`));
      const prevChar = i === 0 ? '\n' : content[i - 1];
      if (match && /[\s\n;]/.test(prevChar)) {
        const openBraceIdx = i + match[0].length - 1;
        const startLine = content.slice(0, openBraceIdx).split('\n').length;
        let innerDepth = 0;
        let s = false;
        let d = false;
        let t = false;
        for (let j = openBraceIdx; j < content.length; j++) {
          const c = content[j];
          const n = content[j + 1] ?? '';
          const n2 = content[j + 2] ?? '';
          if (c === '\\' && (s || d)) {
            j++;
            continue;
          }
          if (!s && !d && c === '"' && n === '"' && n2 === '"') {
            t = !t;
            j += 2;
            continue;
          }
          if (t) continue;
          if (c === "'" && !d) s = !s;
          else if (c === '"' && !s) d = !d;
          else if (!s && !d) {
            if (c === '{') innerDepth++;
            else if (c === '}') {
              innerDepth--;
              if (innerDepth === 0) {
                return {
                  body: content.slice(openBraceIdx + 1, j),
                  startLine,
                };
              }
            }
          }
        }
      }
    }

    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
  }

  return null;
}

function parseVersionCatalog(files: ProjectFile[]): Map<string, string> {
  const catalog = new Map<string, string>();
  const toml = files.find((f) => f.path.endsWith('libs.versions.toml'));
  if (!toml) return catalog;

  const versions = new Map<string, string>();
  let section = '';
  for (const rawLine of toml.content.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const secMatch = line.match(/^\[([a-zA-Z0-9_-]+)\]$/);
    if (secMatch) {
      section = secMatch[1];
      continue;
    }

    if (section === 'versions') {
      const kv = line.match(/^([a-zA-Z0-9_.-]+)\s*=\s*["']([^"']+)["']/);
      if (kv) versions.set(kv[1], kv[2]);
    } else if (section === 'libraries') {
      const aliasMatch = line.match(/^([a-zA-Z0-9_.-]+)\s*=\s*(.+)$/);
      if (!aliasMatch) continue;
      const alias = aliasMatch[1].replace(/-/g, '.');
      const rhs = aliasMatch[2].trim();

      const strCoord = rhs.match(/^["']([^:]+):([^:]+)(?::([^"']+))?["']$/);
      if (strCoord) {
        catalog.set(`libs.${alias}`, `${strCoord[1]}:${strCoord[2]}:${strCoord[3] ?? 'BOM'}`);
        continue;
      }

      const group = rhs.match(/group\s*=\s*["']([^"']+)["']/)?.[1];
      const name = rhs.match(/name\s*=\s*["']([^"']+)["']/)?.[1];
      const module = rhs.match(/module\s*=\s*["']([^"']+)["']/)?.[1];
      const verLiteral = rhs.match(/version\s*=\s*["']([^"']+)["']/)?.[1];
      const verRef = rhs.match(/version\.ref\s*=\s*["']([^"']+)["']/)?.[1];
      const ver = verLiteral ?? (verRef ? versions.get(verRef) : undefined) ?? 'BOM';

      if (module) {
        catalog.set(`libs.${alias}`, `${module}:${ver}`);
      } else if (group && name) {
        catalog.set(`libs.${alias}`, `${group}:${name}:${ver}`);
      }
    }
  }
  return catalog;
}

function parsePlugins(content: string): GradlePlugin[] {
  const block = extractTopLevelBlock(content, 'plugins');
  const plugins: GradlePlugin[] = [];

  if (block) {
    const lines = block.body.split('\n');
    let inBlockComment = false;
    lines.forEach((line, idx) => {
      const trimmed = line.replace(/\/\/.*$/, '').trim();
      if (inBlockComment) {
        if (trimmed.includes('*/')) inBlockComment = false;
        return;
      }
      if (trimmed.startsWith('/*')) {
        if (!trimmed.includes('*/')) inBlockComment = true;
        return;
      }
      if (!trimmed) return;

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

      if (/^(java|application|java-library|groovy|war|checkstyle|jacoco)$/.test(trimmed)) {
        plugins.push({
          id: trimmed,
          apply: true,
          line: block.startLine + idx,
        });
        return;
      }

      const kotlinShortcut = trimmed.match(/^kotlin\s*\(\s*["']([^"']+)["']\s*\)/);
      if (kotlinShortcut) {
        plugins.push({
          id: `org.jetbrains.kotlin.${kotlinShortcut[1]}`,
          apply: true,
          line: block.startLine + idx,
        });
        return;
      }

      // `alias(libs.plugins.android.application)`
      const aliasMatch = trimmed.match(/^alias\s*\(\s*([^)]+)\s*\)/);
      if (aliasMatch) {
        const applyFalse = /apply\s+false|apply\(false\)/.test(trimmed);
        plugins.push({
          id: aliasMatch[1].trim(),
          apply: !applyFalse,
          line: block.startLine + idx,
        });
      }
    });
  }

  // Legacy Groovy `apply plugin: '...'`
  const applyMatches = content.matchAll(/apply\s+plugin\s*:\s*['"]([^'"]+)['"]/g);
  for (const m of applyMatches) {
    if (!plugins.some((p) => p.id === m[1])) {
      plugins.push({ id: m[1], apply: true, line: 1 });
    }
  }

  return plugins;
}

function parseRepositories(content: string): string[] {
  const block = extractTopLevelBlock(content, 'repositories');
  if (!block) return [];

  const repos: string[] = [];
  if (/mavenCentral\s*\(\s*\)/.test(block.body)) repos.push('mavenCentral');
  if (/google\s*\(\s*\)/.test(block.body)) repos.push('google');
  if (/gradlePluginPortal\s*\(\s*\)/.test(block.body)) repos.push('gradlePluginPortal');
  if (/mavenLocal\s*\(\s*\)/.test(block.body)) repos.push('mavenLocal');
  if (/jcenter\s*\(\s*\)/.test(block.body)) repos.push('jcenter');

  const customMavenMatches = block.body.matchAll(/url\s*=?\s*(?:uri\s*\(\s*)?['"]([^'"]+)['"]/g);
  for (const m of customMavenMatches) {
    repos.push(m[1]);
  }
  return repos;
}

function mapToStandardScope(rawScope: string): DependencyScope | null {
  if (
    rawScope === 'implementation' ||
    rawScope === 'api' ||
    rawScope === 'compileOnly' ||
    rawScope === 'runtimeOnly' ||
    rawScope === 'testImplementation' ||
    rawScope === 'testRuntimeOnly' ||
    rawScope === 'annotationProcessor'
  ) {
    return rawScope;
  }
  if (
    rawScope === 'debugImplementation' ||
    rawScope === 'releaseImplementation' ||
    rawScope === 'coreLibraryDesugaring' ||
    rawScope === 'compile'
  ) {
    return 'implementation';
  }
  if (
    rawScope === 'androidTestImplementation' ||
    rawScope === 'testCompileOnly' ||
    rawScope === 'testCompile'
  ) {
    return 'testImplementation';
  }
  if (rawScope === 'kapt' || rawScope === 'ksp' || rawScope === 'classpath') {
    return 'annotationProcessor';
  }
  return null;
}

function parseDependencies(
  content: string,
  filePath: string,
  errors: Diagnostic[],
  catalog: Map<string, string>
): GradleDependency[] {
  const block = extractTopLevelBlock(content, 'dependencies');
  if (!block) return [];

  const deps: GradleDependency[] = [];
  const lines = block.body.split('\n');
  let inBlockComment = false;
  let nestedExclusionDepth = 0;

  lines.forEach((rawLine, idx) => {
    const lineNoComments = rawLine.replace(/\/\/.*$/, '').trim();
    if (inBlockComment) {
      if (lineNoComments.includes('*/')) inBlockComment = false;
      return;
    }
    if (lineNoComments.startsWith('/*')) {
      if (!lineNoComments.includes('*/')) inBlockComment = true;
      return;
    }
    if (!lineNoComments) return;

    // Skip inner configuration closure like `{ exclude(group = "...") }`
    if (nestedExclusionDepth > 0) {
      for (const ch of lineNoComments) {
        if (ch === '{') nestedExclusionDepth++;
        else if (ch === '}') nestedExclusionDepth = Math.max(0, nestedExclusionDepth - 1);
      }
      return;
    }

    const lineNumber = block.startLine + idx;
    const scopeMatch = lineNoComments.match(/^([a-zA-Z_]\w*)\s*(\(|\s)/);
    if (!scopeMatch) return;

    const rawScope = scopeMatch[1];
    const scope = mapToStandardScope(rawScope);
    if (!scope) {
      // Check if line opens a nested block (e.g. constraints {)
      if (lineNoComments.includes('{')) {
        nestedExclusionDepth = 1;
      }
      return;
    }

    if (lineNoComments.endsWith('{')) {
      nestedExclusionDepth = 1;
    }

    const projectMatch = lineNoComments.match(/project\s*\(\s*['"]([^'"]+)['"]\s*\)/);
    if (projectMatch) {
      deps.push({
        scope,
        projectPath: projectMatch[1],
        raw: lineNoComments,
        line: lineNumber,
      });
      return;
    }

    // Version catalog reference: `implementation(libs.androidx.core.ktx)`
    const catalogMatch = lineNoComments.match(/\b(libs\.[a-zA-Z0-9_.]+)\b/);
    if (catalogMatch) {
      const resolved = catalog.get(catalogMatch[1]);
      if (resolved) {
        const [group, artifact, version] = resolved.split(':');
        deps.push({
          scope,
          group,
          artifact,
          version: version ?? 'BOM',
          raw: lineNoComments,
          line: lineNumber,
        });
      } else {
        deps.push({
          scope,
          group: 'catalog',
          artifact: catalogMatch[1],
          version: 'catalog',
          raw: lineNoComments,
          line: lineNumber,
        });
      }
      return;
    }

    // `fileTree(...)`, `files(...)`, `gradleApi()`, `localGroovy()`, `kotlin("stdlib")`
    if (
      /\b(fileTree|files|gradleApi|localGroovy|gradleTestKit)\s*\(/.test(lineNoComments) ||
      /\bkotlin\s*\(\s*['"][^'"]+['"]\s*\)/.test(lineNoComments)
    ) {
      const kotlinLib = lineNoComments.match(/\bkotlin\s*\(\s*['"]([^'"]+)['"]\s*\)/);
      deps.push({
        scope,
        group: 'org.jetbrains.kotlin',
        artifact: kotlinLib ? `kotlin-${kotlinLib[1]}` : 'local-files',
        version: 'local',
        raw: lineNoComments,
        line: lineNumber,
      });
      return;
    }

    const coordMatch = lineNoComments.match(/['"]([^:'"]+):([^:'"]+)(?::([^'"]+))?['"]/);
    if (coordMatch) {
      deps.push({
        scope,
        group: coordMatch[1],
        artifact: coordMatch[2],
        version: coordMatch[3] ?? 'BOM',
        raw: lineNoComments,
        line: lineNumber,
      });
      return;
    }

    const groupMap = lineNoComments.match(/group\s*[:=]\s*['"]([^'"]+)['"]/);
    const nameMap = lineNoComments.match(/name\s*[:=]\s*['"]([^'"]+)['"]/);
    const verMap = lineNoComments.match(/version\s*[:=]\s*['"]([^'"]+)['"]/);
    if (groupMap && nameMap) {
      deps.push({
        scope,
        group: groupMap[1],
        artifact: nameMap[1],
        version: verMap?.[1] ?? 'latest',
        raw: lineNoComments,
        line: lineNumber,
      });
      return;
    }

    // If line is e.g. `implementation platform(...)` spanning multiple lines or variable reference `implementation(deps.foo)`
    if (/^[a-zA-Z_]\w*\s*\([^)]+$/.test(lineNoComments)) {
      return;
    }

    errors.push({
      severity: 'warning',
      file: filePath,
      line: lineNumber,
      column: 1,
      message: `Dependencia con formato personalizado omitida en resolución estática: '${lineNoComments}'.`,
      source: 'gradle',
    });
  });

  return deps;
}

function parseCustomTasks(content: string): CustomGradleTask[] {
  const tasks: CustomGradleTask[] = [];
  const registerRegex = /tasks\.register\s*(?:<[^>]+>)?\s*\(\s*['"]([^'"]+)['"]\s*\)\s*\{/g;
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
  buildFile: ProjectFile,
  settingsRepos: string[],
  catalog: Map<string, string>
): ParsedModule {
  const dsl: 'groovy' | 'kotlin' = buildFile.path.endsWith('.kts') ? 'kotlin' : 'groovy';
  const dirPrefix = modulePath ? `${modulePath.replace(/^:/, '').replace(/:/g, '/')}/` : '';
  const content = buildFile.content;
  const configErrors = checkBalancedBraces(content, buildFile.path);

  const plugins = parsePlugins(content);
  const localRepos = parseRepositories(content);
  const repositories = localRepos.length > 0 ? localRepos : settingsRepos;
  const dependencies = parseDependencies(content, buildFile.path, configErrors, catalog);
  const customTasks = parseCustomTasks(content);

  const groupMatch = content.match(/group\s*=\s*['"]([^'"]+)['"]/);
  const versionMatch = content.match(/version\s*=\s*['"]([^'"]+)['"]/);
  const javaVersionMatch =
    content.match(/JavaLanguageVersion\.of\s*\(\s*(\d+)\s*\)/) ??
    content.match(/VERSION_(\d+)/) ??
    content.match(/jvmTarget\s*=\s*['"]?(\d+)['"]?/) ??
    content.match(/sourceCompatibility\s*=\s*['"]?(\d+)['"]?/);
  const mainClassMatch =
    content.match(/mainClass\.set\s*\(\s*['"]([^'"]+)['"]\s*\)/) ??
    content.match(/mainClassName\s*=\s*['"]([^'"]+)['"]/) ??
    content.match(/mainClass\s*=\s*['"]([^'"]+)['"]/);

  const androidBlock = extractTopLevelBlock(content, 'android');
  let androidConfig: ParsedModule['androidConfig'] = null;
  if (androidBlock) {
    const ns = androidBlock.body.match(/namespace\s*=?\s*['"]([^'"]+)['"]/)?.[1];
    const compileSdk =
      Number(androidBlock.body.match(/compileSdk(?:Version)?\s*=?\s*(\d+)/)?.[1]) || undefined;
    const appId = androidBlock.body.match(/applicationId\s*=?\s*['"]([^'"]+)['"]/)?.[1];
    const minSdk =
      Number(androidBlock.body.match(/minSdk(?:Version)?\s*=?\s*(\d+)/)?.[1]) || undefined;
    const targetSdk =
      Number(androidBlock.body.match(/targetSdk(?:Version)?\s*=?\s*(\d+)/)?.[1]) || undefined;
    const versionName = androidBlock.body.match(/versionName\s*=?\s*['"]([^'"]+)['"]/)?.[1];
    androidConfig = {
      namespace: ns,
      compileSdk,
      applicationId: appId,
      minSdk,
      targetSdk,
      versionName,
    };
  }

  // Only warn if external deps exist and neither module nor settings.gradle defines repositories
  const hasExternalDeps = dependencies.some((d) => !d.projectPath && d.version !== 'local');
  if (hasExternalDeps && repositories.length === 0) {
    configErrors.push({
      severity: 'warning',
      file: buildFile.path,
      line: 1,
      column: 1,
      message:
        'Se declararon dependencias externas sin bloque repositories { mavenCentral() } explícito.',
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
    for (const line of propsFile.content.replace(/\r\n/g, '\n').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        properties[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
      }
    }
  }

  const catalog = parseVersionCatalog(files);
  const settingsErrors: Diagnostic[] = [];
  let rootProjectName = 'mi-proyecto-gradle';
  const includedModules: string[] = [];
  const settingsRepos: string[] = [];

  if (settingsFile) {
    settingsErrors.push(...checkBalancedBraces(settingsFile.content, settingsFile.path));
    const nameMatch = settingsFile.content.match(/rootProject\.name\s*=\s*['"]([^'"]+)['"]/);
    if (nameMatch) {
      rootProjectName = nameMatch[1];
    }

    // Parse single-line or multi-line `include(...)` declarations
    const includeMatches = settingsFile.content.matchAll(
      /include\s*(?:\(([^)]+)\)|([^\n]+))/g
    );
    for (const m of includeMatches) {
      const argText = m[1] ?? m[2] ?? '';
      const items = argText.matchAll(/['"]([^'"]+)['"]/g);
      for (const item of items) {
        const normalized = item[1].startsWith(':') ? item[1] : `:${item[1]}`;
        if (!includedModules.includes(normalized)) {
          includedModules.push(normalized);
        }
      }
    }

    // Parse dependencyResolutionManagement { repositories { ... } }
    const drmBlock = extractTopLevelBlock(settingsFile.content, 'dependencyResolutionManagement');
    if (drmBlock) {
      if (/mavenCentral\s*\(\s*\)/.test(drmBlock.body)) settingsRepos.push('mavenCentral');
      if (/google\s*\(\s*\)/.test(drmBlock.body)) settingsRepos.push('google');
      if (/gradlePluginPortal\s*\(\s*\)/.test(drmBlock.body)) settingsRepos.push('gradlePluginPortal');
    }
  }

  // Auto-discover subproject build.gradle(.kts) files if settings.gradle wasn't included or missed them
  if (includedModules.length === 0) {
    for (const f of files) {
      const subMatch = f.path.match(/^([^/]+)\/build\.gradle(?:\.kts)?$/);
      if (subMatch) {
        const modName = `:${subMatch[1]}`;
        if (!includedModules.includes(modName)) {
          includedModules.push(modName);
        }
      }
    }
  }

  const modules: ParsedModule[] = [];
  const rootBuild =
    files.find((f) => f.path === 'build.gradle.kts') ??
    files.find((f) => f.path === 'build.gradle');

  if (rootBuild) {
    modules.push(parseModule('', rootBuild, settingsRepos, catalog));
  }

  for (const mod of includedModules) {
    const prefix = mod.replace(/^:/, '').replace(/:/g, '/');
    const modBuild =
      files.find((f) => f.path === `${prefix}/build.gradle.kts`) ??
      files.find((f) => f.path === `${prefix}/build.gradle`);

    if (modBuild) {
      modules.push(parseModule(mod, modBuild, settingsRepos, catalog));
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

  // Fallback virtual root module if user imported raw Java/Kotlin files without a build.gradle
  if (modules.length === 0 && files.some((f) => f.path.endsWith('.java') || f.path.endsWith('.kt'))) {
    const hasKotlin = files.some((f) => f.path.endsWith('.kt'));
    modules.push({
      modulePath: '',
      dirPrefix: '',
      buildFilePath: 'build.gradle',
      dsl: 'groovy',
      plugins: [{ id: hasKotlin ? 'org.jetbrains.kotlin.jvm' : 'java', apply: true, line: 1 }],
      repositories: ['mavenCentral'],
      dependencies: [],
      group: 'com.ejemplo',
      version: '1.0.0',
      javaVersion: 21,
      mainClass: null,
      androidConfig: null,
      customTasks: [],
      configErrors: [],
    });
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

  const block = extractTopLevelBlock(content, 'dependencies');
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
