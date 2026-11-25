export {
  compressLogOutput,
  DEFAULT_LOG_RULES,
  stripAnsiRule,
  collapseNoiseLinesRule,
  collapsePassingTestsRule,
  collapseNodeModulesFramesRule,
  deduplicateRepeatedLinesRule,
} from './logCompressor.js';
