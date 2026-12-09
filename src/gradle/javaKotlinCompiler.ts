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
  'android.',
  'dalvik.',
  'kotlin.',
  'kotlinx.',
];

const PACKAGE_TO_DEPENDENCY_HINTS: Array<{ importPrefix: string; depMatchers: string[] }> = [
  { importPrefix: 'org.junit.jupiter', depMatchers: ['junit-jupiter', 'spring-boot-starter-test', 'junit'] },
  { importPrefix: 'org.junit.', depMatchers: ['junit', 'junit-jupiter'] },
  { importPrefix: 'com.google.gson', depMatchers: ['gson'] },
  { importPrefix: 'com.fasterxml.jackson', depMatchers: ['jackson'] },
  { importPrefix: 'org.slf4j', depMatchers: ['slf4j', 'spring-boot-starter', 'logback'] },
  { importPrefix: 'com.google.common', depMatchers: ['guava'] },
  { importPrefix: 'org.springframework', depMatchers: ['spring-boot', 'spring-'] },
  { importPrefix: 'androidx.', depMatchers: ['androidx.', 'core-ktx', 'appcompat', 'material', 'compose'] },
  { importPrefix: 'com.google.android.material', depMatchers: ['material'] },
  { importPrefix: 'okhttp3', depMatchers: ['okhttp'] },
  { importPrefix: 'retrofit2', depMatchers: ['retrofit'] },
  { importPrefix: 'org.apache.commons', depMatchers: ['commons-'] },
  { importPrefix: 'io.ktor', depMatchers: ['ktor'] },
];

