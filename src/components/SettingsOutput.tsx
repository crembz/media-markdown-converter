// Settings rail category: "Output" — output folder + Browse/Clear, output
// mode, appearance (D7) and the watch folder. Presentational (D14): the
// folder pickers stay in ConfigPanel (they cross the electronAPI boundary),
// and every value/callback is the orchestrator's.
import type { Appearance } from '../utils/theme';

type SettingsOutputProps = {
  outputFolder: string;
  onBrowseOutput(): void;
  onClearOutput(): void;
  outputMode: 'fixed' | 'source';
  onOutputModeChange(value: 'fixed' | 'source'): void;
  appearance: Appearance;
  onAppearanceChange(value: string): void;
  watchFolder: string;
  onBrowseWatch(): void;
  onClearWatch(): void;
};

export default function SettingsOutput(props: SettingsOutputProps) {
  const {
    outputFolder,
    onBrowseOutput,
    onClearOutput,
    outputMode,
    onOutputModeChange,
    appearance,
    onAppearanceChange,
    watchFolder,
    onBrowseWatch,
    onClearWatch,
  } = props;

  return (
    <section className="config-section" aria-labelledby="config-section-output">
      <h3 className="config-section__title" id="config-section-output">Output</h3>

      <div className="form-group">
        <label htmlFor="outputFolder">Output Folder</label>
        <div className="output-folder-row">
          <input
            id="outputFolder"
            type="text"
            value={outputFolder}
            readOnly
            placeholder="No folder set"
          />
          <div className="output-folder-actions">
            <button
              type="button"
              className="btn-browse"
              onClick={onBrowseOutput}
            >
              Browse
            </button>
            {outputFolder && (
              <button
                type="button"
                className="btn-clear"
                onClick={onClearOutput}
              >
                Clear
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="form-group">
        <label htmlFor="outputMode">Output Mode</label>
        <span className="select-wrap">
          <select
            id="outputMode"
            value={outputMode}
            onChange={(e) => onOutputModeChange(e.target.value === 'source' ? 'source' : 'fixed')}
          >
            <option value="fixed">Fixed output folder</option>
            <option value="source">Next to each source file</option>
          </select>
        </span>
        <span className="form-hint">
          {outputMode === 'source'
            ? 'Each .md is saved next to its source file. A set Output Folder above always wins; a source with no location on disk (a pasted image, say) needs a fixed output folder.'
            : 'Every .md goes to the Output Folder above.'}
        </span>
      </div>

      <div className="form-group">
        <label htmlFor="appearance">Appearance</label>
        <span className="select-wrap">
          <select
            id="appearance"
            value={appearance}
            onChange={(e) => onAppearanceChange(e.target.value)}
          >
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </span>
        <span className="form-hint">
          {appearance === 'system'
            ? 'Follows your operating system’s light/dark setting.'
            : 'The chosen scheme applies when you save these settings.'}
        </span>
      </div>

      <div className="form-group">
        <label htmlFor="watchFolder">Watch Folder</label>
        <div className="output-folder-row">
          <input
            id="watchFolder"
            type="text"
            value={watchFolder}
            readOnly
            placeholder="No folder watched"
          />
          <div className="output-folder-actions">
            <button
              type="button"
              className="btn-browse"
              onClick={onBrowseWatch}
            >
              Browse
            </button>
            {watchFolder && (
              <button
                type="button"
                className="btn-clear"
                onClick={onClearWatch}
              >
                Clear
              </button>
            )}
          </div>
        </div>
        <span className="form-hint">
          New files added to this folder are converted automatically.
        </span>
      </div>
    </section>
  );
}
