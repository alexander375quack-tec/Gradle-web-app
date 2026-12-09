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

function stripLineCommentOutsideStrings(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1] ?? '';
    if (ch === '\\' && (inSingle || inDouble)) {
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === '/' && next === '/') {
      return line.slice(0, i);
    }
  }
  return line;
}

function stripAllCommentsOutsideStrings(content: string): string {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let inTripleDouble = false;
  let inTripleSingle = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    const next = content[i + 1] ?? '';
    const next2 = content[i + 2] ?? '';

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += '\n';
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '\n') out += '\n';
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inTripleDouble) {
      out += ch;
      if (ch === '"' && next === '"' && next2 === '"') {
        out += '""';
        inTripleDouble = false;
        i += 2;
      }
      continue;
    }
    if (inTripleSingle) {
      out += ch;
      if (ch === "'" && next === "'" && next2 === "'") {
        out += "''";
        inTripleSingle = false;
        i += 2;
      }
      continue;
    }
    if (ch === '\\' && (inSingle || inDouble)) {
      out += ch + next;
      i++;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '/' && next === '/') {
        inLineComment = true;
        i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        i++;
        continue;
      }
      if (ch === '"' && next === '"' && next2 === '"') {
        inTripleDouble = true;
        out += '"""';
        i += 2;
        continue;
      }
      if (ch === "'" && next === "'" && next2 === "'") {
        inTripleSingle = true;
        out += "'''";
        i += 2;
        continue;
      }
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    out += ch;
  }

  return out;
}

