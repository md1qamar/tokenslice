import { TokenizerAdapter } from '../types.js';
import { CodeBpeEstimator } from './estimator.js';

const registry = new Map<string, TokenizerAdapter>();

const defaultEstimator = new CodeBpeEstimator();
registry.set(defaultEstimator.id, defaultEstimator);

export function registerTokenizer(adapter: TokenizerAdapter): void {
  registry.set(adapter.id, adapter);
}

export function getTokenizer(id?: string): TokenizerAdapter {
  if (!id) return defaultEstimator;
  return registry.get(id) ?? defaultEstimator;
}

export function listTokenizers(): TokenizerAdapter[] {
  return Array.from(registry.values());
}

export { CodeBpeEstimator, REFERENCE_MODEL_PRICING_PER_1M } from './estimator.js';
