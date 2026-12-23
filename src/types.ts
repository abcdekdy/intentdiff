export type DiffLineType = 'ctx' | 'add' | 'del';

export interface DiffLine {
  type: DiffLineType;
  oldLine: number | null;
  newLine: number | null;
  content: string;
}

export interface DiffHunk {
  id: string; // Stable verifiable hunk ID, e.g. "hunk_1"
  filePath: string;
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  additions: number;
  deletions: number;
  lines: DiffLine[];
}

export interface FileDiff {
  oldPath: string;
  newPath: string;
  filePath: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  isTestFile: boolean;
  hunks: DiffHunk[];
}

export type RadarRuleId =
  | 'TEST_ASSERTION_TAMPERED'
  | 'SILENT_CATCH'
  | 'TYPE_OR_LINT_ESCAPE'
  | 'LOCAL_STATE_DEGRADATION'
  | 'OUT_OF_SCOPE_SENSITIVE_FILE'
  | 'HARDCODED_FALLBACK';

export type RiskLevel = 'high' | 'medium' | 'low' | 'ok';

export interface RadarFinding {
  id: string;
  ruleId: RadarRuleId;
  severity: 'high' | 'medium' | 'low';
  tag: string;
  title: string;
  detail: string;
  filePath: string;
  hunkId: string;
  highlightNewLines: number[];
}

export interface BlastRadiusInfo {
  filePath: string;
  referencedByCount: number;
  sampleReferrers: string[];
  summary: string;
}

export interface StoryHunkSlice {
  hunkId: string;
  filePath: string;
  lineRange: string;
  highlightNewLines: number[];
  lines: DiffLine[];
}

export interface StoryChapter {
  id: string;
  shortName: string;
  title: string;
  risk: RiskLevel;
  riskLabel: string;
  radarTags: string[];
  files: string[];
  aiClaim: string;
  staticTruth: string;
  expectedIntent: string;
  actualBehavior: string;
  blastRadius: string[];
  slices: StoryHunkSlice[];
}

export interface LLMConfig {
  provider: 'none' | 'openai' | 'gemini' | 'anthropic';
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

export interface AnalyzeRequest {
  mode: 'git' | 'demo';
  repoPath: string;
  range?: string; // e.g. "working", "staged", "HEAD~1..HEAD"
  intent?: string;
  aiSummary?: string;
  llm?: LLMConfig;
}

export interface ReviewPayload {
  meta: {
    mode: 'git' | 'demo';
    repoName: string;
    repoPath: string;
    rangeLabel: string;
    branch: string;
    generatedAt: string;
    engine: 'static-heuristic' | 'static-plus-llm';
    llmModel?: string;
    llmFallbackReason?: string;
    totalFiles: number;
    totalAdditions: number;
    totalDeletions: number;
    totalHunks: number;
  };
  intent: string;
  aiSummary: string;
  radarFindings: RadarFinding[];
  chapters: StoryChapter[];
}

export interface GitRefOption {
  value: string;
  label: string;
}
