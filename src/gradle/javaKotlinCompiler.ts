import {
  CompiledClassInfo,
  Diagnostic,
  GradleDependency,
  ProjectFile,
  TestCaseResult,
} from './types';

const STANDARD_IMPORT_PREFIXES = [
  'java.lang.',
  'java.util.',
  'java.io.',
  'java.math.',
  'java.time.',
  'java.net.',
  'java.nio.',
  'java.text.',
  'java.sql.',
  'java.security.',
  'java.beans.',
  'java.awt.',
  'javax.crypto.',
  'javax.net.',
  'javax.swing.',
  'javax.xml.',
  'javax.annotation.',
  'jakarta.',
  'org.w3c.',
  'org.xml.',
  'org.xmlpull.',
  'org.json.',
  'org.apache.http.',
  'org.jetbrains.annotations.',
  'org.intellij.',
  'android.',
  'com.android.',
  'dalvik.',
  'kotlin.',
  'kotlinx.',
  'org.jetbrains.compose.',
  'androidx.compose.',
  'androidx.activity.',
];

const PACKAGE_TO_DEPENDENCY_HINTS: Array<{ importPrefix: string; depMatchers: string[] }> = [
  { importPrefix: 'org.junit.jupiter', depMatchers: ['junit-jupiter', 'spring-boot-starter-test', 'junit'] },
  { importPrefix: 'org.junit.', depMatchers: ['junit', 'junit-jupiter'] },
  { importPrefix: 'com.google.gson', depMatchers: ['gson'] },
  { importPrefix: 'com.fasterxml.jackson', depMatchers: ['jackson'] },
  { importPrefix: 'org.slf4j', depMatchers: ['slf4j', 'spring-boot-starter', 'logback'] },
  { importPrefix: 'com.google.common', depMatchers: ['guava'] },
  { importPrefix: 'org.springframework', depMatchers: ['spring-boot', 'spring-'] },
  { importPrefix: 'androidx.', depMatchers: ['androidx.', 'core-ktx', 'appcompat', 'material', 'compose', 'activity'] },
  { importPrefix: 'com.google.android.material', depMatchers: ['material'] },
  { importPrefix: 'okhttp3', depMatchers: ['okhttp'] },
  { importPrefix: 'retrofit2', depMatchers: ['retrofit'] },
  { importPrefix: 'org.apache.commons', depMatchers: ['commons-'] },
  { importPrefix: 'io.ktor', depMatchers: ['ktor'] },
];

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

function isImportSatisfied(
  importTarget: string,
  dependencies: GradleDependency[],
  knownFqcns: Set<string>,
  knownPackages: Set<string>,
  isTestSource: boolean
): boolean {
  if (STANDARD_IMPORT_PREFIXES.some((p) => importTarget.startsWith(p))) {
    return true;
  }

  // Android generated classes (`R`, `R.drawable`, `BuildConfig`, etc.)
  if (/(?:\.|^)(?:R|BuildConfig)(?:\.|$)/.test(importTarget)) {
    return true;
  }

  if (knownFqcns.has(importTarget)) {
    return true;
  }
  for (const fqcn of knownFqcns) {
    if (importTarget.startsWith(`${fqcn}.`)) return true;
  }
  for (const pkg of knownPackages) {
    if (pkg && (importTarget.startsWith(`${pkg}.`) || importTarget === `${pkg}.*`)) {
      return true;
    }
  }
  if (importTarget.endsWith('.*')) {
    const pkgPrefix = importTarget.slice(0, -1);
    for (const fqcn of knownFqcns) {
      if (fqcn.startsWith(pkgPrefix)) return true;
    }
  }

  const activeDeps = dependencies.filter((d) =>
    isTestSource ? true : d.scope !== 'testImplementation' && d.scope !== 'testRuntimeOnly'
  );

  if (activeDeps.some((d) => d.version === 'catalog' || d.version === 'local')) {
    return true;
  }

  for (const hint of PACKAGE_TO_DEPENDENCY_HINTS) {
    if (importTarget.startsWith(hint.importPrefix)) {
      return activeDeps.some((dep) => {
        const coord = `${dep.group ?? ''}:${dep.artifact ?? ''}`.toLowerCase();
        return hint.depMatchers.some((m) => coord.includes(m.toLowerCase()));
      });
    }
  }

  const parts = importTarget.split('.');
  if (parts.length >= 2) {
    const groupPrefix = `${parts[0]}.${parts[1]}`.toLowerCase();
    return activeDeps.some((dep) => (dep.group ?? '').toLowerCase().startsWith(groupPrefix));
  }

  return false;
}

function findMatchingBrace(source: string, openIdx: number): number {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTriple = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = openIdx; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1] ?? '';
    const next2 = source[i + 2] ?? '';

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
    if (!inSingle && !inDouble && !inTriple) {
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
    } else if (inTriple) {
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
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return -1;
}

