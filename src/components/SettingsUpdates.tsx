// Settings rail category: "Updates" — a PURE VIEW of the main-process updater
// (electron/ipc/updater.ts via the frozen ElectronAPI updater members). D14
// moved the whole surface out of ConfigPanel together with its state: the
// panel persists NOTHING here (handleSave's payload never sees any of this)
// and it owns no timers — every transition comes from the onUpdateStatus push
// or an explicit checkForUpdates()/updaterInfo() result.
//
// The section is mounted whenever Settings is open (the rail hides it with
// `hidden`, never unmount), so the mount-only seeding and subscription run on
// exactly the same lifecycle they had inside ConfigPanel. Seeding is
// .then()-style and pushes only setState from callbacks, so this adds no
// react-hooks/set-state-in-effect site (the lint floor is ConfigPanel's single
// documented warning at its re-seed effect).
import React, { useEffect, useState } from 'react';
import type { UpdateStatusEvent, UpdaterInfo } from '../types';

/**
 * Renderer-side view of the update lifecycle for the Updates section.
 * 'downloading' merges the contract's 'available' and 'progress' pushes:
 * `version` is null only when the panel opened mid-download (a startup-check
 * 'progress' event arrived before any 'available'), and `percent` is null
 * between 'available' and the first 'progress'.
 */
export type UpdateUiState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date'; version: string }
  | { kind: 'downloading'; version: string | null; percent: number | null }
  | { kind: 'downloaded'; version: string }
  | { kind: 'error'; message: string };

/** Pure push-event → UI-state mapping (kept out of the component so the
 *  subscription callback is one setState). 'progress' preserves a version
 *  learned from an earlier 'available'; 'available' preserves a percent
 *  already seen out of order. */
export function updateEventToUi(event: UpdateStatusEvent, prev: UpdateUiState): UpdateUiState {
  switch (event.phase) {
    case 'checking':
      return { kind: 'checking' };
    case 'available':
      return {
        kind: 'downloading',
        version: event.version,
        percent: prev.kind === 'downloading' ? prev.percent : null,
      };
    case 'progress':
      return {
        kind: 'downloading',
        version: prev.kind === 'downloading' ? prev.version : null,
        percent: event.percent,
      };
    case 'downloaded':
      return { kind: 'downloaded', version: event.version };
    case 'not-available':
      return { kind: 'up-to-date', version: event.currentVersion };
    case 'error':
      return { kind: 'error', message: event.message };
  }
}

