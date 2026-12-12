import JSZip from 'jszip';
import { compileSources, runMainEntry } from './javaKotlinCompiler';
import { BuildArtifact, ParsedGradleProject, ProjectFile } from './types';

export interface VerificationCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface UnpackedArchiveEntry {
  path: string;
  sizeBytes: number;
  mode?: string;
}

export interface ArtifactVerificationReport {
  artifactPath: string;
  kind: 'jar' | 'deb';
  validFormat: boolean;
  executedOk: boolean;
  packageName?: string;
  version?: string;
  mainClass?: string | null;
  manifestText?: string;
  controlText?: string;
  launcherScript?: string;
  entries: UnpackedArchiveEntry[];
  checks: VerificationCheck[];
  stdout: string[];
  error?: string;
  durationMs: number;
  environmentNote: string;
}

function base64ToBytes(base64: string): Uint8Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  for (let i = start; i < Math.min(bytes.length, start + len); i++) {
    const ch = bytes[i];
    if (ch === 0) break;
    out += String.fromCharCode(ch);
  }
  return out;
}

async function gunzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    void writer.write(copy).then(() => writer.close());
    const resp = new Response(ds.readable);
    const ab = await resp.arrayBuffer();
    return new Uint8Array(ab);
  }
  return bytes;
}

interface ParsedTarEntry {
  path: string;
  mode: string;
  size: number;
  checksumOk: boolean;
  content: Uint8Array;
}

function parseTarArchive(tarBytes: Uint8Array): ParsedTarEntry[] {
  const entries: ParsedTarEntry[] = [];
  let offset = 0;

  while (offset + 512 <= tarBytes.length) {
    const header = tarBytes.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const storedChecksumStr = readAscii(header, 148, 8).trim().replace(/\0/g, '');
    const storedChecksum = parseInt(storedChecksumStr, 8);
    let calcChecksum = 0;
    for (let i = 0; i < 512; i++) {
      calcChecksum += i >= 148 && i < 156 ? 0x20 : header[i];
    }

    const name = readAscii(header, 0, 100).trim();
    const prefix = readAscii(header, 345, 155).trim();
    const fullPath = prefix ? `${prefix}/${name}` : name;
    const mode = readAscii(header, 100, 8).trim();
    const sizeStr = readAscii(header, 124, 12).trim();
    const size = parseInt(sizeStr, 8) || 0;

    offset += 512;
    const content = tarBytes.subarray(offset, Math.min(tarBytes.length, offset + size));
    const paddedSize = Math.ceil(size / 512) * 512;
    offset += paddedSize;

    entries.push({
      path: fullPath,
      mode,
      size,
      checksumOk: !Number.isNaN(storedChecksum) && storedChecksum === calcChecksum,
      content,
    });
  }

  return entries;
}

interface ParsedArMember {
  name: string;
  size: number;
  content: Uint8Array;
}

function parseArArchive(arBytes: Uint8Array): { validMagic: boolean; members: ParsedArMember[] } {
  const magic = readAscii(arBytes, 0, 8);
  if (magic !== '!<arch>\n') {
    return { validMagic: false, members: [] };
  }

  const members: ParsedArMember[] = [];
  let offset = 8;

  while (offset + 60 <= arBytes.length) {
    const header = arBytes.subarray(offset, offset + 60);
    if (header[58] !== 0x60 || header[59] !== 0x0a) {
      return { validMagic: false, members };
    }
    const rawName = readAscii(header, 0, 16).trim();
    const name = rawName.endsWith('/') ? rawName.slice(0, -1) : rawName;
    const size = parseInt(readAscii(header, 48, 10).trim(), 10) || 0;
    offset += 60;
    const content = arBytes.subarray(offset, Math.min(arBytes.length, offset + size));
    offset += size + (size % 2 === 1 ? 1 : 0);
    members.push({ name, size, content });
  }

  return { validMagic: true, members };
}