function validateSourceSyntax(file: ProjectFile, isKotlin: boolean): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const normalizedContent = file.content.replace(/\r\n/g, '\n');
  const lines = normalizedContent.split('\n');
  const stack: Array<{ char: string; line: number; col: number }> = [];
  let inBlockComment = false;
  let inTripleQuote = false;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const wasInBlockComment = inBlockComment;
    const wasInTripleQuote = inTripleQuote;
    let inString = false;
    let inChar = false;
    let inLineComment = false;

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

      if (!inString && !inChar && !inTripleQuote) {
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

      if (ch === '\\' && (inString || inChar)) {
        colIdx++;
        continue;
      }

      if (ch === '"' && !inChar) {
        inString = !inString;
        continue;
      }
      if (ch === "'" && !inString) {
        inChar = !inChar;
        continue;
      }
      if (inString || inChar) continue;

      if (ch === '{' || ch === '(' || ch === '[') {
        stack.push({ char: ch, line: lineIdx + 1, col: colIdx + 1 });
      } else if (ch === '}' || ch === ')' || ch === ']') {
        const expected = ch === '}' ? '{' : ch === ')' ? '(' : '[';
        const last = stack.pop();
        if (!last || last.char !== expected) {
          diagnostics.push({
            severity: 'error',
            file: file.path,
            line: lineIdx + 1,
            column: colIdx + 1,
            message: `Token '${ch}' inesperado; no coincide con '${expected}'.`,
            source: isKotlin ? 'kotlinc' : 'javac',
          });
          return diagnostics;
        }
      }
    }

    if (inString || inChar) {
      diagnostics.push({
        severity: 'error',
        file: file.path,
        line: lineIdx + 1,
        column: line.length,
        message: 'Literal de texto sin cerrar antes del fin de línea.',
        source: isKotlin ? 'kotlinc' : 'javac',
      });
      return diagnostics;
    }

    if (!isKotlin && !wasInBlockComment && !inBlockComment && !wasInTripleQuote && !inTripleQuote) {
      const insideParenOrBracket = stack.some((s) => s.char === '(' || s.char === '[');
      const codeOnly = stripLineCommentOutsideStrings(line).trim();
      const nextCodeLine = stripLineCommentOutsideStrings(lines[lineIdx + 1] ?? '').trim();
      const continuesNextLine =
        nextCodeLine.startsWith('.') ||
        nextCodeLine.startsWith('?') ||
        nextCodeLine.startsWith(':') ||
        nextCodeLine.startsWith('+') ||
        nextCodeLine.startsWith('-') ||
        nextCodeLine.startsWith('*') ||
        nextCodeLine.startsWith('/') ||
        nextCodeLine.startsWith('&&') ||
        nextCodeLine.startsWith('||') ||
        nextCodeLine.startsWith('{') ||
        nextCodeLine.startsWith(')') ||
        nextCodeLine.startsWith('}') ||
        nextCodeLine.startsWith('throws') ||
        nextCodeLine.startsWith('extends') ||
        nextCodeLine.startsWith('implements');

      if (
        !insideParenOrBracket &&
        !continuesNextLine &&
        codeOnly.length > 0 &&
        !codeOnly.startsWith('@') &&
        !codeOnly.startsWith('*') &&
        !codeOnly.startsWith('/*') &&
        !codeOnly.endsWith('{') &&
        !codeOnly.endsWith('}') &&
        !codeOnly.endsWith(';') &&
        !codeOnly.endsWith(':') &&
        !codeOnly.endsWith('+') &&
        !codeOnly.endsWith('-') &&
        !codeOnly.endsWith('*') &&
        !codeOnly.endsWith('/') &&
        !codeOnly.endsWith('%') &&
        !codeOnly.endsWith('=') &&
        !codeOnly.endsWith(',') &&
        !codeOnly.endsWith('(') &&
        !codeOnly.endsWith('&&') &&
        !codeOnly.endsWith('||') &&
        !codeOnly.endsWith('?') &&
        !codeOnly.endsWith('->') &&
        !/^[A-Z][A-Z0-9_]*(\([^)]*\))?$/.test(codeOnly) &&
        !/^(if|else|for|while|switch|try|catch|finally|case|default)\b/.test(codeOnly) &&
        !/^(public|private|protected|abstract|final|sealed|static|class|interface|enum|record)\b/.test(
          codeOnly
        )
      ) {
        diagnostics.push({
          severity: 'error',
          file: file.path,
          line: lineIdx + 1,
          column: line.length + 1,
          message: "Se esperaba ';' al final de la sentencia Java.",
          source: 'javac',
        });
      }
    }
  }

  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    diagnostics.push({
      severity: 'error',
      file: file.path,
      line: unclosed.line,
      column: unclosed.col,
      message: `Falta cerrar '${unclosed.char}' al final del archivo.`,
      source: isKotlin ? 'kotlinc' : 'javac',
    });
  }

  return diagnostics;
}

function parseMethodsFromClassBody(
  body: string,
  isKotlin: boolean
): CompiledClassInfo['methods'] {
  const methods: CompiledClassInfo['methods'] = [];

  if (isKotlin) {
    const ktBlockRegex =
      /((?:@\w+(?:\([^)]*\))?\s*)*)(?:override\s+|private\s+|public\s+|internal\s+|suspend\s+|inline\s+)*fun\s+([a-zA-Z_]\w*)\s*\(([^)]*)\)(?:\s*:\s*([a-zA-Z_][\w<>?.*,\s]*))?\s*\{/g;
    let match: RegExpExecArray | null;
    while ((match = ktBlockRegex.exec(body)) !== null) {
      const openBraceIdx = match.index + match[0].length - 1;
      const closeBraceIdx = findMatchingBrace(body, openBraceIdx);
      if (closeBraceIdx === -1) continue;

      const methodBody = body.slice(openBraceIdx + 1, closeBraceIdx);
      const annText = match[1] ?? '';
      const annotations = [...annText.matchAll(/@(\w+)/g)].map((a) => a[1]);
      const name = match[2];
      const paramsStr = match[3].trim();
      const returnType = (match[4] ?? 'Unit').trim();
      const params = paramsStr
        ? paramsStr.split(',').map((p) => {
            const [pName, pType] = p.split(':').map((s) => s.trim());
            return { name: pName.replace(/^(?:var|val)\s+/, ''), type: pType || 'Any' };
          })
        : [];
      methods.push({
        name,
        returnType,
        params,
        body: methodBody,
        isStatic: false,
        annotations,
      });
    }

    // Also parse single-expression Kotlin functions: `fun nombre(a: Int): Int = a * 2`
    const ktExprRegex =
      /((?:@\w+(?:\([^)]*\))?\s*)*)(?:override\s+|private\s+|public\s+|internal\s+|suspend\s+|inline\s+)*fun\s+([a-zA-Z_]\w*)\s*\(([^)]*)\)(?:\s*:\s*([a-zA-Z_][\w<>?.*]*))?\s*=\s*([^\n{]+)/g;
    while ((match = ktExprRegex.exec(body)) !== null) {
      const name = match[2];
      if (methods.some((m) => m.name === name)) continue;
      const annText = match[1] ?? '';
      const annotations = [...annText.matchAll(/@(\w+)/g)].map((a) => a[1]);
      const paramsStr = match[3].trim();
      const returnType = (match[4] ?? 'Any').trim();
      const exprBody = match[5].trim();
      const params = paramsStr
        ? paramsStr.split(',').map((p) => {
            const [pName, pType] = p.split(':').map((s) => s.trim());
            return { name: pName.replace(/^(?:var|val)\s+/, ''), type: pType || 'Any' };
          })
        : [];
      methods.push({
        name,
        returnType,
        params,
        body: `return ${exprBody}`,
        isStatic: false,
        annotations,
      });
    }
    return methods;
  }

  const javaRegex =
    /((?:@\w+(?:\([^)]*\))?\s*)*)(?:public|private|protected)?\s*(static\s+)?(?:final\s+|synchronized\s+)?([a-zA-Z_][\w<>[\]]*)\s+([a-zA-Z_]\w*)\s*\(([^)]*)\)\s*(?:throws\s+[\w,\s.]+)?\{/g;
  let match: RegExpExecArray | null;
  while ((match = javaRegex.exec(body)) !== null) {
    const openBraceIdx = match.index + match[0].length - 1;
    const closeBraceIdx = findMatchingBrace(body, openBraceIdx);
    if (closeBraceIdx === -1) continue;

    const methodBody = body.slice(openBraceIdx + 1, closeBraceIdx);
    const annText = match[1] ?? '';
    const annotations = [...annText.matchAll(/@(\w+)/g)].map((a) => a[1]);
    const isStatic = Boolean(match[2]);
    const returnType = match[3];
    const name = match[4];
    const paramsStr = match[5].trim();
    const params = paramsStr
      ? paramsStr.split(',').map((p) => {
          const cleaned = p.trim().replace(/\bfinal\s+/, '');
          const parts = cleaned.split(/\s+/);
          return {
            type: parts.slice(0, -1).join(' ') || 'Object',
            name: parts[parts.length - 1] || 'arg',
          };
        })
      : [];

    methods.push({
      name,
      returnType,
      params,
      body: methodBody,
      isStatic,
      annotations,
    });
  }

  return methods;
}

