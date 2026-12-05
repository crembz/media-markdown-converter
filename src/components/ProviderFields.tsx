// One provider field block (Provider / API Key / Model / Base URL), rendered
// twice by ConfigPanel: once for documents (vision) and once for audio
// (transcription). Presentational only — all state, recall, and fetching live
// in the useProviderRecall instances ConfigPanel owns and wires in via props.
//
// The two sections are deliberately NOT a single config: they differ in the
// option lists (audio adds the '__same__' sentinel), in the useApiKey toggle
// and key-disable (vision only — audioUseApiKey is config/env pass-through),
// in which providers mark the Base URL Required, in labels/placeholders/hint
// wording, and in the fetch endpoints. Everything else is shared on purpose.
//
// ids: idPrefix is prepended to each field name capitalized ('' + 'apiKey' =
// 'apiKey', 'audio' + 'ApiKey' = 'audioApiKey'), so the pre-extraction ids
// and label associations are preserved for both instances and stay unique
// when both render.
import { useState } from 'react';
import type { LLMProvider } from '../types';
import type { RecallValues } from '../services/providerRecall';

/** ConfigPanel's shared error map keys; the audio side maps to its own. */
export type ProviderFieldErrorKey =
  | 'provider'
  | 'apiKey'
  | 'model'
  | 'baseUrl'
  | 'audioModel'
  | 'audioApiKey'
  | 'audioBaseUrl';

/** Normalized per-field errors: the audio caller maps audioModel→model etc. */
export type ProviderFieldErrors = Partial<Record<'provider' | 'apiKey' | 'model' | 'baseUrl', string>>;

