import path from 'node:path';
import {
  BenchmarkCase,
  BenchmarkCaseResult,
  BenchmarkSummary,
  LogBenchmarkResult,
  ParsedSymbol,
  RepoIndex,
  TokenizerAdapter,
} from '../types.js';
import { compressLogOutput } from '../compressors/index.js';
import { getTokenizer } from '../tokenizers/index.js';
import { indexRepository } from './repoIndexer.js';
import { sliceContext } from './contextSlicer.js';

function discoverLocalDependenciesForGroundTruth(
  sym: ParsedSymbol,
  index: RepoIndex
): string[] {
  const file = index.fileMap.get(sym.filePath);
  if (!file) return [];

  const required: string[] = [];
  const seen = new Set<string>([sym.name]);

  // Referenced same-file helpers
  for (const sib of file.symbols) {
    if (!seen.has(sib.name) && sym.referencedIdentifiers.includes(sib.name)) {
      seen.add(sib.name);
      required.push(sib.name);
    }
  }

  // Referenced imported local symbols
  for (const imp of file.imports) {
    if (!imp.resolvedPath) continue;
    const depFile = index.fileMap.get(imp.resolvedPath);
    if (!depFile) continue;
    for (const ref of sym.referencedIdentifiers) {
      if (seen.has(ref)) continue;
      if (imp.importedNames.includes(ref) || imp.defaultImport === ref) {
        const match = depFile.symbols.find((s) => s.exported && s.name === ref);
        if (match) {
          seen.add(match.name);
          required.push(match.name);
        }
      }
    }
  }

  return required.slice(0, 4);
}

/**
 * Dynamically generates realistic engineering benchmark cases from ANY real codebase.
 * Prioritizes non-trivial symbols in large files with cross-file dependencies.
 */
export function buildAutoBenchmarkCases(index: RepoIndex, topN = 5): BenchmarkCase[] {
  const collectCandidates = (minLines: number) => {
    const scored: Array<{ sym: ParsedSymbol; score: number; deps: string[] }> = [];

    for (const sym of index.symbolById.values()) {
      if (sym.kind === 'interface' || sym.kind === 'type' || sym.kind === 'enum') continue;
      if (sym.lineCount < minLines) continue;

      const file = index.fileMap.get(sym.filePath);
      if (!file || file.symbols.length < 2) continue;

      const deps = discoverLocalDependenciesForGroundTruth(sym, index);
      const crossFileFactor = deps.length + 1;
      const fileSizeWeight = Math.log2(file.rawTokens + 16);
      const siblingBonus = Math.min(file.symbols.length, 10);
      const score = fileSizeWeight * crossFileFactor * (1 + siblingBonus * 0.2) + sym.lineCount * 0.4;

      scored.push({ sym, score, deps });
    }
    return scored.sort((a, b) => b.score - a.score);
  };

  let scored = collectCandidates(12);
  if (scored.length === 0) {
    scored = collectCandidates(3);
  }

  // Pick top N from distinct files so the benchmark spans the whole repository
  const picked: BenchmarkCase[] = [];
  const usedFiles = new Set<string>();

  for (const candidate of scored) {
    if (usedFiles.has(candidate.sym.relativePath)) continue;
    usedFiles.add(candidate.sym.relativePath);

    const fileBase = path.basename(candidate.sym.relativePath);

    // If symbol is a monolithic React component/function with inner handlers, target a real inner handler!
    const innerHandler = candidate.sym.innerBlocks?.find(
      (b) => b.kind === 'handler' && b.lineCount >= 6
    );
    const query = innerHandler
      ? `Fix ${innerHandler.name} logic inside ${candidate.sym.name} in ${fileBase}`
      : `Fix edge case in ${candidate.sym.name} inside ${fileBase} preserving its imported types and helpers`;

    const requiredSymbols = innerHandler
      ? Array.from(new Set([candidate.sym.name, innerHandler.name, ...candidate.deps]))
      : [candidate.sym.name, ...candidate.deps];

    picked.push({
      id: `case-${picked.length + 1}`,
      title: innerHandler
        ? `${candidate.sym.name}.${innerHandler.name}`
        : `${candidate.sym.name} (${fileBase})`,
      query,
      targetSymbols: [candidate.sym.name],
      targetFiles: [candidate.sym.relativePath],
      requiredSymbols,
      tokenBudget: 4500,
    });

    if (picked.length >= topN) break;
  }

  return picked;
}