export default function SettingsUpdates() {
  // ── Updates section state (never persisted; not part of handleSave) ────
  // updaterSupported is null until updaterInfo() resolves, so the Check
  // button is only enabled once we know the channel exists.
  const [updaterSupported, setUpdaterSupported] = useState<boolean | null>(null);
  const [currentVersion, setCurrentVersion] = useState('');
  const [updateUi, setUpdateUi] = useState<UpdateUiState>({ kind: 'idle' });
  // True between the Check click and checkForUpdates() settling (the
  // explicit result resolves AFTER the network check; pushes only cover the
  // phases, so the button needs its own in-flight flag).
  const [checkingInFlight, setCheckingInFlight] = useState(false);
  // installUpdate() rejection shown on the status line WITHOUT dropping the
  // downloaded state — the Restart button must stay clickable.
  const [installError, setInstallError] = useState<string | null>(null);

  // Seed the Updates section once per panel open (the component mounts only
  // while Settings is open). .then()-style on purpose: a synchronous setState
  // in this body would be a NEW react-hooks/set-state-in-effect site and the
  // lint floor is ConfigPanel's single documented warning. A completed
  // download from the startup auto-check jumps straight to the downloaded
  // state so the Restart button is visible immediately. updaterInfo() never
  // rejects by contract; a defensive reject is treated as "no update
  // channel".
  useEffect(() => {
    if (typeof window.electronAPI === 'undefined') return;
    let cancelled = false;
    window.electronAPI.updaterInfo().then(
      (info: UpdaterInfo) => {
        if (cancelled) return;
        setUpdaterSupported(info.supported);
        setCurrentVersion(info.currentVersion);
        if (info.downloadedVersion) {
          setUpdateUi({ kind: 'downloaded', version: info.downloadedVersion });
        }
      },
      () => {
        if (!cancelled) setUpdaterSupported(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Update-status pushes (startup auto-check AND manual checks; the panel
  // renders whatever arrives while it is open). Mount-only subscribe that
  // returns the unsubscribe — the established onOpenFiles/onFolderFiles
  // pattern — and the callback only setStates from the push, so this is not
  // a set-state-in-effect site.
  useEffect(() => {
    if (typeof window.electronAPI === 'undefined') return;
    return window.electronAPI.onUpdateStatus((event) => {
      setUpdateUi((prev) => updateEventToUi(event, prev));
    });
  }, []);

  const handleCheckUpdates = async () => {
    if (typeof window.electronAPI === 'undefined') return;
    setCheckingInFlight(true);
    setInstallError(null);
    // The 'checking' push normally covers this, but the line should not lag
    // the click when the round-trip is fast or the push is deduped.
    setUpdateUi({ kind: 'checking' });
    try {
      const result = await window.electronAPI.checkForUpdates();
      switch (result.status) {
        case 'unsupported':
          setUpdaterSupported(false);
          setCurrentVersion((prev) => prev || result.currentVersion);
          setUpdateUi({ kind: 'idle' });
          break;
        case 'up-to-date':
          setUpdateUi({ kind: 'up-to-date', version: result.currentVersion });
          break;
        case 'available':
          // Download already started in the main process; progress arrives
          // via onUpdateStatus until a 'downloaded'/'error' phase ends it.
          setUpdateUi({ kind: 'downloading', version: result.version, percent: null });
          break;
        case 'error':
          setUpdateUi({ kind: 'error', message: result.message });
          break;
      }
    } catch (err) {
      setUpdateUi({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setCheckingInFlight(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (typeof window.electronAPI === 'undefined') return;
    setInstallError(null);
    try {
      // On success the app restarts under us; nothing to render.
      await window.electronAPI.installUpdate();
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : String(err));
    }
  };

  // Single status line for the Updates section — same role (a live
  // role="status" outcome line under its button) and color roles as the
  // Connect result, via the .config-updates__status BEM family.
  const updatesStatusLine = (): React.ReactNode => {
    switch (updateUi.kind) {
      case 'idle':
        return null;
      case 'checking':
        return (
          <span className="config-updates__status config-updates__status--muted" role="status">
            Checking for updates…
          </span>
        );
      case 'up-to-date':
        return (
          <span className="config-updates__status config-updates__status--ok" role="status">
            You&apos;re running the latest version ({updateUi.version})
          </span>
        );
      case 'downloading':
        return (
          <span className="config-updates__status config-updates__status--muted" role="status">
            {updateUi.version
              ? `Update ${updateUi.version} available — downloading…`
              : 'Update available — downloading…'}
          </span>
        );
      case 'downloaded':
        return (
          <span className="config-updates__status config-updates__status--ok" role="status">
            Version {updateUi.version} downloaded
          </span>
        );
      case 'error':
        return (
          <span className="config-updates__status config-updates__status--err" role="status">
            {updateUi.message}
          </span>
        );
    }
  };

  return (
    <section className="config-section" aria-labelledby="config-section-updates">
      <h3 className="config-section__title" id="config-section-updates">Updates</h3>

      {/* Pure view of the main-process updater — nothing here is saved.
          Both buttons wear .btn-test, the Settings secondary skin: D14
          demoted "Restart to install" from the accent fill (.btn-fetch,
          now gone) because Save is the panel's only accent-filled button. */}
      <div className="config-updates">
        {currentVersion && (
          <span className="config-updates__version">Version {currentVersion}</span>
        )}
        <button
          type="button"
          className="btn-test"
          onClick={handleCheckUpdates}
          disabled={
            updaterSupported !== true
            || checkingInFlight
            || updateUi.kind === 'checking'
            || updateUi.kind === 'downloading'
          }
          title="Check for a newer release; a found update downloads in the background"
        >
          Check for updates
        </button>
        {updaterSupported === false && (
          <span className="form-hint">
            Update checks are unavailable in a development build.
          </span>
        )}
        {updatesStatusLine()}
        {installError && (
          <span className="config-updates__status config-updates__status--err" role="status">
            {installError}
          </span>
        )}
        {updateUi.kind === 'downloading' && updateUi.percent !== null && (
          <div
            className="config-updates__progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(Math.min(100, Math.max(0, updateUi.percent)))}
          >
            {/* Inline SIZE only (percent is data); all color lives in the
                .config-updates__progress-fill class. */}
            <div
              className="config-updates__progress-fill"
              style={{ width: `${Math.min(100, Math.max(0, updateUi.percent))}%` }}
            />
          </div>
        )}
        {updateUi.kind === 'downloaded' && (
          <button
            type="button"
            className="btn-test"
            onClick={handleInstallUpdate}
            title="Restart the app to install the downloaded update"
          >
            Restart to install
          </button>
        )}
      </div>
    </section>
  );
}
