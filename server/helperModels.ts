// The models the in-app helper offers. Every one is reached through OpenRouter: one key, one bill.
// To offer another model, add it here. To stop offering one, set `enabled: false`.

export interface HelperModel {
  /** What the browser sends and remembers. Never rename a key: browsers keep it. */
  readonly key: string;
  /** Product name, as the maker writes it. */
  readonly label: string;
  readonly vendor: string;
  /** OpenRouter's id of the model. */
  readonly openRouterId: string;
  /** List price in USD per million tokens, for an estimate when OpenRouter reports no cost. */
  readonly inputUsdPerMTok: number;
  readonly outputUsdPerMTok: number;
  readonly enabled: boolean;
}

/** In the picker's order. Prices: the makers' lists of October 2026 (the higher tier where tiered). */
export const HELPER_MODELS: readonly HelperModel[] = [
  {
    key: 'claude-haiku-5.5',
    label: 'Claude Haiku 5.5',
    vendor: 'Anthropic',
    openRouterId: 'anthropic/claude-haiku-5.5',
    inputUsdPerMTok: 0.5,
    outputUsdPerMTok: 2.5,
    enabled: true,
  },
  {
    key: 'claude-sonnet-5.5',
    label: 'Claude Sonnet 5.5',
    vendor: 'Anthropic',
    openRouterId: 'anthropic/claude-sonnet-5.5',
    inputUsdPerMTok: 2,
    outputUsdPerMTok: 10,
    enabled: true,
  },
  {
    key: 'claude-opus-5.5',
    label: 'Claude Opus 5.5',
    vendor: 'Anthropic',
    openRouterId: 'anthropic/claude-opus-5.5',
    inputUsdPerMTok: 4,
    outputUsdPerMTok: 20,
    enabled: true,
  },
  {
    key: 'gpt-6.1-sol',
    label: 'GPT-6.1 Sol',
    vendor: 'OpenAI',
    openRouterId: 'openai/gpt-6.1-sol',
    inputUsdPerMTok: 2,
    outputUsdPerMTok: 10,
    enabled: true,
  },
  {
    key: 'gemini-4-argon',
    label: 'Gemini 4 Argon',
    vendor: 'Google',
    openRouterId: 'google/gemini-4-argon',
    inputUsdPerMTok: 4,
    outputUsdPerMTok: 20,
    enabled: true,
  },
  {
    key: 'grok-4.7',
    label: 'Grok 4.7',
    vendor: 'xAI',
    openRouterId: 'x-ai/grok-4.7',
    inputUsdPerMTok: 2,
    outputUsdPerMTok: 6,
    enabled: true,
  },
];

/** Fast and cheap. `PM_HELPER_MODEL` (a key above) overrides it. */
export const DEFAULT_HELPER_MODEL_KEY = 'claude-haiku-5.5';

export function enabledHelperModels(models: readonly HelperModel[] = HELPER_MODELS): HelperModel[] {
  return models.filter((m) => m.enabled);
}

/** The model the picker starts on: `preferred` if offered, else the default, else the first offered. */
export function defaultHelperModel(
  preferred = process.env.PM_HELPER_MODEL,
  models: readonly HelperModel[] = HELPER_MODELS,
): HelperModel {
  const offered = enabledHelperModels(models);
  const pick = offered.find((m) => m.key === preferred) ?? offered.find((m) => m.key === DEFAULT_HELPER_MODEL_KEY) ?? offered[0];
  if (!pick) throw new Error('No helper model is enabled.');
  return pick;
}

/** The offered model `key` names, or the default when `key` is missing or not offered. */
export function resolveHelperModel(key: unknown, models: readonly HelperModel[] = HELPER_MODELS): HelperModel {
  return enabledHelperModels(models).find((m) => m.key === key) ?? defaultHelperModel(undefined, models);
}

export function listPriceUsd(model: HelperModel, inputTokens: number, outputTokens: number): number {
  return (inputTokens * model.inputUsdPerMTok + outputTokens * model.outputUsdPerMTok) / 1_000_000;
}