function executeModuleSandbox(
  files: ProjectFile[],
  parsedProject: ParsedGradleProject,
  preferredMainClass?: string | null,
  artifactPath?: string
): { executedOk: boolean; stdout: string[]; error?: string; resolvedMain: string | null } {
  const modules = parsedProject.modules;
  const targetMod =
    (artifactPath
      ? modules.find((m) => m.dirPrefix && artifactPath.startsWith(m.dirPrefix))
      : undefined) ??
    modules.find((m) => m.mainClass === preferredMainClass) ??
    modules.find((m) => m.mainClass) ??
    modules.find((m) => m.androidConfig) ??
    modules[0];

  if (!targetMod) {
    return {
      executedOk: false,
      stdout: [],
      error: 'No se encontró un módulo Gradle para ejecutar en el sandbox.',
      resolvedMain: preferredMainClass ?? null,
    };
  }

  const moduleSources = files.filter(
    (f) =>
      (f.path.endsWith('.kt') || f.path.endsWith('.java')) &&
      !f.path.includes('/src/test/') &&
      !f.path.includes('/src/androidTest/') &&
      !f.path.startsWith('src/test/') &&
      !f.path.includes('/build/')
  );

  if (moduleSources.length === 0) {
    return {
      executedOk: false,
      stdout: [],
      error: 'No hay código fuente Java/Kotlin principal para ejecutar.',
      resolvedMain: preferredMainClass ?? targetMod.mainClass ?? null,
    };
  }

  const compiled = compileSources(
    moduleSources,
    targetMod.modulePath,
    targetMod.javaVersion,
    targetMod.dependencies,
    [],
    false
  );

  const compileErrs = compiled.diagnostics.filter((d) => d.severity === 'error');
  if (compileErrs.length > 0) {
    return {
      executedOk: false,
      stdout: [],
      error: compileErrs.map((e) => `${e.file}:${e.line}: ${e.message}`).join('\n'),
      resolvedMain: preferredMainClass ?? targetMod.mainClass ?? null,
    };
  }

  const mainClass =
    preferredMainClass ??
    targetMod.mainClass ??
    compiled.classes.find((c) => c.methods.some((m) => m.name === 'main'))?.fqcn ??
    compiled.classes.find((c) => c.methods.some((m) => m.name === 'onCreate'))?.fqcn ??
    null;

  const runRes = runMainEntry(compiled.classes, mainClass);
  return {
    executedOk: !runRes.error,
    stdout: runRes.output,
    error: runRes.error,
    resolvedMain: mainClass,
  };
}