function extractTopLevelTypeDeclarations(
  content: string
): Array<{
  name: string;
  body: string;
  fields: CompiledClassInfo['fields'];
}> {
  const results: Array<{
    name: string;
    body: string;
    fields: CompiledClassInfo['fields'];
  }> = [];

  const typeRegex =
    /(?:public\s+|internal\s+|private\s+|protected\s+|data\s+|sealed\s+|open\s+|abstract\s+|annotation\s+|value\s+|enum\s+|final\s+)*(?:class|interface|enum|record|object)\s+([A-Za-z_]\w*)/g;

  let m: RegExpExecArray | null;
  let cursorMin = 0;

  while ((m = typeRegex.exec(content)) !== null) {
    if (m.index < cursorMin) continue;
    const declName = m[1];
    const afterDeclIdx = m.index + m[0].length;
    const headerSlice = content.slice(afterDeclIdx, afterDeclIdx + 2000);

    // Extract Kotlin primary constructor / Java record properties
    const fields: CompiledClassInfo['fields'] = [];
    const ctorMatch = headerSlice.match(/^\s*(?:<[^>]+>\s*)?\(([^)]*)\)/);
    if (ctorMatch && ctorMatch[1].trim()) {
      for (const rawParam of ctorMatch[1].split(',')) {
        const cleaned = rawParam.trim().replace(/^(?:private|internal|public)?\s*(?:val|var)\s+/, '');
        if (cleaned.includes(':')) {
          const [fName, fType] = cleaned.split(':').map((s) => s.trim());
          fields.push({ name: fName, type: fType.split('=')[0].trim() });
        } else {
          const parts = cleaned.split(/\s+/);
          if (parts.length >= 2) {
            fields.push({ name: parts[parts.length - 1], type: parts.slice(0, -1).join(' ') });
          }
        }
      }
    }

    // Find opening brace `{` belonging to this type (skipping single-line `data class Foo(val x: Int)` without body)
    const nextNewlineOrBrace = headerSlice.search(/[\n{]/);
    const openBraceOffset = headerSlice.indexOf('{');
    let body = '';
    if (openBraceOffset !== -1 && (nextNewlineOrBrace === openBraceOffset || headerSlice.slice(0, openBraceOffset).indexOf('class ') === -1)) {
      const absOpen = afterDeclIdx + openBraceOffset;
      const absClose = findMatchingBrace(content, absOpen);
      if (absClose > absOpen) {
        body = content.slice(absOpen + 1, absClose);
        cursorMin = absClose + 1;
      }
    }

    results.push({ name: declName, body, fields });
  }

  return results;
}

export function compileSources(
  sourceFiles: ProjectFile[],
  modulePath: string,
  javaVersion: number,
  dependencies: GradleDependency[],
  upstreamClasses: CompiledClassInfo[],
  isTestSource: boolean
): {
  classes: CompiledClassInfo[];
  diagnostics: Diagnostic[];
} {
  const diagnostics: Diagnostic[] = [];
  const classes: CompiledClassInfo[] = [];

  const knownFqcns = new Set<string>(upstreamClasses.map((c) => c.fqcn));
  const knownPackages = new Set<string>(
    upstreamClasses.map((c) => c.packageName).filter(Boolean)
  );
  for (const file of sourceFiles) {
    const pkgMatch = file.content.match(/package\s+([a-zA-Z_][\w.]*)/);
    const pkg = pkgMatch?.[1] ?? '';
    if (pkg) knownPackages.add(pkg);
    for (const decl of extractTopLevelTypeDeclarations(file.content)) {
      knownFqcns.add(pkg ? `${pkg}.${decl.name}` : decl.name);
    }
  }

  for (const file of sourceFiles) {
    const isKotlin = file.path.endsWith('.kt');
    const syntaxErrors = validateSourceSyntax(file, isKotlin);
    diagnostics.push(...syntaxErrors);

    const pkgMatch = file.content.match(/package\s+([a-zA-Z_][\w.]*)/);
    const packageName = pkgMatch?.[1] ?? '';

    const typeDecls = extractTopLevelTypeDeclarations(file.content);
    const hasTopLevelKotlinDecls =
      isKotlin &&
      /\b(?:fun|val|var|const\s+val|typealias)\s+[a-zA-Z_]\w*/.test(file.content);

    if (typeDecls.length === 0 && !hasTopLevelKotlinDecls) {
      diagnostics.push({
        severity: 'error',
        file: file.path,
        line: 1,
        column: 1,
        message: 'No se encontró ninguna declaración de clase, interfaz u objeto en el archivo.',
        source: isKotlin ? 'kotlinc' : 'javac',
      });
      continue;
    }

    const lines = file.content.replace(/\r\n/g, '\n').split('\n');
    lines.forEach((line, idx) => {
      const trimmed = stripLineCommentOutsideStrings(line).trim();
      const impMatch = trimmed.match(/^import\s+(?:static\s+)?([a-zA-Z_][\w.*]*)\s*;?$/);
      if (impMatch) {
        const target = impMatch[1];
        if (!isImportSatisfied(target, dependencies, knownFqcns, knownPackages, isTestSource)) {
          diagnostics.push({
            severity: 'error',
            file: file.path,
            line: idx + 1,
            column: 1,
            message: `error: el paquete o símbolo '${target}' no existe. Agrega la dependencia en build.gradle.`,
            source: isKotlin ? 'kotlinc' : 'javac',
          });
        }
      }
    });

    if (typeDecls.length > 0) {
      for (const decl of typeDecls) {
        const methods = parseMethodsFromClassBody(decl.body, isKotlin);
        classes.push({
          module: modulePath,
          packageName,
          className: decl.name,
          fqcn: packageName ? `${packageName}.${decl.name}` : decl.name,
          filePath: file.path,
          methods,
          fields: decl.fields,
          javaMajorVersion: 44 + javaVersion,
        });
      }
    } else if (hasTopLevelKotlinDecls) {
      const fallbackFileClass =
        (file.path.split('/').pop()?.replace(/\.(kt|java)$/, '') || 'File') + 'Kt';
      const methods = parseMethodsFromClassBody(file.content, true);
      classes.push({
        module: modulePath,
        packageName,
        className: fallbackFileClass,
        fqcn: packageName ? `${packageName}.${fallbackFileClass}` : fallbackFileClass,
        filePath: file.path,
        methods,
        fields: [],
        javaMajorVersion: 44 + javaVersion,
      });
    }
  }

  return { classes, diagnostics };
}

