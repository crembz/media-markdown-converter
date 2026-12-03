// Per-side provider state for the Settings form: the three recall maps, the
// four live field values, the model-fetch list/error/manual state, and the
// fetch-invalidation token — one instance for documents, one for audio.
//
// The point of the extraction (PLAN.md C1): the recall-then-default dance
// used to be spelled five different ways in ConfigPanel, and every new field
// had to be added to each spelling (the 78eaeed audio split fixed exactly one
// of those desyncs). recallFor() is now the single code path: it bumps the
// token, resets list/error/manual, and applies the asymmetric fallbacks from
// services/providerRecall — defaults-then-recall, model always defaulting,
// URL only-if-remembered (vision) or blank (audio), credentials recall-or-blank,
// useApiKey never recalled.
//
// The hook also owns the fetch token per instance (replacing ConfigPanel's
// fetchTokenRef/audioFetchTokenRef pair): a slow response for a provider the
// user switched away from must never overwrite the new provider's list, and
// resolving after unmount must not set state.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LLMProvider } from '../types';
import {
  audioSavePatch,
  resolveRecall,
  sortModels,
  visionSavePatch,
  type AudioPatch,
  type RecallMaps,
  type RecallRules,
  type RecallSeed,
  type RecallValues,
  type VisionPatch,
} from '../services/providerRecall';

export interface ProviderRecallOptions<U extends boolean | undefined> {
  /**
   * Provider the recall maps are keyed by. The audio side passes a getter so
   * its '__same__' sentinel keeps tracking the document provider as the
   * document side changes underneath it.
   */
  effectiveProvider: () => LLMProvider;
  rules: RecallRules;
  initial: RecallValues<U>;
  /** Model catalog fetch for this side; the caller picks the llm.ts function. */
  fetchModels: (provider: LLMProvider, apiKey: string, baseUrl: string) => Promise<string[]>;
  /**
   * Credentials to fetch with. Defaults to this side's own values; the audio
   * side passes a getter that applies the live-form inherit fallback (blank
   * audio credential falls back to the document input — the saved-config
   * resolver can't be used because the form is ahead of what's on disk).
   */
  fetchCredentials?: () => { apiKey: string; baseUrl: string };
}

/**
 * Result of one fetchModelsNow run for callers that need an outcome beyond the
 * list/error state (ConfigPanel's Test connection line). `null` means the
 * response was superseded (provider switched mid-flight) or the hook unmounted
 * while the request was in flight — there is no result to display then.
 */
export type ModelFetchOutcome =
  | { ok: true; models: string[] }
  | { ok: false; error: string }
  | null;

export interface ProviderRecall<U extends boolean | undefined> {
  values: RecallValues<U>;
  maps: RecallMaps;
  list: string[];
  fetching: boolean;
  error: string | null;
  manual: boolean;
  /** The effective provider the maps are keyed by (never '__same__'). */
  recallKey: LLMProvider;
  /** Token bump + defaults-then-recall + list/error/manual reset, in order. */
  recallFor(provider: LLMProvider): void;
  /**
   * Explicit name for what ConfigPanel's document-provider handler does to
   * the audio side while it is on '__same__': audio follows the document
   * provider, and ONLY then. An explicit audio provider must never be
   * clobbered by a document switch (the syncDefaults bug the pre-extraction
   * comment recorded) — that guard lives in the caller.
   */
  followProvider(provider: LLMProvider): void;
  /** Re-seed maps/values/list from a config (or defaults) — stable identity. */
  seed(seed: RecallSeed<U>): void;
  /** Model value + write into the models map under the effective provider. */
  commitModel(value: string): void;
  setModel(value: string): void;
  setApiKey(value: string): void;
  setBaseUrl(value: string): void;
  setUseApiKey(value: U): void;
  setManual(value: boolean): void;
  fetchModelsNow(): Promise<ModelFetchOutcome>;
  /** Save payload for this side, with the blank-means-OMITTED rules applied. */
  toPatch(): U extends boolean ? VisionPatch : AudioPatch;
}

