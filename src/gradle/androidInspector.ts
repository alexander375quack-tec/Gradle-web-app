import { compileSources, runMainEntry } from './javaKotlinCompiler';
import { ParsedGradleProject, ProjectFile } from './types';

export interface ManifestActivityInfo {
  name: string;
  shortName: string;
  exported: boolean;
  isLauncher: boolean;
  label?: string;
}

export interface ParsedAndroidManifest {
  filePath: string;
  packageName: string;
  appLabel: string;
  permissions: string[];
  activities: ManifestActivityInfo[];
}

export interface ParsedLayoutWidget {
  id: string;
  type:
    | 'TextView'
    | 'Button'
    | 'EditText'
    | 'Switch'
    | 'CheckBox'
    | 'ProgressBar'
    | 'Container'
    | 'Other';
  rawTag: string;
  text: string;
  hint?: string;
  depth: number;
}

export interface ParsedAndroidLayout {
  filePath: string;
  name: string;
  widgets: ParsedLayoutWidget[];
}

export interface AndroidRuntimeExecution {
  compiledOk: boolean;
  classCount: number;
  entryClass: string;
  stdout: string[];
  errors: string[];
  callableMethods: Array<{
    className: string;
    methodName: string;
    params: Array<{ type: string; name: string }>;
  }>;
}

function resolveStringResource(
  rawValue: string | undefined,
  stringsMap: Map<string, string>
): string {
  if (!rawValue) return '';
  const strRef = rawValue.match(/^@string\/([a-zA-Z0-9_]+)$/);
  if (strRef) {
    return stringsMap.get(strRef[1]) ?? rawValue;
  }
  return rawValue;
}

export function extractAndroidStrings(files: ProjectFile[]): Map<string, string> {
  const map = new Map<string, string>();
  const stringFiles = files.filter((f) =>
    /(?:^|\/)res\/values[^/]*\/strings\.xml$/i.test(f.path)
  );
  for (const sf of stringFiles) {
    const regex = /<string\s+[^>]*name\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/string>/gi;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(sf.content)) !== null) {
      map.set(m[1], m[2].trim());
    }
  }
  return map;
}