export function generateClassDisassembly(cls: CompiledClassInfo): string {
  const methodLines = cls.methods
    .map((m) => {
      const params = m.params.map((p) => `${p.type} ${p.name}`).join(', ');
      return `  ${m.isStatic ? 'static ' : ''}${m.returnType} ${m.name}(${params});`;
    })
    .join('\n');

  return `// Bytecode JVM generado por Gradle Studio
// Magic: 0xCAFEBABE | Minor: 0 | Major: ${cls.javaMajorVersion} (Java ${cls.javaMajorVersion - 44})
// Origen: ${cls.filePath}

package ${cls.packageName || '<default>'};

public class ${cls.className} {
${methodLines || '  // Sin métodos declarados'}
}
`;
}

// ============================================================================
// Safe Expression & Statement Interpreter for `:run` and `:test`
// ============================================================================

type RuntimeInstance = { __instanceOf: string; __fields: Record<string, RuntimeVal> };
type RuntimeVal = number | string | boolean | null | RuntimeVal[] | RuntimeInstance;

export interface AndroidExecContext {
  applicationId?: string;
  namespace?: string;
  versionName?: string;
  versionCode?: number;
}

interface ExecContext {
  vars: Map<string, RuntimeVal>;
  classes: Map<string, CompiledClassInfo>;
  stdout: string[];
  assertions: Array<{ passed: boolean; message?: string }>;
}

function splitTopLevelDotChain(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depthParen = 0;
  let depthBracket = 0;
  let depthAngle = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '\\' && (inSingle || inDouble)) {
      current += ch + (input[i + 1] ?? '');
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '(') depthParen++;
      else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
      else if (ch === '[') depthBracket++;
      else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
      else if (ch === '<') depthAngle++;
      else if (ch === '>') depthAngle = Math.max(0, depthAngle - 1);
      else if (
        ch === '.' &&
        depthParen === 0 &&
        depthBracket === 0 &&
        depthAngle === 0
      ) {
        parts.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim().length > 0) parts.push(current.trim());
  return parts;
}

function splitTopLevel(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depthParen = 0;
  let depthBracket = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '\\' && (inSingle || inDouble)) {
      current += ch + (input[i + 1] ?? '');
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '(') depthParen++;
      else if (ch === ')') depthParen--;
      else if (ch === '[') depthBracket++;
      else if (ch === ']') depthBracket--;
      else if (
        depthParen === 0 &&
        depthBracket === 0 &&
        input.slice(i, i + delimiter.length) === delimiter
      ) {
        parts.push(current.trim());
        current = '';
        i += delimiter.length - 1;
        continue;
      }
    }
    current += ch;
  }
  if (current.trim().length > 0) parts.push(current.trim());
  return parts;
}

function interpolateKotlinString(rawTemplate: string, ctx: ExecContext): string {
  // Replace `${expr}` first, then `$varName`
  const withBraces = rawTemplate.replace(/\$\{([^}]+)\}/g, (_, inner) => {
    const val = evalExpression(inner, ctx);
    return val === null ? 'null' : String(val);
  });
  return withBraces.replace(/\$([a-zA-Z_]\w*)/g, (full, name) => {
    if (!ctx.vars.has(name)) return full;
    const val = ctx.vars.get(name);
    return val === null || val === undefined ? 'null' : String(val);
  });
}

