import {
  LogCompressOptions,
  LogCompressResult,
  LogCompressRule,
  LogCompressState,
  TokenizerAdapter,
} from '../types.js';
import { getTokenizer } from '../tokenizers/index.js';

const ANSI_REGEX = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;

const FAILURE_PROTECTED_REGEX =
  /\b(fail(?:ed|ure)?|error|err!|exception|assert(?:ion)?|expected|received|traceback|panic|fatal|unhandled|ts\d{4}|syntaxerror|typeerror|referenceerror)\b|^[ \t]*(?:✖|✘|×|FAIL\b|not ok\b)/i;

const PASSING_TEST_LINE_REGEX =
  /^[ \t]*(?:[✓✔]|PASS\b|ok\s+\d+\s+-|\.\.\.\s+ok\b|Test Suites:\s+\d+\s+passed|Tests:\s+\d+\s+passed)/i;

const NODE_MODULES_FRAME_REGEX =
  /^[ \t]*at\s+.*(?:node_modules[\\/]|node:internal[\\/]|\(node:|internal\/modules)/;

const SPINNER_OR_PROGRESS_REGEX = /^[ \t]*(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]|\[=*>?\s*\]|\d+%\s+\|)/;

export const stripAnsiRule: LogCompressRule = {
  id: 'strip-ansi',
  description: 'Remove terminal ANSI color and cursor escape codes.',
  apply(lines, options, state) {
    if (options.stripAnsi === false) return lines;
    return lines.map((line) => {
      const cleaned = line.replace(ANSI_REGEX, '');
      if (cleaned !== line) state.ansiStrippedCount += 1;
      return cleaned;
    });
  },
};

export const collapseNoiseLinesRule: LogCompressRule = {
  id: 'collapse-noise-lines',
  description: 'Collapse terminal spinner frames and excessive blank lines.',
  apply(lines) {
    const out: string[] = [];
    let blankRun = 0;
    for (const raw of lines) {
      const line = raw.replace(/\r/g, '');
      if (SPINNER_OR_PROGRESS_REGEX.test(line)) continue;
      if (line.trim() === '') {
        blankRun += 1;
        if (blankRun <= 1) out.push('');
        continue;
      }
      blankRun = 0;
      out.push(line);
    }
    return out;
  },
};

export const collapsePassingTestsRule: LogCompressRule = {
  id: 'collapse-passing-tests',
  description: 'Collapse consecutive passing test output while preserving 100% of failures and assertions.',
  apply(lines, options, state) {
    if (options.collapsePassingTests === false) return lines;
    const out: string[] = [];
    let passingRun = 0;

    const flushPassing = () => {
      if (passingRun > 0) {
        out.push(`[... ${passingRun} passing test lines collapsed ...]`);
        state.passingTestsCollapsed += passingRun;
        passingRun = 0;
      }
    };

    for (const line of lines) {
      if (FAILURE_PROTECTED_REGEX.test(line)) {
        flushPassing();
        state.preservedErrors.push(line.trim());
        out.push(line);
        continue;
      }
      if (PASSING_TEST_LINE_REGEX.test(line)) {
        passingRun += 1;
        continue;
      }
      flushPassing();
      out.push(line);
    }
    flushPassing();
    return out;
  },
};

export const collapseNodeModulesFramesRule: LogCompressRule = {
  id: 'collapse-node-modules-frames',
  description: 'Collapse noisy node_modules and node:internal stack frames while preserving user code frames.',
  apply(lines, options, state) {
    if (options.collapseNodeModulesFrames === false) return lines;
    const out: string[] = [];
    let hiddenFrames = 0;

    const flushFrames = () => {
      if (hiddenFrames > 0) {
        out.push(`    ... [${hiddenFrames} node_modules/internal stack frames collapsed]`);
        state.nodeModulesFramesCollapsed += hiddenFrames;
        hiddenFrames = 0;
      }
    };

    for (const line of lines) {
      if (NODE_MODULES_FRAME_REGEX.test(line)) {
        hiddenFrames += 1;
        continue;
      }
      flushFrames();
      out.push(line);
    }
    flushFrames();
    return out;
  },
};

export const deduplicateRepeatedLinesRule: LogCompressRule = {
  id: 'deduplicate-repeated-lines',
  description: 'Collapse repeated identical warnings or errors while keeping the first occurrence.',
  apply(lines, options, state) {
    if (options.deduplicateLines === false) return lines;
    const out: string[] = [];
    const seen = new Map<string, number>();

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      // Keep structural delimiters & short lines untouched
      if (trimmed.length < 18 || trimmed.startsWith('[...')) {
        out.push(line);
        continue;
      }

      const count = seen.get(trimmed) ?? 0;
      seen.set(trimmed, count + 1);
      if (count === 0) {
        out.push(line);
      } else {
        state.duplicateLinesCollapsed += 1;
        // Annotate right after the previous matching line if consecutive
        const prev = out[out.length - 1];
        if (prev && prev.trim() === trimmed) {
          out[out.length - 1] = `${prev}  [repeated 2x]`;
        } else if (prev && prev.startsWith(line) && prev.includes('[repeated ')) {
          out[out.length - 1] = `${line}  [repeated ${count + 1}x]`;
        }
      }
    }
    return out;
  },
};

export const DEFAULT_LOG_RULES: LogCompressRule[] = [
  stripAnsiRule,
  collapseNoiseLinesRule,
  collapsePassingTestsRule,
  collapseNodeModulesFramesRule,
  deduplicateRepeatedLinesRule,
];

export function compressLogOutput(
  rawText: string,
  options: LogCompressOptions = {},
  customRules: LogCompressRule[] = DEFAULT_LOG_RULES,
  tokenizer: TokenizerAdapter = getTokenizer()
): LogCompressResult {
  const normalized = rawText.replace(/\r\n/g, '\n');
  const rawLinesArr = normalized.split('\n');

  const state: LogCompressState = {
    ansiStrippedCount: 0,
    passingTestsCollapsed: 0,
    nodeModulesFramesCollapsed: 0,
    duplicateLinesCollapsed: 0,
    preservedErrors: [],
  };

  let lines = [...rawLinesArr];
  for (const rule of customRules) {
    lines = rule.apply(lines, options, state);
  }

  const compressedText = lines.join('\n').trim();
  const rawTokens = tokenizer.countTokens(normalized);
  const compressedTokens = tokenizer.countTokens(compressedText);
  const savedTokens = Math.max(0, rawTokens - compressedTokens);
  const savedPercent = rawTokens > 0 ? Number(((savedTokens / rawTokens) * 100).toFixed(1)) : 0;

  return {
    rawText: normalized,
    compressedText,
    rawLines: rawLinesArr.length,
    compressedLines: compressedText ? compressedText.split('\n').length : 0,
    rawTokens,
    compressedTokens,
    savedTokens,
    savedPercent,
    stats: state,
  };
}