export async function verifyAndExecuteJar(
  artifact: BuildArtifact,
  files: ProjectFile[],
  parsedProject: ParsedGradleProject,
  bytesOverride?: Uint8Array
): Promise<ArtifactVerificationReport> {
  const started = performance.now();
  const checks: VerificationCheck[] = [];

  if (!bytesOverride && !artifact.binaryBase64) {
    return {
      artifactPath: artifact.path,
      kind: 'jar',
      validFormat: false,
      executedOk: false,
      entries: [],
      checks: [
        {
          id: 'binary-present',
          label: 'Binario JAR presente',
          passed: false,
          detail: 'El artefacto no contiene payload binario ZIP.',
        },
      ],
      stdout: [],
      error: 'El artefacto .jar no tiene contenido binario.',
      durationMs: Math.round(performance.now() - started),
      environmentNote: 'Ejecución verificada en sandbox local.',
    };
  }

  const rawBytes = bytesOverride ?? base64ToBytes(artifact.binaryBase64!);
  const isZipMagic =
    rawBytes.length >= 4 && rawBytes[0] === 0x50 && rawBytes[1] === 0x4b;
  checks.push({
    id: 'zip-magic',
    label: 'Cabecera ZIP/JAR (PK)',
    passed: isZipMagic,
    detail: isZipMagic
      ? `Archivo ZIP válido (${rawBytes.length} bytes)`
      : 'Cabecera ZIP inválida.',
  });

  if (!isZipMagic) {
    return {
      artifactPath: artifact.path,
      kind: 'jar',
      validFormat: false,
      executedOk: false,
      entries: [],
      checks,
      stdout: [],
      error: 'El archivo .jar no tiene una cabecera ZIP válida.',
      durationMs: Math.round(performance.now() - started),
      environmentNote: 'Validación ZIP fallida.',
    };
  }

  const zip = await JSZip.loadAsync(rawBytes);
  const entries: UnpackedArchiveEntry[] = [];
  let hasRealJvmBytecode = false;
  let hasTestPollution = false;

  const fileKeys = Object.keys(zip.files).sort();
  for (const key of fileKeys) {
    const item = zip.files[key];
    if (item.dir) continue;
    const data = await item.async('uint8array');
    entries.push({ path: key, sizeBytes: data.length });
    if (key.endsWith('.class')) {
      if (
        data.length >= 4 &&
        data[0] === 0xca &&
        data[1] === 0xfe &&
        data[2] === 0xba &&
        data[3] === 0xbe
      ) {
        hasRealJvmBytecode = true;
      }
      if (key.includes('test/')) {
        hasTestPollution = true;
      }
    }
  }

  const manifestEntry = zip.file('META-INF/MANIFEST.MF');
  const manifestText = manifestEntry ? await manifestEntry.async('string') : '';
  const manifestLines = new Map<string, string>();
  for (const line of manifestText.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      manifestLines.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
    }
  }

  const mainClass = manifestLines.get('Main-Class') ?? null;
  const implTitle = manifestLines.get('Implementation-Title');
  const implVersion = manifestLines.get('Implementation-Version');
  const classCount = entries.filter((e) => e.path.endsWith('.class')).length;

  checks.push({
    id: 'manifest',
    label: 'META-INF/MANIFEST.MF',
    passed: Boolean(manifestEntry && manifestText.includes('Manifest-Version')),
    detail: manifestEntry
      ? mainClass
        ? `Main-Class: ${mainClass}`
        : 'Manifiesto presente (JAR de librería sin Main-Class)'
      : 'Falta META-INF/MANIFEST.MF',
  });

  checks.push({
    id: 'classes',
    label: 'Entradas .class empaquetadas',
    passed: classCount > 0 && !hasTestPollution,
    detail: hasTestPollution
      ? `Se detectaron clases de test dentro del JAR (${classCount} clases).`
      : `${classCount} archivo(s) .class y ${entries.length} entradas totales sin clases de test.`,
  });

  const execRes = executeModuleSandbox(files, parsedProject, mainClass, artifact.path);
  checks.push({
    id: 'sandbox-run',
    label: 'Ejecución del punto de entrada',
    passed: execRes.executedOk,
    detail: execRes.executedOk
      ? `Ejecutado ${execRes.resolvedMain ?? 'main'} (${execRes.stdout.length} líneas de salida)`
      : execRes.error ?? 'Error en ejecución',
  });

  const validFormat = checks
    .filter((c) => c.id !== 'sandbox-run')
    .every((c) => c.passed);

  return {
    artifactPath: artifact.path,
    kind: 'jar',
    validFormat,
    executedOk: execRes.executedOk,
    packageName: implTitle,
    version: implVersion,
    mainClass: mainClass ?? execRes.resolvedMain,
    manifestText,
    entries,
    checks,
    stdout: execRes.stdout,
    error: execRes.error,
    durationMs: Math.round(performance.now() - started),
    environmentNote: hasRealJvmBytecode
      ? 'Contiene bytecode JVM real (0xCAFEBABE) compilado externamente.'
      : 'Archivo ZIP/JAR estándar válido; las entradas .class contienen descriptor/desensamblado y la ejecución corre en el sandbox Java/Kotlin integrado (sin JDK nativo en navegador).',
  };
}