function evalExpression(exprRaw: string, ctx: ExecContext): RuntimeVal {
  const expr = exprRaw.trim();
  if (!expr) return null;

  if (expr.startsWith('(') && expr.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    let inDouble = false;
    for (let i = 0; i < expr.length; i++) {
      if (expr[i] === '"' && expr[i - 1] !== '\\') inDouble = !inDouble;
      if (!inDouble) {
        if (expr[i] === '(') depth++;
        else if (expr[i] === ')') {
          depth--;
          if (depth === 0 && i < expr.length - 1) {
            wrapsAll = false;
            break;
          }
        }
      }
    }
    if (wrapsAll) return evalExpression(expr.slice(1, -1), ctx);
  }

  // String literal (with Kotlin template interpolation)
  if (expr.startsWith('"') && expr.endsWith('"') && expr.length >= 2) {
    const rawInner = expr
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"');
    return interpolateKotlinString(rawInner, ctx);
  }
  if (expr === 'true') return true;
  if (expr === 'false') return false;
  if (expr === 'null') return null;
  if (/^-?\d+(\.\d+)?[fFLl]?$/.test(expr)) return Number(expr.replace(/[fFLl]$/, ''));

  // Unary `!`
  if (expr.startsWith('!') && !expr.startsWith('!=')) {
    return !Boolean(evalExpression(expr.slice(1), ctx));
  }

  // Constructor: `new ClassName(args)` or Kotlin `ClassName(args)`
  const newMatch = expr.match(/^(?:new\s+)?([A-Z]\w*)\s*\((.*)\)$/);
  if (newMatch && ctx.classes.has(newMatch[1])) {
    const cls = ctx.classes.get(newMatch[1])!;
    const argExprs = newMatch[2].trim() ? splitTopLevel(newMatch[2], ',') : [];
    const argVals = argExprs.map((a) => evalExpression(a, ctx));
    const fields: Record<string, RuntimeVal> = {};
    cls.fields.forEach((f, idx) => {
      if (idx < argVals.length) {
        fields[f.name] = argVals[idx];
      }
    });
    return { __instanceOf: newMatch[1], __fields: fields };
  }

  // `listOf(...)` / `mutableListOf(...)` / `List.of(...)` / `Arrays.asList(...)`
  const listMatch = expr.match(/^(?:listOf|mutableListOf|List\.of|Arrays\.asList)\s*\((.*)\)$/);
  if (listMatch) {
    const items = listMatch[1].trim() ? splitTopLevel(listMatch[1], ',') : [];
    return items.map((it) => evalExpression(it, ctx));
  }

  // Variable lookup
  if (/^[a-zA-Z_]\w*$/.test(expr) && ctx.vars.has(expr)) {
    return ctx.vars.get(expr) ?? null;
  }

  // Field / length lookup: `target.field` or `target.length` or `target.size`
  const propMatch = expr.match(/^([a-zA-Z_]\w*)\.([a-zA-Z_]\w*)$/);
  if (propMatch) {
    const targetVal = ctx.vars.get(propMatch[1]);
    if (propMatch[2] === 'length' || propMatch[2] === 'size') {
      if (typeof targetVal === 'string' || Array.isArray(targetVal)) {
        return targetVal.length;
      }
    }
    if (
      targetVal &&
      typeof targetVal === 'object' &&
      !Array.isArray(targetVal) &&
      '__fields' in targetVal &&
      propMatch[2] in targetVal.__fields
    ) {
      return targetVal.__fields[propMatch[2]];
    }
  }

  // Array indexing: `arr[idx]`
  const idxMatch = expr.match(/^([a-zA-Z_]\w*)\[([^\]]+)\]$/);
  if (idxMatch) {
    const arr = ctx.vars.get(idxMatch[1]);
    const idx = Number(evalExpression(idxMatch[2], ctx));
    if (Array.isArray(arr)) return arr[idx] ?? null;
  }

  // Logical OR / AND
  const orParts = splitTopLevel(expr, '||');
  if (orParts.length > 1) {
    return orParts.some((p) => Boolean(evalExpression(p, ctx)));
  }
  const andParts = splitTopLevel(expr, '&&');
  if (andParts.length > 1) {
    return andParts.every((p) => Boolean(evalExpression(p, ctx)));
  }

  // Comparisons
  for (const op of ['==', '!=', '<=', '>=', '<', '>'] as const) {
    const parts = splitTopLevel(expr, op);
    if (parts.length === 2) {
      const left = evalExpression(parts[0], ctx);
      const right = evalExpression(parts[1], ctx);
      if (op === '==') return left === right;
      if (op === '!=') return left !== right;
      if (op === '<=') return Number(left) <= Number(right);
      if (op === '>=') return Number(left) >= Number(right);
      if (op === '<') return Number(left) < Number(right);
      if (op === '>') return Number(left) > Number(right);
    }
  }

  // Addition / Subtraction (supports string concatenation)
  const addParts = splitTopLevel(expr, '+');
  if (addParts.length > 1) {
    const values = addParts.map((p) => evalExpression(p, ctx));
    if (values.some((v) => typeof v === 'string')) {
      return values.map((v) => (v === null ? 'null' : String(v))).join('');
    }
    return values.reduce<number>((acc, v) => acc + Number(v ?? 0), 0);
  }

  const subParts = splitTopLevel(expr, '-');
  if (subParts.length > 1 && subParts[0] !== '') {
    let acc = Number(evalExpression(subParts[0], ctx));
    for (let i = 1; i < subParts.length; i++) {
      acc -= Number(evalExpression(subParts[i], ctx));
    }
    return acc;
  }

  // Multiplication / Division / Modulo
  const mulParts = splitTopLevel(expr, '*');
  if (mulParts.length > 1) {
    return mulParts.reduce<number>((acc, p) => acc * Number(evalExpression(p, ctx)), 1);
  }
  const modParts = splitTopLevel(expr, '%');
  if (modParts.length === 2) {
    const divisor = Number(evalExpression(modParts[1], ctx));
    return divisor === 0 ? 0 : Number(evalExpression(modParts[0], ctx)) % divisor;
  }
  const divParts = splitTopLevel(expr, '/');
  if (divParts.length === 2) {
    const divisor = Number(evalExpression(divParts[1], ctx));
    if (divisor === 0) return 0;
    const raw = Number(evalExpression(divParts[0], ctx)) / divisor;
    return Number.isInteger(raw) ? raw : Math.trunc(raw);
  }

  // Chained property & method access: `a.b`, `a.b()`, `a.b().c`, `InstrumentationRegistry.getInstrumentation().targetContext`
  const chainParts = splitTopLevelDotChain(expr);
  if (chainParts.length >= 2) {
    const rootExpr = chainParts[0];
    let curVal: RuntimeVal | undefined;
    let staticClassName: string | undefined;
    let resolved = false;

    if (/^[a-zA-Z_]\w*$/.test(rootExpr)) {
      if (ctx.vars.has(rootExpr)) {
        curVal = ctx.vars.get(rootExpr);
        resolved = true;
      } else if (ctx.classes.has(rootExpr) || rootExpr === 'Math') {
        staticClassName = rootExpr;
        resolved = true;
      }
    } else if (/^(?:new\s+)?[A-Z]\w*\s*\(.*\)$/.test(rootExpr)) {
      const evaluatedRoot = evalExpression(rootExpr, ctx);
      if (evaluatedRoot !== rootExpr) {
        curVal = evaluatedRoot;
        resolved = true;
      }
    }

    for (let i = 1; resolved && i < chainParts.length; i++) {
      const seg = chainParts[i];
      const segCallMatch = seg.match(/^([a-zA-Z_]\w*)(?:<[^>]+>)?\s*\(([\s\S]*)\)$/);
      if (segCallMatch) {
        const [, methodName, argsRaw] = segCallMatch;
        const argExprs = argsRaw.trim() ? splitTopLevel(argsRaw, ',') : [];
        const argVals = argExprs.map((a) => evalExpression(a, ctx));

        if (staticClassName === 'Math') {
          const a = Number(argVals[0] ?? 0);
          const b = Number(argVals[1] ?? 0);
          if (methodName === 'max') { curVal = Math.max(a, b); staticClassName = undefined; continue; }
          if (methodName === 'min') { curVal = Math.min(a, b); staticClassName = undefined; continue; }
          if (methodName === 'abs') { curVal = Math.abs(a); staticClassName = undefined; continue; }
          if (methodName === 'round') { curVal = Math.round(a); staticClassName = undefined; continue; }
          if (methodName === 'sqrt') { curVal = Math.sqrt(a); staticClassName = undefined; continue; }
          if (methodName === 'pow') { curVal = Math.pow(a, b); staticClassName = undefined; continue; }
        }

        if (typeof curVal === 'string') {
          staticClassName = undefined;
          if (methodName === 'length') { curVal = curVal.length; continue; }
          if (methodName === 'trim') { curVal = curVal.trim(); continue; }
          if (methodName === 'toUpperCase' || methodName === 'uppercase') { curVal = curVal.toUpperCase(); continue; }
          if (methodName === 'toLowerCase' || methodName === 'lowercase') { curVal = curVal.toLowerCase(); continue; }
          if (methodName === 'isEmpty') { curVal = curVal.length === 0; continue; }
          if (methodName === 'isBlank') { curVal = curVal.trim().length === 0; continue; }
          if (methodName === 'contains') { curVal = curVal.includes(String(argVals[0] ?? '')); continue; }
          if (methodName === 'startsWith') { curVal = curVal.startsWith(String(argVals[0] ?? '')); continue; }
          if (methodName === 'endsWith') { curVal = curVal.endsWith(String(argVals[0] ?? '')); continue; }
          if (methodName === 'replace') {
            curVal = curVal.split(String(argVals[0] ?? '')).join(String(argVals[1] ?? ''));
            continue;
          }
          if (methodName === 'substring') {
            curVal = argVals.length > 1
              ? curVal.slice(Number(argVals[0] ?? 0), Number(argVals[1] ?? curVal.length))
              : curVal.slice(Number(argVals[0] ?? 0));
            continue;
          }
        }

        if (Array.isArray(curVal)) {
          staticClassName = undefined;
          if (methodName === 'size') { curVal = curVal.length; continue; }
          if (methodName === 'isEmpty') { curVal = curVal.length === 0; continue; }
          if (methodName === 'contains') { curVal = curVal.includes(argVals[0] ?? null); continue; }
        }

        if (
          curVal &&
          typeof curVal === 'object' &&
          !Array.isArray(curVal) &&
          '__instanceOf' in curVal
        ) {
          staticClassName = undefined;
          if (curVal.__instanceOf === 'InstrumentationRegistry') {
            if (methodName === 'getInstrumentation' && 'instrumentation' in curVal.__fields) {
              curVal = curVal.__fields.instrumentation;
              continue;
            }
            if (methodName === 'getTargetContext' && 'targetContext' in curVal.__fields) {
              curVal = curVal.__fields.targetContext;
              continue;
            }
          }
          if (curVal.__instanceOf === 'android.app.Instrumentation') {
            if (methodName === 'getTargetContext' && 'targetContext' in curVal.__fields) {
              curVal = curVal.__fields.targetContext;
              continue;
            }
            if (methodName === 'getContext' && 'context' in curVal.__fields) {
              curVal = curVal.__fields.context;
              continue;
            }
          }
          if (curVal.__instanceOf === 'android.content.Context') {
            if (methodName === 'getPackageName' && 'packageName' in curVal.__fields) {
              curVal = curVal.__fields.packageName;
              continue;
            }
            if (methodName === 'getApplicationContext') {
              continue;
            }
            if (methodName === 'getApplicationInfo' && 'applicationInfo' in curVal.__fields) {
              curVal = curVal.__fields.applicationInfo;
              continue;
            }
          }
          if (curVal.__instanceOf === 'ApplicationProvider' && methodName === 'getApplicationContext') {
            curVal = curVal.__fields.applicationContext;
            continue;
          }
          if (curVal.__instanceOf === 'RuntimeEnvironment' && methodName === 'getApplication') {
            curVal = curVal.__fields.application;
            continue;
          }

          const cls = ctx.classes.get(curVal.__instanceOf);
          const method = cls?.methods.find((m) => m.name === methodName);
          if (method) {
            curVal = executeMethod(method, argVals, ctx, curVal.__fields);
            continue;
          }
        }

        if (staticClassName) {
          const staticCls = ctx.classes.get(staticClassName);
          const staticMethod = staticCls?.methods.find((m) => m.name === methodName);
          if (staticMethod) {
            curVal = executeMethod(staticMethod, argVals, ctx);
            staticClassName = undefined;
            continue;
          }
        }

        resolved = false;
        break;
      }

      if (/^[a-zA-Z_]\w*$/.test(seg)) {
        staticClassName = undefined;
        if ((seg === 'length' || seg === 'size') && (typeof curVal === 'string' || Array.isArray(curVal))) {
          curVal = curVal.length;
          continue;
        }
        if (
          curVal &&
          typeof curVal === 'object' &&
          !Array.isArray(curVal) &&
          '__fields' in curVal &&
          seg in curVal.__fields
        ) {
          curVal = curVal.__fields[seg];
          continue;
        }
      }

      resolved = false;
      break;
    }

    if (resolved && curVal !== undefined) {
      return curVal;
    }
  }

  return expr;
}

