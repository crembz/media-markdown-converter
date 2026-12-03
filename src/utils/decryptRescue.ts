// Per-field decrypt rescue for electron/main.ts load-config (PLAN.md R1).
//
// A safeStorage decrypt failure — keychain reset, config.json copied from
// another user/machine, or OS-level crypto becoming unavailable — used to
// escape the load-config handler entirely. The renderer's loadConfig()
// (src/services/config.ts) treats ANY IPC throw as "no usable config" and
// falls back to getDefaultConfig(), so ONE undecryptable key silently
// destroyed the user's output folder, model lists and saved base URLs.
//
// This helper is the rescue decision: run the decrypt thunk; on failure,
// blank ONLY that credential field and record its human-readable label in
// the shared accumulator, so the response can tell the renderer exactly
// which fields need re-entry while everything else in the config survives.
// Anything the thunk throws is treated as "undecryptable" (including bugs
// inside the decrypt path) — degrading one field is always better than the
// old whole-config wipe.
//
// Lives under src/utils as an electron-free leaf module (same precedent as
// pathGuards.ts) so vitest can cover the decision without a main process.

export interface DecryptRescueResult<T> {
  /** The decrypted value, or the blank fallback when the thunk threw. */
  value: T;
  /** True when the thunk threw — the label was appended to the accumulator. */
  failed: boolean;
}

/**
 * Run `decrypt` and fold the outcome into `failedLabels`.
 *
 * @param label         Human-readable field name recorded on failure
 *                      (e.g. 'API key', 'stored audio API keys'); ends up in
 *                      AppConfig.credentialsDecryptFailed and the Settings
 *                      notice, so it must read well in a sentence.
 * @param decrypt       The (possibly throwing) decryption thunk.
 * @param blank         Factory for the blanked value on failure — a thunk,
 *                      not a value, so map fields never alias each other.
 * @param failedLabels  Shared accumulator; receives `label` on failure and
 *                      stays untouched on success.
 */
export function rescueDecrypt<T>(
  label: string,
  decrypt: () => T,
  blank: () => T,
  failedLabels: string[],
): DecryptRescueResult<T> {
  try {
    return { value: decrypt(), failed: false };
  } catch {
    failedLabels.push(label);
    return { value: blank(), failed: true };
  }
}
