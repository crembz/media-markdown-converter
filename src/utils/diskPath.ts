// Absolute disk path of a File, or '' when it has none (the reserved path-less
// signal). Shared by the uploader's drop/paste paths and the window-level
// ingestion (PLAN.md D13) so both read the same bridge the same way.
//
// Resolved through the preload bridge rather than the non-standard File.path,
// which Electron removed in v32. Wrapped in try/catch because the bridge only
// knows Files that came from a real drop or dialog — a clipboard-pasted File is
// synthesized in the renderer and webUtils.getPathForFile rejects it, which here
// simply means "no path", the same outcome as a path-less drop.

export function resolveDiskPath(file: File): string {
  if (typeof window.electronAPI === 'undefined') return '';
  try {
    return window.electronAPI.getPathForFile(file);
  } catch {
    return '';
  }
}