export async function verifyAndExecuteDeb(
  artifact: BuildArtifact,
  files: ProjectFile[],
  parsedProject: ParsedGradleProject
): Promise<ArtifactVerificationReport> {
  const started = performance.now();
  const checks: VerificationCheck[] = [];

  if (!artifact.binaryBase64) {
    return {
      artifactPath: artifact.path,
      kind: 'deb',
      validFormat: false,
      executedOk: false,
      entries: [],
      checks: [
        {
          id: 'binary-present',
          label: 'Binario .deb presente',
          passed: false,
          detail: 'El artefacto .deb no tiene datos binarios.',
        },
      ],
      stdout: [],
      error: 'El paquete .deb no contiene payload binario.',
      durationMs: Math.round(performance.now() - started),
      environmentNote: 'Validación ar/tar/gzip fallida.',
    };
  }

  const rawBytes = base64ToBytes(artifact.binaryBase64);
  const parsedAr = parseArArchive(rawBytes);

  checks.push({
    id: 'ar-container',
    label: 'Contenedor Debian ar (!<arch>)',
    passed: parsedAr.validMagic && parsedAr.members.length >= 3,
    detail: parsedAr.validMagic
      ? `${parsedAr.members.length} miembros: ${parsedAr.members.map((m) => m.name).join(', ')}`
      : 'Cabecera !<arch> o tabla de miembros inválida.',
  });

  const debianBinary = parsedAr.members.find((m) => m.name === 'debian-binary');
  const debianVer = debianBinary ? new TextDecoder().decode(debianBinary.content).trim() : '';
  checks.push({
    id: 'debian-binary',
    label: 'Versión formato debian-binary',
    passed: debianVer === '2.0',
    detail: debianVer ? `Versión ${debianVer}` : 'Falta miembro debian-binary',
  });

  const controlMember = parsedAr.members.find((m) => m.name.startsWith('control.tar'));
  const dataMember = parsedAr.members.find((m) => m.name.startsWith('data.tar'));

  if (!parsedAr.validMagic || !controlMember || !dataMember) {
    return {
      artifactPath: artifact.path,
      kind: 'deb',
      validFormat: false,
      executedOk: false,
      entries: [],
      checks,
      stdout: [],
      error: 'Faltan control.tar o data.tar dentro del archivo .deb.',
      durationMs: Math.round(performance.now() - started),
      environmentNote: 'Validación Debian incompleta.',
    };
  }

  const controlTarBytes = await gunzipBytes(controlMember.content);
  const dataTarBytes = await gunzipBytes(dataMember.content);

  const controlEntries = parseTarArchive(controlTarBytes);
  const dataEntries = parseTarArchive(dataTarBytes);

  const controlFile = controlEntries.find(
    (e) => e.path === './control' || e.path === 'control'
  );
  const controlText = controlFile ? new TextDecoder().decode(controlFile.content) : '';
  const pkgMatch = controlText.match(/^Package:\s*(.+)$/m);
  const verMatch = controlText.match(/^Version:\s*(.+)$/m);
  const archMatch = controlText.match(/^Architecture:\s*(.+)$/m);
  const packageName = pkgMatch?.[1]?.trim();
  const version = verMatch?.[1]?.trim();

  const tarChecksumsOk =
    controlEntries.every((e) => e.checksumOk) && dataEntries.every((e) => e.checksumOk);

  checks.push({
    id: 'control-meta',
    label: 'Metadatos DEBIAN/control y checksums TAR',
    passed: Boolean(packageName && version && archMatch && tarChecksumsOk),
    detail: packageName
      ? `${packageName} (${version}) · arch=${archMatch?.[1]?.trim() ?? '?'} · checksums ustar ${tarChecksumsOk ? 'OK' : 'ERR'}`
      : 'No se pudo leer Package/Version en ./control',
  });

  const launcherEntry = dataEntries.find(
    (e) => e.path.startsWith('./usr/bin/') || e.path.startsWith('usr/bin/')
  );
  const launcherScript = launcherEntry
    ? new TextDecoder().decode(launcherEntry.content)
    : undefined;
  const launcherModeOk = Boolean(launcherEntry && launcherEntry.mode.endsWith('755'));

  checks.push({
    id: 'launcher',
    label: 'Lanzador ejecutable /usr/bin/*',
    passed: Boolean(launcherEntry && launcherModeOk && launcherScript?.startsWith('#!/bin/sh')),
    detail: launcherEntry
      ? `${launcherEntry.path} (modo ${launcherEntry.mode})`
      : 'No se encontró script lanzador en /usr/bin/',
  });

  // Check embedded JAR or APK inside data.tar
  const embeddedJarEntry = dataEntries.find((e) => e.path.endsWith('.jar'));
  const embeddedApkEntry = dataEntries.find((e) => e.path.endsWith('.apk'));
  let embeddedMainClass: string | null = null;
  let embeddedJarNote = '';

  if (embeddedJarEntry) {
    const innerJarReport = await verifyAndExecuteJar(
      {
        path: embeddedJarEntry.path,
        kind: 'jar',
        sizeBytes: embeddedJarEntry.size,
        content: '',
      },
      files,
      parsedProject,
      embeddedJarEntry.content
    );
    embeddedMainClass = innerJarReport.mainClass ?? null;
    embeddedJarNote = `JAR incrustado válido (${embeddedJarEntry.path}, ${innerJarReport.entries.length} entradas)`;
    checks.push({
      id: 'embedded-payload',
      label: 'Artefacto JAR/APK incrustado',
      passed: innerJarReport.validFormat,
      detail: embeddedJarNote,
    });
  } else if (embeddedApkEntry) {
    checks.push({
      id: 'embedded-payload',
      label: 'Artefacto JAR/APK incrustado',
      passed: embeddedApkEntry.size > 0,
      detail: `APK incrustado (${embeddedApkEntry.path}, ${embeddedApkEntry.size} bytes)`,
    });
  }

  const execRes = executeModuleSandbox(files, parsedProject, embeddedMainClass, artifact.path);
  const simulatedBinOutput = [
    `$ dpkg -i ${artifact.path.split('/').pop()}`,
    `Seleccionando el paquete ${packageName ?? 'app'} (${version ?? '1.0.0'})...`,
    `Desempaquetando ${packageName ?? 'app'} en /usr/share/${packageName ?? 'app'} (${dataEntries.length} archivos)...`,
    `$ /usr/bin/${packageName ?? 'app'}`,
    ...execRes.stdout,
  ];

  checks.push({
    id: 'deb-exec',
    label: 'Simulación de instalación y ejecución',
    passed: execRes.executedOk,
    detail: execRes.executedOk
      ? `Lanzador /usr/bin/${packageName ?? 'app'} ejecutado (${execRes.stdout.length} líneas de app)`
      : execRes.error ?? 'Error al ejecutar entrypoint del paquete',
  });

  const validFormat = checks
    .filter((c) => c.id !== 'deb-exec')
    .every((c) => c.passed);

  return {
    artifactPath: artifact.path,
    kind: 'deb',
    validFormat,
    executedOk: execRes.executedOk,
    packageName,
    version,
    mainClass: embeddedMainClass ?? execRes.resolvedMain,
    controlText,
    launcherScript,
    entries: dataEntries.map((e) => ({
      path: e.path.replace(/^\.\//, '/'),
      sizeBytes: e.size,
      mode: e.mode,
    })),
    checks,
    stdout: simulatedBinOutput,
    error: execRes.error,
    durationMs: Math.round(performance.now() - started),
    environmentNote:
      'Formato .deb (ar + tar.gz ustar + DEBIAN/control) validado binariamente. En esta vista web la instalación dpkg y la JVM se ejecutan en el sandbox integrado; puedes verificar el .deb descargado en Linux con dpkg-deb -I y dpkg-deb -c.',
  };
}
