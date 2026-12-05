// Settings rail category: "Audio (transcription)". Presentational (D14) —
// ProviderFields in its audio configuration (the '__same__' sentinel option,
// inherit-placeholders, no useApiKey toggle) plus the audio custom-instructions
// textarea. All state lives in ConfigPanel's audioRecall hook.
//
// CRITICAL (AGENTS.md): the unsupported gate hides FIELDS via ProviderFields'
// `supported` prop but this section — and above all the audio hook state it
// renders — must never be conditionally UNMOUNTED. ConfigPanel keeps it mounted
// with `hidden` while other categories show; a typed-but-unsaved credential
// must survive a provider excursion and every rail switch.
import ProviderFields from './ProviderFields';
import type { LLMProvider } from '../types';
import type { ProviderRecall } from '../hooks/useProviderRecall';
import type { SettingsFormErrors } from '../utils/settingsForm';

type SettingsAudioProps = {
  /** Raw select value: a real provider or the '__same__' sentinel. */
  audioProvider: LLMProvider | string;
  providerOptions: readonly LLMProvider[];
  sameOption: { value: string; label: string };
  onProviderChange(e: React.ChangeEvent<HTMLSelectElement>): void;
  /** The orchestrator's audio useProviderRecall instance (see the note in
   *  SettingsDocuments — the hook itself never lives here). */
  recall: ProviderRecall<boolean | undefined>;
  onFieldChange(field: 'apiKey' | 'model' | 'baseUrl', value: string): void;
  onModelSelect(value: string): void;
  /** '__same__' collapsed onto the document provider — wording only here. */
  effectiveProvider: LLMProvider;
  supported: boolean;
  onConnect(): void;
  connectResult: { ok: boolean; text: string } | null;
  /** FULL ConfigPanel error map; the audio keys are normalized below. */
  errors: SettingsFormErrors;
  customInstructions: string;
  onCustomInstructionsChange(value: string): void;
};

export default function SettingsAudio(props: SettingsAudioProps) {
  const {
    audioProvider,
    providerOptions,
    sameOption,
    onProviderChange,
    recall,
    onFieldChange,
    onModelSelect,
    effectiveProvider,
    supported,
    onConnect,
    connectResult,
    errors,
    customInstructions,
    onCustomInstructionsChange,
  } = props;

  return (
    <section className="config-section" aria-labelledby="config-section-audio">
      <h3 className="config-section__title" id="config-section-audio">Audio (transcription)</h3>

      {/* The unsupported gate hides the fields but NEVER the audio hook
          state (it lives in ConfigPanel, not this component) — a brief
          excursion to an audio-incapable provider must not drop typed
          credentials. */}
      <ProviderFields
        idPrefix="audio"
        provider={audioProvider}
        providerOptions={providerOptions}
        sameOption={sameOption}
        onProviderChange={onProviderChange}
        values={recall.values}
        onFieldChange={onFieldChange}
        onModelSelect={onModelSelect}
        onManualToggle={recall.setManual}
        manual={recall.manual}
        modelLabel="Audio Model"
        placeholders={{
          apiKey: 'Leave blank to use the document API key',
          model: 'Model used for audio transcription',
          baseUrl: 'Leave blank to use the document base URL',
        }}
        revealKeyLabels={{ show: 'Show audio API key', hide: 'Hide audio API key' }}
        requiredUrlProviders={['openai-compatible']}
        modelList={recall.list}
        fetching={recall.fetching}
        fetchError={recall.error}
        onConnect={onConnect}
        connectButtonTitle="Check these credentials against the audio endpoint — a success fills the model list"
        connectResult={connectResult}
        modelHint={
          effectiveProvider === 'openai-compatible'
            ? 'Generic OpenAI-compatible servers expose no modality metadata, so this model list is unfiltered. Pick "Other..." to enter any model manually; transcription calls the OpenAI-style /audio/transcriptions endpoint.'
            : 'Showing audio-capable models from this endpoint. Pick "Other..." to enter any model manually.'
        }
        errors={{
          // ConfigPanel's shared map keys these under their audio names;
          // ProviderFields wants them normalized (its idPrefix re-adds the
          // 'audio' prefix for ids/aria wiring).
          apiKey: errors.audioApiKey,
          model: errors.audioModel,
          baseUrl: errors.audioBaseUrl,
        }}
        supported={supported}
        unsupportedHint={`${effectiveProvider} does not support audio transcription. Set an audio provider that supports transcription (${providerOptions.join(' or ')}) or switch the document provider.`}
      />

      {supported && (
        <div className="form-group">
          <label htmlFor="audioCustomInstructions">Custom instructions</label>
          <textarea
            id="audioCustomInstructions"
            className="config-textarea"
            rows={3}
            value={customInstructions}
            onChange={(e) => onCustomInstructionsChange(e.target.value)}
            placeholder="Optional extra guidance for the transcription model"
          />
          <span className="form-hint">
            Transcription gets its own instructions — the document ones are not reused. Blank sends the standard request unchanged.
          </span>
        </div>
      )}
    </section>
  );
}
