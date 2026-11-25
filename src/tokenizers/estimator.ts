import { TokenizerAdapter } from '../types.js';

/**
 * Reference input token prices (USD per 1M input tokens) for transparent cost estimation.
 * Future updates can sync live pricing tables or custom enterprise rates.
 */
export const REFERENCE_MODEL_PRICING_PER_1M: Record<string, number> = {
  'frontier-standard': 3.0,
  'frontier-pro': 5.0,
  'mini-fast': 0.15,
};

/**
 * Code-aware BPE-calibrated token estimator.
 * Splits source code & logs on whitespace, camelCase/snake_case sub-words,
 * numeric chunks, and punctuation clusters rather than naive chars/4.
 */
export class CodeBpeEstimator implements TokenizerAdapter {
  readonly id = 'code-bpe-estimator';
  readonly name = 'Code-Aware BPE Estimator (cl100k/o200k calibrated)';

  countTokens(text: string): number {
    if (!text) return 0;

    // Normalize CRLF -> LF for consistent cross-OS counts
    const normalized = text.replace(/\r\n/g, '\n');
    let tokens = 0;

    // Match indentation runs, word/identifier sub-tokens, numbers, punctuation clusters, or newlines
    const pattern = /[ \t]{2,8}|[A-Z]?[a-z]+|[A-Z]+(?=[A-Z][a-z]|\b)|[0-9]{1,3}|[^\sA-Za-z0-9]{1,3}|\n/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(normalized)) !== null) {
      const chunk = match[0];
      if (chunk.length > 6 && /^[A-Za-z]+$/.test(chunk)) {
        // Very long lowercase words usually split into ~6-char BPE pieces
        tokens += Math.ceil(chunk.length / 6);
      } else {
        tokens += 1;
      }
    }

    return Math.max(1, tokens);
  }

  estimateCostUsd(tokens: number, modelId = 'frontier-standard'): number {
    const rate = REFERENCE_MODEL_PRICING_PER_1M[modelId] ?? REFERENCE_MODEL_PRICING_PER_1M['frontier-standard'];
    return Number(((tokens / 1_000_000) * rate).toFixed(6));
  }
}
