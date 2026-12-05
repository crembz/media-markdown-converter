// Settings sticky footer (D14): Cancel/Save are ALWAYS reachable — the
// pre-D14 column buried them under five scrolled sections. The unsaved-
// changes confirmation (PLAN.md D3) shares the slot: it is part of the same
// decision surface, and ConfigPanel's Esc tree drives the same
// confirmDiscard flag this row renders.
//
// The two button refs come in as props: ConfigPanel's focus-follows-
// confirmation effect (the only consumer of the transition) owns them, and
// each confirmation toggle unmounts the button that held focus, so the
// orchestrator must keep restoring it. Presentational otherwise — dirty /
// save / cancel logic stays in ConfigPanel.
type SettingsFooterProps = {
  confirmDiscard: boolean;
  keepEditingRef: React.RefObject<HTMLButtonElement>;
  cancelButtonRef: React.RefObject<HTMLButtonElement>;
  onKeepEditing(): void;
  onDiscard(): void;
  onCancel(): void;
  onSave(): void;
};

export default function SettingsFooter(props: SettingsFooterProps) {
  const { confirmDiscard, keepEditingRef, cancelButtonRef, onKeepEditing, onDiscard, onCancel, onSave } = props;

  return (
    <div className="config-actions settings-footer">
      {confirmDiscard ? (
        // Unsaved edits: Esc/Cancel asks HERE, inside the dialog — never
        // window.confirm. "Keep editing" is the safe default and receives
        // focus; a second Esc means the same thing.
        <div className="config-discard" role="alert">
          <span className="config-discard__text">You have unsaved changes.</span>
          <button
            type="button"
            ref={keepEditingRef}
            className="btn-cancel"
            onClick={onKeepEditing}
          >
            Keep editing
          </button>
          <button type="button" className="btn-danger" onClick={onDiscard}>
            Discard changes
          </button>
        </div>
      ) : (
        <>
          <button type="button" ref={cancelButtonRef} className="btn-cancel" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn-save" onClick={onSave}>
            Save
          </button>
        </>
      )}
    </div>
  );
}