function isImportSatisfied(
  importTarget: string,
  dependencies: GradleDependency[],
  knownFqcns: Set<string>,
  isTestSource: boolean
): boolean {
  if (STANDARD_IMPORT_PREFIXES.some((p) => importTarget.startsWith(p))) {
    return true;
  }

  // Android generated classes (`R`, `BuildConfig`)
  if (importTarget.endsWith('.R') || importTarget.endsWith('.BuildConfig')) {
    return true;
  }

  // Same-project / cross-module class or nested class (`pkg.Outer.Inner`)
  if (knownFqcns.has(importTarget)) {
    return true;
  }
  for (const fqcn of knownFqcns) {
    if (importTarget.startsWith(`${fqcn}.`)) return true;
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

  // If dependencies contain catalog/local jars, allow imports smoothly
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
  for (let i = openIdx; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1] ?? '';
    const next2 = source[i + 2] ?? '';
    if (ch === '\\' && (inSingle || inDouble)) {
      i++;
      continue;
    }
    if (!inSingle && !inDouble && ch === '"' && next === '"' && next2 === '"') {
      inTriple = !inTriple;
      i += 2;
      continue;
    }
    if (inTriple) continue;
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

function validateSourceSyntax(
  file: ProjectFile,
  isKotlin: boolean
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const normalizedContent = file.content.replace(/\r\n/g, '\n');
  const lines = normalizedContent.split('\n');
  const stack: Array<{ char: string; line: number; col: number }> = [];
  let inBlockComment = false;
  let inTripleQuote = false;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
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

    // Semicolon check for single-line Java statements (skipping multi-line expressions, open parens/brackets, annotations, switch cases)
    if (!isKotlin && !inBlockComment && !inTripleQuote) {
      const insideParenOrBracket = stack.some((s) => s.char === '(' || s.char === '[');
      const codeOnly = line.replace(/\/\/.*$/, '').trim();
      const nextCodeLine = (lines[lineIdx + 1] ?? '').replace(/\/\/.*$/, '').trim();
      const continuesNextLine =
        nextCodeLine.startsWith('.') ||
        nextCodeLine.startsWith('?') ||
        nextCodeLine.startsWith(':') ||
        nextCodeLine.startsWith('+') ||
        nextCodeLine.startsWith('&&') ||
        nextCodeLine.startsWith('||') ||
        nextCodeLine.startsWith('{') ||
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
        !codeOnly.endsWith(',') &&
        !codeOnly.endsWith('(') &&
        !codeOnly.endsWith('&&') &&
        !codeOnly.endsWith('||') &&
        !codeOnly.endsWith('?') &&
        !codeOnly.endsWith('->') &&
        !/^(if|else|for|while|switch|try|catch|finally|case|default)\b/.test(codeOnly) &&
        !/^(public|private|protected|abstract|final|sealed|static|class|interface|enum|record)\b/.test(codeOnly)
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
  const regex = isKotlin
    ? /((?:@\w+(?:\([^)]*\))?\s*)*)(?:override\s+|private\s+|public\s+|internal\s+|suspend\s+)*fun\s+([a-zA-Z_]\w*)\s*\(([^)]*)\)(?:\s*:\s*([a-zA-Z_][\w<>?]*))?\s*\{/g
    : /((?:@\w+(?:\([^)]*\))?\s*)*)(?:public|private|protected)?\s*(static\s+)?([a-zA-Z_][\w<>[\]]*)\s+([a-zA-Z_]\w*)\s*\(([^)]*)\)\s*(?:throws\s+[\w,\s]+)?\{/g;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(body)) !== null) {
    const openBraceIdx = match.index + match[0].length - 1;
    const closeBraceIdx = findMatchingBrace(body, openBraceIdx);
    if (closeBraceIdx === -1) continue;

    const methodBody = body.slice(openBraceIdx + 1, closeBraceIdx);
    if (isKotlin) {
      const annText = match[1] ?? '';
      const annotations = [...annText.matchAll(/@(\w+)/g)].map((a) => a[1]);
      const name = match[2];
      const paramsStr = match[3].trim();
      const returnType = match[4] ?? 'Unit';
      const params = paramsStr
        ? paramsStr.split(',').map((p) => {
            const [pName, pType] = p.split(':').map((s) => s.trim());
            return { name: pName, type: pType || 'Any' };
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
    } else {
      const annText = match[1] ?? '';
      const annotations = [...annText.matchAll(/@(\w+)/g)].map((a) => a[1]);
      const isStatic = Boolean(match[2]);
      const returnType = match[3];
      const name = match[4];
      const paramsStr = match[5].trim();
      const params = paramsStr
        ? paramsStr.split(',').map((p) => {
            const parts = p.trim().split(/\s+/);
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
  }

  return methods;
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

  // Pre-collect FQCNS inside this module + upstream
  const knownFqcns = new Set<string>(upstreamClasses.map((c) => c.fqcn));
  for (const file of sourceFiles) {
    const pkgMatch = file.content.match(/package\s+([a-zA-Z_][\w.]*)/);
    const clsMatch = file.content.match(/(?:class|interface|enum|record|object)\s+([A-Z]\w*)/);
    if (clsMatch) {
      const pkg = pkgMatch?.[1] ?? '';
      knownFqcns.add(pkg ? `${pkg}.${clsMatch[1]}` : clsMatch[1]);
    }
  }

  for (const file of sourceFiles) {
    const isKotlin = file.path.endsWith('.kt');
    const syntaxErrors = validateSourceSyntax(file, isKotlin);
    diagnostics.push(...syntaxErrors);

    const pkgMatch = file.content.match(/package\s+([a-zA-Z_][\w.]*)/);
    const packageName = pkgMatch?.[1] ?? '';

    const classDeclMatch = file.content.match(
      /(?:public\s+|internal\s+|private\s+|data\s+|sealed\s+|open\s+|abstract\s+|annotation\s+|value\s+|enum\s+)*(?:class|interface|enum|record|object)\s+([A-Za-z_]\w*)/
    );

    const hasTopLevelKotlinFun = isKotlin && /\bfun\s+[a-zA-Z_]\w*\s*\(/.test(file.content);

    if (!classDeclMatch && !hasTopLevelKotlinFun) {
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

    const fallbackFileClass =
      (file.path.split('/').pop()?.replace(/\.(kt|java)$/, '') || 'File') + 'Kt';
    const className = classDeclMatch ? classDeclMatch[1] : fallbackFileClass;

    // Check imports
    const lines = file.content.replace(/\r\n/g, '\n').split('\n');
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      const impMatch = trimmed.match(/^import\s+(?:static\s+)?([a-zA-Z_][\w.*]*)\s*;?$/);
      if (impMatch) {
        const target = impMatch[1];
        if (!isImportSatisfied(target, dependencies, knownFqcns, isTestSource)) {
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

    let body = file.content;
    if (classDeclMatch) {
      const afterDeclIdx = (classDeclMatch.index ?? 0) + classDeclMatch[0].length;
      const braceIdx = file.content.indexOf('{', afterDeclIdx);
      if (braceIdx !== -1) {
        const closeBraceIdx = findMatchingBrace(file.content, braceIdx);
        if (closeBraceIdx > braceIdx) {
          body = file.content.slice(braceIdx + 1, closeBraceIdx);
        }
      }
    }

    const methods = parseMethodsFromClassBody(body, isKotlin);

    classes.push({
      module: modulePath,
      packageName,
      className,
      fqcn: packageName ? `${packageName}.${className}` : className,
      filePath: file.path,
      methods,
      fields: [],
      javaMajorVersion: 44 + javaVersion,
    });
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

type RuntimeVal = number | string | boolean | null | { __instanceOf: string };

interface ExecContext {
  vars: Map<string, RuntimeVal>;
  classes: Map<string, CompiledClassInfo>;
  stdout: string[];
  assertions: Array<{ passed: boolean; message?: string }>;
}

function splitTopLevel(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depthParen = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '\\') {
      current += ch + (input[i + 1] ?? '');
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '(') depthParen++;
      else if (ch === ')') depthParen--;
      else if (depthParen === 0 && input.slice(i, i + delimiter.length) === delimiter) {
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

function evalExpression(exprRaw: string, ctx: ExecContext): RuntimeVal {
  const expr = exprRaw.trim();
  if (!expr) return null;

  // Strip redundant outer parens
  if (expr.startsWith('(') && expr.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    let inDouble = false;
    for (let i = 0; i < expr.length; i++) {
      if (expr[i] === '"') inDouble = !inDouble;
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

  // String literal
  if (expr.startsWith('"') && expr.endsWith('"')) {
    return expr.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"');
  }
  if (expr === 'true') return true;
  if (expr === 'false') return false;
  if (expr === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(expr)) return Number(expr);

  // `new ClassName(...)` or Kotlin `ClassName()`
  const newMatch = expr.match(/^(?:new\s+)?([A-Z]\w*)\s*\(\s*\)$/);
  if (newMatch && ctx.classes.has(newMatch[1])) {
    return { __instanceOf: newMatch[1] };
  }

  // Variable lookup
  if (/^[a-zA-Z_]\w*$/.test(expr) && ctx.vars.has(expr)) {
    return ctx.vars.get(expr) ?? null;
  }

  // `.length` / `.length()` on strings
  const lengthMatch = expr.match(/^([a-zA-Z_]\w*)\.length(?:\(\))?$/);
  if (lengthMatch) {
    const target = ctx.vars.get(lengthMatch[1]);
    if (typeof target === 'string') return target.length;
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
      return values.map((v) => String(v ?? 'null')).join('');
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
  const divParts = splitTopLevel(expr, '/');
  if (divParts.length === 2) {
    const divisor = Number(evalExpression(divParts[1], ctx));
    if (divisor === 0) return 0;
    const raw = Number(evalExpression(divParts[0], ctx)) / divisor;
    return Number.isInteger(raw) ? raw : Math.trunc(raw);
  }

  // Method call: obj.method(arg1, arg2)
  const callMatch = expr.match(/^([a-zA-Z_]\w*)\.([a-zA-Z_]\w*)\((.*)\)$/);
  if (callMatch) {
    const [, targetName, methodName, argsRaw] = callMatch;
    const targetVal = ctx.vars.get(targetName);
    const argExprs = argsRaw.trim() ? splitTopLevel(argsRaw, ',') : [];
    const argVals = argExprs.map((a) => evalExpression(a, ctx));

    if (targetVal && typeof targetVal === 'object' && '__instanceOf' in targetVal) {
      const cls = ctx.classes.get(targetVal.__instanceOf);
      const method = cls?.methods.find((m) => m.name === methodName);
      if (method) {
        return executeMethod(method, argVals, ctx);
      }
    }
    // Static call on ClassName.method(...)
    const staticCls = ctx.classes.get(targetName);
    const staticMethod = staticCls?.methods.find((m) => m.name === methodName);
    if (staticMethod) {
      return executeMethod(staticMethod, argVals, ctx);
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

  const lines = body.split('\n');
  for (const rawLine of lines) {
    const line = rawLine.replace(/\/\/.*$/, '');
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '\\') {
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
            statements.push(current.trim());
            current = '';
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
      // Kotlin statements without semicolons
      if (
        !/^(if|for|else)\b/.test(trimmed) &&
        !trimmed.endsWith('+') &&
        !trimmed.endsWith('(')
      ) {
        statements.push(trimmed);
        current = '';
      }
    }
  }
  if (current.trim()) statements.push(current.trim());
  return statements.filter(Boolean);
}

function executeBlock(
  body: string,
  ctx: ExecContext
): { returned: boolean; value: RuntimeVal } {
  const stmts = splitStatements(body);

  for (let i = 0; i < stmts.length; i++) {
    const stmt = stmts[i].trim();
    if (!stmt) continue;

    // return expr
    if (stmt.startsWith('return ')) {
      return { returned: true, value: evalExpression(stmt.slice(7), ctx) };
    }
    if (stmt === 'return') {
      return { returned: true, value: null };
    }

    // if (...) { ... } [else { ... }]
    const ifMatch = stmt.match(/^if\s*\(([^)]+)\)\s*\{([\s\S]*)\}$/);
    if (ifMatch) {
      const cond = Boolean(evalExpression(ifMatch[1], ctx));
      if (cond) {
        const res = executeBlock(ifMatch[2], ctx);
        if (res.returned) return res;
      }
      continue;
    }

    // for (int i = a; i <= b; i++) { ... }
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

    // System.out.println(...) / println(...)
    const printMatch = stmt.match(/^(?:System\.out\.)?println\s*\(([\s\S]*)\)$/);
    if (printMatch) {
      const out = evalExpression(printMatch[1], ctx);
      ctx.stdout.push(String(out ?? 'null'));
      continue;
    }

    // Assertions: assertEquals(exp, act), assertTrue(cond), assertFalse(cond), assertNotNull(val)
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

    // Variable declaration: Type name = expr; or val/var name = expr
    const declMatch = stmt.match(
      /^(?:val|var|int|long|double|float|boolean|String|[A-Z]\w*)\s+([a-zA-Z_]\w*)\s*=\s*([\s\S]+)$/
    );
    if (declMatch) {
      ctx.vars.set(declMatch[1], evalExpression(declMatch[2], ctx));
      continue;
    }

    // Variable assignment: name = expr
    const assignMatch = stmt.match(/^([a-zA-Z_]\w*)\s*=\s*([\s\S]+)$/);
    if (assignMatch) {
      ctx.vars.set(assignMatch[1], evalExpression(assignMatch[2], ctx));
      continue;
    }

    // Standalone expression (e.g. method call)
    evalExpression(stmt, ctx);
  }

  return { returned: false, value: null };
}

function executeMethod(
  method: CompiledClassInfo['methods'][number],
  args: RuntimeVal[],
  parentCtx: ExecContext
): RuntimeVal {
  const localVars = new Map<string, RuntimeVal>();
  method.params.forEach((p, idx) => {
    localVars.set(p.name, args[idx] ?? null);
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
  mainClassFqcn: string | null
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

  executeMethod(entryMethod, [], ctx);
  return { output: ctx.stdout };
}

export function executeUnitTests(
  mainClasses: CompiledClassInfo[],
  testClasses: CompiledClassInfo[],
  modulePath: string
): TestCaseResult[] {
  const classMap = new Map<string, CompiledClassInfo>();
  for (const c of [...mainClasses, ...testClasses]) {
    classMap.set(c.className, c);
    classMap.set(c.fqcn, c);
  }

  const results: TestCaseResult[] = [];
  for (const testCls of testClasses) {
    const testMethods = testCls.methods.filter((m) => m.annotations.includes('Test'));
    for (const method of testMethods) {
      const start = performance.now();
      const ctx: ExecContext = {
        vars: new Map(),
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
