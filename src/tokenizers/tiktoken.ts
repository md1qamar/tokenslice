import { createRequire } from 'node:module';
import type { Tiktoken } from 'js-tiktoken';
import type { TokenizerAdapter } from '../types.js';
import { CodeBpeEstimator } from './estimator.js';

const require = createRequire(import.meta.url);
const pricing = new CodeBpeEstimator();
type Encoding = 'cl100k_base' | 'o200k_base';

export class TiktokenAdapter implements TokenizerAdapter {
  readonly id: string;
  readonly name: string;
  private encoder?: Tiktoken;

  constructor(private readonly encoding: Encoding) {
    this.id = `tiktoken-${encoding}`;
    this.name = `tiktoken (${encoding})`;
  }

  countTokens(text: string): number {
    if (!this.encoder) {
      const { getEncoding } = require('js-tiktoken') as typeof import('js-tiktoken');
      this.encoder = getEncoding(this.encoding);
    }
    return this.encoder.encode(text, [], []).length;
  }

  estimateCostUsd(tokens: number, modelId?: string): number {
    return pricing.estimateCostUsd(tokens, modelId);
  }
}

export function availableTiktokenAdapters(): TiktokenAdapter[] {
  try {
    require.resolve('js-tiktoken');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND') return [];
    throw error;
  }
  return [new TiktokenAdapter('cl100k_base'), new TiktokenAdapter('o200k_base')];
}
