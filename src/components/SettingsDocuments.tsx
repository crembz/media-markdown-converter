// Settings rail category: "Documents (vision)". Presentational (D14) — the
// provider fields are the shared ProviderFields component and the custom
// instructions textarea is plain markup; every value and callback comes from
// ConfigPanel, which owns the recall hooks, validation and the save payload.
//
// The section stays MOUNTED while the rail shows another category (ConfigPanel
// toggles visibility with `hidden`, never conditional rendering) — same rule
// the audio side's credentials always followed.
import ProviderFields from './ProviderFields';
import type { LLMProvider } from '../types';
import type { ProviderRecall } from '../hooks/useProviderRecall';
import type { SettingsFormErrors } from '../utils/settingsForm';

type SettingsDocumentsProps = {
  provider: LLMProvider;
  providerOptions: readonly LLMProvider[];
  onProviderChange(e: React.ChangeEvent<HTMLSelectElement>): void;
  /** The orchestrator's vision useProviderRecall instance — values, recall
   *  maps, model list and fetch state ride along as ONE prop (they always
   *  belong to the same side; sections stay presentational: the hook and
   *  every mutation stay in ConfigPanel). */
  recall: ProviderRecall<boolean>;
  onFieldChange(field: 'apiKey' | 'model' | 'baseUrl', value: string): void;
  onModelSelect(value: string): void;
  isLocalProvider: boolean;
  onUseApiKeyChange(value: boolean): void;
  onConnect(): void;
  connectResult: { ok: boolean; text: string } | null;
  /** FULL ConfigPanel error map (documents own the un-prefixed keys). */
  errors: SettingsFormErrors;
  customInstructions: string;
  onCustomInstructionsChange(value: string): void;
};

export default function SettingsDocuments(props: SettingsDocumentsProps) {
  const {
    provider,
    providerOptions,
    onProviderChange,
    recall,
    onFieldChange,
    onModelSelect,
    isLocalProvider,
    onUseApiKeyChange,
    onConnect,
    connectResult,
    errors,
    customInstructions,
    onCustomInstructionsChange,
  } = props;

  return (
    <section className="config-section" aria-labelledby="config-section-vision">
      <h3 className="config-section__title" id="config-section-vision">Documents (vision)</h3>

      <ProviderFields
        idPrefix=""
        provider={provider}
        providerOptions={providerOptions}
        onProviderChange={onProviderChange}
        values={recall.values}
        onFieldChange={onFieldChange}
        onModelSelect={onModelSelect}
        onManualToggle={recall.setManual}
        manual={recall.manual}
        placeholders={{
          apiKey: 'sk-...',
          model: 'Enter model name',
          baseUrl: 'https://api.openai.com',
        }}
        revealKeyLabels={{ show: 'Show API key', hide: 'Hide API key' }}
        requiredUrlProviders={['openai-compatible', 'lmstudio', 'ollama']}
        keyToggle={{ show: isLocalProvider, checked: recall.values.useApiKey, onChange: onUseApiKeyChange }}
        modelList={recall.list}
        fetching={recall.fetching}
        fetchError={recall.error}
        onConnect={onConnect}
        connectButtonTitle="Check these credentials against the endpoint — a success fills the model list"
        connectResult={connectResult}
        modelHint={
          provider === 'openrouter'
            ? 'Showing vision-capable models from OpenRouter\'s catalog. Pick "Other..." to enter any model manually.'
            : 'Showing all models from this endpoint. Pick "Other..." to enter any model manually.'
        }
        errors={{
          provider: errors.provider,
          apiKey: errors.apiKey,
          model: errors.model,
          baseUrl: errors.baseUrl,
        }}
      />

      <div className="form-group">
        <label htmlFor="customInstructions">Custom instructions</label>
        <textarea
          id="customInstructions"
          className="config-textarea"
          rows={3}
          value={customInstructions}
          onChange={(e) => onCustomInstructionsChange(e.target.value)}
          placeholder="Optional extra guidance for the vision model"
        />
        <span className="form-hint">
          Appended to the prompt for notes and images. Blank sends the standard prompt unchanged.
        </span>
      </div>
    </section>
  );
}
