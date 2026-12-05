// Settings rail category: "Frontmatter" — the opt-in YAML provenance block
// (enable + per-field checkboxes). Presentational (D14); ConfigPanel owns the
// four booleans and their blank→OMIT save rule. The enable checkbox gates the
// three field checkboxes (disabled, never unmounted).
export type FrontmatterField = 'enabled' | 'source' | 'model' | 'date';

export type FrontmatterValues = { enabled: boolean; source: boolean; model: boolean; date: boolean };

type SettingsFrontmatterProps = {
  frontmatter: FrontmatterValues;
  onChange(field: FrontmatterField, checked: boolean): void;
};

export default function SettingsFrontmatter(props: SettingsFrontmatterProps) {
  const { frontmatter: { enabled, source, model, date }, onChange } = props;

  return (
    <section className="config-section" aria-labelledby="config-section-frontmatter">
      <h3 className="config-section__title" id="config-section-frontmatter">Frontmatter</h3>

      <div className="form-group">
        <label className="config-checkbox">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => onChange('enabled', e.target.checked)}
          />
          Add YAML frontmatter to saved files
        </label>
        <div className="config-checkbox-group">
          <label className="config-checkbox">
            <input
              type="checkbox"
              checked={source}
              disabled={!enabled}
              onChange={(e) => onChange('source', e.target.checked)}
            />
            Source filename
          </label>
          <label className="config-checkbox">
            <input
              type="checkbox"
              checked={model}
              disabled={!enabled}
              onChange={(e) => onChange('model', e.target.checked)}
            />
            Model used
          </label>
          <label className="config-checkbox">
            <input
              type="checkbox"
              checked={date}
              disabled={!enabled}
              onChange={(e) => onChange('date', e.target.checked)}
            />
            Conversion date
          </label>
        </div>
        <span className="form-hint">
          A metadata block at the top of each saved .md, holding the checked fields.
        </span>
      </div>
    </section>
  );
}
