import fs from 'node:fs/promises';
import path from 'node:path';
import {
  CallerReference,
  ParsedFile,
  ParsedSymbol,
  RepoIndex,
  RepoIndexStats,
  TokenizerAdapter,
} from '../types.js';
import { getLanguageAdapterForFile } from '../parsers/index.js';
import { getTokenizer } from '../tokenizers/index.js';

const DEFAULT_IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-test',
  'build',
  '.next',
  '.nuxt',
  '.vite',
  'coverage',
  '.cache',
  '.bugcast',
  '.smokeproof',
]);

function toPosixRelative(rootDir: string, filePath: string): string {
  return path.relative(rootDir, filePath).split(path.sep).join('/');
}

async function collectSourceFiles(dir: string, ignoreDirs: Set<string>): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results: string[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.') && entry.name !== '.env.example') {
      if (ignoreDirs.has(entry.name) || entry.isDirectory()) continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (ignoreDirs.has(entry.name)) continue;
      results.push(...(await collectSourceFiles(fullPath, ignoreDirs)));
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.d.ts')) continue;
      if (getLanguageAdapterForFile(fullPath)) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

function resolveRelativeImport(
  fromFile: string,
  specifier: string,
  knownFiles: Set<string>
): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const baseDir = path.dirname(fromFile);
  const rawTarget = path.resolve(baseDir, specifier);

  const candidates = [
    rawTarget,
    `${rawTarget}.ts`,
    `${rawTarget}.tsx`,
    `${rawTarget}.js`,
    `${rawTarget}.jsx`,
    rawTarget.replace(/\.js$/, '.ts'),
    rawTarget.replace(/\.js$/, '.tsx'),
    rawTarget.replace(/\.mjs$/, '.mts'),
    path.join(rawTarget, 'index.ts'),
    path.join(rawTarget, 'index.tsx'),
    path.join(rawTarget, 'index.js'),
  ];

  for (const candidate of candidates) {
    const normalized = path.resolve(candidate);
    if (knownFiles.has(normalized)) return normalized;
  }
  return undefined;
}

export interface IndexRepoOptions {
  ignoreDirs?: string[];
  tokenizer?: TokenizerAdapter;
}

export async function indexRepository(
  rootDir: string,
  options: IndexRepoOptions = {}
): Promise<RepoIndex> {
  const resolvedRoot = path.resolve(rootDir);
  const tokenizer = options.tokenizer ?? getTokenizer();
  const ignoreDirs = new Set([...DEFAULT_IGNORED_DIRS, ...(options.ignoreDirs ?? [])]);

  const filePaths = (await collectSourceFiles(resolvedRoot, ignoreDirs)).sort();
  const knownFiles = new Set(filePaths.map((p) => path.resolve(p)));

  const files: ParsedFile[] = [];
  const fileMap = new Map<string, ParsedFile>();
  const symbolById = new Map<string, ParsedSymbol>();
  const symbolsByName = new Map<string, ParsedSymbol[]>();
  const callersBySymbolId = new Map<string, CallerReference[]>();

  const languages: Record<string, number> = {};
  let totalLines = 0;
  let totalChars = 0;
  let totalTokens = 0;
  let totalSymbols = 0;

  for (const filePath of filePaths) {
    const adapter = getLanguageAdapterForFile(filePath);
    if (!adapter) continue;

    const content = await fs.readFile(filePath, 'utf8');
    const relativePath = toPosixRelative(resolvedRoot, filePath);
    const parsed = adapter.parseFile(path.resolve(filePath), relativePath, content, tokenizer);

    files.push(parsed);
    fileMap.set(parsed.filePath, parsed);
    fileMap.set(parsed.relativePath, parsed);

    languages[parsed.language] = (languages[parsed.language] ?? 0) + 1;
    totalLines += parsed.lineCount;
    totalChars += parsed.charCount;
    totalTokens += parsed.rawTokens;
    totalSymbols += parsed.symbols.length;

    for (const sym of parsed.symbols) {
      symbolById.set(sym.id, sym);
      const list = symbolsByName.get(sym.name) ?? [];
      list.push(sym);
      symbolsByName.set(sym.name, list);
    }
  }

  // Pass 2: resolve relative imports and build AST cross-file caller graph
  for (const file of files) {
    for (const imp of file.imports) {
      imp.resolvedPath = resolveRelativeImport(file.filePath, imp.specifier, knownFiles);
    }

    const importedSymbolIndex = new Map<string, ParsedSymbol[]>();
    for (const imp of file.imports) {
      if (!imp.resolvedPath) continue;
      const targetFile = fileMap.get(imp.resolvedPath);
      if (!targetFile) continue;

      for (const importedName of imp.importedNames) {
        const matches = targetFile.symbols.filter(
          (s) => s.name === importedName && s.exported
        );
        if (matches.length > 0) {
          importedSymbolIndex.set(importedName, matches);
        }
      }
      if (imp.defaultImport) {
        const exportedTargets = targetFile.symbols.filter((s) => s.exported);
        if (exportedTargets.length > 0) {
          importedSymbolIndex.set(imp.defaultImport, exportedTargets);
        }
      }
    }

    for (const sym of file.symbols) {
      for (const refName of sym.referencedIdentifiers) {
        const targets = importedSymbolIndex.get(refName);
        if (!targets) continue;

        for (const target of targets) {
          if (target.id === sym.id) continue;
          const refs = callersBySymbolId.get(target.id) ?? [];
          if (!refs.some((r) => r.callerSymbolId === sym.id)) {
            refs.push({
              callerSymbolId: sym.id,
              callerFile: sym.relativePath,
              callerName: sym.name,
              callerLine: sym.startLine,
              signature: sym.signature,
            });
            callersBySymbolId.set(target.id, refs);
          }
        }
      }
    }
  }

  const stats: RepoIndexStats = {
    totalFiles: files.length,
    totalLines,
    totalChars,
    totalTokens,
    totalSymbols,
    languages,
  };

  return {
    rootDir: resolvedRoot,
    createdAt: new Date().toISOString(),
    tokenizerId: tokenizer.id,
    files,
    fileMap,
    symbolById,
    symbolsByName,
    callersBySymbolId,
    stats,
  };
}

export function buildCompactRepoMap(index: RepoIndex, maxFiles = 25): string {
  const sorted = [...index.files]
    .sort((a, b) => b.rawTokens - a.rawTokens)
    .slice(0, maxFiles);

  const lines = sorted.map((f) => {
    const exports = f.symbols
      .filter((s) => s.exported)
      .slice(0, 8)
      .map((s) => s.name);
    const extra = f.symbols.filter((s) => s.exported).length > 8 ? ', ...' : '';
    return `- ${f.relativePath} (${f.lineCount}L, ~${f.rawTokens} tok): ${
      exports.length > 0 ? exports.join(', ') + extra : '(internal)'
    }`;
  });

  if (index.files.length > maxFiles) {
    lines.push(`... (+${index.files.length - maxFiles} more files)`);
  }
  return lines.join('\n');
}
