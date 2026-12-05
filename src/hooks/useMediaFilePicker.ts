// Imperative "Browse" for views that have no react-dropzone mounted (PLAN.md
// D13): once a batch or a preview is showing, ImageUploader — and with it the
// only file picker in the app — is unmounted, so the batch list's "Add files"
// button needs an opener of its own. The files it yields go through the SAME
// ingestion funnel a window drop uses (hooks/useBatchIngest), so what the batch
// does with them is identical either way.
//
// The <input type="file"> is created on first use and kept off the React tree:
// it is a dialog trigger, never rendered content, and mounting it in App would
// put one more node in every layout for a control that lives ~1px off-screen.

import { useCallback, useEffect, useRef } from 'react';
import { MIME_TYPES } from '../utils/fileKind';

/** Exactly the extensions the app can convert — the fileKind table is that
 *  single home, so the dialog filter can never drift from the drop filter. */
const ACCEPT_ATTRIBUTE = Object.keys(MIME_TYPES).join(',');

function createPickerInput(onPick: (files: File[]) => void): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = ACCEPT_ATTRIBUTE;
  input.hidden = true;
  input.tabIndex = -1;
  input.setAttribute('aria-hidden', 'true');
  input.addEventListener('change', () => {
    const picked = input.files ? Array.from(input.files) : [];
    // Reset before handing the files over: without it, picking the same file
    // twice in a row is not a change event and silently does nothing.
    input.value = '';
    if (picked.length > 0) onPick(picked);
  });
  return input;
}

/**
 * Opens the dialog, arming it to report the SAME file twice: a stale
 * `input.value` from the last pick makes Chromium see no change and fire no
 * `change` event, which would make "add the file I just removed" a silent
 * no-op. In its own function because the hooks lint treats a ref-derived
 * binding as immutable inside the hook body.
 */
function openPickerInput(input: HTMLInputElement): void {
  input.value = '';
  input.click();
}

export function useMediaFilePicker(onFiles: (files: File[]) => void): () => void {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const handlerRef = useRef(onFiles);

  useEffect(() => {
    handlerRef.current = onFiles;
  }, [onFiles]);

  // The input lives outside React, so nothing removes it on unmount otherwise.
  useEffect(() => () => {
    const input = inputRef.current;
    inputRef.current = null;
    input?.remove();
  }, []);

  return useCallback(() => {
    let input = inputRef.current;
    if (!input) {
      input = createPickerInput((files) => handlerRef.current(files));
      document.body.appendChild(input);
      inputRef.current = input;
    }
    openPickerInput(input);
  }, []);
}
