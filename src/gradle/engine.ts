import JSZip from 'jszip';
import { parseGradleProject } from './dslParser';
import {
  compileSources,
  executeUnitTests,
  generateClassDisassembly,
  runMainEntry,
} from './javaKotlinCompiler';
import { ANDROID_WORKFLOW_PATH, generateAndroidWorkflowYaml } from './workflows';
import {
  BuildArtifact,
  BuildRunResult,
  CachedTaskEntry,
  CompiledClassInfo,
  DependencyTreeNode,
  Diagnostic,
  GradleCliFlags,
  GradleTaskNode,
  LogEntry,
  ParsedGradleProject,
  ParsedModule,
  ProjectFile,
  TaskExecutionRecord,
  TestCaseResult,
} from './types';

function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function writeAscii(buf: Uint8Array, offset: number, str: string, maxLen: number): void {
  for (let i = 0; i < Math.min(str.length, maxLen); i++) {
    buf[offset + i] = str.charCodeAt(i) & 0x7f;
  }
}

function buildTarArchive(entries: Array<{ name: string; content: Uint8Array; mode?: string }>): Uint8Array {
  const blocks: Uint8Array[] = [];
  const encoder = new TextEncoder();
  const mtimeOctal = Math.floor(Date.now() / 1000).toString(8).padStart(11, '0');

  for (const entry of entries) {
    const header = new Uint8Array(512);
    const modeStr = (entry.mode ?? '0000644').padStart(7, '0');
    const sizeOctal = entry.content.length.toString(8).padStart(11, '0');

    writeAscii(header, 0, entry.name, 100);
    writeAscii(header, 100, modeStr + '\0', 8);
    writeAscii(header, 108, '0000000\0', 8);
    writeAscii(header, 116, '0000000\0', 8);
    writeAscii(header, 124, sizeOctal + '\0', 12);
    writeAscii(header, 136, mtimeOctal + '\0', 12);
    for (let i = 148; i < 156; i++) header[i] = 0x20; // checksum spaces
    header[156] = 0x30; // '0' regular file
    writeAscii(header, 257, 'ustar\0', 6);
    writeAscii(header, 263, '00', 2);
    writeAscii(header, 265, 'root', 32);
    writeAscii(header, 297, 'root', 32);

    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += header[i];
    const chkStr = checksum.toString(8).padStart(6, '0') + '\0 ';
    header.set(encoder.encode(chkStr), 148);

    blocks.push(header);
    if (entry.content.length > 0) {
      blocks.push(entry.content);
      const rem = entry.content.length % 512;
      if (rem !== 0) {
        blocks.push(new Uint8Array(512 - rem));
      }
    }
  }

  // Two 512-byte zero blocks terminate tar archive
  blocks.push(new Uint8Array(1024));
  const totalLen = blocks.reduce((acc, b) => acc + b.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const b of blocks) {
    out.set(b, pos);
    pos += b.length;
  }
  return out;
}

async function gzipBytes(raw: Uint8Array): Promise<{ bytes: Uint8Array; compressed: boolean }> {
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      const copy = new Uint8Array(raw.length);
      copy.set(raw);
      void writer.write(copy).then(() => writer.close());
      const resp = new Response(cs.readable);
      const ab = await resp.arrayBuffer();
      return { bytes: new Uint8Array(ab), compressed: true };
    } catch {
      // Fallback to raw tar
    }
  }
  return { bytes: raw, compressed: false };
}