function splitStatements(body: string): string[] {
  const statements: string[] = [];
  let current = '';
  let depthBrace = 0;
  let depthParen = 0;
  let inDouble = false;

  const lines = body.replace(/\r\n/g, '\n').split('\n');
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = stripLineCommentOutsideStrings(lines[lineIdx]);
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '\\' && inDouble) {
        current += ch + (line[i + 1] ?? '');
        i++;
        continue;
      }
      if (ch === '"') inDouble = !inDouble;
      if (!inDouble) {
        if (ch === '{') depthBrace++;
        else if (ch === '}') {
          depthBrace--;
          current += ch;
          if (depthBrace === 0) {
            const nextTrimmed = stripLineCommentOutsideStrings(lines[lineIdx + 1] ?? '').trim();
            if (!nextTrimmed.startsWith('else')) {
              statements.push(current.trim());
              current = '';
            }
          }
          continue;
        } else if (ch === '(') depthParen++;
        else if (ch === ')') depthParen--;
        else if (ch === ';' && depthBrace === 0 && depthParen === 0) {
          statements.push(current.trim());
          current = '';
          continue;
        }
      }
      current += ch;
    }
    if (depthBrace === 0 && depthParen === 0 && current.trim()) {
      const trimmed = current.trim();
      const nextTrimmed = stripLineCommentOutsideStrings(lines[lineIdx + 1] ?? '').trim();
      if (
        !/^(if|for|while|else)\b/.test(trimmed) &&
        !nextTrimmed.startsWith('else') &&
        !trimmed.endsWith('+') &&
        !trimmed.endsWith('(') &&
        !nextTrimmed.startsWith('.')
      ) {
        statements.push(trimmed);
        current = '';
      }
    }
  }
  if (current.trim()) statements.push(current.trim());
  return statements.filter(Boolean);
}

