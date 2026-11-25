/**
 * Core extensible contracts for TokenSlice.
 * Designed so v0.1 CLI/Benchmark, v0.2 MCP Server, v0.3 Visual X-Ray UI,
 * and v0.4+ Multi-Language Tree-Sitter / Hybrid Model Routers share one stable API.
 */

export type SymbolKind =
  | 'function'
  | 'class'
  | 'method'
  | 'interface'
  | 'type'
  | 'enum'
  | 'const'
  | 'component';

export interface ParsedImport {
  specifier: string;
  resolvedPath?: string;
  importedNames: string[];
  defaultImport?: string;
  namespaceImport?: string;
  isTypeOnly: boolean;
  startLine: number;
  endLine: number;
  rawText: string;
}

export interface InnerBlock {
  name: string;
  kind: 'state' | 'effect' | 'handler' | 'return-jsx' | 'statement';
  startLine: number;
  endLine: number;
  lineCount: number;
  signature: string;
  bodyText: string;
  rawTokens: number;
}

export interface ParsedSymbol {
  /** Unique ID: "<relativePath>#<qualifiedName>@<startLine>" */
  id: string;
  filePath: string;
  relativePath: string;
  name: string;
  qualifiedName: string;
  kind: SymbolKind;
  exported: boolean;
  startLine: number;
  endLine: number;
  lineCount: number;
  /** Compact 1-line or header declaration without implementation body */
  signature: string;
  docComment?: string;
  bodyText: string;
  rawTokens: number;
  signatureTokens: number;
  /** Identifiers referenced inside this symbol's AST subtree */
  referencedIdentifiers: string[];
  /** Optional inner AST statements for large functions/React components */
  innerBlocks?: InnerBlock[];
}

export interface ParsedFile {
  filePath: string;
  relativePath: string;
  language: string;
  lineCount: number;
  charCount: number;
  rawTokens: number;
  imports: ParsedImport[];
  symbols: ParsedSymbol[];
  rawContent: string;
}

export interface CallerReference {
  callerSymbolId: string;
  callerFile: string;
  callerName: string;
  callerLine: number;
  signature: string;
}

export interface RepoIndexStats {
  totalFiles: number;
  totalLines: number;
  totalChars: number;
  totalTokens: number;
  totalSymbols: number;
  languages: Record<string, number>;
}

export interface RepoIndex {
  rootDir: string;
  createdAt: string;
  tokenizerId: string;
  files: ParsedFile[];
  fileMap: Map<string, ParsedFile>;
  symbolById: Map<string, ParsedSymbol>;
  symbolsByName: Map<string, ParsedSymbol[]>;
  callersBySymbolId: Map<string, CallerReference[]>;
  stats: RepoIndexStats;
}

export interface TokenizerAdapter {
  readonly id: string;
  readonly name: string;
  countTokens(text: string): number;
  estimateCostUsd(tokens: number, modelId?: string): number;
}

export interface LanguageAdapter {
  readonly id: string;
  readonly extensions: readonly string[];
  parseFile(
    filePath: string,
    relativePath: string,
    content: string,
    tokenizer: TokenizerAdapter
  ): ParsedFile;
}

export interface SliceRequest {
  query: string;
  targetFiles?: string[];
  targetSymbols?: string[];
  tokenBudget?: number;
  maxTargets?: number;
  maxDependencyHops?: number;
  includeCallers?: boolean;
  includeCollapsedSiblings?: boolean;
  includeRepoMap?: boolean;
}

export type SliceReason = 'primary-match' | 'dependency-type' | 'dependency-helper' | 'local-helper' | 'caller-signature';

export interface SlicedSymbolEntry {
  symbol: ParsedSymbol;
  reason: SliceReason;
  score: number;
  mode: 'full' | 'signature-only';
  renderedTokens: number;
}

export interface SlicedFileBlock {
  relativePath: string;
  rawFileTokens: number;
  slicedFileTokens: number;
  collapsedSymbols: number;
  omittedLines: number;
  entries: SlicedSymbolEntry[];
  renderedCode: string;
}

export interface SliceDiagnostics {
  matchedQueryTerms: string[];
  candidatesEvaluated: number;
  budgetTokens: number;
  budgetUsedPercent: number;
  droppedByBudget: string[];
  elapsedMs: number;
}

export interface SliceResult {
  query: string;
  /** Tokens if an agent naively read target files + directly imported local files */
  naiveFilesBaselineTokens: number;
  /** Tokens if a repo-packer dumped the whole codebase */
  fullRepoBaselineTokens: number;
  /** Actual tokens in the compiled surgical slice */
  slicedTokens: number;
  savedVsNaiveFilesTokens: number;
  savedVsNaiveFilesPercent: number;
  savedVsFullRepoTokens: number;
  savedVsFullRepoPercent: number;
  matchedTargets: ParsedSymbol[];
  fileBlocks: SlicedFileBlock[];
  callerSummaries: CallerReference[];
  repoMapSnippet: string;
  renderedContext: string;
  diagnostics: SliceDiagnostics;
}

export interface LogCompressOptions {
  collapsePassingTests?: boolean;
  collapseNodeModulesFrames?: boolean;
  deduplicateLines?: boolean;
  stripAnsi?: boolean;
  maxContextLinesAroundFailure?: number;
}

export interface LogCompressRule {
  readonly id: string;
  readonly description: string;
  apply(lines: string[], options: LogCompressOptions, state: LogCompressState): string[];
}

export interface LogCompressState {
  ansiStrippedCount: number;
  passingTestsCollapsed: number;
  nodeModulesFramesCollapsed: number;
  duplicateLinesCollapsed: number;
  preservedErrors: string[];
}

export interface LogCompressResult {
  rawText: string;
  compressedText: string;
  rawLines: number;
  compressedLines: number;
  rawTokens: number;
  compressedTokens: number;
  savedTokens: number;
  savedPercent: number;
  stats: LogCompressState;
}

export interface BenchmarkCase {
  id: string;
  title: string;
  query: string;
  targetSymbols?: string[];
  targetFiles?: string[];
  requiredSymbols: string[];
  tokenBudget?: number;
}

export interface BenchmarkCaseResult {
  id: string;
  title: string;
  query: string;
  naiveFilesTokens: number;
  fullRepoTokens: number;
  slicedTokens: number;
  savedVsNaivePercent: number;
  savedVsFullRepoPercent: number;
  estimatedNaiveCostUsd: number;
  estimatedSlicedCostUsd: number;
  requiredSymbols: string[];
  foundRequiredSymbols: string[];
  missingRequiredSymbols: string[];
  recallPercent: number;
  elapsedMs: number;
}

export interface LogBenchmarkResult {
  name: string;
  sourceKind: 'live-command' | 'ci-failure-fixture';
  rawTokens: number;
  compressedTokens: number;
  savedTokens: number;
  savedPercent: number;
  rawLines: number;
  compressedLines: number;
  requiredFailures: string[];
  missingFailures: string[];
  recallPercent: number;
}

export interface BenchmarkSummary {
  schemaVersion: '1.0';
  generatedAt: string;
  targetDir: string;
  tokenizerId: string;
  repoStats: RepoIndexStats;
  codeCases: BenchmarkCaseResult[];
  logCases: LogBenchmarkResult[];
  totals: {
    avgNaiveTokens: number;
    avgSlicedTokens: number;
    avgSavedVsNaivePercent: number;
    avgSavedVsFullRepoPercent: number;
    overallCodeRecallPercent: number;
    overallLogSavedPercent: number;
    overallLogRecallPercent: number;
  };
}