function buildArArchive(members: Array<{ name: string; content: Uint8Array; mode?: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [encoder.encode('!<arch>\n')];
  const mtime = String(Math.floor(Date.now() / 1000));

  for (const m of members) {
    const header = new Uint8Array(60);
    header.fill(0x20);
    writeAscii(header, 0, m.name, 16);
    writeAscii(header, 16, mtime, 12);
    writeAscii(header, 28, '0', 6);
    writeAscii(header, 34, '0', 6);
    writeAscii(header, 40, m.mode ?? '100644', 8);
    writeAscii(header, 48, String(m.content.length), 10);
    header[58] = 0x60; // '`'
    header[59] = 0x0a; // '\n'

    chunks.push(header);
    chunks.push(m.content);
    if (m.content.length % 2 === 1) {
      chunks.push(new Uint8Array([0x0a]));
    }
  }

  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function buildDebArchiveBase64(params: {
  controlText: string;
  dataEntries: Array<{ path: string; content: string | Uint8Array; mode?: string }>;
}): Promise<{ base64: string; sizeBytes: number; extSuffix: string }> {
  const encoder = new TextEncoder();
  const controlTar = buildTarArchive([
    { name: './control', content: encoder.encode(params.controlText), mode: '0000644' },
  ]);
  const dataTar = buildTarArchive(
    params.dataEntries.map((d) => ({
      name: d.path.startsWith('./') ? d.path : `./${d.path.replace(/^\/+/, '')}`,
      content: typeof d.content === 'string' ? encoder.encode(d.content) : d.content,
      mode: d.mode ?? '0000644',
    }))
  );

  const ctrlGz = await gzipBytes(controlTar);
  const dataGz = await gzipBytes(dataTar);
  const extSuffix = ctrlGz.compressed && dataGz.compressed ? '.gz' : '';

  const debBytes = buildArArchive([
    { name: 'debian-binary', content: encoder.encode('2.0\n') },
    { name: `control.tar${extSuffix}`, content: ctrlGz.compressed ? ctrlGz.bytes : controlTar },
    { name: `data.tar${extSuffix}`, content: dataGz.compressed ? dataGz.bytes : dataTar },
  ]);

  return {
    base64: bytesToBase64(debBytes),
    sizeBytes: debBytes.length,
    extSuffix,
  };
}

export class GradleBuildEngine {
  private buildCache = new Map<string, CachedTaskEntry>();
  private lastWorkspaceHashes = new Map<string, string>();
  private buildDirectoryArtifacts = new Map<string, BuildArtifact[]>();

  public clearCache(): void {
    this.buildCache.clear();
    this.lastWorkspaceHashes.clear();
    this.buildDirectoryArtifacts.clear();
  }

  public getCacheSize(): number {
    return this.buildCache.size;
  }

  public parseProject(files: ProjectFile[]): ParsedGradleProject {
    return parseGradleProject(files);
  }

  private findModuleMainSources(
    files: ProjectFile[],
    mod: ParsedModule,
    includeKotlin: boolean
  ): ProjectFile[] {
    const matchesExt = (p: string) =>
      includeKotlin ? p.endsWith('.kt') || p.endsWith('.java') : p.endsWith('.java');

    const stdPrefix = `${mod.dirPrefix}src/main/`;
    const std = files.filter((f) => f.path.startsWith(stdPrefix) && matchesExt(f.path));
    if (std.length > 0) return std;

    const srcPrefix = `${mod.dirPrefix}src/`;
    const testPrefix = `${mod.dirPrefix}src/test/`;
    const commonTestPrefix = `${mod.dirPrefix}src/commonTest/`;
    const desktopTestPrefix = `${mod.dirPrefix}src/desktopTest/`;
    const androidUnitTestPrefix = `${mod.dirPrefix}src/androidUnitTest/`;
    const androidTestPrefix = `${mod.dirPrefix}src/androidTest/`;
    const isTestPath = (p: string) =>
      p.startsWith(testPrefix) ||
      p.startsWith(commonTestPrefix) ||
      p.startsWith(desktopTestPrefix) ||
      p.startsWith(androidUnitTestPrefix) ||
      p.startsWith(androidTestPrefix);

    const plainSrc = files.filter(
      (f) => f.path.startsWith(srcPrefix) && !isTestPath(f.path) && matchesExt(f.path)
    );
    if (plainSrc.length > 0) return plainSrc;

    return files.filter(
      (f) =>
        f.path.startsWith(mod.dirPrefix) &&
        !isTestPath(f.path) &&
        !f.path.startsWith(`${mod.dirPrefix}test/`) &&
        !f.path.startsWith(`${mod.dirPrefix}build/`) &&
        !f.path.includes('/build/') &&
        matchesExt(f.path)
    );
  }

  private findModuleTestSources(files: ProjectFile[], mod: ParsedModule): ProjectFile[] {
    const matchesTestExt = (p: string) => p.endsWith('.java') || p.endsWith('.kt');
    const prefixes = [
      `${mod.dirPrefix}src/test/`,
      `${mod.dirPrefix}src/commonTest/`,
      `${mod.dirPrefix}src/desktopTest/`,
      `${mod.dirPrefix}src/androidUnitTest/`,
      `${mod.dirPrefix}test/`,
    ];
    return files.filter(
      (f) => prefixes.some((pre) => f.path.startsWith(pre)) && matchesTestExt(f.path)
    );
  }

  private findModuleAndroidTestSources(files: ProjectFile[], mod: ParsedModule): ProjectFile[] {
    const matchesTestExt = (p: string) => p.endsWith('.java') || p.endsWith('.kt');
    const prefix = `${mod.dirPrefix}src/androidTest/`;
    return files.filter((f) => f.path.startsWith(prefix) && matchesTestExt(f.path));
  }

  private buildAndroidExecContext(files: ProjectFile[], mod: ParsedModule) {
    const manifestFile = files.find(
      (f) =>
        f.path === `${mod.dirPrefix}src/main/AndroidManifest.xml` ||
        f.path === `${mod.dirPrefix}src/androidMain/AndroidManifest.xml`
    );
    const manifestPkg = manifestFile?.content.match(/package\s*=\s*['"]([^'"]+)['"]/)?.[1];
    const applicationId =
      mod.androidConfig?.applicationId ??
      mod.androidConfig?.namespace ??
      manifestPkg ??
      (mod.group !== 'com.ejemplo' ? mod.group : 'com.example.app');

    return {
      applicationId,
      namespace: mod.androidConfig?.namespace ?? manifestPkg ?? applicationId,
      versionName: mod.androidConfig?.versionName ?? mod.version,
    };
  }

  private mergeCompiledClasses(
    existing: CompiledClassInfo[],
    incoming: CompiledClassInfo[]
  ): CompiledClassInfo[] {
    const map = new Map<string, CompiledClassInfo>();
    for (const c of existing) map.set(c.fqcn, c);
    for (const c of incoming) map.set(c.fqcn, c);
    return [...map.values()];
  }

  public buildTaskGraph(
    parsed: ParsedGradleProject,
    files?: ProjectFile[]
  ): GradleTaskNode[] {
    const nodes: GradleTaskNode[] = [];
    const targetModules =
      parsed.modules.filter((m) => m.modulePath !== '').length > 0
        ? parsed.modules.filter((m) => m.modulePath !== '')
        : parsed.modules;

    const addNode = (node: GradleTaskNode) => {
      if (!nodes.some((n) => n.id === node.id)) {
        nodes.push(node);
      }
    };

    for (const mod of targetModules) {
      const prefix = mod.modulePath ? `${mod.modulePath}:` : ':';
      const isAndroid = Boolean(
        mod.androidConfig ||
          mod.plugins.some((p) => p.id.toLowerCase().includes('android')) ||
          (files &&
            files.some(
              (f) =>
                f.path === `${mod.dirPrefix}src/main/AndroidManifest.xml` ||
                f.path === `${mod.dirPrefix}src/androidMain/AndroidManifest.xml`
            ))
      );
      const hasKotlinFiles = files
        ? files.some((f) => f.path.startsWith(mod.dirPrefix) && f.path.endsWith('.kt'))
        : false;
      const isKotlin =
        isAndroid || hasKotlinFiles || mod.plugins.some((p) => p.id.includes('kotlin'));
      const isApp =
        Boolean(mod.mainClass) ||
        mod.plugins.some((p) => p.id === 'application' || p.id.includes('spring.boot'));

      addNode({
        id: `${prefix}clean`,
        name: 'clean',
        module: mod.modulePath,
        group: 'Build',
        description: 'Elimina el directorio build/ y limpia salidas previas.',
        dependsOn: [],
        inputs: [],
        outputs: [`${mod.dirPrefix}build/`],
      });

      const projectDepsCompile = mod.dependencies
        .filter((d) => d.projectPath)
        .map((d) => `${d.projectPath}:jar`);

      const compileTaskName = isKotlin ? 'compileKotlin' : 'compileJava';
      addNode({
        id: `${prefix}${compileTaskName}`,
        name: compileTaskName,
        module: mod.modulePath,
        group: 'Build',
        description: isKotlin
          ? 'Compila el código fuente Kotlin y Java principal.'
          : 'Compila el código fuente Java principal usando javac.',
        dependsOn: projectDepsCompile,
        inputs: [`${mod.dirPrefix}src/main/java`, mod.buildFilePath],
        outputs: [`${mod.dirPrefix}build/classes/main/`],
      });

      if (isKotlin) {
        addNode({
          id: `${prefix}compileJava`,
          name: 'compileJava',
          module: mod.modulePath,
          group: 'Build',
          description: 'Compila las fuentes Java del módulo.',
          dependsOn: [`${prefix}compileKotlin`],
          inputs: [`${mod.dirPrefix}src/main/java`],
          outputs: [`${mod.dirPrefix}build/classes/java/main/`],
        });
      }

      addNode({
        id: `${prefix}processResources`,
        name: 'processResources',
        module: mod.modulePath,
        group: 'Build',
        description: 'Copia y procesa los recursos en src/main/resources.',
        dependsOn: [],
        inputs: [`${mod.dirPrefix}src/main/resources`],
        outputs: [`${mod.dirPrefix}build/resources/main/`],
      });

      addNode({
        id: `${prefix}classes`,
        name: 'classes',
        module: mod.modulePath,
        group: 'Build',
        description: 'Ensambla las clases principales y recursos.',
        dependsOn: [`${prefix}${compileTaskName}`, `${prefix}processResources`],
        inputs: [],
        outputs: [],
      });

      addNode({
        id: `${prefix}compileTestJava`,
        name: 'compileTestJava',
        module: mod.modulePath,
        group: 'Verification',
        description: 'Compila los tests unitarios en src/test/java.',
        dependsOn: [`${prefix}classes`],
        inputs: [`${mod.dirPrefix}src/test/java`, mod.buildFilePath],
        outputs: [`${mod.dirPrefix}build/classes/test/`],
      });

      addNode({
        id: `${prefix}testClasses`,
        name: 'testClasses',
        module: mod.modulePath,
        group: 'Verification',
        description: 'Prepara las clases de prueba.',
        dependsOn: [`${prefix}compileTestJava`],
        inputs: [],
        outputs: [],
      });

      addNode({
        id: `${prefix}test`,
        name: 'test',
        module: mod.modulePath,
        group: 'Verification',
        description: 'Ejecuta las pruebas unitarias con JUnit.',
        dependsOn: [`${prefix}testClasses`],
        inputs: [`${mod.dirPrefix}src/test/java`],
        outputs: [`${mod.dirPrefix}build/reports/tests/test/index.html`],
      });

      addNode({
        id: `${prefix}check`,
        name: 'check',
        module: mod.modulePath,
        group: 'Verification',
        description: 'Ejecuta todas las verificaciones y pruebas.',
        dependsOn: [`${prefix}test`],
        inputs: [],
        outputs: [],
      });

      addNode({
        id: `${prefix}jar`,
        name: 'jar',
        module: mod.modulePath,
        group: 'Build',
        description: 'Empaqueta el artefacto JAR con MANIFEST.MF y clases.',
        dependsOn: [`${prefix}classes`],
        inputs: [`${mod.dirPrefix}build/classes/main/`],
        outputs: [`${mod.dirPrefix}build/libs/`],
      });

      if (isAndroid) {
        addNode({
          id: `${prefix}preBuild`,
          name: 'preBuild',
          module: mod.modulePath,
          group: 'Android',
          description: 'Prepara dependencias y configuraciones previas de Android.',
          dependsOn: [],
          inputs: [],
          outputs: [],
        });
        addNode({
          id: `${prefix}mergeDebugResources`,
          name: 'mergeDebugResources',
          module: mod.modulePath,
          group: 'Android',
          description: 'Fusiona recursos XML y drawables para variante Debug.',
          dependsOn: [`${prefix}preBuild`],
          inputs: [`${mod.dirPrefix}src/main/res`],
          outputs: [`${mod.dirPrefix}build/intermediates/merged_res/debug/`],
        });
        addNode({
          id: `${prefix}processDebugManifest`,
          name: 'processDebugManifest',
          module: mod.modulePath,
          group: 'Android',
          description: 'Procesa y valida AndroidManifest.xml.',
          dependsOn: [`${prefix}preBuild`],
          inputs: [`${mod.dirPrefix}src/main/AndroidManifest.xml`],
          outputs: [`${mod.dirPrefix}build/intermediates/merged_manifest/debug/AndroidManifest.xml`],
        });
        addNode({
          id: `${prefix}compileDebugKotlin`,
          name: 'compileDebugKotlin',
          module: mod.modulePath,
          group: 'Android',
          description: 'Compila fuentes Kotlin para la variante Debug de Android.',
          dependsOn: [`${prefix}compileKotlin`],
          inputs: [`${mod.dirPrefix}src/main/java`],
          outputs: [`${mod.dirPrefix}build/tmp/kotlin-classes/debug/`],
        });
        addNode({
          id: `${prefix}assembleDebug`,
          name: 'assembleDebug',
          module: mod.modulePath,
          group: 'Android',
          description: 'Genera el paquete APK Debug de Android.',
          dependsOn: [`${prefix}classes`, `${prefix}processDebugManifest`, `${prefix}mergeDebugResources`],
          inputs: [`${mod.dirPrefix}src/main/AndroidManifest.xml`],
          outputs: [`${mod.dirPrefix}build/outputs/apk/debug/app-debug.apk`],
        });
        addNode({
          id: `${prefix}assembleRelease`,
          name: 'assembleRelease',
          module: mod.modulePath,
          group: 'Android',
          description: 'Genera el paquete APK Release firmado/optimizado.',
          dependsOn: [`${prefix}classes`, `${prefix}processDebugManifest`],
          inputs: [`${mod.dirPrefix}src/main/AndroidManifest.xml`],
          outputs: [`${mod.dirPrefix}build/outputs/apk/release/app-release.apk`],
        });
        addNode({
          id: `${prefix}bundleDebug`,
          name: 'bundleDebug',
          module: mod.modulePath,
          group: 'Android',
          description: 'Genera Android App Bundle (.aab) Debug.',
          dependsOn: [`${prefix}classes`, `${prefix}processDebugManifest`],
          inputs: [`${mod.dirPrefix}src/main/AndroidManifest.xml`],
          outputs: [`${mod.dirPrefix}build/outputs/bundle/debug/app-debug.aab`],
        });
        addNode({
          id: `${prefix}bundleRelease`,
          name: 'bundleRelease',
          module: mod.modulePath,
          group: 'Android',
          description: 'Genera Android App Bundle (.aab) Release para Google Play.',
          dependsOn: [`${prefix}classes`, `${prefix}processDebugManifest`],
          inputs: [`${mod.dirPrefix}src/main/AndroidManifest.xml`],
          outputs: [`${mod.dirPrefix}build/outputs/bundle/release/app-release.aab`],
        });
        addNode({
          id: `${prefix}testDebugUnitTest`,
          name: 'testDebugUnitTest',
          module: mod.modulePath,
          group: 'Android',
          description: 'Ejecuta pruebas unitarias locales de la variante Debug.',
          dependsOn: [`${prefix}test`],
          inputs: [`${mod.dirPrefix}src/test`],
          outputs: [`${mod.dirPrefix}build/reports/tests/testDebugUnitTest/`],
        });
        addNode({
          id: `${prefix}lintDebug`,
          name: 'lintDebug',
          module: mod.modulePath,
          group: 'Android',
          description: 'Ejecuta análisis estático Android Lint en la variante Debug.',
          dependsOn: [`${prefix}classes`],
          inputs: [`${mod.dirPrefix}src/main`],
          outputs: [`${mod.dirPrefix}build/reports/lint-results-debug.txt`],
        });
        addNode({
          id: `${prefix}connectedAndroidTest`,
          name: 'connectedAndroidTest',
          module: mod.modulePath,
          group: 'Android',
          description: 'Compila y ejecuta pruebas instrumentadas en src/androidTest.',
          dependsOn: [`${prefix}assembleDebug`],
          inputs: [`${mod.dirPrefix}src/androidTest`],
          outputs: [`${mod.dirPrefix}build/reports/androidTests/connected/summary.txt`],
        });
        addNode({
          id: `${prefix}connectedCheck`,
          name: 'connectedCheck',
          module: mod.modulePath,
          group: 'Android',
          description: 'Ejecuta todas las verificaciones conectadas y pruebas instrumentadas.',
          dependsOn: [`${prefix}testDebugUnitTest`, `${prefix}connectedAndroidTest`],
          inputs: [],
          outputs: [],
        });
      }

      addNode({
        id: `${prefix}processTestResources`,
        name: 'processTestResources',
        module: mod.modulePath,
        group: 'Verification',
        description: 'Procesa los recursos en src/test/resources.',
        dependsOn: [],
        inputs: [`${mod.dirPrefix}src/test/resources`],
        outputs: [`${mod.dirPrefix}build/resources/test/`],
      });

      addNode({
        id: `${prefix}checkstyleMain`,
        name: 'checkstyleMain',
        module: mod.modulePath,
        group: 'Verification',
        description: 'Analiza estilo y convenciones de código en src/main.',
        dependsOn: [`${prefix}classes`],
        inputs: [`${mod.dirPrefix}src/main`],
        outputs: [`${mod.dirPrefix}build/reports/checkstyle/main.txt`],
      });

      addNode({
        id: `${prefix}checkstyleTest`,
        name: 'checkstyleTest',
        module: mod.modulePath,
        group: 'Verification',
        description: 'Analiza estilo de código en src/test.',
        dependsOn: [`${prefix}testClasses`],
        inputs: [`${mod.dirPrefix}src/test`],
        outputs: [`${mod.dirPrefix}build/reports/checkstyle/test.txt`],
      });

      addNode({
        id: `${prefix}jacocoTestReport`,
        name: 'jacocoTestReport',
        module: mod.modulePath,
        group: 'Verification',
        description: 'Genera el informe de cobertura de pruebas JaCoCo.',
        dependsOn: [`${prefix}test`],
        inputs: [`${mod.dirPrefix}build/reports/tests/`],
        outputs: [`${mod.dirPrefix}build/reports/jacoco/test/jacocoTestReport.xml`],
      });

      const isSpringBoot = mod.plugins.some((p) => p.id.includes('spring.boot'));
      if (isSpringBoot) {
        addNode({
          id: `${prefix}bootJar`,
          name: 'bootJar',
          module: mod.modulePath,
          group: 'Build',
          description: 'Empaqueta un executable fat-JAR de Spring Boot.',
          dependsOn: [`${prefix}classes`],
          inputs: [`${mod.dirPrefix}build/classes/`],
          outputs: [`${mod.dirPrefix}build/libs/`],
        });
        addNode({
          id: `${prefix}bootRun`,
          name: 'bootRun',
          module: mod.modulePath,
          group: 'Application',
          description: 'Arranca la aplicación Spring Boot.',
          dependsOn: [`${prefix}classes`],
          inputs: [],
          outputs: [],
        });
      }

      addNode({
        id: `${prefix}war`,
        name: 'war',
        module: mod.modulePath,
        group: 'Build',
        description: 'Empaqueta un archivo web WAR con WEB-INF.',
        dependsOn: [`${prefix}classes`],
        inputs: [`${mod.dirPrefix}build/classes/`],
        outputs: [`${mod.dirPrefix}build/libs/`],
      });

      addNode({
        id: `${prefix}javadoc`,
        name: 'javadoc',
        module: mod.modulePath,
        group: 'Documentation',
        description: 'Genera documentación HTML Javadoc para las clases principales.',
        dependsOn: [`${prefix}classes`],
        inputs: [`${mod.dirPrefix}src/main`],
        outputs: [`${mod.dirPrefix}build/docs/javadoc/index.html`],
      });

      addNode({
        id: `${prefix}sourcesJar`,
        name: 'sourcesJar',
        module: mod.modulePath,
        group: 'Build',
        description: 'Empaqueta el código fuente en un archivo -sources.jar.',
        dependsOn: [],
        inputs: [`${mod.dirPrefix}src/main`],
        outputs: [`${mod.dirPrefix}build/libs/`],
      });

      addNode({
        id: `${prefix}javadocJar`,
        name: 'javadocJar',
        module: mod.modulePath,
        group: 'Documentation',
        description: 'Empaqueta la documentación Javadoc en un archivo -javadoc.jar.',
        dependsOn: [`${prefix}javadoc`],
        inputs: [`${mod.dirPrefix}build/docs/javadoc/`],
        outputs: [`${mod.dirPrefix}build/libs/`],
      });

      addNode({
        id: `${prefix}startScripts`,
        name: 'startScripts',
        module: mod.modulePath,
        group: 'Distribution',
        description: 'Genera scripts ejecutables Unix y Windows para la aplicación.',
        dependsOn: [`${prefix}jar`],
        inputs: [`${mod.dirPrefix}build/libs/`],
        outputs: [`${mod.dirPrefix}build/scripts/`],
      });

      addNode({
        id: `${prefix}distZip`,
        name: 'distZip',
        module: mod.modulePath,
        group: 'Distribution',
        description: 'Empaqueta la distribución completa con scripts y JARs en ZIP.',
        dependsOn: [`${prefix}jar`, `${prefix}startScripts`],
        inputs: [`${mod.dirPrefix}build/libs/`],
        outputs: [`${mod.dirPrefix}build/distributions/`],
      });

      addNode({
        id: `${prefix}distTar`,
        name: 'distTar',
        module: mod.modulePath,
        group: 'Distribution',
        description: 'Genera el paquete de distribución TAR.',
        dependsOn: [`${prefix}jar`, `${prefix}startScripts`],
        inputs: [`${mod.dirPrefix}build/libs/`],
        outputs: [`${mod.dirPrefix}build/distributions/`],
      });

      addNode({
        id: `${prefix}installDist`,
        name: 'installDist',
        module: mod.modulePath,
        group: 'Distribution',
        description: 'Instala la aplicación desempaquetada en build/install/.',
        dependsOn: [`${prefix}jar`, `${prefix}startScripts`],
        inputs: [`${mod.dirPrefix}build/libs/`],
        outputs: [`${mod.dirPrefix}build/install/`],
      });

      addNode({
        id: `${prefix}generatePomFileForMavenPublication`,
        name: 'generatePomFileForMavenPublication',
        module: mod.modulePath,
        group: 'Publishing',
        description: 'Genera el descriptor Maven pom-default.xml.',
        dependsOn: [],
        inputs: [mod.buildFilePath],
        outputs: [`${mod.dirPrefix}build/publications/maven/pom-default.xml`],
      });

      addNode({
        id: `${prefix}generateMetadataFileForMavenPublication`,
        name: 'generateMetadataFileForMavenPublication',
        module: mod.modulePath,
        group: 'Publishing',
        description: 'Genera Gradle Module Metadata (module.json).',
        dependsOn: [`${prefix}jar`],
        inputs: [mod.buildFilePath],
        outputs: [`${mod.dirPrefix}build/publications/maven/module.json`],
      });

      addNode({
        id: `${prefix}publishToMavenLocal`,
        name: 'publishToMavenLocal',
        module: mod.modulePath,
        group: 'Publishing',
        description: 'Publica artefacto JAR y POM en el repositorio Maven local (~/.m2).',
        dependsOn: [
          `${prefix}jar`,
          `${prefix}generatePomFileForMavenPublication`,
          `${prefix}generateMetadataFileForMavenPublication`,
        ],
        inputs: [`${mod.dirPrefix}build/libs/`],
        outputs: [`${mod.dirPrefix}build/publications/maven/maven-local.txt`],
      });

      addNode({
        id: `${prefix}publish`,
        name: 'publish',
        module: mod.modulePath,
        group: 'Publishing',
        description: 'Publica todas las publicaciones configuradas en el repositorio.',
        dependsOn: [`${prefix}publishToMavenLocal`],
        inputs: [],
        outputs: [],
      });

      addNode({
        id: `${prefix}packageDeb`,
        name: 'packageDeb',
        module: mod.modulePath,
        group: 'Distribution',
        description: 'Compila y empaqueta un paquete instalador Debian (.deb) opcional.',
        dependsOn: isAndroid ? [`${prefix}assembleDebug`, `${prefix}jar`] : [`${prefix}jar`],
        inputs: [`${mod.dirPrefix}build/`],
        outputs: [`${mod.dirPrefix}build/outputs/deb/`],
      });

      addNode({
        id: `${prefix}deb`,
        name: 'deb',
        module: mod.modulePath,
        group: 'Distribution',
        description: 'Alias opcional para compilar el paquete Debian (.deb).',
        dependsOn: [`${prefix}packageDeb`],
        inputs: [],
        outputs: [],
      });

      addNode({
        id: `${prefix}assemble`,
        name: 'assemble',
        module: mod.modulePath,
        group: 'Build',
        description: 'Ensambla todos los artefactos distribuibles.',
        dependsOn: isAndroid ? [`${prefix}assembleDebug`] : [`${prefix}jar`],
        inputs: [],
        outputs: [],
      });

      addNode({
        id: `${prefix}build`,
        name: 'build',
        module: mod.modulePath,
        group: 'Build',
        description: 'Compila, verifica pruebas y ensambla el proyecto completo.',
        dependsOn: [`${prefix}assemble`, `${prefix}check`],
        inputs: [],
        outputs: [],
      });

      addNode({
        id: `${prefix}buildNeeded`,
        name: 'buildNeeded',
        module: mod.modulePath,
        group: 'Build',
        description: 'Compila y prueba este proyecto y todos los proyectos de los que depende.',
        dependsOn: [`${prefix}build`, ...projectDepsCompile],
        inputs: [],
        outputs: [],
      });

      addNode({
        id: `${prefix}buildDependents`,
        name: 'buildDependents',
        module: mod.modulePath,
        group: 'Build',
        description: 'Compila y prueba este proyecto y todos los proyectos dependientes.',
        dependsOn: [`${prefix}build`],
        inputs: [],
        outputs: [],
      });

      if (isApp || isAndroid) {
        addNode({
          id: `${prefix}run`,
          name: 'run',
          module: mod.modulePath,
          group: 'Application',
          description: isAndroid
            ? 'Simula el arranque de la Activity principal.'
            : 'Ejecuta la aplicación JVM usando mainClass.',
          dependsOn: [`${prefix}classes`],
          inputs: [],
          outputs: [],
        });
      }

      for (const ct of mod.customTasks) {
        addNode({
          id: `${prefix}${ct.name}`,
          name: ct.name,
          module: mod.modulePath,
          group: 'Custom',
          description: ct.description,
          dependsOn: ct.dependsOn.map((dep) =>
            dep.includes(':') ? dep : `${prefix}${dep}`
          ),
          inputs: [mod.buildFilePath],
          outputs: [],
        });
      }
    }

    // Root aggregate tasks if multi-module
    if (targetModules.length > 1 || targetModules[0]?.modulePath !== '') {
      const aggregate = (name: string, group: GradleTaskNode['group'], desc: string) => {
        const deps = targetModules
          .map((m) => `${m.modulePath}:${name}`)
          .filter((id) => nodes.some((n) => n.id === id));
        if (deps.length > 0) {
          addNode({
            id: `:${name}`,
            name,
            module: '',
            group,
            description: desc,
            dependsOn: deps,
            inputs: [],
            outputs: [],
          });
        }
      };

      aggregate('clean', 'Build', 'Limpia build/ en todos los módulos.');
      aggregate('compileJava', 'Build', 'Compila Java en todos los módulos.');
      aggregate('compileKotlin', 'Build', 'Compila Kotlin en todos los módulos.');
      aggregate('classes', 'Build', 'Prepara clases en todos los módulos.');
      aggregate('test', 'Verification', 'Ejecuta pruebas en todos los módulos.');
      aggregate('checkstyleMain', 'Verification', 'Verifica estilo en todos los módulos.');
      aggregate('jacocoTestReport', 'Verification', 'Genera reporte JaCoCo en todos los módulos.');
      aggregate('check', 'Verification', 'Verifica todos los módulos.');
      aggregate('jar', 'Build', 'Genera JARs opcionales en todos los módulos.');
      aggregate('assembleDebug', 'Android', 'Genera el APK Debug en los módulos Android.');
      aggregate('packageDeb', 'Distribution', 'Compila paquetes .deb en todos los módulos.');
      aggregate('deb', 'Distribution', 'Alias para compilar paquetes .deb.');
      aggregate('javadoc', 'Documentation', 'Genera Javadoc en todos los módulos.');
      aggregate('sourcesJar', 'Build', 'Genera sources JAR en todos los módulos.');
      aggregate('distZip', 'Distribution', 'Empaqueta distribución ZIP en todos los módulos.');
      aggregate('publishToMavenLocal', 'Publishing', 'Publica en Maven Local.');
      aggregate('publish', 'Publishing', 'Publica todos los módulos.');
      aggregate('assemble', 'Build', 'Ensambla artefactos en todos los módulos.');
      aggregate('build', 'Build', 'Compila y prueba todo el proyecto.');
      aggregate('buildNeeded', 'Build', 'Compila proyecto y dependencias.');
      aggregate('buildDependents', 'Build', 'Compila proyecto y dependientes.');
      aggregate('run', 'Application', 'Ejecuta la aplicación principal.');

      // Also include custom tasks defined in the root build.gradle(.kts)
      const rootMod = parsed.modules.find((m) => m.modulePath === '');
      if (rootMod) {
        for (const ct of rootMod.customTasks) {
          addNode({
            id: `:${ct.name}`,
            name: ct.name,
            module: '',
            group: 'Custom',
            description: ct.description,
            dependsOn: ct.dependsOn.map((dep) => (dep.includes(':') ? dep : `:${dep}`)),
            inputs: [rootMod.buildFilePath],
            outputs: [],
          });
        }
      }
    }

    // Help / Insight tasks
    addNode({
      id: ':tasks',
      name: 'tasks',
      module: '',
      group: 'Help',
      description: 'Lista todas las tareas disponibles en el proyecto.',
      dependsOn: [],
      inputs: [],
      outputs: [],
    });

    addNode({
      id: ':help',
      name: 'help',
      module: '',
      group: 'Help',
      description: 'Muestra ayuda general o detalle de una tarea con --task <nombre>.',
      dependsOn: [],
      inputs: [],
      outputs: [],
    });

    addNode({
      id: ':projects',
      name: 'projects',
      module: '',
      group: 'Help',
      description: 'Muestra la jerarquía de subproyectos configurados.',
      dependsOn: [],
      inputs: [],
      outputs: [],
    });

    addNode({
      id: ':properties',
      name: 'properties',
      module: '',
      group: 'Help',
      description: 'Lista las propiedades del proyecto y gradle.properties.',
      dependsOn: [],
      inputs: [],
      outputs: [],
    });

    addNode({
      id: ':dependencies',
      name: 'dependencies',
      module: '',
      group: 'Help',
      description: 'Muestra el árbol completo de dependencias declaradas.',
      dependsOn: [],
      inputs: [],
      outputs: [],
    });

    addNode({
      id: ':dependencyInsight',
      name: 'dependencyInsight',
      module: '',
      group: 'Help',
      description: 'Inspecciona por qué se resolvió una dependencia (--dependency <nombre>).',
      dependsOn: [],
      inputs: [],
      outputs: [],
    });

    addNode({
      id: ':buildEnvironment',
      name: 'buildEnvironment',
      module: '',
      group: 'Help',
      description: 'Muestra el entorno de compilación, plugins y DSL activo.',
      dependsOn: [],
      inputs: [],
      outputs: [],
    });

    addNode({
      id: ':outgoingVariants',
      name: 'outgoingVariants',
      module: '',
      group: 'Help',
      description: 'Lista las variantes exportables (apiElements, runtimeElements).',
      dependsOn: [],
      inputs: [],
      outputs: [],
    });

    addNode({
      id: ':components',
      name: 'components',
      module: '',
      group: 'Help',
      description: 'Lista los componentes de software declarados por los plugins.',
      dependsOn: [],
      inputs: [],
      outputs: [],
    });

    addNode({
      id: ':model',
      name: 'model',
      module: '',
      group: 'Help',
      description: 'Muestra el resumen del modelo de configuración del proyecto.',
      dependsOn: [],
      inputs: [],
      outputs: [],
    });

    // Build Setup tasks
    addNode({
      id: ':init',
      name: 'init',
      module: '',
      group: 'Build Setup',
      description: 'Inicializa la estructura base Gradle (--type java-application --dsl groovy|kotlin).',
      dependsOn: [],
      inputs: [],
      outputs: ['settings.gradle', 'build.gradle', 'gradle.properties'],
    });

    addNode({
      id: ':wrapper',
      name: 'wrapper',
      module: '',
      group: 'Build Setup',
      description: 'Genera o actualiza los archivos de Gradle Wrapper (gradlew, gradlew.bat y gradle-wrapper.properties).',
      dependsOn: [],
      inputs: [],
      outputs: ['gradle/wrapper/gradle-wrapper.properties', 'gradlew', 'gradlew.bat'],
    });

    addNode({
      id: ':updateDaemonJvm',
      name: 'updateDaemonJvm',
      module: '',
      group: 'Build Setup',
      description: 'Genera gradle/gradle-daemon-jvm.properties (--jvm-version 21).',
      dependsOn: [],
      inputs: [],
      outputs: ['gradle/gradle-daemon-jvm.properties'],
    });

    return nodes;
  }

  public parseCliCommand(
    rawCommand: string,
    defaultFlags: GradleCliFlags
  ): { requestedTasks: string[]; flags: GradleCliFlags; unknownFlags: string[] } {
    const tokens =
      rawCommand
        .trim()
        .match(/"[^"]*"|'[^']*'|\S+/g)
        ?.map((t) => t.replace(/^["']|["']$/g, '')) ?? [];

    const flags: GradleCliFlags = {
      ...defaultFlags,
      excludedTasks: [...(defaultFlags.excludedTasks ?? [])],
    };
    const requestedTasks: string[] = [];
    const unknownFlags: string[] = [];

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token === './gradlew' || token === 'gradlew' || token === 'gradle') {
        continue;
      }
      if (token === '--build-cache') flags.buildCache = true;
      else if (token === '--no-build-cache') flags.buildCache = false;
      else if (token === '--rerun-tasks') flags.rerunTasks = true;
      else if (token === '--offline') flags.offline = true;
      else if (token === '--info' || token === '-i') flags.info = true;
      else if (token === '--debug' || token === '-d') {
        flags.debug = true;
        flags.info = true;
      } else if (token === '--quiet' || token === '-q') flags.quiet = true;
      else if (token === '--warn' || token === '-w') flags.quiet = false;
      else if (token === '--stacktrace' || token === '-s' || token === '--full-stacktrace' || token === '-S') {
        flags.stacktrace = true;
      } else if (token === '--parallel') flags.parallel = true;
      else if (token === '--no-parallel') flags.parallel = false;
      else if (token === '--continue') flags.continueOnFailure = true;
      else if (token === '--dry-run' || token === '-m') flags.dryRun = true;
      else if (token === '--refresh-dependencies') flags.refreshDependencies = true;
      else if (token === '--scan') flags.scan = true;
      else if (token === '--all') flags.showAllTasks = true;
      else if (token === '--daemon' || token === '--no-daemon') {
        // Accepted standard Gradle daemon flags
      } else if (token === '--status') flags.daemonStatus = true;
      else if (token === '--stop') flags.stopDaemon = true;
      else if (token === '--version' || token === '-v') flags.showVersion = true;
      else if (token === '--help' || token === '-h' || token === '-?') flags.showHelp = true;
      else if (token.startsWith('--gradle-version=')) {
        flags.gradleVersion = token.split('=')[1];
      } else if (token === '--gradle-version' && tokens[i + 1]) {
        flags.gradleVersion = tokens[++i];
      } else if (token.startsWith('--distribution-type=')) {
        const dist = token.split('=')[1];
        if (dist === 'bin' || dist === 'all') flags.distributionType = dist;
      } else if (token === '--distribution-type' && tokens[i + 1]) {
        const dist = tokens[++i];
        if (dist === 'bin' || dist === 'all') flags.distributionType = dist;
      } else if (token === '-x' || token === '--exclude-task') {
        if (tokens[i + 1]) flags.excludedTasks!.push(tokens[++i]);
      } else if (token.startsWith('--exclude-task=')) {
        flags.excludedTasks!.push(token.split('=')[1]);
      } else if (token === '--task' && tokens[i + 1]) {
        flags.taskDetailTarget = tokens[++i];
      } else if (token.startsWith('--task=')) {
        flags.taskDetailTarget = token.split('=')[1];
      } else if (token === '--tests' && tokens[i + 1]) {
        flags.testFilter = tokens[++i];
      } else if (token.startsWith('--tests=')) {
        flags.testFilter = token.split('=')[1];
      } else if (token === '--dependency' && tokens[i + 1]) {
        flags.dependencyInsightTarget = tokens[++i];
      } else if (token.startsWith('--dependency=')) {
        flags.dependencyInsightTarget = token.split('=')[1];
      } else if (token === '--configuration' && tokens[i + 1]) {
        flags.configurationFilter = tokens[++i];
      } else if (token.startsWith('--configuration=')) {
        flags.configurationFilter = token.split('=')[1];
      } else if (token === '--args' && tokens[i + 1]) {
        flags.appArgs = tokens[++i];
      } else if (token.startsWith('--args=')) {
        flags.appArgs = token.slice('--args='.length);
      } else if (token === '--type' && tokens[i + 1]) {
        flags.initType = tokens[++i];
      } else if (token.startsWith('--type=')) {
        flags.initType = token.split('=')[1];
      } else if (token === '--dsl' && tokens[i + 1]) {
        const dslVal = tokens[++i];
        if (dslVal === 'groovy' || dslVal === 'kotlin') flags.initDsl = dslVal;
      } else if (token.startsWith('--dsl=')) {
        const dslVal = token.split('=')[1];
        if (dslVal === 'groovy' || dslVal === 'kotlin') flags.initDsl = dslVal;
      } else if (token === '--jvm-version' && tokens[i + 1]) {
        flags.jvmVersion = Number(tokens[++i]) || 21;
      } else if (token.startsWith('--jvm-version=')) {
        flags.jvmVersion = Number(token.split('=')[1]) || 21;
      } else if (token.startsWith('-')) unknownFlags.push(token);
      else requestedTasks.push(token);
    }

    if (
      requestedTasks.length === 0 &&
      !flags.showVersion &&
      !flags.showHelp &&
      !flags.daemonStatus &&
      !flags.stopDaemon
    ) {
      requestedTasks.push('build');
    }

    return { requestedTasks, flags, unknownFlags };
  }

  public async executeBuild(
    files: ProjectFile[],
    rawCommand: string,
    defaultFlags: GradleCliFlags
  ): Promise<BuildRunResult> {
    const runStart = performance.now();
    const { requestedTasks, flags, unknownFlags } = this.parseCliCommand(
      rawCommand,
      defaultFlags
    );

    const logs: LogEntry[] = [];
    const diagnostics: Diagnostic[] = [];
    const taskRecords: TaskExecutionRecord[] = [];
    const artifacts: BuildArtifact[] = [];
    const testResults: TestCaseResult[] = [];
    const programOutput: string[] = [];
    const generatedFiles: ProjectFile[] = [];

    const addLog = (level: LogEntry['level'], text: string) => {
      if (flags.quiet && (level === 'LIFECYCLE' || level === 'INFO')) {
        return;
      }
      logs.push({
        id: `${logs.length}-${Math.random().toString(36).slice(2, 7)}`,
        level,
        text,
        timestampMs: Math.round(performance.now() - runStart),
      });
    };

    const parsed = this.parseProject(files);

    // Handle `--help` / `-h` / `-?`
    if (flags.showHelp) {
      addLog('OUTPUT', 'USAGE: ./gradlew [option...] [task...]');
      addLog('OUTPUT', '');
      addLog('OUTPUT', 'Opciones principales soportadas:');
      addLog('OUTPUT', '  -h, -?, --help               Muestra este mensaje de ayuda.');
      addLog('OUTPUT', '  -v, --version                Muestra versión de Gradle y JVM.');
      addLog('OUTPUT', '  --status                     Muestra el estado de los daemons Gradle.');
      addLog('OUTPUT', '  --stop                       Detiene todos los daemons activos y limpia caché.');
      addLog('OUTPUT', '  -m, --dry-run                Ejecuta en seco (muestra orden DAG sin compilar).');
      addLog('OUTPUT', '  -x, --exclude-task <tarea>   Excluye una tarea del grafo (ej. -x test).');
      addLog('OUTPUT', '  --build-cache / --no-build-cache  Habilita o deshabilita el caché local.');
      addLog('OUTPUT', '  --rerun-tasks                Ignora UP-TO-DATE / caché y re-ejecuta todo.');
      addLog('OUTPUT', '  --refresh-dependencies       Refresca la resolución de dependencias.');
      addLog('OUTPUT', '  --offline                    Ejecuta en modo sin conexión.');
      addLog('OUTPUT', '  --parallel / --no-parallel   Ejecuta subproyectos en paralelo.');
      addLog('OUTPUT', '  --continue                   Continúa tras fallos en tareas independientes.');
      addLog('OUTPUT', '  -i, --info / -d, --debug / -q, --quiet   Nivel de detalle de logs.');
      addLog('OUTPUT', '  -s, --stacktrace             Muestra trazas completas en errores.');
      addLog('OUTPUT', '  --scan                       Genera informe Build Scan en build/reports/.');
      addLog('OUTPUT', '  --tests <patron>             Filtra pruebas en :test.');
      addLog('OUTPUT', '  --args "<argumentos>"        Pasa argumentos a main() en :run.');
      return {
        id: `build-${Date.now()}`,
        command: rawCommand,
        requestedTasks,
        flags,
        success: true,
        startedAt: Date.now(),
        totalDurationMs: 4,
        tasks: [],
        diagnostics: [],
        logs,
        artifacts: [],
        testResults: [],
        programOutput: [],
        dependencyTree: this.buildDependencyTree(parsed),
      };
    }

    // Handle `--status` and `--stop`
    if (flags.daemonStatus) {
      addLog('OUTPUT', '   PID STATUS   INFO');
      addLog('OUTPUT', `  4812 IDLE     Gradle Studio Worker · Java ${parsed.modules[0]?.javaVersion ?? 21} · Caché: ${this.buildCache.size} entradas`);
      return {
        id: `build-${Date.now()}`,
        command: rawCommand,
        requestedTasks,
        flags,
        success: true,
        startedAt: Date.now(),
        totalDurationMs: 3,
        tasks: [],
        diagnostics: [],
        logs,
        artifacts: [],
        testResults: [],
        programOutput: [],
        dependencyTree: this.buildDependencyTree(parsed),
      };
    }

    if (flags.stopDaemon) {
      this.clearCache();
      addLog('OUTPUT', 'Stopping Daemon(s)');
      addLog('OUTPUT', '1 Daemon stopped (caché de sesión reiniciada).');
      return {
        id: `build-${Date.now()}`,
        command: rawCommand,
        requestedTasks,
        flags,
        success: true,
        startedAt: Date.now(),
        totalDurationMs: 5,
        tasks: [],
        diagnostics: [],
        logs,
        artifacts: [],
        testResults: [],
        programOutput: [],
        dependencyTree: this.buildDependencyTree(parsed),
      };
    }

    // Handle `--version` / `-v`
    if (flags.showVersion) {
      const wrapperProps = files.find(
        (f) => f.path === 'gradle/wrapper/gradle-wrapper.properties'
      );
      const distMatch = wrapperProps?.content.match(/gradle-([0-9.]+)-(?:bin|all)\.zip/);
      const activeGradleVer = distMatch?.[1] ?? '8.11.1';
      const activeJava = parsed.modules[0]?.javaVersion ?? 21;
      const dslLabel =
        parsed.modules.some((m) => m.dsl === 'kotlin') ? 'Kotlin 2.0.21' : 'Groovy 3.0.22';

      addLog('OUTPUT', '');
      addLog('OUTPUT', `------------------------------------------------------------`);
      addLog('OUTPUT', `Gradle ${activeGradleVer}`);
      addLog('OUTPUT', `------------------------------------------------------------`);
      addLog('OUTPUT', '');
      addLog('OUTPUT', `Wrapper activo: ${wrapperProps ? 'gradle/wrapper/gradle-wrapper.properties' : 'Integrado (Gradle Studio)'}`);
      addLog('OUTPUT', `DSL / Script:   ${dslLabel}`);
      addLog('OUTPUT', `JVM Toolchain:  Java ${activeJava}`);
      addLog('OUTPUT', `Proyecto raíz:  ${parsed.rootProjectName}`);

      return {
        id: `build-${Date.now()}`,
        command: rawCommand,
        requestedTasks,
        flags,
        success: true,
        startedAt: Date.now(),
        totalDurationMs: Math.max(4, Math.round(performance.now() - runStart)),
        tasks: [],
        diagnostics: [],
        logs,
        artifacts: [],
        testResults: [],
        programOutput: [],
        dependencyTree: this.buildDependencyTree(parsed),
      };
    }

    if (flags.refreshDependencies) {
      this.clearCache();
    }

    addLog('LIFECYCLE', `> Configure project`);

    if (unknownFlags.length > 0) {
      addLog('WARN', `Opciones no reconocidas ignoradas: ${unknownFlags.join(', ')}`);
    }

    diagnostics.push(...parsed.settingsErrors);
    for (const mod of parsed.modules) {
      diagnostics.push(...mod.configErrors);
    }

    // Apply gradle.properties cache flag if not overridden
    if (parsed.properties['org.gradle.caching'] === 'true' && defaultFlags.buildCache) {
      flags.buildCache = true;
    }

    if (flags.info) {
      addLog(
        'INFO',
        `Proyecto raíz '${parsed.rootProjectName}' · Módulos: ${
          parsed.includedModules.length > 0 ? parsed.includedModules.join(', ') : ':root'
        }`
      );
      addLog(
        'INFO',
        `Opciones activas: cache=${flags.buildCache} rerun=${flags.rerunTasks} parallel=${flags.parallel} offline=${flags.offline}`
      );
    }

    const configErrors = diagnostics.filter((d) => d.severity === 'error');
    if (configErrors.length > 0) {
      for (const err of configErrors) {
        addLog('ERROR', `e: ${err.file}:${err.line}:${err.column}: ${err.message}`);
      }
      addLog('ERROR', 'FAILURE: Build failed with an exception.');
      addLog('ERROR', `* What went wrong:\nA problem occurred evaluating project '${parsed.rootProjectName}'.`);
      return {
        id: `build-${Date.now()}`,
        command: rawCommand,
        requestedTasks,
        flags,
        success: false,
        startedAt: Date.now(),
        totalDurationMs: Math.max(8, Math.round(performance.now() - runStart)),
        tasks: [],
        diagnostics,
        logs,
        artifacts: [],
        testResults: [],
        programOutput: [],
        dependencyTree: this.buildDependencyTree(parsed),
      };
    }

    const graph = this.buildTaskGraph(parsed, files);
    const nodeMap = new Map<string, GradleTaskNode>(graph.map((n) => [n.id, n]));

    // Resolve requested task IDs (e.g. "build" -> ":build", ":app:test" -> ":app:test")
    const resolvedTargets: string[] = [];
    for (const req of requestedTasks) {
      const normalized = req.startsWith(':') ? req : `:${req}`;
      if (nodeMap.has(normalized)) {
        resolvedTargets.push(normalized);
      } else {
        // Fallback match by task name
        const matched = graph.find((n) => n.name === req);
        if (matched) {
          resolvedTargets.push(matched.id);
        } else {
          addLog('ERROR', `FAILURE: Task '${req}' not found in root project '${parsed.rootProjectName}'.`);
          return {
            id: `build-${Date.now()}`,
            command: rawCommand,
            requestedTasks,
            flags,
            success: false,
            startedAt: Date.now(),
            totalDurationMs: Math.max(6, Math.round(performance.now() - runStart)),
            tasks: [],
            diagnostics: [
              {
                severity: 'error',
                file: 'build.gradle',
                line: 1,
                column: 1,
                message: `La tarea '${req}' no existe en el proyecto '${parsed.rootProjectName}'. Ejecuta './gradlew tasks' para ver las disponibles.`,
                source: 'gradle',
              },
            ],
            logs,
            artifacts: [],
            testResults: [],
            programOutput: [],
            dependencyTree: this.buildDependencyTree(parsed),
          };
        }
      }
    }

    // Topological execution order with cycle detection
    const executionOrder: GradleTaskNode[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();
    let cycleError: string | null = null;

    const excludedSet = new Set(
      (flags.excludedTasks ?? []).map((t) => (t.startsWith(':') ? t : `:${t}`))
    );

    const visit = (taskId: string) => {
      if (cycleError || visited.has(taskId)) return;
      if (excludedSet.has(taskId)) return;
      const shortName = `:${taskId.split(':').pop()}`;
      if (excludedSet.has(shortName)) return;

      if (visiting.has(taskId)) {
        cycleError = `Dependencia circular detectada en la tarea '${taskId}'.`;
        return;
      }
      visiting.add(taskId);
      const node = nodeMap.get(taskId);
      if (node) {
        for (const depId of node.dependsOn) {
          if (nodeMap.has(depId)) visit(depId);
        }
        visited.add(taskId);
        executionOrder.push(node);
      }
      visiting.delete(taskId);
    };

    for (const targetId of resolvedTargets) {
      visit(targetId);
    }

    if (cycleError) {
      addLog('ERROR', `FAILURE: ${cycleError}`);
      return {
        id: `build-${Date.now()}`,
        command: rawCommand,
        requestedTasks,
        flags,
        success: false,
        startedAt: Date.now(),
        totalDurationMs: Math.max(5, Math.round(performance.now() - runStart)),
        tasks: [],
        diagnostics: [
          {
            severity: 'error',
            file: 'build.gradle',
            line: 1,
            column: 1,
            message: cycleError,
            source: 'gradle',
          },
        ],
        logs,
        artifacts: [],
        testResults: [],
        programOutput: [],
        dependencyTree: this.buildDependencyTree(parsed),
      };
    }

    // Per-module compiled state during this build
    const compiledByModule = new Map<string, CompiledClassInfo[]>();
    let buildFailed = false;
    const dependencyTree = this.buildDependencyTree(parsed);

    for (const task of executionOrder) {
      if (flags.dryRun) {
        addLog('LIFECYCLE', `${task.id} SKIPPED`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'SKIPPED',
          durationMs: 0,
          startOffsetMs: Math.round(performance.now() - runStart),
          cacheKey: 'dry-run',
          reason: 'Simulación --dry-run (-m)',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (buildFailed && !flags.continueOnFailure) {
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'SKIPPED',
          durationMs: 0,
          startOffsetMs: Math.round(performance.now() - runStart),
          cacheKey: '-',
          reason: 'Omitida por fallo previo',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      const taskStart = performance.now();
      const startOffsetMs = Math.round(taskStart - runStart);
      const mod =
        parsed.modules.find((m) => m.modulePath === task.module) ?? parsed.modules[0];

      // Compute deterministic input hash (including upstream project(':...') modules)
      const modFiles = files.filter((f) =>
        task.module ? f.path.startsWith(mod.dirPrefix) : true
      );
      const upstreamProjectPaths = (mod?.dependencies ?? [])
        .filter((d) => d.projectPath)
        .map((d) => d.projectPath!);
      const upstreamFiles = upstreamProjectPaths.flatMap((upPath) => {
        const upMod = parsed.modules.find((m) => m.modulePath === upPath);
        if (!upMod) return [];
        return files.filter((f) => f.path.startsWith(upMod.dirPrefix));
      });
      const inputFingerprint = JSON.stringify({
        taskId: task.id,
        files: modFiles.map((f) => `${f.path}:${fnv1aHash(f.content)}`),
        upstream: upstreamFiles.map((f) => `${f.path}:${fnv1aHash(f.content)}`),
        javaVersion: mod?.javaVersion,
        deps: mod?.dependencies.map((d) => d.raw),
      });
      const cacheKey = fnv1aHash(inputFingerprint);

      // Handle :clean
      if (task.name === 'clean') {
        const matchPrefix = task.module ? `${task.module}:` : ':';
        for (const key of [...this.buildDirectoryArtifacts.keys()]) {
          if (task.module ? key.startsWith(matchPrefix) : key.indexOf(':', 1) === -1) {
            this.buildDirectoryArtifacts.delete(key);
          }
        }
        for (const key of [...this.lastWorkspaceHashes.keys()]) {
          if (task.module ? key.startsWith(matchPrefix) : key.indexOf(':', 1) === -1) {
            this.lastWorkspaceHashes.delete(key);
          }
        }
        const dur = Math.max(4, Math.round(performance.now() - taskStart));
        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (flags.info) addLog('INFO', `Eliminado directorio ${mod?.dirPrefix ?? ''}build/`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: dur,
          startOffsetMs,
          cacheKey,
          reason: 'Limpieza de artefactos y estado local',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Handle :tasks
      if (task.name === 'tasks') {
        addLog('LIFECYCLE', `> Task ${task.id}`);
        addLog('OUTPUT', `------------------------------------------------------------`);
        addLog('OUTPUT', `Tasks runnable from root project '${parsed.rootProjectName}'`);
        addLog('OUTPUT', `------------------------------------------------------------`);
        const groupsToShow: Array<GradleTaskNode['group']> = flags.showAllTasks
          ? [
              'Application',
              'Build',
              'Verification',
              'Distribution',
              'Publishing',
              'Documentation',
              'Android',
              'Build Setup',
              'Custom',
              'Help',
            ]
          : ['Application', 'Build', 'Verification', 'Build Setup', 'Help', 'Custom'];

        for (const group of groupsToShow) {
          const groupTasks = graph.filter((g) => g.group === group);
          if (groupTasks.length === 0) continue;
          addLog('OUTPUT', `\n${group} tasks`);
          for (const gt of groupTasks) {
            addLog('OUTPUT', `  ${gt.id.padEnd(36, ' ')} - ${gt.description}`);
          }
        }
        if (!flags.showAllTasks) {
          addLog('OUTPUT', `\nUsa './gradlew tasks --all' para ver todas las tareas (Distribution, Publishing, Documentation).`);
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 6,
          startOffsetMs,
          cacheKey,
          reason: 'Listado de tareas',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Handle :help
      if (task.name === 'help') {
        addLog('LIFECYCLE', `> Task ${task.id}`);
        const targetName = flags.taskDetailTarget;
        if (targetName) {
          const found =
            nodeMap.get(targetName.startsWith(':') ? targetName : `:${targetName}`) ??
            graph.find((g) => g.name === targetName);
          if (found) {
            addLog('OUTPUT', `Detailed task information for ${found.id}`);
            addLog('OUTPUT', `  Path:        ${found.id}`);
            addLog('OUTPUT', `  Group:       ${found.group}`);
            addLog('OUTPUT', `  Description: ${found.description}`);
            addLog('OUTPUT', `  DependsOn:   ${found.dependsOn.join(', ') || '(ninguna)'}`);
            addLog('OUTPUT', `  Inputs:      ${found.inputs.join(', ') || '(ninguno)'}`);
            addLog('OUTPUT', `  Outputs:     ${found.outputs.join(', ') || '(ninguno)'}`);
          } else {
            addLog('WARN', `No se encontró la tarea '${targetName}'.`);
          }
        } else {
          addLog('OUTPUT', `Welcome to Gradle (${parsed.rootProjectName}).`);
          addLog('OUTPUT', `Para ver la ayuda de una tarea específica: ./gradlew help --task <tarea>`);
          addLog('OUTPUT', `Para listar todas las tareas: ./gradlew tasks --all`);
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 4,
          startOffsetMs,
          cacheKey,
          reason: 'Ayuda de Gradle',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Handle :projects
      if (task.name === 'projects') {
        addLog('LIFECYCLE', `> Task ${task.id}`);
        addLog('OUTPUT', `------------------------------------------------------------`);
        addLog('OUTPUT', `Root project '${parsed.rootProjectName}'`);
        addLog('OUTPUT', `------------------------------------------------------------`);
        if (parsed.includedModules.length === 0) {
          addLog('OUTPUT', 'No sub-projects');
        } else {
          parsed.includedModules.forEach((m, idx) => {
            const prefixChar = idx === parsed.includedModules.length - 1 ? '\\---' : '+---';
            addLog('OUTPUT', `${prefixChar} Project '${m}'`);
          });
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 4,
          startOffsetMs,
          cacheKey,
          reason: 'Listado de proyectos y módulos',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Handle :properties
      if (task.name === 'properties') {
        addLog('LIFECYCLE', `> Task ${task.id}`);
        addLog('OUTPUT', `name: ${parsed.rootProjectName}`);
        addLog('OUTPUT', `group: ${parsed.modules[0]?.group ?? 'com.ejemplo'}`);
        addLog('OUTPUT', `version: ${parsed.modules[0]?.version ?? '1.0.0'}`);
        addLog('OUTPUT', `javaToolchain: Java ${parsed.modules[0]?.javaVersion ?? 21}`);
        addLog('OUTPUT', `buildDir: build/`);
        for (const [k, v] of Object.entries(parsed.properties)) {
          addLog('OUTPUT', `${k}: ${v}`);
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 4,
          startOffsetMs,
          cacheKey,
          reason: 'Propiedades del proyecto',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Handle :dependencies
      if (task.name === 'dependencies') {
        addLog('LIFECYCLE', `> Task ${task.id}`);
        for (const rootNode of dependencyTree) {
          addLog('OUTPUT', `${rootNode.label}`);
          const scopes = flags.configurationFilter
            ? rootNode.children.filter((s) => s.label === flags.configurationFilter)
            : rootNode.children;
          for (const scopeNode of scopes) {
            addLog('OUTPUT', `+--- ${scopeNode.label}`);
            for (const depNode of scopeNode.children) {
              addLog('OUTPUT', `|    +--- ${depNode.label}`);
            }
          }
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 8,
          startOffsetMs,
          cacheKey,
          reason: 'Resolución del grafo de dependencias',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Handle :dependencyInsight
      if (task.name === 'dependencyInsight') {
        addLog('LIFECYCLE', `> Task ${task.id}`);
        const target = (flags.dependencyInsightTarget ?? '').toLowerCase();
        if (!target) {
          addLog('OUTPUT', `Especifica una dependencia con --dependency <nombre>, ej: ./gradlew dependencyInsight --dependency junit`);
        } else {
          let matches = 0;
          for (const m of parsed.modules) {
            for (const dep of m.dependencies) {
              if (dep.raw.toLowerCase().includes(target)) {
                matches++;
                addLog(
                  'OUTPUT',
                  `${dep.group ?? ''}:${dep.artifact ?? dep.projectPath}:${dep.version ?? ''}`
                );
                addLog('OUTPUT', `   variant "${dep.scope}" en módulo ${m.modulePath || ':root'}`);
              }
            }
          }
          if (matches === 0) {
            addLog('OUTPUT', `No se encontraron dependencias que coincidan con '${target}'.`);
          }
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 6,
          startOffsetMs,
          cacheKey,
          reason: 'Análisis de dependencia',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Handle :buildEnvironment / :outgoingVariants / :components / :model
      if (task.name === 'buildEnvironment') {
        addLog('LIFECYCLE', `> Task ${task.id}`);
        for (const m of parsed.modules) {
          addLog('OUTPUT', `Módulo ${m.modulePath || ':root'} (${m.buildFilePath})`);
          addLog('OUTPUT', `  DSL: ${m.dsl} | Java ${m.javaVersion}`);
          for (const p of m.plugins) {
            addLog('OUTPUT', `  +--- plugin ${p.id}${p.version ? `:${p.version}` : ''}`);
          }
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 4,
          startOffsetMs,
          cacheKey,
          reason: 'Entorno de compilación',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'outgoingVariants') {
        addLog('LIFECYCLE', `> Task ${task.id}`);
        for (const m of parsed.modules) {
          addLog('OUTPUT', `Module ${m.modulePath || ':root'}`);
          addLog('OUTPUT', `  Variant apiElements (org.gradle.category=library, org.gradle.usage=java-api)`);
          addLog('OUTPUT', `  Variant runtimeElements (org.gradle.category=library, org.gradle.usage=java-runtime)`);
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 4,
          startOffsetMs,
          cacheKey,
          reason: 'Variantes exportables del proyecto',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'components' || task.name === 'model') {
        addLog('LIFECYCLE', `> Task ${task.id}`);
        for (const m of parsed.modules) {
          addLog('OUTPUT', `SoftwareComponent '${m.androidConfig ? 'android' : 'java'}' en ${m.modulePath || ':root'}`);
          addLog('OUTPUT', `  SourceSets: main (Java ${m.javaVersion}), test`);
          addLog('OUTPUT', `  Repositories: ${m.repositories.join(', ') || 'none'}`);
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 4,
          startOffsetMs,
          cacheKey,
          reason: `Inspección ${task.name}`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Handle :init
      if (task.name === 'init') {
        const dsl = flags.initDsl ?? 'groovy';
        const initType = flags.initType ?? 'java-application';
        addLog('LIFECYCLE', `> Task ${task.id}`);
        addLog('OUTPUT', `Proyecto verificado/inicializado con tipo '${initType}' y DSL '${dsl}'.`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 8,
          startOffsetMs,
          cacheKey,
          reason: `Inicialización ${initType} (${dsl})`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Handle :updateDaemonJvm
      if (task.name === 'updateDaemonJvm') {
        const jvmVer = flags.jvmVersion ?? parsed.modules[0]?.javaVersion ?? 21;
        const daemonProps = `# Configurado por ./gradlew updateDaemonJvm
toolchainVersion=${jvmVer}
`;
        generatedFiles.push({
          path: 'gradle/gradle-daemon-jvm.properties',
          language: 'properties',
          content: daemonProps,
        });
        addLog('LIFECYCLE', `> Task ${task.id}`);
        addLog('OUTPUT', `Archivo gradle/gradle-daemon-jvm.properties actualizado a Java ${jvmVer}.`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 6,
          startOffsetMs,
          cacheKey,
          reason: `Daemon JVM fijado a Java ${jvmVer}`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Handle :wrapper
      if (task.name === 'wrapper') {
        const gradleVer = flags.gradleVersion ?? '8.11.1';
        const distType = flags.distributionType ?? 'bin';
        const wrapperPropsContent = `distributionBase=GRADLE_USER_HOME
distributionPath=wrapper/dists
distributionUrl=https\\://services.gradle.org/distributions/gradle-${gradleVer}-${distType}.zip
networkTimeout=10000
validateDistributionUrl=true
zipStoreBase=GRADLE_USER_HOME
zipStorePath=wrapper/dists
`;
        const gradlewSh = `#!/bin/sh
# Gradle Wrapper (${parsed.rootProjectName}) -> Gradle ${gradleVer}
if [ -f "gradle/wrapper/gradle-wrapper.jar" ]; then
  exec java -Xmx64m -Xms64m -jar "gradle/wrapper/gradle-wrapper.jar" "$@"
elif command -v gradle >/dev/null 2>&1; then
  exec gradle "$@"
else
  echo "Error: No se encontró gradle-wrapper.jar ni 'gradle' en PATH. Ejecuta 'gradle wrapper' para descargar el JAR del wrapper." >&2
  exit 1
fi
`;
        const gradlewBat = `@rem Gradle Wrapper (${parsed.rootProjectName}) -> Gradle ${gradleVer}
@echo off
if exist "gradle\\wrapper\\gradle-wrapper.jar" (
  java -Xmx64m -Xms64m -jar "gradle\\wrapper\\gradle-wrapper.jar" %*
) else (
  gradle %*
)
`;
        generatedFiles.push(
          {
            path: 'gradle/wrapper/gradle-wrapper.properties',
            language: 'properties',
            content: wrapperPropsContent,
          },
          {
            path: 'gradlew',
            language: 'text',
            content: gradlewSh,
          },
          {
            path: 'gradlew.bat',
            language: 'text',
            content: gradlewBat,
          }
        );

        addLog('LIFECYCLE', `> Task ${task.id}`);
        addLog('OUTPUT', `Gradle Wrapper configurado para Gradle ${gradleVer} (${distType}).`);
        addLog('OUTPUT', `Actualizados: gradle/wrapper/gradle-wrapper.properties, gradlew, gradlew.bat`);

        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 11,
          startOffsetMs,
          cacheKey,
          reason: `Wrapper actualizado a Gradle ${gradleVer}-${distType}`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Check Incremental UP-TO-DATE / Build Cache FROM-CACHE
      const cacheable = [
        'compileJava',
        'compileKotlin',
        'processResources',
        'compileTestJava',
        'test',
        'jar',
        'assembleDebug',
      ].includes(task.name);

      if (cacheable && !flags.rerunTasks) {
        const lastKey = this.lastWorkspaceHashes.get(task.id);
        const hasOutputs = this.buildDirectoryArtifacts.has(`${task.id}`);
        if (lastKey === cacheKey && hasOutputs) {
          const cachedOutputs = this.buildDirectoryArtifacts.get(task.id) ?? [];
          artifacts.push(...cachedOutputs);
          const cachedEntry = this.buildCache.get(cacheKey);
          if (cachedEntry) {
            if (cachedEntry.compiledClasses.length > 0) {
              const existing = compiledByModule.get(task.module) ?? [];
              compiledByModule.set(task.module, [...existing, ...cachedEntry.compiledClasses]);
            }
            if (cachedEntry.testResults.length > 0) {
              testResults.push(...cachedEntry.testResults);
            }
          }

          addLog('LIFECYCLE', `> Task ${task.id} UP-TO-DATE`);
          if (flags.info) addLog('INFO', `Task ${task.id} is up-to-date (hash ${cacheKey}).`);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'UP-TO-DATE',
            durationMs: 2,
            startOffsetMs,
            cacheKey,
            reason: 'Entradas y salidas sin cambios desde la última compilación',
            dependsOn: task.dependsOn,
          });
          continue;
        }

        if (flags.buildCache && this.buildCache.has(cacheKey)) {
          const cached = this.buildCache.get(cacheKey)!;
          artifacts.push(...cached.artifacts);
          this.buildDirectoryArtifacts.set(task.id, cached.artifacts);
          this.lastWorkspaceHashes.set(task.id, cacheKey);
          if (cached.compiledClasses.length > 0) {
            const existing = compiledByModule.get(task.module) ?? [];
            compiledByModule.set(task.module, [...existing, ...cached.compiledClasses]);
          }
          if (cached.testResults.length > 0) {
            testResults.push(...cached.testResults);
          }

          addLog('LIFECYCLE', `> Task ${task.id} FROM-CACHE`);
          if (flags.info) addLog('INFO', `Restaurado desde Build Cache local (clave ${cacheKey}).`);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'FROM-CACHE',
            durationMs: 4,
            startOffsetMs,
            cacheKey,
            reason: `Recuperado desde caché de Gradle (${cacheKey})`,
            dependsOn: task.dependsOn,
          });
          continue;
        }
      }

      // Execute task logic
      if (task.name === 'compileJava' || task.name === 'compileKotlin') {
        const mainSources = this.findModuleMainSources(
          files,
          mod,
          task.name === 'compileKotlin'
        );

        if (mainSources.length === 0) {
          addLog('LIFECYCLE', `> Task ${task.id} NO-SOURCE`);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'NO-SOURCE',
            durationMs: 1,
            startOffsetMs,
            cacheKey,
            reason: 'Sin archivos fuente en src/main ni src/',
            dependsOn: task.dependsOn,
          });
          continue;
        }

        // Gather upstream compiled classes from project(':...') dependencies
        const upstreamClasses: CompiledClassInfo[] = [];
        for (const dep of mod.dependencies) {
          if (dep.projectPath) {
            upstreamClasses.push(...(compiledByModule.get(dep.projectPath) ?? []));
          }
        }

        const compiled = compileSources(
          mainSources,
          task.module,
          mod.javaVersion,
          mod.dependencies,
          upstreamClasses,
          false
        );

        diagnostics.push(...compiled.diagnostics);
        const errors = compiled.diagnostics.filter((d) => d.severity === 'error');

        if (errors.length > 0) {
          buildFailed = true;
          addLog('LIFECYCLE', `> Task ${task.id} FAILED`);
          for (const err of errors) {
            addLog('ERROR', `e: ${err.file}:${err.line}:${err.column}: ${err.message}`);
          }
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'FAILED',
            durationMs: Math.max(8, Math.round(performance.now() - taskStart)),
            startOffsetMs,
            cacheKey,
            reason: `${errors.length} error(es) de compilación`,
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const taskArtifacts: BuildArtifact[] = compiled.classes.map((cls) => {
          const disasm = generateClassDisassembly(cls);
          const relClassPath = `${mod.dirPrefix}build/classes/${
            task.name === 'compileKotlin' ? 'kotlin' : 'java'
          }/main/${cls.fqcn.replace(/\./g, '/')}.class`;
          return {
            path: relClassPath,
            kind: 'class',
            sizeBytes: new Blob([disasm]).size + 128,
            content: disasm,
          };
        });

        compiledByModule.set(
          task.module,
          this.mergeCompiledClasses(
            compiledByModule.get(task.module) ?? [],
            compiled.classes
          )
        );
        artifacts.push(...taskArtifacts);
        this.buildDirectoryArtifacts.set(task.id, taskArtifacts);
        this.lastWorkspaceHashes.set(task.id, cacheKey);
        this.buildCache.set(cacheKey, {
          cacheKey,
          artifacts: taskArtifacts,
          testResults: [],
          compiledClasses: compiled.classes,
          timestamp: Date.now(),
        });

        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (flags.info) {
          addLog(
            'INFO',
            `Compiladas ${compiled.classes.length} clase(s) con objetivo Java ${mod.javaVersion}.`
          );
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: Math.max(14, Math.round(performance.now() - taskStart)),
          startOffsetMs,
          cacheKey,
          reason: `${compiled.classes.length} clase(s) compilada(s)`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'processResources') {
        const resPrefix = `${mod.dirPrefix}src/main/resources/`;
        const androidResPrefix = `${mod.dirPrefix}src/main/res/`;
        const resFiles = files.filter(
          (f) => f.path.startsWith(resPrefix) || f.path.startsWith(androidResPrefix)
        );
        if (resFiles.length === 0) {
          addLog('LIFECYCLE', `> Task ${task.id} NO-SOURCE`);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'NO-SOURCE',
            durationMs: 1,
            startOffsetMs,
            cacheKey,
            reason: 'Sin archivos en src/main/resources',
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const resArtifacts: BuildArtifact[] = resFiles.map((f) => {
          const relName = f.path.startsWith(resPrefix)
            ? f.path.slice(resPrefix.length)
            : `res/${f.path.slice(androidResPrefix.length)}`;
          return {
            path: `${mod.dirPrefix}build/resources/main/${relName}`,
            kind: 'resource',
            sizeBytes: new Blob([f.content]).size,
            content: f.content,
          };
        });
        artifacts.push(...resArtifacts);
        this.buildDirectoryArtifacts.set(task.id, resArtifacts);
        this.lastWorkspaceHashes.set(task.id, cacheKey);

        addLog('LIFECYCLE', `> Task ${task.id}`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 6,
          startOffsetMs,
          cacheKey,
          reason: `${resArtifacts.length} recurso(s) procesado(s)`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'compileTestJava') {
        const testSources = this.findModuleTestSources(files, mod);

        if (testSources.length === 0) {
          addLog('LIFECYCLE', `> Task ${task.id} NO-SOURCE`);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'NO-SOURCE',
            durationMs: 1,
            startOffsetMs,
            cacheKey,
            reason: 'Sin archivos de prueba en src/test',
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const mainClasses = compiledByModule.get(task.module) ?? [];
        const upstreamClasses: CompiledClassInfo[] = [...mainClasses];
        for (const dep of mod.dependencies) {
          if (dep.projectPath) {
            upstreamClasses.push(...(compiledByModule.get(dep.projectPath) ?? []));
          }
        }

        const compiled = compileSources(
          testSources,
          task.module,
          mod.javaVersion,
          mod.dependencies,
          upstreamClasses,
          true
        );

        diagnostics.push(...compiled.diagnostics);
        const errors = compiled.diagnostics.filter((d) => d.severity === 'error');
        if (errors.length > 0) {
          buildFailed = true;
          addLog('LIFECYCLE', `> Task ${task.id} FAILED`);
          for (const err of errors) {
            addLog('ERROR', `e: ${err.file}:${err.line}:${err.column}: ${err.message}`);
          }
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'FAILED',
            durationMs: 9,
            startOffsetMs,
            cacheKey,
            reason: `${errors.length} error(es) en pruebas`,
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const testArtifacts: BuildArtifact[] = compiled.classes.map((cls) => ({
          path: `${mod.dirPrefix}build/classes/test/${cls.fqcn.replace(/\./g, '/')}.class`,
          kind: 'class',
          sizeBytes: 256,
          content: generateClassDisassembly(cls),
        }));

        compiledByModule.set(`${task.module}:test`, compiled.classes);
        artifacts.push(...testArtifacts);
        this.buildDirectoryArtifacts.set(task.id, testArtifacts);
        this.lastWorkspaceHashes.set(task.id, cacheKey);
        this.buildCache.set(cacheKey, {
          cacheKey,
          artifacts: testArtifacts,
          testResults: [],
          compiledClasses: compiled.classes,
          timestamp: Date.now(),
        });

        addLog('LIFECYCLE', `> Task ${task.id}`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 12,
          startOffsetMs,
          cacheKey,
          reason: `${compiled.classes.length} clase(s) de test compilada(s)`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'test') {
        const testClasses = compiledByModule.get(`${task.module}:test`) ?? [];
        if (testClasses.length === 0) {
          addLog('LIFECYCLE', `> Task ${task.id} NO-SOURCE`);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'NO-SOURCE',
            durationMs: 1,
            startOffsetMs,
            cacheKey,
            reason: 'No hay clases de test compiladas',
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const allAvailableMain = [
          ...(compiledByModule.get(task.module) ?? []),
          ...mod.dependencies
            .filter((d) => d.projectPath)
            .flatMap((d) => compiledByModule.get(d.projectPath!) ?? []),
        ];

        let results = executeUnitTests(
          allAvailableMain,
          testClasses,
          task.module,
          this.buildAndroidExecContext(files, mod)
        );
        if (flags.testFilter) {
          const pattern = flags.testFilter.toLowerCase();
          results = results.filter(
            (r) =>
              r.className.toLowerCase().includes(pattern) ||
              r.methodName.toLowerCase().includes(pattern) ||
              `${r.className}.${r.methodName}`.toLowerCase().includes(pattern)
          );
        }
        testResults.push(...results);

        const failedTests = results.filter((r) => r.status === 'FAILED');
        const reportContent = `JUnit Test Report (${task.module || ':root'})
Total: ${results.length} | Passed: ${results.length - failedTests.length} | Failed: ${failedTests.length}
------------------------------------------------------------
${results
  .map(
    (r) =>
      `[${r.status}] ${r.className}#${r.methodName} (${r.durationMs}ms)${
        r.message ? ` -> ${r.message}` : ''
      }`
  )
  .join('\n')}
`;

        const reportArtifact: BuildArtifact = {
          path: `${mod.dirPrefix}build/reports/tests/test/summary.txt`,
          kind: 'report',
          sizeBytes: new Blob([reportContent]).size,
          content: reportContent,
        };
        artifacts.push(reportArtifact);

        if (failedTests.length > 0) {
          buildFailed = true;
          addLog('LIFECYCLE', `> Task ${task.id} FAILED`);
          for (const ft of failedTests) {
            diagnostics.push({
              severity: 'error',
              file: `${mod.dirPrefix}src/test`,
              line: 1,
              column: 1,
              message: `Test fallido ${ft.className}.${ft.methodName}: ${ft.message}`,
              source: 'test',
            });
            addLog('ERROR', `${ft.className} > ${ft.methodName}() FAILED: ${ft.message}`);
          }
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'FAILED',
            durationMs: 18,
            startOffsetMs,
            cacheKey,
            reason: `${failedTests.length} de ${results.length} pruebas fallaron`,
            dependsOn: task.dependsOn,
          });
          continue;
        }

        this.buildDirectoryArtifacts.set(task.id, [reportArtifact]);
        this.lastWorkspaceHashes.set(task.id, cacheKey);
        this.buildCache.set(cacheKey, {
          cacheKey,
          artifacts: [reportArtifact],
          testResults: results,
          compiledClasses: [],
          timestamp: Date.now(),
        });

        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (flags.info) {
          addLog('INFO', `${results.length} prueba(s) ejecutada(s), 0 fallos.`);
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: Math.max(15, results.reduce((a, b) => a + b.durationMs, 8)),
          startOffsetMs,
          cacheKey,
          reason: `${results.length} prueba(s) superada(s)`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'jar') {
        const artifactBase =
          mod.modulePath
            ? mod.modulePath.replace(/^:/, '').replace(/:/g, '-')
            : parsed.rootProjectName;
        const jarName = `${artifactBase}-${mod.version}.jar`;
        const jarPath = `${mod.dirPrefix}build/libs/${jarName}`;

        const compiledMain = compiledByModule.get(task.module) ?? [];
        const detectedMain =
          mod.mainClass ??
          compiledMain.find((c) => c.methods.some((m) => m.name === 'main'))?.fqcn ??
          compiledMain.find((c) => c.methods.some((m) => m.name === 'onCreate'))?.fqcn ??
          null;

        const manifestContent = [
          'Manifest-Version: 1.0',
          `Implementation-Title: ${artifactBase}`,
          `Implementation-Version: ${mod.version}`,
          `Build-Jdk-Spec: ${mod.javaVersion}`,
          ...(detectedMain ? [`Main-Class: ${detectedMain}`] : []),
          'Created-By: Gradle Studio',
          '',
        ].join('\n');

        const zip = new JSZip();
        zip.file('META-INF/MANIFEST.MF', manifestContent);

        const modArtifacts = artifacts.filter(
          (a) =>
            a.path.startsWith(`${mod.dirPrefix}build/classes/java/main/`) ||
            a.path.startsWith(`${mod.dirPrefix}build/classes/kotlin/main/`) ||
            a.path.startsWith(`${mod.dirPrefix}build/resources/main/`)
        );
        for (const art of modArtifacts) {
          const internalPath = art.path
            .replace(`${mod.dirPrefix}build/classes/java/main/`, '')
            .replace(`${mod.dirPrefix}build/classes/kotlin/main/`, '')
            .replace(`${mod.dirPrefix}build/resources/main/`, '');
          zip.file(internalPath, art.content);
        }

        const base64 = await zip.generateAsync({ type: 'base64' });
        const jarArtifact: BuildArtifact = {
          path: jarPath,
          kind: 'jar',
          sizeBytes: Math.round((base64.length * 3) / 4),
          content: manifestContent,
          binaryBase64: base64,
        };
        const manifestArtifact: BuildArtifact = {
          path: `${mod.dirPrefix}build/tmp/jar/MANIFEST.MF`,
          kind: 'manifest',
          sizeBytes: new Blob([manifestContent]).size,
          content: manifestContent,
        };

        artifacts.push(jarArtifact, manifestArtifact);
        this.buildDirectoryArtifacts.set(task.id, [jarArtifact, manifestArtifact]);
        this.lastWorkspaceHashes.set(task.id, cacheKey);
        this.buildCache.set(cacheKey, {
          cacheKey,
          artifacts: [jarArtifact, manifestArtifact],
          testResults: [],
          compiledClasses: [],
          timestamp: Date.now(),
        });

        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (flags.info) addLog('INFO', `Artefacto empaquetado en ${jarPath}`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 16,
          startOffsetMs,
          cacheKey,
          reason: `Empaquetado ${jarName}`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'assembleDebug') {
        const androidCtx = this.buildAndroidExecContext(files, mod);
        const modSlug = mod.modulePath.replace(/^:/, '').replace(/:/g, '-') || 'app';
        const apkPath = `${mod.dirPrefix}build/outputs/apk/debug/${modSlug}-debug.apk`;

        const compiledMain = compiledByModule.get(task.module) ?? [];
        const modArtifacts = artifacts.filter(
          (a) =>
            a.path.startsWith(`${mod.dirPrefix}build/classes/`) ||
            a.path.startsWith(`${mod.dirPrefix}build/resources/`)
        );
        const manifestContent =
          files.find((f) => f.path === `${mod.dirPrefix}src/main/AndroidManifest.xml`)?.content ??
          files.find((f) => f.path.endsWith('AndroidManifest.xml'))?.content ??
          `<manifest package="${androidCtx.applicationId}"/>`;

        const dexSummary = `DEX\n039\n# Bytecode Dalvik/ART generado por Gradle Studio\n# ApplicationId: ${androidCtx.applicationId}\n# Clases (${compiledMain.length}):\n${compiledMain
          .map((c) => `  ${c.fqcn} (${c.methods.length} métodos)`)
          .join('\n')}\n`;

        const apkSummary = `Android Debug APK (${modSlug}-debug.apk) — Paquete de vista previa (Simulador Gradle)
ApplicationId: ${androidCtx.applicationId}
Namespace: ${androidCtx.namespace}
CompileSdk: ${mod.androidConfig?.compileSdk ?? 35}
MinSdk: ${mod.androidConfig?.minSdk ?? 24}
TargetSdk: ${mod.androidConfig?.targetSdk ?? 35}
VersionName: ${androidCtx.versionName}
Clases compiladas: ${compiledMain.length}
Recursos empaquetados: ${modArtifacts.filter((a) => a.kind === 'resource').length}
Entradas APK: AndroidManifest.xml, classes.dex, res/*

Nota importante: Este archivo .apk se genera en el navegador sin Android SDK nativo (aapt2/d8/apksigner),
por lo que sirve para el emulador Android Studio integrado e inspección. Para generar un APK binario
firmado e instalable en un teléfono Android real, exporta el proyecto y ejecuta './gradlew assembleDebug'
con Android SDK local o mediante el flujo de GitHub Actions incluido.
`;

        const zip = new JSZip();
        zip.file('AndroidManifest.xml', manifestContent);
        zip.file('classes.dex', dexSummary);
        zip.file('build-info.txt', apkSummary);
        for (const art of modArtifacts) {
          const internalPath = art.path
            .replace(`${mod.dirPrefix}build/classes/java/main/`, 'classes/')
            .replace(`${mod.dirPrefix}build/classes/kotlin/main/`, 'classes/')
            .replace(`${mod.dirPrefix}build/resources/main/`, '');
          zip.file(internalPath, art.content);
        }
        const base64 = await zip.generateAsync({ type: 'base64' });

        const apkArt: BuildArtifact = {
          path: apkPath,
          kind: 'apk',
          sizeBytes: Math.round((base64.length * 3) / 4),
          content: apkSummary,
          binaryBase64: base64,
        };
        artifacts.push(apkArt);
        this.buildDirectoryArtifacts.set(task.id, [apkArt]);
        this.lastWorkspaceHashes.set(task.id, cacheKey);
        this.buildCache.set(cacheKey, {
          cacheKey,
          artifacts: [apkArt],
          testResults: [],
          compiledClasses: [],
          timestamp: Date.now(),
        });

        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (flags.info) addLog('INFO', `APK Debug generado en ${apkPath} (${compiledMain.length} clases).`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 22,
          startOffsetMs,
          cacheKey,
          reason: `Generado APK debug (${apkPath})`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'packageDeb') {
        const rawBase =
          mod.androidConfig?.applicationId ??
          (mod.modulePath ? mod.modulePath.replace(/^:/, '').replace(/:/g, '-') : parsed.rootProjectName);
        const debPkgName =
          rawBase
            .toLowerCase()
            .replace(/[^a-z0-9+.-]/g, '-')
            .replace(/^[^a-z0-9]+/, '') || 'gradle-app';
        const debVersion =
          (mod.androidConfig?.versionName ?? mod.version)
            .replace(/[^a-zA-Z0-9.+:~-]/g, '') || '1.0.0';
        const debFileName = `${debPkgName}_${debVersion}_all.deb`;
        const debPath = `${mod.dirPrefix}build/outputs/deb/${debFileName}`;

        const compiledMain = compiledByModule.get(task.module) ?? [];
        const apkArtifact = artifacts.find(
          (a) => a.kind === 'apk' && a.path.startsWith(mod.dirPrefix)
        );
        const jarArtifact = artifacts.find(
          (a) =>
            a.kind === 'jar' &&
            a.path.startsWith(`${mod.dirPrefix}build/libs/`) &&
            !a.path.endsWith('-sources.jar')
        );
        const classArtifacts = artifacts.filter(
          (a) =>
            a.kind === 'class' &&
            (a.path.startsWith(`${mod.dirPrefix}build/classes/java/main/`) ||
              a.path.startsWith(`${mod.dirPrefix}build/classes/kotlin/main/`))
        );

        const dataEntries: Array<{ path: string; content: string | Uint8Array; mode?: string }> = [];
        if (apkArtifact && apkArtifact.binaryBase64) {
          const bin = atob(apkArtifact.binaryBase64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const apkName = apkArtifact.path.split('/').pop() ?? 'app-debug.apk';
          dataEntries.push({
            path: `usr/share/${debPkgName}/${apkName}`,
            content: bytes,
            mode: '0000644',
          });
        }
        let jarFileName: string | null = null;
        if (jarArtifact && jarArtifact.binaryBase64) {
          const bin = atob(jarArtifact.binaryBase64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          jarFileName = jarArtifact.path.split('/').pop() ?? `${debPkgName}.jar`;
          dataEntries.push({
            path: `usr/share/${debPkgName}/${jarFileName}`,
            content: bytes,
            mode: '0000644',
          });
        }
        for (const clsArt of classArtifacts) {
          const rel = clsArt.path
            .replace(`${mod.dirPrefix}build/classes/java/main/`, '')
            .replace(`${mod.dirPrefix}build/classes/kotlin/main/`, '');
          dataEntries.push({
            path: `usr/lib/${debPkgName}/classes/${rel}`,
            content: clsArt.content,
            mode: '0000644',
          });
        }

        const launcherScript = jarFileName
          ? `#!/bin/sh
set -eu
APP_SHARE="\${APP_SHARE:-/usr/share/${debPkgName}}"
JAR_PATH="$APP_SHARE/${jarFileName}"
if command -v java >/dev/null 2>&1 && [ -f "$JAR_PATH" ]; then
  exec java -jar "$JAR_PATH" "$@"
fi
echo "${debPkgName} v${debVersion} · JAR=${jarFileName} · clases=${compiledMain.length}"
`
          : `#!/bin/sh
set -eu
echo "Paquete ${debPkgName} v${debVersion} instalado en /usr/lib/${debPkgName} (clases=${compiledMain.length})"
`;
        dataEntries.push({
          path: `usr/bin/${debPkgName}`,
          content: launcherScript,
          mode: '0000755',
        });
        dataEntries.push({
          path: `usr/share/doc/${debPkgName}/README.txt`,
          content: `Proyecto: ${parsed.rootProjectName}\nMódulo: ${mod.modulePath || ':root'}\nVersión: ${debVersion}\nJAR: ${jarFileName ?? 'ninguno'}\nClases incluidas: ${compiledMain.length}\n`,
          mode: '0000644',
        });

        const encoderForSize = new TextEncoder();
        const totalUnpackedBytes = dataEntries.reduce(
          (sum, item) =>
            sum + (typeof item.content === 'string' ? encoderForSize.encode(item.content).length : item.content.length),
          0
        );
        const installedSizeKb = Math.max(1, Math.ceil(totalUnpackedBytes / 1024));

        const controlText = [
          `Package: ${debPkgName}`,
          `Version: ${debVersion}`,
          'Section: utils',
          'Priority: optional',
          'Architecture: all',
          `Installed-Size: ${installedSizeKb}`,
          ...(jarFileName ? ['Depends: default-jre-headless | java17-runtime-headless'] : []),
          'Maintainer: Gradle Studio <builder@gradlestudio.local>',
          `Description: Paquete Debian compilado desde ${parsed.rootProjectName} (${mod.modulePath || ':root'})`,
          '',
        ].join('\n');

        const { base64, sizeBytes, extSuffix } = await buildDebArchiveBase64({
          controlText,
          dataEntries,
        });

        const debContent = `Debian Binary Package (.deb)
Archivo: ${debPath}
Formato: ar (debian-binary + control.tar${extSuffix} + data.tar${extSuffix})

--- control ---
${controlText}
--- Contenido empaquetado (${dataEntries.length} entradas) ---
${dataEntries.map((e) => `  /${e.path}`).join('\n')}
`;

        const debArt: BuildArtifact = {
          path: debPath,
          kind: 'deb',
          sizeBytes,
          content: debContent,
          binaryBase64: base64,
        };
        artifacts.push(debArt);
        this.buildDirectoryArtifacts.set(task.id, [debArt]);
        this.lastWorkspaceHashes.set(task.id, cacheKey);

        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (flags.info) addLog('INFO', `Paquete Debian generado en ${debPath} (${sizeBytes} bytes).`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 24,
          startOffsetMs,
          cacheKey,
          reason: `Empaquetado Debian ${debFileName}`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'run' || task.name === 'bootRun') {
        const moduleClasses = [
          ...(compiledByModule.get(task.module) ?? []),
          ...mod.dependencies
            .filter((d) => d.projectPath)
            .flatMap((d) => compiledByModule.get(d.projectPath!) ?? []),
        ];

        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (moduleClasses.length === 0 && task.module === '' && parsed.modules.length > 1) {
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'EXECUTED',
            durationMs: 2,
            startOffsetMs,
            cacheKey,
            reason: 'Ejecución delegada a sub-módulo',
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const runResult = runMainEntry(moduleClasses, mod.mainClass, flags.appArgs);
        if (runResult.error) {
          buildFailed = true;
          diagnostics.push({
            severity: 'error',
            file: mod.buildFilePath,
            line: 1,
            column: 1,
            message: runResult.error,
            source: 'gradle',
          });
          addLog('ERROR', runResult.error);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'FAILED',
            durationMs: 6,
            startOffsetMs,
            cacheKey,
            reason: runResult.error,
            dependsOn: task.dependsOn,
          });
          continue;
        }

        if (flags.appArgs) {
          addLog('INFO', `Argumentos pasados: [${flags.appArgs}]`);
        }

        for (const line of runResult.output) {
          programOutput.push(line);
          addLog('OUTPUT', line);
        }

        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 11,
          startOffsetMs,
          cacheKey,
          reason: `Salida estándar: ${runResult.output.length} línea(s)`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Checkstyle / Lint static analysis
      if (task.name === 'checkstyleMain' || task.name === 'checkstyleTest' || task.name === 'lintDebug') {
        const isTest = task.name === 'checkstyleTest';
        const srcFiles = isTest
          ? this.findModuleTestSources(files, mod)
          : this.findModuleMainSources(files, mod, true);
        const warnings: string[] = [];
        for (const f of srcFiles) {
          const fileLines = f.content.split('\n');
          fileLines.forEach((l, i) => {
            if (l.length > 120) warnings.push(`${f.path}:${i + 1}: Línea supera 120 caracteres (${l.length})`);
            if (/\bTODO\b/.test(l)) warnings.push(`${f.path}:${i + 1}: Comentario TODO pendiente`);
          });
        }
        const reportContent = `Style / Lint Report (${task.id})
Archivos analizados: ${srcFiles.length}
Incidencias: ${warnings.length}
${warnings.length > 0 ? warnings.join('\n') : 'Sin incidencias de estilo.'}
`;
        artifacts.push({
          path: `${mod.dirPrefix}build/reports/checkstyle/${task.name}.txt`,
          kind: 'report',
          sizeBytes: new Blob([reportContent]).size,
          content: reportContent,
        });
        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (warnings.length > 0 && flags.info) {
          warnings.forEach((w) => addLog('WARN', w));
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 9,
          startOffsetMs,
          cacheKey,
          reason: `${srcFiles.length} archivo(s) analizado(s) · ${warnings.length} aviso(s)`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // JaCoCo coverage report
      if (task.name === 'jacocoTestReport') {
        const modClasses = compiledByModule.get(task.module) ?? [];
        const totalMethods = modClasses.reduce((sum, c) => sum + c.methods.length, 0);
        const passed = testResults.filter((t) => t.status === 'PASSED').length;
        const pct = totalMethods > 0 ? Math.min(100, Math.round((passed / Math.max(1, totalMethods)) * 100)) : 0;
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<report name="${parsed.rootProjectName}">
  <counter type="CLASS" covered="${modClasses.length}" missed="0"/>
  <counter type="METHOD" covered="${Math.min(totalMethods, passed)}" missed="${Math.max(0, totalMethods - passed)}"/>
  <summary coveragePercent="${pct}%"/>
</report>
`;
        artifacts.push({
          path: `${mod.dirPrefix}build/reports/jacoco/test/jacocoTestReport.xml`,
          kind: 'coverage',
          sizeBytes: new Blob([xml]).size,
          content: xml,
        });
        addLog('LIFECYCLE', `> Task ${task.id}`);
        addLog('OUTPUT', `Cobertura JaCoCo estimada: ${pct}% (${modClasses.length} clases, ${totalMethods} métodos)`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 12,
          startOffsetMs,
          cacheKey,
          reason: `Cobertura JaCoCo ${pct}%`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Javadoc generation & javadocJar / sourcesJar / bootJar / war
      if (task.name === 'javadoc' || task.name === 'javadocJar') {
        const modClasses = compiledByModule.get(task.module) ?? [];
        const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Javadoc - ${parsed.rootProjectName}</title></head>
<body>
<h1>API Documentation · ${parsed.rootProjectName} (${mod.version})</h1>
${modClasses
  .map(
    (c) =>
      `<section><h2>${c.fqcn}</h2><ul>${c.methods
        .map((m) => `<li><code>${m.returnType} ${m.name}(${m.params.map((p) => `${p.type} ${p.name}`).join(', ')})</code></li>`)
        .join('')}</ul></section>`
  )
  .join('\n')}
</body></html>`;
        artifacts.push({
          path: `${mod.dirPrefix}build/docs/javadoc/index.html`,
          kind: 'docs',
          sizeBytes: new Blob([html]).size,
          content: html,
        });
        if (task.name === 'javadocJar') {
          const zip = new JSZip();
          zip.file('index.html', html);
          const base64 = await zip.generateAsync({ type: 'base64' });
          const artifactBase = mod.modulePath ? mod.modulePath.replace(/^:/, '') : parsed.rootProjectName;
          artifacts.push({
            path: `${mod.dirPrefix}build/libs/${artifactBase}-${mod.version}-javadoc.jar`,
            kind: 'jar',
            sizeBytes: Math.round((base64.length * 3) / 4),
            content: html,
            binaryBase64: base64,
          });
        }
        addLog('LIFECYCLE', `> Task ${task.id}`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 14,
          startOffsetMs,
          cacheKey,
          reason: 'Documentación Javadoc generada',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      if (task.name === 'sourcesJar' || task.name === 'bootJar' || task.name === 'war') {
        const artifactBase = mod.modulePath ? mod.modulePath.replace(/^:/, '') : parsed.rootProjectName;
        const zip = new JSZip();
        const modSrcs = this.findModuleMainSources(files, mod, true);
        if (task.name === 'sourcesJar') {
          for (const sf of modSrcs) zip.file(sf.path, sf.content);
        } else {
          const compiledMainArt = artifacts.filter(
            (a) =>
              a.path.startsWith(`${mod.dirPrefix}build/classes/java/main/`) ||
              a.path.startsWith(`${mod.dirPrefix}build/classes/kotlin/main/`) ||
              a.path.startsWith(`${mod.dirPrefix}build/resources/main/`)
          );
          for (const art of compiledMainArt) {
            const internal = art.path
              .replace(`${mod.dirPrefix}build/classes/java/main/`, 'BOOT-INF/classes/')
              .replace(`${mod.dirPrefix}build/classes/kotlin/main/`, 'BOOT-INF/classes/')
              .replace(`${mod.dirPrefix}build/resources/main/`, 'BOOT-INF/classes/');
            zip.file(internal, art.content);
          }
        }
        const suffix = task.name === 'sourcesJar' ? '-sources.jar' : task.name === 'war' ? '.war' : '-boot.jar';
        const summary = `Archivo ${artifactBase}-${mod.version}${suffix}\nEntradas: ${modSrcs.length}`;
        zip.file('META-INF/MANIFEST.MF', `Manifest-Version: 1.0\nMain-Class: ${mod.mainClass ?? ''}\n`);
        const base64 = await zip.generateAsync({ type: 'base64' });
        artifacts.push({
          path: `${mod.dirPrefix}build/libs/${artifactBase}-${mod.version}${suffix}`,
          kind: 'jar',
          sizeBytes: Math.round((base64.length * 3) / 4),
          content: summary,
          binaryBase64: base64,
        });
        addLog('LIFECYCLE', `> Task ${task.id}`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 15,
          startOffsetMs,
          cacheKey,
          reason: `Empaquetado ${artifactBase}-${mod.version}${suffix}`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Distribution tasks: startScripts, distZip, distTar, installDist
      if (task.name === 'startScripts' || task.name === 'distZip' || task.name === 'distTar' || task.name === 'installDist') {
        const artifactBase = mod.modulePath ? mod.modulePath.replace(/^:/, '') : parsed.rootProjectName;
        const launcher = `#!/bin/sh\nexec java -cp "lib/${artifactBase}-${mod.version}.jar" ${mod.mainClass ?? 'Main'} "$@"\n`;
        if (task.name === 'startScripts') {
          artifacts.push({
            path: `${mod.dirPrefix}build/scripts/${artifactBase}`,
            kind: 'resource',
            sizeBytes: new Blob([launcher]).size,
            content: launcher,
          });
        } else {
          const zip = new JSZip();
          zip.file(`${artifactBase}-${mod.version}/bin/${artifactBase}`, launcher);
          zip.file(`${artifactBase}-${mod.version}/lib/${artifactBase}-${mod.version}.jar`, 'JAR payload');
          const base64 = await zip.generateAsync({ type: 'base64' });
          const ext = task.name === 'distTar' ? '.tar' : '.zip';
          artifacts.push({
            path:
              task.name === 'installDist'
                ? `${mod.dirPrefix}build/install/${artifactBase}/bin/${artifactBase}`
                : `${mod.dirPrefix}build/distributions/${artifactBase}-${mod.version}${ext}`,
            kind: task.name === 'installDist' ? 'resource' : 'zip',
            sizeBytes: Math.round((base64.length * 3) / 4),
            content: launcher,
            binaryBase64: task.name === 'installDist' ? undefined : base64,
          });
        }
        addLog('LIFECYCLE', `> Task ${task.id}`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 14,
          startOffsetMs,
          cacheKey,
          reason: `Distribución ${task.name} completada`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Publishing tasks: POM, module.json, publishToMavenLocal, publish
      if (
        task.name === 'generatePomFileForMavenPublication' ||
        task.name === 'generateMetadataFileForMavenPublication' ||
        task.name === 'publishToMavenLocal'
      ) {
        const artifactBase = mod.modulePath ? mod.modulePath.replace(/^:/, '') : parsed.rootProjectName;
        if (task.name === 'generatePomFileForMavenPublication') {
          const pom = `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>${mod.group}</groupId>
  <artifactId>${artifactBase}</artifactId>
  <version>${mod.version}</version>
  <dependencies>
${mod.dependencies
  .filter((d) => d.group && d.artifact)
  .map(
    (d) =>
      `    <dependency>\n      <groupId>${d.group}</groupId>\n      <artifactId>${d.artifact}</artifactId>\n      <version>${d.version ?? '1.0.0'}</version>\n    </dependency>`
  )
  .join('\n')}
  </dependencies>
</project>
`;
          artifacts.push({
            path: `${mod.dirPrefix}build/publications/maven/pom-default.xml`,
            kind: 'pom',
            sizeBytes: new Blob([pom]).size,
            content: pom,
          });
        } else if (task.name === 'generateMetadataFileForMavenPublication') {
          const modJson = JSON.stringify(
            {
              formatVersion: '1.1',
              component: { group: mod.group, module: artifactBase, version: mod.version },
              createdBy: { gradle: { version: '8.11.1' } },
            },
            null,
            2
          );
          artifacts.push({
            path: `${mod.dirPrefix}build/publications/maven/module.json`,
            kind: 'pom',
            sizeBytes: new Blob([modJson]).size,
            content: modJson,
          });
        } else {
          const m2Path = `~/.m2/repository/${mod.group.replace(/\./g, '/')}/${artifactBase}/${mod.version}/`;
          const summary = `Publicado en Maven Local:\n${m2Path}${artifactBase}-${mod.version}.jar\n${m2Path}${artifactBase}-${mod.version}.pom`;
          artifacts.push({
            path: `${mod.dirPrefix}build/publications/maven/maven-local.txt`,
            kind: 'report',
            sizeBytes: new Blob([summary]).size,
            content: summary,
          });
          addLog('OUTPUT', `Publicado en ${m2Path}`);
        }
        addLog('LIFECYCLE', `> Task ${task.id}`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 10,
          startOffsetMs,
          cacheKey,
          reason: `Publicación ${task.name}`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Android instrumented tests (`src/androidTest`)
      if (task.name === 'connectedAndroidTest') {
        const androidTestSources = this.findModuleAndroidTestSources(files, mod);
        if (androidTestSources.length === 0) {
          addLog('LIFECYCLE', `> Task ${task.id} NO-SOURCE`);
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'NO-SOURCE',
            durationMs: 1,
            startOffsetMs,
            cacheKey,
            reason: 'Sin archivos en src/androidTest',
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const allAvailableMain = [
          ...(compiledByModule.get(task.module) ?? []),
          ...mod.dependencies
            .filter((d) => d.projectPath)
            .flatMap((d) => compiledByModule.get(d.projectPath!) ?? []),
        ];

        const compiled = compileSources(
          androidTestSources,
          task.module,
          mod.javaVersion,
          mod.dependencies,
          allAvailableMain,
          true
        );

        diagnostics.push(...compiled.diagnostics);
        const errors = compiled.diagnostics.filter((d) => d.severity === 'error');
        if (errors.length > 0) {
          buildFailed = true;
          addLog('LIFECYCLE', `> Task ${task.id} FAILED`);
          for (const err of errors) {
            addLog('ERROR', `e: ${err.file}:${err.line}:${err.column}: ${err.message}`);
          }
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'FAILED',
            durationMs: 12,
            startOffsetMs,
            cacheKey,
            reason: `${errors.length} error(es) en pruebas instrumentadas`,
            dependsOn: task.dependsOn,
          });
          continue;
        }

        const androidCtx = this.buildAndroidExecContext(files, mod);
        let results = executeUnitTests(allAvailableMain, compiled.classes, task.module, androidCtx);
        if (flags.testFilter) {
          const pattern = flags.testFilter.toLowerCase();
          results = results.filter(
            (r) =>
              r.className.toLowerCase().includes(pattern) ||
              r.methodName.toLowerCase().includes(pattern) ||
              `${r.className}.${r.methodName}`.toLowerCase().includes(pattern)
          );
        }
        testResults.push(...results);

        const failedTests = results.filter((r) => r.status === 'FAILED');
        const reportContent = `Android Instrumented Test Report (${task.module || ':root'})
ApplicationId: ${androidCtx.applicationId}
Total: ${results.length} | Passed: ${results.length - failedTests.length} | Failed: ${failedTests.length}
------------------------------------------------------------
${results
  .map(
    (r) =>
      `[${r.status}] ${r.className}#${r.methodName} (${r.durationMs}ms)${
        r.message ? ` -> ${r.message}` : ''
      }`
  )
  .join('\n')}
`;
        artifacts.push({
          path: `${mod.dirPrefix}build/reports/androidTests/connected/summary.txt`,
          kind: 'report',
          sizeBytes: new Blob([reportContent]).size,
          content: reportContent,
        });

        if (failedTests.length > 0) {
          buildFailed = true;
          addLog('LIFECYCLE', `> Task ${task.id} FAILED`);
          for (const ft of failedTests) {
            diagnostics.push({
              severity: 'error',
              file: `${mod.dirPrefix}src/androidTest`,
              line: 1,
              column: 1,
              message: `Test instrumentado fallido ${ft.className}.${ft.methodName}: ${ft.message}`,
              source: 'test',
            });
            addLog('ERROR', `${ft.className} > ${ft.methodName}() FAILED: ${ft.message}`);
          }
          taskRecords.push({
            taskId: task.id,
            name: task.name,
            module: task.module,
            group: task.group,
            outcome: 'FAILED',
            durationMs: 18,
            startOffsetMs,
            cacheKey,
            reason: `${failedTests.length} de ${results.length} pruebas instrumentadas fallaron`,
            dependsOn: task.dependsOn,
          });
          continue;
        }

        addLog('LIFECYCLE', `> Task ${task.id}`);
        if (flags.info) {
          addLog('INFO', `${results.length} prueba(s) instrumentada(s) superada(s) (${androidCtx.applicationId}).`);
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: Math.max(16, results.reduce((a, b) => a + b.durationMs, 10)),
          startOffsetMs,
          cacheKey,
          reason: `${results.length} prueba(s) instrumentada(s) superada(s)`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Android release / bundle tasks
      if (task.name === 'assembleRelease' || task.name === 'bundleDebug' || task.name === 'bundleRelease') {
        const isBundle = task.name.startsWith('bundle');
        const variant = task.name.endsWith('Release') ? 'release' : 'debug';
        const ext = isBundle ? 'aab' : 'apk';
        const outPath = `${mod.dirPrefix}build/outputs/${isBundle ? 'bundle' : 'apk'}/${variant}/app-${variant}.${ext}`;
        const info = `Android ${isBundle ? 'App Bundle (.aab)' : 'APK'} (${variant})\nApplicationId: ${mod.androidConfig?.applicationId ?? 'com.example.app'}\nVersion: ${mod.androidConfig?.versionName ?? mod.version}`;
        const zip = new JSZip();
        zip.file('build-info.txt', info);
        const base64 = await zip.generateAsync({ type: 'base64' });
        artifacts.push({
          path: outPath,
          kind: isBundle ? 'bundle' : 'apk',
          sizeBytes: Math.round((base64.length * 3) / 4),
          content: info,
          binaryBase64: base64,
        });
        addLog('LIFECYCLE', `> Task ${task.id}`);
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 18,
          startOffsetMs,
          cacheKey,
          reason: `Empaquetado ${outPath}`,
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Custom tasks defined in build.gradle
      const customTask = mod?.customTasks.find((ct) => ct.name === task.name);
      if (customTask) {
        addLog('LIFECYCLE', `> Task ${task.id}`);
        for (const msg of customTask.printMessages) {
          programOutput.push(msg);
          addLog('OUTPUT', msg);
        }
        taskRecords.push({
          taskId: task.id,
          name: task.name,
          module: task.module,
          group: task.group,
          outcome: 'EXECUTED',
          durationMs: 5,
          startOffsetMs,
          cacheKey,
          reason: 'Tarea personalizada ejecutada',
          dependsOn: task.dependsOn,
        });
        continue;
      }

      // Lifecycle / Android intermediate aggregator tasks
      addLog('LIFECYCLE', `> Task ${task.id}`);
      taskRecords.push({
        taskId: task.id,
        name: task.name,
        module: task.module,
        group: task.group,
        outcome: 'EXECUTED',
        durationMs: 2,
        startOffsetMs,
        cacheKey,
        reason: 'Tarea de ciclo de vida completada',
        dependsOn: task.dependsOn,
      });
    }

    if (flags.scan) {
      const scanReport = `Gradle Build Scan Summary
Proyecto: ${parsed.rootProjectName}
Comando: ${rawCommand}
Tareas ejecutadas: ${taskRecords.length}
Estado: ${buildFailed ? 'FAILED' : 'SUCCESSFUL'}
`;
      artifacts.push({
        path: 'build/reports/build-scan.txt',
        kind: 'report',
        sizeBytes: new Blob([scanReport]).size,
        content: scanReport,
      });
      addLog('LIFECYCLE', 'Build Scan generado en build/reports/build-scan.txt');
    }

    const totalDurationMs = Math.max(
      12,
      Math.round(performance.now() - runStart) +
        taskRecords.reduce((acc, t) => acc + t.durationMs, 0)
    );

    if (buildFailed) {
      addLog('ERROR', '');
      addLog('ERROR', `BUILD FAILED in ${totalDurationMs}ms`);
    } else {
      const executedCount = taskRecords.filter((t) => t.outcome === 'EXECUTED').length;
      const upToDateCount = taskRecords.filter((t) => t.outcome === 'UP-TO-DATE').length;
      const cachedCount = taskRecords.filter((t) => t.outcome === 'FROM-CACHE').length;
      addLog('LIFECYCLE', '');
      addLog('LIFECYCLE', `BUILD SUCCESSFUL in ${totalDurationMs}ms`);
      addLog(
        'LIFECYCLE',
        `${taskRecords.length} actionable tasks: ${executedCount} executed${
          cachedCount > 0 ? `, ${cachedCount} from cache` : ''
        }${upToDateCount > 0 ? `, ${upToDateCount} up-to-date` : ''}`
      );
    }

    return {
      id: `build-${Date.now()}`,
      command: rawCommand,
      requestedTasks,
      flags,
      success: !buildFailed,
      startedAt: Date.now(),
      totalDurationMs,
      tasks: taskRecords,
      diagnostics,
      logs,
      artifacts,
      testResults,
      programOutput,
      dependencyTree,
      generatedFiles: generatedFiles.length > 0 ? generatedFiles : undefined,
    };
  }

  public buildDependencyTree(parsed: ParsedGradleProject): DependencyTreeNode[] {
    return parsed.modules.map((mod) => {
      const byScope = new Map<string, DependencyTreeNode[]>();
      for (const dep of mod.dependencies) {
        const list = byScope.get(dep.scope) ?? [];
        const label = dep.projectPath
          ? `project ${dep.projectPath}`
          : `${dep.group}:${dep.artifact}:${dep.version}`;
        list.push({
          label,
          scope: dep.scope,
          resolvedVersion: dep.version,
          children: [],
        });
        byScope.set(dep.scope, list);
      }

      const scopeChildren: DependencyTreeNode[] = [];
      for (const [scope, items] of byScope.entries()) {
        scopeChildren.push({
          label: scope,
          children: items,
        });
      }

      return {
        label: mod.modulePath
          ? `project '${mod.modulePath}' (${mod.group}:${mod.version})`
          : `root project '${parsed.rootProjectName}' (${mod.group}:${mod.version})`,
        children: scopeChildren,
      };
    });
  }

  public async exportProjectZip(
    files: ProjectFile[],
    projectName: string,
    options?: { includeAndroidCi?: boolean }
  ): Promise<Blob> {
    const zip = new JSZip();
    const filePaths = new Set(files.map((f) => f.path));
    for (const file of files) {
      zip.file(file.path, file.content);
    }

    if (options?.includeAndroidCi && !filePaths.has(ANDROID_WORKFLOW_PATH)) {
      zip.file(ANDROID_WORKFLOW_PATH, generateAndroidWorkflowYaml(projectName));
    }

    if (!filePaths.has('gradle/wrapper/gradle-wrapper.properties')) {
      zip.file(
        'gradle/wrapper/gradle-wrapper.properties',
        `distributionBase=GRADLE_USER_HOME
distributionPath=wrapper/dists
distributionUrl=https\\://services.gradle.org/distributions/gradle-8.11.1-bin.zip
networkTimeout=10000
validateDistributionUrl=true
zipStoreBase=GRADLE_USER_HOME
zipStorePath=wrapper/dists
`
      );
    }
    if (!filePaths.has('gradlew')) {
      zip.file(
        'gradlew',
        `#!/bin/sh
# Gradle Wrapper generado por Gradle Studio (${projectName})
if [ -f "gradle/wrapper/gradle-wrapper.jar" ]; then
  exec java -Xmx64m -Xms64m -jar "gradle/wrapper/gradle-wrapper.jar" "$@"
else
  exec gradle "$@"
fi
`
      );
    }
    if (!filePaths.has('gradlew.bat')) {
      zip.file(
        'gradlew.bat',
        `@rem Gradle Wrapper generado por Gradle Studio (${projectName})
@echo off
if exist "gradle\\wrapper\\gradle-wrapper.jar" (
  java -Xmx64m -Xms64m -jar "gradle\\wrapper\\gradle-wrapper.jar" %*
) else (
  gradle %*
)
`
      );
    }

    return zip.generateAsync({ type: 'blob' });
  }

  public async exportRemoteCompilerServerZip(): Promise<Blob> {
    const zip = new JSZip();

    zip.file(
      'package.json',
      JSON.stringify(
        {
          name: 'gradle-studio-remote-compiler',
          version: '1.0.0',
          type: 'module',
          scripts: { start: 'node server.mjs' },
          dependencies: { express: '^4.21.2' },
        },
        null,
        2
      )
    );

    zip.file(
      'server.mjs',
      `import { execFile } from 'child_process';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const app = express();
app.use(express.json({ limit: '12mb' }));

const PORT = Number(process.env.PORT) || 8080;
const AUTH_TOKEN = (process.env.REMOTE_COMPILER_TOKEN || '').trim();
const ALLOWED_TASKS = new Set(['assembleDebug', 'assembleRelease', 'bundleDebug', 'build', 'jar']);

function checkBearer(req) {
  if (!AUTH_TOKEN) return true;
  const header = String(req.headers.authorization || '');
  const expected = 'Bearer ' + AUTH_TOKEN;
  if (header.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected));
}

async function collectArtifacts(dir, baseDir, out) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.resolve(dir, entry.name);
    if (!full.startsWith(baseDir + path.sep)) continue;
    if (entry.isDirectory()) {
      await collectArtifacts(full, baseDir, out);
    } else if (entry.isFile() && (entry.name.endsWith('.apk') || entry.name.endsWith('.aab') || entry.name.endsWith('.jar'))) {
      const rel = path.relative(baseDir, full).replace(/\\\\/g, '/');
      if (rel.includes('/build/outputs/') || rel.includes('/build/libs/') || rel.startsWith('build/')) {
        const buf = await fs.readFile(full);
        out.push({
          path: rel,
          kind: entry.name.endsWith('.apk') ? 'apk' : entry.name.endsWith('.aab') ? 'bundle' : 'jar',
          sizeBytes: buf.length,
          binaryBase64: buf.toString('base64'),
        });
      }
    }
  }
}

app.post('/compile', async (req, res) => {
  if (!checkBearer(req)) {
    return res.status(401).json({ error: 'Token no válido.' });
  }
  const { task = 'assembleDebug', files = [] } = req.body || {};
  if (!ALLOWED_TASKS.has(task) || !Array.isArray(files) || files.length === 0) {
    return res.status(400).json({ error: 'Solicitud inválida.' });
  }

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remote-android-'));
  try {
    for (const f of files) {
      if (!f || typeof f.path !== 'string' || typeof f.content !== 'string') continue;
      const cleanRel = f.path.replace(/\\\\/g, '/').replace(/^\\/+/, '');
      if (!cleanRel || cleanRel.split('/').includes('..')) continue;
      const dest = path.resolve(workDir, cleanRel);
      if (!dest.startsWith(workDir + path.sep)) continue;
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, f.content, 'utf8');
    }

    const { stdout, stderr } = await execFileAsync(
      'gradle',
      [task, '--no-daemon', '--console=plain'],
      { cwd: workDir, timeout: 120000, maxBuffer: 8 * 1024 * 1024 }
    );
    const artifacts = [];
    await collectArtifacts(workDir, workDir, artifacts);
    res.json({
      success: true,
      artifacts,
      logs: (stdout + '\\n' + stderr).split('\\n').filter(Boolean),
    });
  } catch (err) {
    res.status(422).json({
      success: false,
      error: 'Error al compilar en Gradle/Android SDK.',
      logs: String(err.stderr || err.stdout || err.message || '').split('\\n').filter(Boolean),
    });
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
});

app.listen(PORT, '0.0.0.0', () => console.log('Remote Android Compiler listening on', PORT));
`
    );

    zip.file(
      'Dockerfile',
      `FROM eclipse-temurin:17-jdk-jammy
ENV ANDROID_SDK_ROOT=/opt/android-sdk
ENV PATH="$PATH:$ANDROID_SDK_ROOT/cmdline-tools/latest/bin:$ANDROID_SDK_ROOT/platform-tools:/opt/gradle/bin"

RUN apt-get update && apt-get install -y curl unzip nodejs npm && rm -rf /var/lib/apt/lists/*
RUN curl -sSL https://services.gradle.org/distributions/gradle-8.11.1-bin.zip -o /tmp/gradle.zip && unzip -q /tmp/gradle.zip -d /opt && mv /opt/gradle-8.11.1 /opt/gradle && rm /tmp/gradle.zip
RUN mkdir -p $ANDROID_SDK_ROOT/cmdline-tools && curl -sSL https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip -o /tmp/tools.zip && unzip -q /tmp/tools.zip -d $ANDROID_SDK_ROOT/cmdline-tools && mv $ANDROID_SDK_ROOT/cmdline-tools/cmdline-tools $ANDROID_SDK_ROOT/cmdline-tools/latest && rm /tmp/tools.zip
RUN yes | sdkmanager --licenses && sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0"

WORKDIR /app
COPY package.json server.mjs ./
RUN npm install --omit=dev
EXPOSE 8080
CMD ["npm", "start"]
`
    );

    zip.file(
      'README.md',
      `# Servidor Compilador Remoto para Gradle Studio

1. Construye y ejecuta con Docker (incluye JDK 17, Gradle 8.11.1 y Android SDK 35):
   docker build -t gradle-remote-compiler .
   docker run -p 8080:8080 -e REMOTE_COMPILER_TOKEN="tu_token_seguro" gradle-remote-compiler

2. Configura las variables en Gradle Studio (Settings -> Secrets):
   REMOTE_COMPILER_URL=https://tu-servidor-compilador.ejemplo.com
   REMOTE_COMPILER_TOKEN=tu_token_seguro
`
    );

    return zip.generateAsync({ type: 'blob' });
  }
}

export const gradleEngine = new GradleBuildEngine();