function executeIfChain(stmt: string, ctx: ExecContext): { returned: boolean; value: RuntimeVal } | null {
  if (!/^if\s*\(/.test(stmt)) return null;

  let idx = stmt.indexOf('(');
  if (idx === -1) return null;

  let pDepth = 0;
  let condEnd = -1;
  for (let i = idx; i < stmt.length; i++) {
    if (stmt[i] === '(') pDepth++;
    else if (stmt[i] === ')') {
      pDepth--;
      if (pDepth === 0) {
        condEnd = i;
        break;
      }
    }
  }
  if (condEnd === -1) return null;

  const condExpr = stmt.slice(idx + 1, condEnd);
  const openBrace = stmt.indexOf('{', condEnd);
  if (openBrace === -1) return null;
  const closeBrace = findMatchingBrace(stmt, openBrace);
  if (closeBrace === -1) return null;

  const thenBody = stmt.slice(openBrace + 1, closeBrace);
  const rest = stmt.slice(closeBrace + 1).trim();

  if (Boolean(evalExpression(condExpr, ctx))) {
    return executeBlock(thenBody, ctx);
  }

  if (rest.startsWith('else if')) {
    return executeIfChain(rest.slice(5).trim(), ctx);
  }

  if (rest.startsWith('else')) {
    const elseOpen = rest.indexOf('{');
    if (elseOpen !== -1) {
      const elseClose = findMatchingBrace(rest, elseOpen);
      if (elseClose !== -1) {
        return executeBlock(rest.slice(elseOpen + 1, elseClose), ctx);
      }
    }
  }

  return { returned: false, value: null };
}

function executeBlock(
  body: string,
  ctx: ExecContext
): { returned: boolean; value: RuntimeVal } {
  const stmts = splitStatements(body);

  for (let i = 0; i < stmts.length; i++) {
    const stmt = stmts[i].trim();
    if (!stmt) continue;

    if (stmt.startsWith('return ')) {
      return { returned: true, value: evalExpression(stmt.slice(7), ctx) };
    }
    if (stmt === 'return') {
      return { returned: true, value: null };
    }

    // `if (...) { ... } [else if (...) { ... }] [else { ... }]`
    if (/^if\s*\(/.test(stmt)) {
      const ifRes = executeIfChain(stmt, ctx);
      if (ifRes) {
        if (ifRes.returned) return ifRes;
        continue;
      }
    }

    // `while (cond) { ... }`
    const whileMatch = stmt.match(/^while\s*\(([^)]+)\)\s*\{([\s\S]*)\}$/);
    if (whileMatch) {
      let guard = 0;
      while (Boolean(evalExpression(whileMatch[1], ctx)) && guard < 1000) {
        guard++;
        const res = executeBlock(whileMatch[2], ctx);
        if (res.returned) return res;
      }
      continue;
    }

    // Kotlin range loop: `for (i in 1..5)` or `for (i in 0 until 5)`
    const ktForMatch = stmt.match(
      /^for\s*\(\s*([a-zA-Z_]\w*)\s+in\s+([^\s]+)\s*(\.\.|until)\s*([^)]+)\)\s*\{([\s\S]*)\}$/
    );
    if (ktForMatch) {
      const [, varName, startExpr, op, endExpr, loopBody] = ktForMatch;
      const startVal = Number(evalExpression(startExpr, ctx));
      const endVal = Number(evalExpression(endExpr, ctx));
      const limit = op === 'until' ? endVal - 1 : endVal;
      for (let v = startVal; v <= limit && v - startVal < 1000; v++) {
        ctx.vars.set(varName, v);
        const res = executeBlock(loopBody, ctx);
        if (res.returned) return res;
      }
      continue;
    }

    // Java `for (int i = a; i <= b; i++) { ... }`
    const forMatch = stmt.match(
      /^for\s*\(\s*(?:int\s+)?([a-zA-Z_]\w*)\s*=\s*([^;]+);\s*([^;]+);\s*([a-zA-Z_]\w*)\+\+\s*\)\s*\{([\s\S]*)\}$/
    );
    if (forMatch) {
      const [, varName, initExpr, condExpr, , loopBody] = forMatch;
      ctx.vars.set(varName, Number(evalExpression(initExpr, ctx)));
      let guard = 0;
      while (Boolean(evalExpression(condExpr, ctx)) && guard < 1000) {
        guard++;
        const res = executeBlock(loopBody, ctx);
        if (res.returned) return res;
        ctx.vars.set(varName, Number(ctx.vars.get(varName) ?? 0) + 1);
      }
      continue;
    }

    // `System.out.println(...)` / `println(...)` / `print(...)`
    const printMatch = stmt.match(/^(?:System\.out\.)?print(?:ln)?\s*\(([\s\S]*)\)$/);
    if (printMatch) {
      const out = evalExpression(printMatch[1], ctx);
      ctx.stdout.push(out === null ? 'null' : String(out));
      continue;
    }

    // JUnit Assertions
    const assertEqMatch = stmt.match(/^assertEquals\s*\(([\s\S]*)\)$/);
    if (assertEqMatch) {
      const args = splitTopLevel(assertEqMatch[1], ',');
      const expected = evalExpression(args[0] ?? '', ctx);
      const actual = evalExpression(args[1] ?? '', ctx);
      const passed = expected === actual;
      ctx.assertions.push({
        passed,
        message: passed
          ? undefined
          : `Expected <${String(expected)}> but was <${String(actual)}>`,
      });
      continue;
    }

    const assertNotEqMatch = stmt.match(/^assertNotEquals\s*\(([\s\S]*)\)$/);
    if (assertNotEqMatch) {
      const args = splitTopLevel(assertNotEqMatch[1], ',');
      const unexpected = evalExpression(args[0] ?? '', ctx);
      const actual = evalExpression(args[1] ?? '', ctx);
      const passed = unexpected !== actual;
      ctx.assertions.push({
        passed,
        message: passed
          ? undefined
          : `Expected value different from <${String(unexpected)}>`,
      });
      continue;
    }

    const assertTrueMatch = stmt.match(/^assertTrue\s*\(([\s\S]*)\)$/);
    if (assertTrueMatch) {
      const actual = Boolean(evalExpression(assertTrueMatch[1], ctx));
      ctx.assertions.push({
        passed: actual,
        message: actual ? undefined : 'Expected <true> but was <false>',
      });
      continue;
    }

    const assertFalseMatch = stmt.match(/^assertFalse\s*\(([\s\S]*)\)$/);
    if (assertFalseMatch) {
      const actual = Boolean(evalExpression(assertFalseMatch[1], ctx));
      ctx.assertions.push({
        passed: !actual,
        message: !actual ? undefined : 'Expected <false> but was <true>',
      });
      continue;
    }

    const assertNotNullMatch = stmt.match(/^assertNotNull\s*\(([\s\S]*)\)$/);
    if (assertNotNullMatch) {
      const actual = evalExpression(assertNotNullMatch[1], ctx);
      const passed = actual !== null && actual !== undefined;
      ctx.assertions.push({
        passed,
        message: passed ? undefined : 'Expected non-null value',
      });
      continue;
    }

    const assertNullMatch = stmt.match(/^assertNull\s*\(([\s\S]*)\)$/);
    if (assertNullMatch) {
      const actual = evalExpression(assertNullMatch[1], ctx);
      const passed = actual === null;
      ctx.assertions.push({
        passed,
        message: passed ? undefined : `Expected <null> but was <${String(actual)}>`,
      });
      continue;
    }

    // Variable declaration: Kotlin `val x: Int = ...` / `val x = ...` or Java `Type x = ...`
    const ktDeclMatch = stmt.match(
      /^(?:val|var)\s+([a-zA-Z_]\w*)(?:\s*:\s*[^=]+)?\s*=\s*([\s\S]+)$/
    );
    if (ktDeclMatch) {
      ctx.vars.set(ktDeclMatch[1], evalExpression(ktDeclMatch[2], ctx));
      continue;
    }

    const javaDeclMatch = stmt.match(
      /^(?:final\s+)?(?:var|int|long|double|float|boolean|String|[A-Z]\w*(?:<[^>]+>)?(?:\[\])?)\s+([a-zA-Z_]\w*)\s*=\s*([\s\S]+)$/
    );
    if (javaDeclMatch) {
      ctx.vars.set(javaDeclMatch[1], evalExpression(javaDeclMatch[2], ctx));
      continue;
    }

    // Variable assignment: `name = expr`
    const assignMatch = stmt.match(/^([a-zA-Z_]\w*)\s*=\s*([\s\S]+)$/);
    if (assignMatch) {
      ctx.vars.set(assignMatch[1], evalExpression(assignMatch[2], ctx));
      continue;
    }

    // Increment `i++` / `i--`
    const incMatch = stmt.match(/^([a-zA-Z_]\w*)(\+\+|--)$/);
    if (incMatch) {
      const cur = Number(ctx.vars.get(incMatch[1]) ?? 0);
      ctx.vars.set(incMatch[1], incMatch[2] === '++' ? cur + 1 : cur - 1);
      continue;
    }

    // Standalone expression
    evalExpression(stmt, ctx);
  }

  return { returned: false, value: null };
}