export function useProviderRecall<U extends boolean | undefined>(
  opts: ProviderRecallOptions<U>,
): ProviderRecall<U> {
  const [values, setValues] = useState<RecallValues<U>>(opts.initial);
  const [maps, setMaps] = useState<RecallMaps>({ models: {}, keys: {}, urls: {} });
  const [list, setList] = useState<string[]>([]);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  // Identifies the newest model fetch for THIS side (a vision fetch in
  // flight must not be cancelled by an audio one, and vice versa).
  const fetchTokenRef = useRef(0);

  // Any in-flight fetch resolving after unmount must not set state.
  useEffect(() => () => {
    fetchTokenRef.current += 1;
  }, []);

  const recallKey = opts.effectiveProvider();

  const recallFor = (provider: LLMProvider) => {
    // Invalidates any in-flight model fetch for the previous provider.
    fetchTokenRef.current += 1;
    setFetching(false);
    setValues(resolveRecall(provider, maps, opts.rules, values));
    setList([]);
    setError(null);
    setManual(false);
  };

  // Stable identity: ConfigPanel's seeding effect depends on this, and the
  // react-hooks/set-state-in-effect baseline (2 warnings) stays where it is
  // because seeding keeps happening in that one effect.
  const seed = useCallback((next: RecallSeed<U>) => {
    setMaps(next.maps);
    setValues(next.values);
    setList(next.list);
    setError(null);
  }, []);

  const commitModel = (value: string) => {
    setValues((prev) => ({ ...prev, model: value }));
    setMaps((prev) => ({ ...prev, models: { ...prev.models, [recallKey]: value } }));
  };

  const setModel = (value: string) => setValues((prev) => ({ ...prev, model: value }));

  // Key and URL edits write the per-provider recall map on every keystroke,
  // exactly like the pre-extraction onChange handlers did — the maps are the
  // recall source when the user switches providers, not just on save.
  const setApiKey = (value: string) => {
    setValues((prev) => ({ ...prev, apiKey: value }));
    setMaps((prev) => ({ ...prev, keys: { ...prev.keys, [recallKey]: value } }));
  };

  const setBaseUrl = (value: string) => {
    setValues((prev) => ({ ...prev, baseUrl: value }));
    setMaps((prev) => ({ ...prev, urls: { ...prev.urls, [recallKey]: value } }));
  };

  const setUseApiKey = (value: U) => setValues((prev) => ({ ...prev, useApiKey: value }));

  const fetchModelsNow = async (): Promise<ModelFetchOutcome> => {
    const token = (fetchTokenRef.current += 1);
    const provider = opts.effectiveProvider();
    const creds = opts.fetchCredentials
      ? opts.fetchCredentials()
      : { apiKey: values.apiKey, baseUrl: values.baseUrl };
    setFetching(true);
    setError(null);
    try {
      const models = await opts.fetchModels(provider, creds.apiKey, creds.baseUrl);
      // Superseded or unmounted: the state stays untouched, and the caller
      // (ConfigPanel's Test connection line) gets null = "no result to show".
      if (token !== fetchTokenRef.current) return null;
      const sorted = sortModels(models);
      setList(sorted);
      setFetching(false);
      return { ok: true, models: sorted };
    } catch (e) {
      if (token !== fetchTokenRef.current) return null;
      const message = e instanceof Error ? e.message : 'Failed to fetch models';
      setError(message);
      setFetching(false);
      return { ok: false, error: message };
    }
  };

  const toPatch = () =>
    (opts.rules.side === 'vision'
      ? visionSavePatch(values as RecallValues<boolean>, maps, recallKey, list)
      : audioSavePatch(values as RecallValues<boolean | undefined>, maps, recallKey, list)) as
      U extends boolean ? VisionPatch : AudioPatch;

  return {
    values,
    maps,
    list,
    fetching,
    error,
    manual,
    recallKey,
    recallFor,
    followProvider: recallFor,
    seed,
    commitModel,
    setModel,
    setApiKey,
    setBaseUrl,
    setUseApiKey,
    setManual,
    fetchModelsNow,
    toPatch,
  };
}