/**
 * Generates a realistic multi-runner CI failure log (ANSI codes, passing tests,
 * repeated bundler warnings, and deep node_modules stack traces) to test log compression.
 */
export function createCiFailureLogSample(): string {
  const lines: string[] = [];
  lines.push('\x1b[36m> app@2.0.0 test\x1b[0m');
  lines.push('\x1b[36m> vitest run --reporter=verbose\x1b[0m');
  lines.push('');

  for (let i = 1; i <= 42; i++) {
    lines.push(
      `\x1b[32m ✓ \x1b[0msrc/utils/__tests__/module${((i - 1) % 6) + 1}.test.ts > suite > test case #${i} passes cleanly (${8 + (i % 19)}ms)`
    );
  }

  lines.push('');
  for (let w = 0; w < 6; w++) {
    lines.push(
      '\x1b[33mwarn\x1b[0m [vite:dep-optimize] legacy CJS module resolved via compatibility shim in bundle chunk'
    );
  }

  lines.push('');
  lines.push('\x1b[31m ✘ \x1b[0msrc/utils/__tests__/secretRedactor.test.ts > redactBugReport > masks bearer token inside nested headers');
  lines.push('\x1b[31mAssertionError: expected "Bearer sk-live-secret-token" to contain "[REDACTED_TOKEN]"\x1b[0m');
  lines.push('  Expected: "Bearer [REDACTED_TOKEN]"');
  lines.push('  Received: "Bearer sk-live-secret-token"');
  lines.push('    at Object.<anonymous> (src/utils/__tests__/secretRedactor.test.ts:44:17)');
  lines.push('    at redactBugReport (src/utils/secretRedactor.ts:122:14)');

  for (let f = 1; f <= 14; f++) {
    lines.push(
      `    at runInternalStep_${f} (node_modules/@vitest/runner/dist/index.js:${100 + f * 17}:11)`
    );
  }
  lines.push('    at processTicksAndRejections (node:internal/process/task_queues:105:5)');
  lines.push('');
  lines.push(
    '\x1b[31msrc/components/IssuePreviewModal.tsx(142,18): error TS2345: Argument of type "string | undefined" is not assignable to parameter of type "string".\x1b[0m'
  );
  lines.push('');
  lines.push('\x1b[31mTest Files  1 failed | 6 passed (7)\x1b[0m');
  lines.push('\x1b[31m     Tests  1 failed | 42 passed (43)\x1b[0m');

  return lines.join('\n');
}

export interface RunBenchmarkOptions {
  targetDir: string;
  customCases?: BenchmarkCase[];
  topCases?: number;
  tokenizer?: TokenizerAdapter;
}