function executeMethod(
  method: CompiledClassInfo['methods'][number],
  args: RuntimeVal[],
  parentCtx: ExecContext,
  instanceFields?: Record<string, RuntimeVal>
): RuntimeVal {
  const localVars = new Map<string, RuntimeVal>(parentCtx.vars);
  if (instanceFields) {
    for (const [k, v] of Object.entries(instanceFields)) {
      localVars.set(k, v);
    }
  }
  method.params.forEach((p, idx) => {
    if (args[idx] !== undefined) {
      localVars.set(p.name, args[idx]);
    }
  });

  const subCtx: ExecContext = {
    vars: localVars,
    classes: parentCtx.classes,
    stdout: parentCtx.stdout,
    assertions: parentCtx.assertions,
  };

  const res = executeBlock(method.body, subCtx);
  return res.value;
}

export function runMainEntry(
  allClasses: CompiledClassInfo[],
  mainClassFqcn: string | null,
  appArgs?: string
): { output: string[]; error?: string } {
  const classMap = new Map<string, CompiledClassInfo>();
  for (const c of allClasses) {
    classMap.set(c.className, c);
    classMap.set(c.fqcn, c);
  }

  const targetClass =
    (mainClassFqcn ? classMap.get(mainClassFqcn) : undefined) ??
    allClasses.find((c) => c.methods.some((m) => m.name === 'main' || m.name === 'onCreate'));

  if (!targetClass) {
    return {
      output: [],
      error: `No se encontró una clase principal ejecutable (${mainClassFqcn ?? 'main'}).`,
    };
  }

  const entryMethod =
    targetClass.methods.find((m) => m.name === 'main') ??
    targetClass.methods.find((m) => m.name === 'onCreate');

  if (!entryMethod) {
    return {
      output: [],
      error: `La clase '${targetClass.fqcn}' no define un método 'main' o 'onCreate'.`,
    };
  }

  const ctx: ExecContext = {
    vars: new Map(),
    classes: classMap,
    stdout: [],
    assertions: [],
  };

  const parsedArgs: RuntimeVal[] = appArgs
    ? appArgs
        .trim()
        .match(/"[^"]*"|'[^']*'|\S+/g)
        ?.map((t) => t.replace(/^["']|["']$/g, '')) ?? []
    : [];

  executeMethod(entryMethod, [parsedArgs], ctx);
  return { output: ctx.stdout };
}

export function executeUnitTests(
  mainClasses: CompiledClassInfo[],
  testClasses: CompiledClassInfo[],
  modulePath: string,
  androidContext?: AndroidExecContext
): TestCaseResult[] {
  const classMap = new Map<string, CompiledClassInfo>();
  for (const c of [...mainClasses, ...testClasses]) {
    classMap.set(c.className, c);
    classMap.set(c.fqcn, c);
  }

  const resolvedAppId =
    androidContext?.applicationId ?? androidContext?.namespace ?? 'com.example.app';
  const appInfoInstance: RuntimeInstance = {
    __instanceOf: 'android.content.pm.ApplicationInfo',
    __fields: {
      packageName: resolvedAppId,
    },
  };
  const contextInstance: RuntimeInstance = {
    __instanceOf: 'android.content.Context',
    __fields: {
      packageName: resolvedAppId,
      applicationInfo: appInfoInstance,
    },
  };
  contextInstance.__fields.applicationContext = contextInstance;

  const instrumentationInstance: RuntimeInstance = {
    __instanceOf: 'android.app.Instrumentation',
    __fields: {
      targetContext: contextInstance,
      context: contextInstance,
    },
  };

  const buildConfigInstance: RuntimeInstance = {
    __instanceOf: 'BuildConfig',
    __fields: {
      APPLICATION_ID: resolvedAppId,
      NAMESPACE: androidContext?.namespace ?? resolvedAppId,
      VERSION_NAME: androidContext?.versionName ?? '1.0',
      VERSION_CODE: androidContext?.versionCode ?? 1,
      DEBUG: true,
      BUILD_TYPE: 'debug',
    },
  };

  const instrumentationRegistryInstance: RuntimeInstance = {
    __instanceOf: 'InstrumentationRegistry',
    __fields: {
      instrumentation: instrumentationInstance,
      targetContext: contextInstance,
    },
  };

  const applicationProviderInstance: RuntimeInstance = {
    __instanceOf: 'ApplicationProvider',
    __fields: {
      applicationContext: contextInstance,
    },
  };

  const runtimeEnvironmentInstance: RuntimeInstance = {
    __instanceOf: 'RuntimeEnvironment',
    __fields: {
      application: contextInstance,
    },
  };

  const results: TestCaseResult[] = [];
  for (const testCls of testClasses) {
    const testMethods = testCls.methods.filter((m) => m.annotations.includes('Test'));
    for (const method of testMethods) {
      const start = performance.now();
      const baseVars = new Map<string, RuntimeVal>([
        ['BuildConfig', buildConfigInstance],
        ['InstrumentationRegistry', instrumentationRegistryInstance],
        ['ApplicationProvider', applicationProviderInstance],
        ['RuntimeEnvironment', runtimeEnvironmentInstance],
      ]);

      const ctx: ExecContext = {
        vars: baseVars,
        classes: classMap,
        stdout: [],
        assertions: [],
      };

      executeMethod(method, [], ctx);
      const elapsed = Math.max(1, Math.round(performance.now() - start));
      const failedAssertion = ctx.assertions.find((a) => !a.passed);

      results.push({
        className: testCls.fqcn,
        methodName: method.name,
        module: modulePath || ':root',
        status: failedAssertion ? 'FAILED' : 'PASSED',
        durationMs: elapsed,
        message: failedAssertion?.message,
      });
    }
  }

  return results;
}
