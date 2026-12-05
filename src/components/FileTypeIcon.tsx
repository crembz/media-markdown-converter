// Media-type glyph for a batch row (PLAN.md D13). Decorative by contract: the
// row already carries the word ("PDF" / "Audio" / "Image"), so the icon is
// aria-hidden and the text stays the accessible carrier — a screen reader
// reading "PDF PDF" off two labels would be the regression here.
//
// One line-icon idiom (viewBox 24, stroke 1.5, currentColor, round caps) —
// the same style the D8 window-control SVGs set, and the set PLAN.md D17
// standardises the rest of the app onto. Colour comes from the consuming
// context (currentColor), never a literal.

import type { MediaFileType } from '../types';

interface FileTypeIconProps {
  type: MediaFileType;
}

const GLYPHS: Record<MediaFileType, React.ReactNode> = {
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="m4.5 17.5 4.5-4.5 3.5 3.5 3-2.5 4 4" />
    </>
  ),
  pdf: (
    <>
      <path d="M13.5 3v4a1 1 0 0 0 1 1h4" />
      <path d="M18 21H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h7.5L19 8v12a1 1 0 0 1-1 1Z" />
      <path d="M8.5 13h7M8.5 17h4.5" />
    </>
  ),
  audio: (
    <>
      <path d="M4 11.5v1" />
      <path d="M8 8v8" />
      <path d="M12 4.5v15" />
      <path d="M16 8v8" />
      <path d="M20 11.5v1" />
    </>
  ),
};

export default function FileTypeIcon({ type }: FileTypeIconProps) {
  return (
    <svg
      className="file-type-icon"
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {GLYPHS[type]}
    </svg>
  );
}
