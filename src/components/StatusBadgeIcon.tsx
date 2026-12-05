// Per-status badge glyph for a batch row (PLAN.md D17) — the standardised
// status icon set the whole app reads terminal outcomes from. Decorative by
// contract: the badge span owns the accessible name (role="img" +
// aria-label, byte-identical to the pre-D17 glyph titles), so the icon is
// aria-hidden and carries sight only.
//
// One line-icon idiom (viewBox 24, stroke 1.5, currentColor, round caps) —
// the same style the D8 window-control SVGs, the D13 FileTypeIcon, and the
// batch-row remove × set. Colour comes from the consuming context (the
// .batch-file__badge--* status class via currentColor), never a literal or
// an inline style.

export type StatusBadgeStatus = 'running' | 'converted' | 'skipped' | 'failed';

interface StatusBadgeIconProps {
  status: StatusBadgeStatus;
}

const GLYPHS: Record<StatusBadgeStatus, React.ReactNode> = {
  converted: <path d="m5.5 12.5 4.5 4.5L18.5 7" />,
  failed: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  skipped: (
    <>
      {/* skip-forward: triangle + bar */}
      <path d="M6 6.5v11l8.5-5.5Z" />
      <path d="M18.5 6.5v11" />
    </>
  ),
  // Circle outline only — the wrapper .batch-file__badge--running span
  // keeps the pulse animation that says "alive"; the glyph stays static.
  running: <circle cx="12" cy="12" r="7.5" />,
};

export default function StatusBadgeIcon({ status }: StatusBadgeIconProps) {
  return (
    <svg
      className="batch-file__badge-icon"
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
      {GLYPHS[status]}
    </svg>
  );
}