export interface ProviderFieldsProps {
  /** '' keeps the original vision ids; 'audio' yields audioApiKey etc. */
  idPrefix: string;
  /** Current select value — may be the '__same__' sentinel on the audio side. */
  provider: LLMProvider | string;
  providerOptions: readonly LLMProvider[];
  /** Audio only: the "same as document provider" sentinel option. */
  sameOption?: { value: string; label: string };
  onProviderChange(e: React.ChangeEvent<HTMLSelectElement>): void;
  values: RecallValues;
  /** apiKey/baseUrl input changes: caller writes value + recall map + clears error. */
  onFieldChange(field: 'apiKey' | 'model' | 'baseUrl', value: string): void;
  /** Model select choice (never the '__other__' sentinel — that's onManualToggle). */
  onModelSelect(value: string): void;
  onManualToggle(value: boolean): void;
  manual: boolean;
  modelLabel?: string;
  placeholders: { apiKey: string; model: string; baseUrl: string };
  /** aria-labels for the password-visibility toggle, e.g. 'Show audio API key'. */
  revealKeyLabels: { show: string; hide: string };
  /** Providers for which the Base URL gets the Required badge (per side). */
  requiredUrlProviders: readonly string[];
  /** Vision only: the "Use API Key" checkbox for local providers. */
  keyToggle?: { show: boolean; checked: boolean; onChange(checked: boolean): void };
  modelList: string[];
  fetching: boolean;
  fetchError: string | null;
  onFetch(): void;
  fetchButtonTitle: string;
  /** Caller resolves the wording — the two hints branch on different providers. */
  modelHint: string;
  errors: ProviderFieldErrors;
  /** Audio only: false renders the unsupported hint INSTEAD of the fields. */
  supported?: boolean;
  unsupportedHint?: string;
  /**
   * "Test connection" row (both sides). Optional — absent renders nothing,
   * matching the pre-lane-C form. `result` is the explicit outcome line the
   * caller got from useProviderRecall.fetchModelsNow's ModelFetchOutcome
   * (null while idle/testing — the button's label covers that via `fetching`).
   */
  testConnection?: { onTest(): void; result: { ok: boolean; text: string } | null };
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export default function ProviderFields(props: ProviderFieldsProps) {
  const {
    idPrefix,
    provider,
    providerOptions,
    sameOption,
    onProviderChange,
    values,
    onFieldChange,
    onModelSelect,
    onManualToggle,
    manual,
    modelLabel = 'Model',
    placeholders,
    revealKeyLabels,
    requiredUrlProviders,
    keyToggle,
    modelList,
    fetching,
    fetchError,
    onFetch,
    fetchButtonTitle,
    modelHint,
    errors,
    supported = true,
    unsupportedHint,
    testConnection,
  } = props;
  // Password visibility is per-instance presentation state, so it lives here
  // (mirrors the old showApiKey / showAudioApiKey pair).
  const [reveal, setReveal] = useState(false);

  const id = (field: string) => idPrefix + capitalize(field);
  // Error-span ids (PLAN.md D2): each .error span gets a stable id and the
  // field it describes references it via aria-describedby — but only while
  // the span actually renders, so no dangling references. The model field can
  // carry two descriptions (fetch failure + validation) and aria-describedby
  // takes a space-separated list.
  const errorId = (field: string) => `${id(field)}-error`;
  const fetchErrorId = `${errorId('model')}-fetch`;
  const modelDescribedBy = [fetchError ? fetchErrorId : '', errors.model ? errorId('model') : '']
    .filter(Boolean)
    .join(' ') || undefined;

  return (
    <>
      <div className="form-group">
        <label htmlFor={id('provider')}>Provider</label>
        {/* .select-wrap carries the scheme-aware chevron (a mask-image on a
            pseudo-element — <select> cannot host one itself), styles.css. */}
        <span className="select-wrap">
          <select
            id={id('provider')}
            value={provider}
            onChange={onProviderChange}
            aria-invalid={!!errors.provider}
            aria-describedby={errors.provider ? errorId('provider') : undefined}
          >
            {sameOption && (
              <option value={sameOption.value}>{sameOption.label}</option>
            )}
            {/* A config saved with a provider this list doesn't offer still
                needs an option of its own — without one the select renders
                blank and misrepresents what the app will actually use. It
                stays selectable so switching away isn't a one-way door, but it
                isn't in the list for anyone else. */}
            {provider !== sameOption?.value && !providerOptions.includes(provider as LLMProvider) && (
              <option value={provider}>{provider} (current)</option>
            )}
            {providerOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        </span>
        {errors.provider && <span className="error" id={errorId('provider')}>{errors.provider}</span>}
      </div>

      {supported === false ? (
        <span className="form-hint">{unsupportedHint}</span>
      ) : (
        <>
          <div className="form-group">
            <label htmlFor={id('apiKey')}>API Key</label>
            {/* No toggle on the audio side: none of the offered audio
                providers is a local one, and audioUseApiKey is
                config-file/env-only (passed through on save). */}
            {keyToggle?.show && (
              <label className="use-apikey-toggle">
                <input
                  type="checkbox"
                  checked={keyToggle.checked}
                  onChange={(e) => keyToggle.onChange(e.target.checked)}
                />
                Use API Key
              </label>
            )}
            <div className="password-input">
              <input
                id={id('apiKey')}
                type={reveal ? 'text' : 'password'}
                value={values.apiKey}
                onChange={(e) => onFieldChange('apiKey', e.target.value)}
                placeholder={placeholders.apiKey}
                disabled={!!keyToggle && keyToggle.show && !keyToggle.checked}
                aria-invalid={!!errors.apiKey}
                aria-describedby={errors.apiKey ? errorId('apiKey') : undefined}
              />
              <button
                type="button"
                className="toggle-visibility"
                onClick={() => setReveal((v) => !v)}
                aria-label={reveal ? revealKeyLabels.hide : revealKeyLabels.show}
              >
                {reveal ? 'Hide' : 'Show'}
              </button>
            </div>
            {errors.apiKey && <span className="error" id={errorId('apiKey')}>{errors.apiKey}</span>}
          </div>

          <div className="form-group">
            <label htmlFor={id('model')}>{modelLabel}</label>
            <div className="model-row">
              {modelList.length > 0 && !manual ? (
                <span className="select-wrap">
                  <select
                    id={id('model')}
                    value={values.model || ''}
                    onChange={(e) => {
                      if (e.target.value === '__other__') {
                        onManualToggle(true);
                      } else {
                        onModelSelect(e.target.value);
                      }
                    }}
                    aria-invalid={!!errors.model}
                    aria-describedby={modelDescribedBy}
                  >
                    <option value="" disabled>
                      Select a model
                    </option>
                    {/* A configured model that isn't in the fetched list still
                        needs an option of its own, or the select renders blank
                        and React warns about a value with no matching option. */}
                    {values.model && !modelList.includes(values.model) && (
                      <option value={values.model}>{values.model} (current)</option>
                    )}
                    {modelList.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                    <option value="__other__">Other...</option>
                  </select>
                </span>
              ) : (
                <input
                  id={id('model')}
                  type="text"
                  value={values.model}
                  onChange={(e) => onFieldChange('model', e.target.value)}
                  placeholder={placeholders.model}
                  aria-invalid={!!errors.model}
                  aria-describedby={modelDescribedBy}
                />
              )}
              <button
                type="button"
                className="btn-fetch"
                onClick={onFetch}
                disabled={fetching}
                title={fetchButtonTitle}
              >
                {fetching ? 'Fetching...' : 'Fetch Models'}
              </button>
            </div>
            {fetchError && (
              <div className="fetch-error">
                <span className="error" id={fetchErrorId}>{fetchError}</span>
                <button type="button" className="btn-retry" onClick={onFetch}>
                  Retry
                </button>
              </div>
            )}
            {errors.model && <span className="error" id={errorId('model')}>{errors.model}</span>}
            <span className="form-hint">{modelHint}</span>
          </div>

          <div className="form-group">
            <label htmlFor={id('baseUrl')}>
              Base URL
              {requiredUrlProviders.includes(provider) && (
                <span className="required-badge">Required</span>
              )}
            </label>
            <input
              id={id('baseUrl')}
              type="url"
              value={values.baseUrl}
              onChange={(e) => onFieldChange('baseUrl', e.target.value)}
              placeholder={placeholders.baseUrl}
              aria-invalid={!!errors.baseUrl}
              aria-describedby={errors.baseUrl ? errorId('baseUrl') : undefined}
            />
            {errors.baseUrl && <span className="error" id={errorId('baseUrl')}>{errors.baseUrl}</span>}
          </div>

          {/* Explicit connection check with the credentials as typed. It runs
              the same fetch as Fetch Models (useProviderRecall.fetchModelsNow),
              so a success also refreshes the list; the caller keeps the
              outcome line, including the superseded-fetch case (null). */}
          {testConnection && (
            <div className="test-connection">
              <button
                type="button"
                className="btn-test"
                onClick={testConnection.onTest}
                disabled={fetching}
                title="Check these credentials against the endpoint (this also refreshes the model list)"
              >
                {fetching ? 'Testing...' : 'Test connection'}
              </button>
              {testConnection.result && (
                <span
                  className={`test-connection__result${testConnection.result.ok ? ' test-connection__result--ok' : ' test-connection__result--error'}`}
                  role="status"
                >
                  {testConnection.result.text}
                </span>
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}
