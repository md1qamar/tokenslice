#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildAutoBenchmarkCases,
  buildCompactRepoMap,
  compressLogOutput,
  getTokenizer,
  indexRepository,
  runBenchmark,
  sliceContext,
} from './index.js';
import { BenchmarkSummary } from './types.js';

function padRight(value: string, width: number): string {
  return value.length >= width ? value.slice(0, width) : value + ' '.repeat(width - value.length);
}

function padLeft(value: string, width: number): string {
  return value.length >= width ? value.slice(0, width) : ' '.repeat(width - value.length) + value;
}

function formatBenchmarkTable(summary: BenchmarkSummary): string {
  const lines: string[] = [];
  lines.push('');
  lines.push('================================================================================');
  lines.push(' TokenSlice v0.1.0 — Live AST Context Slicing & Log Compression Benchmark');
  lines.push('================================================================================');
  lines.push(`Target Repo : ${summary.targetDir}`);
  lines.push(
    `Indexed     : ${summary.repoStats.totalFiles} files | ${summary.repoStats.totalLines} lines | ${summary.repoStats.totalSymbols} AST symbols | ${summary.repoStats.totalTokens.toLocaleString()} raw tokens`
  );
  lines.push(`Tokenizer   : ${summary.tokenizerId}`);
  lines.push('');

  lines.push('1) CODE CONTEXT SLICING (Naive Target+Import Reads vs. Surgical AST Slice)');
  lines.push('-'.repeat(80));
  lines.push(
    `${padRight('Task / Target', 32)} ${padLeft('Naive', 8)} ${padLeft('Sliced', 8)} ${padLeft('Saved', 8)} ${padLeft('vsRepo', 8)} ${padLeft('Recall', 8)}`
  );
  lines.push('-'.repeat(80));

  for (const c of summary.codeCases) {
    lines.push(
      `${padRight(c.title, 32)} ${padLeft(String(c.naiveFilesTokens), 8)} ${padLeft(
        String(c.slicedTokens),
        8
      )} ${padLeft(c.savedVsNaivePercent + '%', 8)} ${padLeft(
        c.savedVsFullRepoPercent + '%',
        8
      )} ${padLeft(c.recallPercent + '%', 8)}`
    );
  }
  lines.push('-'.repeat(80));
  lines.push(
    `${padRight('AVERAGE', 32)} ${padLeft(String(summary.totals.avgNaiveTokens), 8)} ${padLeft(
      String(summary.totals.avgSlicedTokens),
      8
    )} ${padLeft(summary.totals.avgSavedVsNaivePercent + '%', 8)} ${padLeft(
      summary.totals.avgSavedVsFullRepoPercent + '%',
      8
    )} ${padLeft(summary.totals.overallCodeRecallPercent + '%', 8)}`
  );
  lines.push('');

  lines.push('2) TERMINAL / TEST LOG COMPRESSION');
  lines.push('-'.repeat(80));
  for (const l of summary.logCases) {
    lines.push(
      `Source      : ${l.name} [${l.sourceKind}]`
    );
    lines.push(
      `Lines       : ${l.rawLines} raw -> ${l.compressedLines} compressed`
    );
    lines.push(
      `Tokens      : ${l.rawTokens} raw -> ${l.compressedTokens} compressed (${l.savedPercent}% saved)`
    );
    lines.push(
      `Error Recall: ${l.recallPercent}% (${l.requiredFailures.length - l.missingFailures.length}/${l.requiredFailures.length} critical failure markers preserved)`
    );
  }
  lines.push('================================================================================');
  lines.push('');
  return lines.join('\n');
}

function printHelp(): void {
  console.log(`tokenslice v0.1.0 — Surgical AST Context Slicer & Log Compressor

Usage:
  tokenslice bench [dir] [--top N] [--tokenizer ID] [--json]
  tokenslice slice <dir> --query "..." [--budget N] [--tokenizer ID] [--json]
                                                  Slice minimal AST context for a coding task
  tokenslice map <dir>                            Print compact AST repo map
  tokenslice compress-log <file> [--json]         Compress a raw test/build/CI log file

Examples:
  tokenslice bench ../src --top 5
  tokenslice slice ../src --query "Fix redactBugReport email masking"
  tokenslice map ../src
`);
}

function parseFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

function commandDirectory(args: string[]): string {
  const withValue = ['--tokenizer', '--top', '--query', '--budget'];
  return args.find((arg, index) => index > 0 && !arg.startsWith('-') && !withValue.includes(args[index - 1])) ?? '.';
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === '--help' || cmd === '-h') {
    printHelp();
    return;
  }

  if (cmd === '--version' || cmd === '-v') {
    console.log('0.1.0');
    return;
  }

  const asJson = args.includes('--json');
  const tokenizer = getTokenizer(parseFlagValue(args, '--tokenizer'));

  if (cmd === 'bench') {
    const dirArg = commandDirectory(args);
    const topRaw = parseFlagValue(args, '--top');
    const topCases = topRaw ? Math.max(1, Number(topRaw)) : 5;
    const summary = await runBenchmark({ targetDir: dirArg, topCases, tokenizer });
    if (asJson) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(formatBenchmarkTable(summary));
      if (summary.codeCases.length > 0) {
        const preview = buildAutoBenchmarkCases(
          await indexRepository(dirArg, { tokenizer }),
          1
        )[0];
        if (preview) {
          console.log(`Sample Verified Required Symbols (${preview.title}): ${preview.requiredSymbols.join(', ')}`);
        }
      }
    }
    return;
  }

  if (cmd === 'map') {
    const dirArg = args.slice(1).find((a) => !a.startsWith('-')) ?? '.';
    const index = await indexRepository(dirArg);
    console.log(`# Repo Map: ${path.resolve(dirArg)} (${index.stats.totalFiles} files, ~${index.stats.totalTokens} tokens)\n`);
    console.log(buildCompactRepoMap(index, 40));
    return;
  }

  if (cmd === 'slice') {
    const dirArg = commandDirectory(args);
    const query = parseFlagValue(args, '--query') ?? '';
    if (!query) {
      console.error('Error: --query "..." is required for slice command.');
      process.exitCode = 1;
      return;
    }
    const budgetRaw = parseFlagValue(args, '--budget');
    const tokenBudget = budgetRaw ? Number(budgetRaw) : 4000;
    const includeRepoMap = args.includes('--map');
    const index = await indexRepository(dirArg, { tokenizer });
    const result = sliceContext(index, { query, tokenBudget, includeRepoMap }, tokenizer);

    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Saved ${result.savedVsNaiveFilesPercent}% vs naive file reads (${result.naiveFilesBaselineTokens} -> ${result.slicedTokens} tokens) | ${result.savedVsFullRepoPercent}% vs full repo (${result.fullRepoBaselineTokens} tokens)\n`
      );
      console.log(result.renderedContext);
    }
    return;
  }

  if (cmd === 'compress-log') {
    const fileArg = args.slice(1).find((a) => !a.startsWith('-'));
    if (!fileArg) {
      console.error('Error: provide a log file path.');
      process.exitCode = 1;
      return;
    }
    const raw = await fs.readFile(path.resolve(fileArg), 'utf8');
    const res = compressLogOutput(raw);
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(
        `Compressed ${res.rawTokens} -> ${res.compressedTokens} tokens (${res.savedPercent}% saved)\n`
      );
      console.log(res.compressedText);
    }
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
