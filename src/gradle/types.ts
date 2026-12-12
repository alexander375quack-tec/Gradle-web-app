export type FileLanguage = 'gradle' | 'kotlin' | 'java' | 'properties' | 'xml' | 'text';

export interface ProjectFile {
  path: string;
  content: string;
  language: FileLanguage;
}

export interface ProjectTemplate {
  id: string;
  name: string;
  subtitle: string;
  dsl: 'groovy' | 'kotlin';
  files: ProjectFile[];
}

export interface GradlePlugin {
  id: string;
  version?: string;
  apply: boolean;
  line: number;
}

export type DependencyScope =
  | 'implementation'
  | 'api'
  | 'compileOnly'
  | 'runtimeOnly'
  | 'testImplementation'
  | 'testRuntimeOnly'
  | 'annotationProcessor';

export interface GradleDependency {
  scope: DependencyScope;
  group?: string;
  artifact?: string;
  version?: string;
  projectPath?: string;
  raw: string;
  line: number;
}

export interface CustomGradleTask {
  name: string;
  group: string;
  description: string;
  dependsOn: string[];
  printMessages: string[];
  line: number;
}

export interface Diagnostic {
  severity: 'error' | 'warning';
  file: string;
  line: number;
  column: number;
  message: string;
  source: 'gradle' | 'javac' | 'kotlinc' | 'test';
}

export interface ParsedModule {
  modulePath: string; // "" for root, ":app", ":core"
  dirPrefix: string; // "" for root, "app/", "core/"
  buildFilePath: string;
  dsl: 'groovy' | 'kotlin';
  plugins: GradlePlugin[];
  repositories: string[];
  dependencies: GradleDependency[];
  group: string;
  version: string;
  javaVersion: number;
  mainClass: string | null;
  androidConfig: {
    namespace?: string;
    compileSdk?: number;
    applicationId?: string;
    minSdk?: number;
    targetSdk?: number;
    versionName?: string;
  } | null;
  customTasks: CustomGradleTask[];
  configErrors: Diagnostic[];
}

export interface ParsedGradleProject {
  rootProjectName: string;
  includedModules: string[];
  modules: ParsedModule[];
  properties: Record<string, string>;
  settingsErrors: Diagnostic[];
}

export type TaskOutcome =
  | 'EXECUTED'
  | 'UP-TO-DATE'
  | 'FROM-CACHE'
  | 'NO-SOURCE'
  | 'FAILED'
  | 'SKIPPED';

export interface GradleTaskNode {
  id: string;
  name: string;
  module: string;
  group:
    | 'Build'
    | 'Verification'
    | 'Application'
    | 'Documentation'
    | 'Distribution'
    | 'Publishing'
    | 'Android'
    | 'Help'
    | 'Build Setup'
    | 'Custom';
  description: string;
  dependsOn: string[];
  inputs: string[];
  outputs: string[];
}

export interface TaskExecutionRecord {
  taskId: string;
  name: string;
  module: string;
  group: GradleTaskNode['group'];
  outcome: TaskOutcome;
  durationMs: number;
  startOffsetMs: number;
  cacheKey: string;
  reason: string;
  dependsOn: string[];
}

export interface LogEntry {
  id: string;
  level: 'LIFECYCLE' | 'INFO' | 'WARN' | 'ERROR' | 'OUTPUT';
  text: string;
  timestampMs: number;
}

export interface BuildArtifact {
  path: string;
  kind:
    | 'jar'
    | 'apk'
    | 'deb'
    | 'bundle'
    | 'zip'
    | 'pom'
    | 'docs'
    | 'coverage'
    | 'class'
    | 'manifest'
    | 'report'
    | 'resource';
  sizeBytes: number;
  content: string;
  binaryBase64?: string;
}

export interface TestCaseResult {
  className: string;
  methodName: string;
  module: string;
  status: 'PASSED' | 'FAILED';
  durationMs: number;
  message?: string;
}

export interface DependencyTreeNode {
  label: string;
  scope?: string;
  resolvedVersion?: string;
  children: DependencyTreeNode[];
}

export interface GradleCliFlags {
  buildCache: boolean;
  rerunTasks: boolean;
  offline: boolean;
  info: boolean;
  stacktrace: boolean;
  parallel: boolean;
  continueOnFailure: boolean;
  dryRun?: boolean;
  quiet?: boolean;
  debug?: boolean;
  refreshDependencies?: boolean;
  scan?: boolean;
  showVersion?: boolean;
  showHelp?: boolean;
  daemonStatus?: boolean;
  stopDaemon?: boolean;
  gradleVersion?: string;
  distributionType?: 'bin' | 'all';
  excludedTasks?: string[];
  taskDetailTarget?: string;
  testFilter?: string;
  dependencyInsightTarget?: string;
  configurationFilter?: string;
  showAllTasks?: boolean;
  appArgs?: string;
  initType?: string;
  initDsl?: 'groovy' | 'kotlin';
  jvmVersion?: number;
}

export interface BuildRunResult {
  id: string;
  command: string;
  requestedTasks: string[];
  flags: GradleCliFlags;
  success: boolean;
  startedAt: number;
  totalDurationMs: number;
  tasks: TaskExecutionRecord[];
  diagnostics: Diagnostic[];
  logs: LogEntry[];
  artifacts: BuildArtifact[];
  testResults: TestCaseResult[];
  programOutput: string[];
  dependencyTree: DependencyTreeNode[];
  generatedFiles?: ProjectFile[];
}

export interface CachedTaskEntry {
  cacheKey: string;
  artifacts: BuildArtifact[];
  testResults: TestCaseResult[];
  compiledClasses: CompiledClassInfo[];
  timestamp: number;
}

export interface CompiledClassInfo {
  module: string;
  packageName: string;
  className: string;
  fqcn: string;
  filePath: string;
  methods: Array<{
    name: string;
    returnType: string;
    params: Array<{ type: string; name: string }>;
    body: string;
    isStatic: boolean;
    annotations: string[];
  }>;
  fields: Array<{
    name: string;
    type: string;
    initialValue?: string;
  }>;
  javaMajorVersion: number;
}

export interface ImportedGitHubRepoPayload {
  owner: string;
  repo: string;
  fullName: string;
  branch: string;
  defaultBranch: string;
  commitSha: string;
  htmlUrl: string;
  private: boolean;
  isEmpty?: boolean;
  files: Array<{ path: string; content: string }>;
  skippedCount?: number;
  truncated?: boolean;
}

export interface LinkedGitHubRepo {
  owner: string;
  repo: string;
  fullName: string;
  branch: string;
  defaultBranch: string;
  commitSha: string;
  htmlUrl: string;
  private: boolean;
  originalFiles: Record<string, string>;
  skippedCount?: number;
  truncated?: boolean;
}

