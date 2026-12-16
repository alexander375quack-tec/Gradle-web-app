import { ParsedGradleProject, ProjectFile } from './types';

export const ANDROID_WORKFLOW_PATH = '.github/workflows/build-android-apk.yml';
export const JVM_WORKFLOW_PATH = '.github/workflows/gradle-ci.yml';

export function detectIsAndroidProject(
  parsedProject: ParsedGradleProject,
  files: ProjectFile[]
): boolean {
  return (
    parsedProject.modules.some(
      (m) =>
        Boolean(m.androidConfig) ||
        m.plugins.some((p) => p.id.toLowerCase().includes('android'))
    ) ||
    files.some(
      (f) =>
        f.path.endsWith('src/main/AndroidManifest.xml') ||
        f.path.endsWith('src/androidMain/AndroidManifest.xml')
    )
  );
}

export function generateAndroidWorkflowYaml(projectName: string): string {
  const safeName = (projectName || 'android-app').replace(/[\r\n:]/g, ' ').trim();
  return `name: Build Android APK (${safeName})

on:
  push:
    branches: [ main, master ]
  pull_request:
    branches: [ main, master ]
  workflow_dispatch:

jobs:
  build-apk:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout proyecto
        uses: actions/checkout@v4

      - name: Configurar JDK 17
        uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: '17'

      - name: Configurar Android SDK
        uses: android-actions/setup-android@v3

      - name: Preparar Gradle Wrapper
        run: |
          chmod +x gradlew || true
          if [ ! -f "gradle/wrapper/gradle-wrapper.jar" ] && command -v gradle >/dev/null 2>&1; then
            gradle wrapper --gradle-version 8.11.1 || true
          fi

      - name: Compilar APK Debug real (aapt2 + d8 + apksigner)
        run: ./gradlew assembleDebug --no-daemon || gradle assembleDebug --no-daemon

      - name: Subir APK instalable
        uses: actions/upload-artifact@v4
        with:
          name: ${safeName || 'app'}-debug-apk
          path: "**/build/outputs/apk/debug/*.apk"
`;
}

export function generateJvmWorkflowYaml(
  projectName: string,
  javaVersion = 21
): string {
  const safeName = (projectName || 'gradle-app').replace(/[\r\n:]/g, ' ').trim();
  const safeJava = Number.isFinite(javaVersion) ? Math.min(Math.max(javaVersion, 8), 23) : 21;
  return `name: Gradle CI (${safeName})

on:
  push:
    branches: [ main, master ]
  pull_request:
    branches: [ main, master ]
  workflow_dispatch:

jobs:
  build-and-test:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout proyecto
        uses: actions/checkout@v4

      - name: Configurar JDK ${safeJava}
        uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: '${safeJava}'

      - name: Preparar Gradle
        uses: gradle/actions/setup-gradle@v4

      - name: Compilar y ejecutar pruebas
        run: |
          chmod +x gradlew || true
          ./gradlew build --no-daemon || gradle build --no-daemon

      - name: Subir artefactos compilados
        uses: actions/upload-artifact@v4
        with:
          name: ${safeName || 'gradle'}-build-artifacts
          path: |
            **/build/libs/*.jar
            **/build/reports/tests/test/**
`;
}

export function listWorkflowPaths(files: ProjectFile[]): string[] {
  return files
    .map((f) => f.path)
    .filter(
      (p) =>
        p.startsWith('.github/workflows/') &&
        (p.endsWith('.yml') || p.endsWith('.yaml'))
    )
    .sort();
}

export function ensureWorkflowFiles(
  files: ProjectFile[],
  parsedProject: ParsedGradleProject,
  isAndroid: boolean,
  options?: { forceRegenerate?: boolean }
): {
  files: ProjectFile[];
  addedPaths: string[];
  workflowPaths: string[];
} {
  const existingWorkflowPaths = listWorkflowPaths(files);
  const targetPath = isAndroid ? ANDROID_WORKFLOW_PATH : JVM_WORKFLOW_PATH;
  const javaVersion = parsedProject.modules[0]?.javaVersion ?? 21;
  const yamlContent = isAndroid
    ? generateAndroidWorkflowYaml(parsedProject.rootProjectName)
    : generateJvmWorkflowYaml(parsedProject.rootProjectName, javaVersion);

  if (existingWorkflowPaths.length > 0 && !options?.forceRegenerate) {
    return {
      files,
      addedPaths: [],
      workflowPaths: existingWorkflowPaths,
    };
  }

  const nextFiles = files.filter((f) => f.path !== targetPath);
  nextFiles.push({
    path: targetPath,
    language: 'text',
    content: yamlContent,
  });

  return {
    files: nextFiles,
    addedPaths: [targetPath],
    workflowPaths: listWorkflowPaths(nextFiles),
  };
}

export function ensureGradleWrapperForRemoteCi(
  files: ProjectFile[],
  projectName: string
): ProjectFile[] {
  const existingPaths = new Set(files.map((f) => f.path));
  const extra: ProjectFile[] = [];

  if (!existingPaths.has('gradle/wrapper/gradle-wrapper.properties')) {
    extra.push({
      path: 'gradle/wrapper/gradle-wrapper.properties',
      language: 'properties',
      content: `distributionBase=GRADLE_USER_HOME
distributionPath=wrapper/dists
distributionUrl=https\\://services.gradle.org/distributions/gradle-8.11.1-bin.zip
networkTimeout=10000
validateDistributionUrl=true
zipStoreBase=GRADLE_USER_HOME
zipStorePath=wrapper/dists
`,
    });
  }

  if (!existingPaths.has('gradlew')) {
    extra.push({
      path: 'gradlew',
      language: 'text',
      content: `#!/bin/sh
# Gradle Wrapper generado por Gradle Studio (${projectName})
if [ -f "gradle/wrapper/gradle-wrapper.jar" ]; then
  exec java -Xmx64m -Xms64m -jar "gradle/wrapper/gradle-wrapper.jar" "$@"
else
  exec gradle "$@"
fi
`,
    });
  }

  if (!existingPaths.has('gradlew.bat')) {
    extra.push({
      path: 'gradlew.bat',
      language: 'text',
      content: `@rem Gradle Wrapper generado por Gradle Studio (${projectName})
@echo off
if exist "gradle\\wrapper\\gradle-wrapper.jar" (
  java -Xmx64m -Xms64m -jar "gradle\\wrapper\\gradle-wrapper.jar" %*
) else (
  gradle %*
)
`,
    });
  }

  return extra.length > 0 ? [...files, ...extra] : files;
}