function checkBalancedBraces(content: string, filePath: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const stack: Array<{ char: string; line: number; col: number }> = [];
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inTripleDouble = false;
  let inTripleSingle = false;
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

      if (!inSingleQuote && !inDoubleQuote && !inTripleDouble && !inTripleSingle) {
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
          inTripleDouble = true;
          colIdx += 2;
          continue;
        }
        if (ch === "'" && next === "'" && next2 === "'") {
          inTripleSingle = true;
          colIdx += 2;
          continue;
        }
      } else if (inTripleDouble) {
        if (ch === '"' && next === '"' && next2 === '"') {
          inTripleDouble = false;
          colIdx += 2;
        }
        continue;
      } else if (inTripleSingle) {
        if (ch === "'" && next === "'" && next2 === "'") {
          inTripleSingle = false;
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
  let inTripleDouble = false;
  let inTripleSingle = false;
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
    if (inTripleDouble) {
      if (ch === '"' && next === '"' && next2 === '"') {
        inTripleDouble = false;
        i += 2;
      }
      continue;
    }
    if (inTripleSingle) {
      if (ch === "'" && next === "'" && next2 === "'") {
        inTripleSingle = false;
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
        inTripleDouble = true;
        i += 2;
        continue;
      }
      if (ch === "'" && next === "'" && next2 === "'") {
        inTripleSingle = true;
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
        let td = false;
        let ts = false;
        for (let j = openBraceIdx; j < content.length; j++) {
          const c = content[j];
          const n = content[j + 1] ?? '';
          const n2 = content[j + 2] ?? '';
          if (c === '\\' && (s || d)) {
            j++;
            continue;
          }
          if (!s && !d && !ts && c === '"' && n === '"' && n2 === '"') {
            td = !td;
            j += 2;
            continue;
          }
          if (!s && !d && !td && c === "'" && n === "'" && n2 === "'") {
            ts = !ts;
            j += 2;
            continue;
          }
          if (td || ts) continue;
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

interface VersionCatalog {
  libraries: Map<string, string>;
  plugins: Map<string, { id: string; version?: string }>;
}

function parseVersionCatalog(files: ProjectFile[]): VersionCatalog {
  const libraries = new Map<string, string>();
  const plugins = new Map<string, { id: string; version?: string }>();
  const toml = files.find((f) => f.path.endsWith('libs.versions.toml'));
  if (!toml) return { libraries, plugins };

  const versions = new Map<string, string>();
  let section = '';
  for (const rawLine of toml.content.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.replace(/#(?=(?:[^"']*["'][^"']*["'])*[^"']*$).*$/, '').trim();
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
        libraries.set(`libs.${alias}`, `${strCoord[1]}:${strCoord[2]}:${strCoord[3] ?? 'BOM'}`);
        continue;
      }

      const group = rhs.match(/group\s*=\s*["']([^"']+)["']/)?.[1];
      const name = rhs.match(/name\s*=\s*["']([^"']+)["']/)?.[1];
      const module = rhs.match(/module\s*=\s*["']([^"']+)["']/)?.[1];
      const verLiteral = rhs.match(/version\s*=\s*["']([^"']+)["']/)?.[1];
      const verRef = rhs.match(/version\.ref\s*=\s*["']([^"']+)["']/)?.[1];
      const ver = verLiteral ?? (verRef ? versions.get(verRef) : undefined) ?? 'BOM';

      if (module) {
        libraries.set(`libs.${alias}`, `${module}:${ver}`);
      } else if (group && name) {
        libraries.set(`libs.${alias}`, `${group}:${name}:${ver}`);
      }
    } else if (section === 'plugins') {
      const aliasMatch = line.match(/^([a-zA-Z0-9_.-]+)\s*=\s*(.+)$/);
      if (!aliasMatch) continue;
      const alias = aliasMatch[1].replace(/-/g, '.');
      const rhs = aliasMatch[2].trim();

      const shortMatch = rhs.match(/^["']([^:]+):([^"']+)["']$/);
      if (shortMatch) {
        plugins.set(`libs.plugins.${alias}`, { id: shortMatch[1], version: shortMatch[2] });
        continue;
      }

      const id = rhs.match(/id\s*=\s*["']([^"']+)["']/)?.[1];
      const verLiteral = rhs.match(/version\s*=\s*["']([^"']+)["']/)?.[1];
      const verRef = rhs.match(/version\.ref\s*=\s*["']([^"']+)["']/)?.[1];
      const version = verLiteral ?? (verRef ? versions.get(verRef) : undefined);
      if (id) {
        plugins.set(`libs.plugins.${alias}`, { id, version });
      }
    }
  }
  return { libraries, plugins };
}

function parsePlugins(content: string, catalog: VersionCatalog): GradlePlugin[] {
  const block = extractTopLevelBlock(content, 'plugins');
  const plugins: GradlePlugin[] = [];

  if (block) {
    const lines = block.body.split('\n');
    let inBlockComment = false;
    lines.forEach((line, idx) => {
      const trimmed = stripLineCommentOutsideStrings(line).trim();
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

      const aliasMatch = trimmed.match(/^alias\s*\(\s*([^)]+)\s*\)/);
      if (aliasMatch) {
        const applyFalse = /apply\s+false|apply\(false\)/.test(trimmed);
        const aliasKey = aliasMatch[1].trim();
        const resolvedPlugin = catalog.plugins.get(aliasKey);
        plugins.push({
          id: resolvedPlugin?.id ?? aliasKey,
          version: resolvedPlugin?.version,
          apply: !applyFalse,
          line: block.startLine + idx,
        });
      }
    });
  }

  // Legacy Groovy `apply plugin: '...'`
  const applyMatches = stripAllCommentsOutsideStrings(content).matchAll(
    /apply\s+plugin\s*:\s*['"]([^'"]+)['"]/g
  );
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
  return parseRepositoriesFromBody(block.body);
}

function parseRepositoriesFromBody(body: string): string[] {
  const clean = stripAllCommentsOutsideStrings(body);
  const repos: string[] = [];
  if (/\bmavenCentral\s*(?:\(\s*\)|\{)/.test(clean)) repos.push('mavenCentral');
  if (/\bgoogle\s*(?:\(\s*\)|\{)/.test(clean)) repos.push('google');
  if (/\bgradlePluginPortal\s*(?:\(\s*\)|\{)/.test(clean)) repos.push('gradlePluginPortal');
  if (/\bmavenLocal\s*(?:\(\s*\)|\{)/.test(clean)) repos.push('mavenLocal');
  if (/\bjcenter\s*(?:\(\s*\)|\{)/.test(clean)) repos.push('jcenter');

  const customMavenMatches = clean.matchAll(/url\s*=?\s*(?:uri\s*\(\s*)?['"]([^'"]+)['"]/g);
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
    rawScope === 'testCompile' ||
    rawScope === 'debugTestImplementation'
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
  catalog: VersionCatalog
): GradleDependency[] {
  const block = extractTopLevelBlock(content, 'dependencies');
  if (!block) return [];
  return parseDependenciesFromBody(block.body, block.startLine, filePath, errors, catalog);
}

function parseDependenciesFromBody(
  body: string,
  startLine: number,
  filePath: string,
  errors: Diagnostic[],
  catalog: VersionCatalog
): GradleDependency[] {
  const deps: GradleDependency[] = [];
  const lines = body.split('\n');
  let inBlockComment = false;
  let nestedExclusionDepth = 0;

  lines.forEach((rawLine, idx) => {
    const lineNoComments = stripLineCommentOutsideStrings(rawLine).trim();
    if (inBlockComment) {
      if (lineNoComments.includes('*/')) inBlockComment = false;
      return;
    }
    if (lineNoComments.startsWith('/*')) {
      if (!lineNoComments.includes('*/')) inBlockComment = true;
      return;
    }
    if (!lineNoComments) return;

    if (nestedExclusionDepth > 0) {
      for (const ch of lineNoComments) {
        if (ch === '{') nestedExclusionDepth++;
        else if (ch === '}') nestedExclusionDepth = Math.max(0, nestedExclusionDepth - 1);
      }
      return;
    }

    const lineNumber = startLine + idx;
    const scopeMatch = lineNoComments.match(/^([a-zA-Z_]\w*)\s*(\(|\s)/);
    if (!scopeMatch) return;

    const rawScope = scopeMatch[1];
    const scope = mapToStandardScope(rawScope);
    if (!scope) {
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
      const normalizedProj = projectMatch[1].startsWith(':')
        ? projectMatch[1]
        : `:${projectMatch[1]}`;
      deps.push({
        scope,
        projectPath: normalizedProj,
        raw: lineNoComments,
        line: lineNumber,
      });
      return;
    }

    // Gradle Type-Safe Project Accessor: `implementation(projects.core)`
    const typeSafeProjectMatch = lineNoComments.match(/\bprojects\.([a-zA-Z0-9_]+)\b/);
    if (typeSafeProjectMatch) {
      deps.push({
        scope,
        projectPath: `:${typeSafeProjectMatch[1]}`,
        raw: lineNoComments,
        line: lineNumber,
      });
      return;
    }

    // Version catalog reference: `implementation(libs.androidx.core.ktx)`
    const catalogMatch = lineNoComments.match(/\b(libs\.[a-zA-Z0-9_.]+)\b/);
    if (catalogMatch) {
      const resolved = catalog.libraries.get(catalogMatch[1]);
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
  const registerRegex =
    /(?:tasks\.register\s*(?:<[^>]+>)?\s*\(\s*['"]([^'"]+)['"]\s*\)|task\s+([a-zA-Z_]\w*)(?:\s*\([^)]*\))?)\s*\{/g;
  let match: RegExpExecArray | null;

  while ((match = registerRegex.exec(content)) !== null) {
    const taskName = match[1] ?? match[2];
    if (!taskName) continue;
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

function parseJavaVersion(content: string): number | undefined {
  const clean = stripAllCommentsOutsideStrings(content);
  const toolchain = clean.match(/JavaLanguageVersion\.of\s*\(\s*(\d+)\s*\)/)?.[1];
  if (toolchain) return Number(toolchain);

  const jvmToolchain = clean.match(/jvmToolchain\s*\(\s*(\d+)\s*\)/)?.[1];
  if (jvmToolchain) return Number(jvmToolchain);

  const ver1x = clean.match(/(?:VERSION_1_|['"]1\.)(\d+)/)?.[1];
  if (ver1x) return Number(ver1x);

  const verN =
    clean.match(/VERSION_(\d+)/)?.[1] ??
    clean.match(/jvmTarget\s*=?\s*['"]?(\d+)['"]?/)?.[1] ??
    clean.match(/sourceCompatibility\s*=?\s*['"]?(\d+)['"]?/)?.[1];
  return verN ? Number(verN) : undefined;
}

interface SharedRootConfig {
  repositories: string[];
  dependencies: GradleDependency[];
  group?: string;
  version?: string;
  javaVersion?: number;
}

function parseSharedRootConfig(
  rootContent: string,
  rootBuildPath: string,
  catalog: VersionCatalog
): SharedRootConfig {
  const repositories: string[] = [];
  const dependencies: GradleDependency[] = [];
  let group: string | undefined;
  let version: string | undefined;
  let javaVersion: number | undefined;

  for (const blockName of ['allprojects', 'subprojects']) {
    const block = extractTopLevelBlock(rootContent, blockName);
    if (!block) continue;

    const repoBlock = extractTopLevelBlock(block.body, 'repositories');
    if (repoBlock) {
      for (const r of parseRepositoriesFromBody(repoBlock.body)) {
        if (!repositories.includes(r)) repositories.push(r);
      }
    }

    const depBlock = extractTopLevelBlock(block.body, 'dependencies');
    if (depBlock) {
      const dummyErrors: Diagnostic[] = [];
      dependencies.push(
        ...parseDependenciesFromBody(
          depBlock.body,
          block.startLine + depBlock.startLine - 1,
          rootBuildPath,
          dummyErrors,
          catalog
        )
      );
    }

    const cleanBody = stripAllCommentsOutsideStrings(block.body);
    group = group ?? cleanBody.match(/group\s*=\s*['"]([^'"]+)['"]/)?.[1];
    version = version ?? cleanBody.match(/version\s*=\s*['"]([^'"]+)['"]/)?.[1];
    javaVersion = javaVersion ?? parseJavaVersion(block.body);
  }

  return { repositories, dependencies, group, version, javaVersion };
}

function parseModule(
  modulePath: string,
  buildFile: ProjectFile,
  settingsRepos: string[],
  catalog: VersionCatalog,
  sharedRoot: SharedRootConfig
): ParsedModule {
  const dsl: 'groovy' | 'kotlin' = buildFile.path.endsWith('.kts') ? 'kotlin' : 'groovy';
  const dirPrefix = modulePath ? `${modulePath.replace(/^:/, '').replace(/:/g, '/')}/` : '';
  const content = buildFile.content;
  const configErrors = checkBalancedBraces(content, buildFile.path);

  const plugins = parsePlugins(content, catalog);
  const localRepos = parseRepositories(content);
  const inheritedRepos =
    modulePath !== '' && sharedRoot.repositories.length > 0
      ? sharedRoot.repositories
      : settingsRepos;
  const repositories =
    localRepos.length > 0
      ? localRepos
      : inheritedRepos.length > 0
      ? inheritedRepos
      : settingsRepos;

  const localDeps = parseDependencies(content, buildFile.path, configErrors, catalog);
  const dependencies =
    modulePath !== '' && sharedRoot.dependencies.length > 0
      ? [...localDeps, ...sharedRoot.dependencies]
      : localDeps;

  const customTasks = parseCustomTasks(content);

  const cleanContent = stripAllCommentsOutsideStrings(content);
  const groupMatch = cleanContent.match(/group\s*=\s*['"]([^'"]+)['"]/);
  const versionMatch = cleanContent.match(/version\s*=\s*['"]([^'"]+)['"]/);
  const javaVersion =
    parseJavaVersion(content) ??
    (modulePath !== '' ? sharedRoot.javaVersion : undefined) ??
    21;

  const mainClassMatch =
    cleanContent.match(/mainClass\.set\s*\(\s*['"]([^'"]+)['"]\s*\)/) ??
    cleanContent.match(/mainClassName\s*=\s*['"]([^'"]+)['"]/) ??
    cleanContent.match(/mainClass\s*=\s*['"]([^'"]+)['"]/);

  const androidBlock = extractTopLevelBlock(content, 'android');
  let androidConfig: ParsedModule['androidConfig'] = null;
  if (androidBlock) {
    const cleanAndroid = stripAllCommentsOutsideStrings(androidBlock.body);
    const ns = cleanAndroid.match(/namespace\s*=?\s*['"]([^'"]+)['"]/)?.[1];
    const compileSdk =
      Number(cleanAndroid.match(/compileSdk(?:Version)?\s*=?\s*(\d+)/)?.[1]) || undefined;
    const appId = cleanAndroid.match(/applicationId\s*=?\s*['"]([^'"]+)['"]/)?.[1];
    const minSdk =
      Number(cleanAndroid.match(/minSdk(?:Version)?\s*=?\s*(\d+)/)?.[1]) || undefined;
    const targetSdk =
      Number(cleanAndroid.match(/targetSdk(?:Version)?\s*=?\s*(\d+)/)?.[1]) || undefined;
    const versionName = cleanAndroid.match(/versionName\s*=?\s*['"]([^'"]+)['"]/)?.[1];
    androidConfig = {
      namespace: ns,
      compileSdk,
      applicationId: appId,
      minSdk,
      targetSdk,
      versionName,
    };
  }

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
    group: groupMatch?.[1] ?? (modulePath !== '' ? sharedRoot.group : undefined) ?? 'com.ejemplo',
    version:
      versionMatch?.[1] ?? (modulePath !== '' ? sharedRoot.version : undefined) ?? '1.0.0',
    javaVersion,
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
    const cleanSettings = stripAllCommentsOutsideStrings(settingsFile.content);
    const nameMatch = cleanSettings.match(/rootProject\.name\s*=\s*['"]([^'"]+)['"]/);
    if (nameMatch) {
      rootProjectName = nameMatch[1];
    }

    // Extract top-level `include(...)` / `include '...'` only (skipping `includeGroupByRegex`, `includeGroup`, `includeBuild`, etc.)
    let topLevelSettings = '';
    let braceDepth = 0;
    let sQuote = false;
    let dQuote = false;
    for (let i = 0; i < cleanSettings.length; i++) {
      const ch = cleanSettings[i];
      if (ch === '\\' && (sQuote || dQuote)) {
        if (braceDepth === 0) topLevelSettings += ch + (cleanSettings[i + 1] ?? '');
        i++;
        continue;
      }
      if (ch === "'" && !dQuote) sQuote = !sQuote;
      else if (ch === '"' && !sQuote) dQuote = !dQuote;
      else if (!sQuote && !dQuote) {
        if (ch === '{') {
          braceDepth++;
          continue;
        }
        if (ch === '}') {
          braceDepth = Math.max(0, braceDepth - 1);
          continue;
        }
      }
      if (braceDepth === 0) topLevelSettings += ch;
    }

    const includeMatches = topLevelSettings.matchAll(
      /(?:^|\n)\s*include\b\s*(?:\(([^)]+)\)|((?:['"][^'"]+['"](?:\s*,\s*\n?\s*)?)+))/g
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

    const drmBlock = extractTopLevelBlock(
      settingsFile.content,
      'dependencyResolutionManagement'
    );
    if (drmBlock) {
      for (const repo of parseRepositoriesFromBody(drmBlock.body)) {
        if (!settingsRepos.includes(repo)) settingsRepos.push(repo);
      }
    }
  }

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

  const sharedRoot: SharedRootConfig = rootBuild
    ? parseSharedRootConfig(rootBuild.content, rootBuild.path, catalog)
    : { repositories: [], dependencies: [] };

  if (rootBuild) {
    modules.push(parseModule('', rootBuild, settingsRepos, catalog, sharedRoot));
  }

  for (const mod of includedModules) {
    const prefix = mod.replace(/^:/, '').replace(/:/g, '/');
    const modBuild =
      files.find((f) => f.path === `${prefix}/build.gradle.kts`) ??
      files.find((f) => f.path === `${prefix}/build.gradle`);

    if (modBuild) {
      modules.push(parseModule(mod, modBuild, settingsRepos, catalog, sharedRoot));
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

  if (
    modules.length === 0 &&
    files.some((f) => f.path.endsWith('.java') || f.path.endsWith('.kt'))
  ) {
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