export function parseAndroidManifest(
  files: ProjectFile[],
  parsedProject: ParsedGradleProject
): ParsedAndroidManifest | null {
  const manifestFile =
    files.find((f) => f.path.endsWith('src/main/AndroidManifest.xml')) ??
    files.find((f) => f.path.endsWith('AndroidManifest.xml'));

  const androidMod =
    parsedProject.modules.find((m) => m.androidConfig) ?? parsedProject.modules[0];
  const fallbackPkg =
    androidMod?.androidConfig?.applicationId ??
    androidMod?.androidConfig?.namespace ??
    androidMod?.group ??
    'com.ejemplo.app';

  if (!manifestFile) {
    return null;
  }

  const stringsMap = extractAndroidStrings(files);
  const content = manifestFile.content;
  const pkgMatch = content.match(/package\s*=\s*["']([^"']+)["']/);
  const packageName = pkgMatch?.[1] ?? fallbackPkg;

  const appLabelMatch = content.match(
    /<application[\s\S]*?android:label\s*=\s*["']([^"']+)["']/
  );
  const appLabel =
    resolveStringResource(appLabelMatch?.[1], stringsMap) ||
    parsedProject.rootProjectName;

  const permissions: string[] = [];
  const permRegex = /<uses-permission\s+[^>]*android:name\s*=\s*["']([^"']+)["'][^>]*\/?>/gi;
  let pm: RegExpExecArray | null;
  while ((pm = permRegex.exec(content)) !== null) {
    permissions.push(pm[1]);
  }

  const activities: ManifestActivityInfo[] = [];
  const actBlockRegex = /<activity\b([\s\S]*?)(?:\/>|<\/activity>)/gi;
  let am: RegExpExecArray | null;
  while ((am = actBlockRegex.exec(content)) !== null) {
    const block = am[0];
    const nameMatch = block.match(/android:name\s*=\s*["']([^"']+)["']/);
    if (!nameMatch) continue;
    const rawName = nameMatch[1];
    const fullName = rawName.startsWith('.')
      ? `${packageName}${rawName}`
      : rawName.includes('.')
      ? rawName
      : `${packageName}.${rawName}`;
    const shortName = fullName.split('.').pop() ?? fullName;
    const exportedMatch = block.match(/android:exported\s*=\s*["'](true|false)["']/i);
    const labelMatch = block.match(/android:label\s*=\s*["']([^"']+)["']/);
    const isLauncher =
      block.includes('android.intent.action.MAIN') ||
      block.includes('android.intent.category.LAUNCHER') ||
      shortName === 'MainActivity';

    activities.push({
      name: fullName,
      shortName,
      exported: exportedMatch ? exportedMatch[1].toLowerCase() === 'true' : isLauncher,
      isLauncher,
      label: resolveStringResource(labelMatch?.[1], stringsMap) || undefined,
    });
  }

  return {
    filePath: manifestFile.path,
    packageName,
    appLabel,
    permissions,
    activities,
  };
}

export function parseAndroidLayouts(files: ProjectFile[]): ParsedAndroidLayout[] {
  const stringsMap = extractAndroidStrings(files);
  const layoutFiles = files.filter((f) =>
    /(?:^|\/)res\/layout[^/]*\/[^/]+\.xml$/i.test(f.path)
  );

  return layoutFiles.map((lf) => {
    const widgets: ParsedLayoutWidget[] = [];
    const tagRegex = /<(\/?)([a-zA-Z0-9_.]+)\b([^>]*?)(\/?)>/g;
    let depth = 0;
    let tm: RegExpExecArray | null;

    while ((tm = tagRegex.exec(lf.content)) !== null) {
      const isClosing = tm[1] === '/';
      const rawTag = tm[2];
      const attrs = tm[3] ?? '';
      const selfClosing = tm[4] === '/';

      if (rawTag.startsWith('?')) continue;
      if (isClosing) {
        depth = Math.max(0, depth - 1);
        continue;
      }

      const shortTag = rawTag.split('.').pop() ?? rawTag;
      const idMatch = attrs.match(/android:id\s*=\s*["']@(?:\+)?id\/([^"']+)["']/);
      const textMatch = attrs.match(/android:text\s*=\s*["']([^"']+)["']/);
      const hintMatch = attrs.match(/android:hint\s*=\s*["']([^"']+)["']/);

      let type: ParsedLayoutWidget['type'] = 'Other';
      if (shortTag.includes('TextView') || shortTag === 'Text') type = 'TextView';
      else if (shortTag.includes('Button')) type = 'Button';
      else if (shortTag.includes('EditText') || shortTag.includes('TextInput')) type = 'EditText';
      else if (shortTag.includes('Switch')) type = 'Switch';
      else if (shortTag.includes('CheckBox')) type = 'CheckBox';
      else if (shortTag.includes('ProgressBar')) type = 'ProgressBar';
      else if (
        shortTag.includes('Layout') ||
        shortTag.includes('ViewGroup') ||
        shortTag.includes('CardView') ||
        shortTag.includes('ScrollView')
      ) {
        type = 'Container';
      }

      if (type !== 'Container' || idMatch || textMatch) {
        widgets.push({
          id: idMatch?.[1] ?? `${shortTag.toLowerCase()}_${widgets.length + 1}`,
          type,
          rawTag: shortTag,
          text: resolveStringResource(textMatch?.[1], stringsMap),
          hint: resolveStringResource(hintMatch?.[1], stringsMap) || undefined,
          depth,
        });
      }

      if (!selfClosing) depth++;
    }

    const name = lf.path.split('/').pop() ?? lf.path;
    return { filePath: lf.path, name, widgets };
  });
}

export function executeProjectInAndroidSandbox(
  files: ProjectFile[],
  parsedProject: ParsedGradleProject,
  targetEntryClass?: string
): AndroidRuntimeExecution {
  const targetMod =
    parsedProject.modules.find((m) => m.androidConfig) ??
    parsedProject.modules.find((m) => m.mainClass) ??
    parsedProject.modules[0];

  if (!targetMod) {
    return {
      compiledOk: false,
      classCount: 0,
      entryClass: targetEntryClass ?? 'MainActivity',
      stdout: [],
      errors: ['No se encontró ningún módulo Gradle configurable en el espacio de trabajo.'],
      callableMethods: [],
    };
  }

  const allSources = files.filter(
    (f) =>
      (f.path.endsWith('.kt') || f.path.endsWith('.java')) &&
      !f.path.includes('/src/test/') &&
      !f.path.includes('/src/androidTest/') &&
      !f.path.startsWith('src/test/') &&
      !f.path.includes('/build/')
  );

  if (allSources.length === 0) {
    return {
      compiledOk: false,
      classCount: 0,
      entryClass: targetEntryClass ?? 'MainActivity',
      stdout: [],
      errors: ['El proyecto no contiene archivos .kt o .java principales para ejecutar.'],
      callableMethods: [],
    };
  }

  const compiled = compileSources(
    allSources,
    targetMod.modulePath,
    targetMod.javaVersion,
    targetMod.dependencies,
    [],
    false
  );

  const errors = compiled.diagnostics
    .filter((d) => d.severity === 'error')
    .map((d) => `${d.file}:${d.line}: ${d.message}`);

  if (errors.length > 0) {
    return {
      compiledOk: false,
      classCount: compiled.classes.length,
      entryClass: targetEntryClass ?? targetMod.mainClass ?? 'MainActivity',
      stdout: [],
      errors,
      callableMethods: [],
    };
  }

  const preferredEntry =
    targetEntryClass ??
    targetMod.mainClass ??
    compiled.classes.find((c) => c.className.includes('Activity'))?.fqcn ??
    compiled.classes.find((c) =>
      c.methods.some((m) => m.name === 'main' || m.name === 'onCreate')
    )?.fqcn ??
    compiled.classes[0]?.fqcn ??
    'MainActivity';

  const runResult = runMainEntry(compiled.classes, preferredEntry);

  const callableMethods = compiled.classes.flatMap((c) =>
    c.methods.map((m) => ({
      className: c.className,
      methodName: m.name,
      params: m.params,
    }))
  );

  return {
    compiledOk: !runResult.error,
    classCount: compiled.classes.length,
    entryClass: preferredEntry,
    stdout: runResult.output,
    errors: runResult.error ? [runResult.error] : [],
    callableMethods,
  };
}