export async function runBenchmark(options: RunBenchmarkOptions): Promise<BenchmarkSummary> {
  const tokenizer = options.tokenizer ?? getTokenizer();
  const index = await indexRepository(options.targetDir, { tokenizer });
  const cases = options.customCases ?? buildAutoBenchmarkCases(index, options.topCases ?? 5);

  const codeCases: BenchmarkCaseResult[] = [];

  for (const c of cases) {
    const result = sliceContext(
      index,
      {
        query: c.query,
        targetSymbols: c.targetSymbols,
        targetFiles: c.targetFiles,
        tokenBudget: c.tokenBudget ?? 4500,
      },
      tokenizer
    );

    const foundRequiredSymbols: string[] = [];
    const missingRequiredSymbols: string[] = [];

    for (const req of c.requiredSymbols) {
      // Check exact symbol identifier presence inside sliced output
      const escaped = req.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`\\b${escaped}\\b`);
      if (regex.test(result.renderedContext)) {
        foundRequiredSymbols.push(req);
      } else {
        missingRequiredSymbols.push(req);
      }
    }

    const recallPercent =
      c.requiredSymbols.length > 0
        ? Number(((foundRequiredSymbols.length / c.requiredSymbols.length) * 100).toFixed(1))
        : 100;

    codeCases.push({
      id: c.id,
      title: c.title,
      query: c.query,
      naiveFilesTokens: result.naiveFilesBaselineTokens,
      fullRepoTokens: result.fullRepoBaselineTokens,
      slicedTokens: result.slicedTokens,
      savedVsNaivePercent: result.savedVsNaiveFilesPercent,
      savedVsFullRepoPercent: result.savedVsFullRepoPercent,
      estimatedNaiveCostUsd: tokenizer.estimateCostUsd(result.naiveFilesBaselineTokens),
      estimatedSlicedCostUsd: tokenizer.estimateCostUsd(result.slicedTokens),
      requiredSymbols: c.requiredSymbols,
      foundRequiredSymbols,
      missingRequiredSymbols,
      recallPercent,
      elapsedMs: result.diagnostics.elapsedMs,
    });
  }

  // Log Compression Benchmark (clearly tagged as ci-failure-fixture)
  const rawCiLog = createCiFailureLogSample();
  const compressedLog = compressLogOutput(rawCiLog, {}, undefined, tokenizer);
  const requiredFailures = [
    'secretRedactor.test.ts:44:17',
    'secretRedactor.ts:122:14',
    'AssertionError',
    'error TS2345',
    'IssuePreviewModal.tsx(142,18)',
  ];
  const missingFailures = requiredFailures.filter(
    (marker) => !compressedLog.compressedText.includes(marker)
  );
  const logRecall = Number(
    (
      ((requiredFailures.length - missingFailures.length) / requiredFailures.length) *
      100
    ).toFixed(1)
  );

  const logCases: LogBenchmarkResult[] = [
    {
      name: 'Vitest + TypeScript + Stack-Trace CI Failure Log',
      sourceKind: 'ci-failure-fixture',
      rawTokens: compressedLog.rawTokens,
      compressedTokens: compressedLog.compressedTokens,
      savedTokens: compressedLog.savedTokens,
      savedPercent: compressedLog.savedPercent,
      rawLines: compressedLog.rawLines,
      compressedLines: compressedLog.compressedLines,
      requiredFailures,
      missingFailures,
      recallPercent: logRecall,
    },
  ];

  const avgNaiveTokens =
    codeCases.length > 0
      ? Math.round(codeCases.reduce((s, r) => s + r.naiveFilesTokens, 0) / codeCases.length)
      : 0;
  const avgSlicedTokens =
    codeCases.length > 0
      ? Math.round(codeCases.reduce((s, r) => s + r.slicedTokens, 0) / codeCases.length)
      : 0;
  const avgSavedVsNaivePercent =
    codeCases.length > 0
      ? Number(
          (
            codeCases.reduce((s, r) => s + r.savedVsNaivePercent, 0) / codeCases.length
          ).toFixed(1)
        )
      : 0;
  const avgSavedVsFullRepoPercent =
    codeCases.length > 0
      ? Number(
          (
            codeCases.reduce((s, r) => s + r.savedVsFullRepoPercent, 0) / codeCases.length
          ).toFixed(1)
        )
      : 0;
  const overallCodeRecallPercent =
    codeCases.length > 0
      ? Number(
          (codeCases.reduce((s, r) => s + r.recallPercent, 0) / codeCases.length).toFixed(1)
        )
      : 100;

  return {
    schemaVersion: '1.0',
    generatedAt: new Date().toISOString(),
    targetDir: path.resolve(options.targetDir),
    tokenizerId: tokenizer.id,
    repoStats: index.stats,
    codeCases,
    logCases,
    totals: {
      avgNaiveTokens,
      avgSlicedTokens,
      avgSavedVsNaivePercent,
      avgSavedVsFullRepoPercent,
      overallCodeRecallPercent,
      overallLogSavedPercent: logCases[0]?.savedPercent ?? 0,
      overallLogRecallPercent: logCases[0]?.recallPercent ?? 100,
    },
  };
}
