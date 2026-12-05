// First-run setup state (PLAN.md D11): rendered IN PLACE OF the upload
// dropzone while the effective config is the phantom default — loadConfig
// found neither a VITE_LLM_* block nor a saved config.json and reported
// source 'defaults' (App owns that state; this view owns no logic). Once any
// provider is explicitly configured via Settings the file config exists and
// this state never returns, even if a later save keeps the same provider.
//
// One headline, one explainer, one primary action. Convert stays visible in
// the command bar, aria-disabled with its reason as the bar's visible
// description, so the primary action's blocked state is explained rather
// than hidden.
import React from 'react';

interface SetupStateProps {
  onOpenSettings: () => void;
}

export default function SetupState({ onOpenSettings }: SetupStateProps): React.ReactElement {
  return (
    <div className="setup-state">
      <h2 className="setup-state__title">Connect a model to get started</h2>
      <p className="setup-state__text">
        Pick a provider and a model — a local server like LM Studio or Ollama, or a
        hosted API. Everything else works out of the box: drop your notes, PDFs and
        recordings whenever you are ready.
      </p>
      <button type="button" className="btn-primary" onClick={onOpenSettings}>
        Open Settings
      </button>
    </div>
  );
}
