/**
 * Resizable main-panel split (PLAN.md D12): the pointer/keyboard plumbing
 * for a vertical drag handle between the content column and the live output
 * panel. All arithmetic (clamps, nudges, storage validation) lives in the
 * pure src/utils/splitWidth.ts; this hook owns only DOM events, the
 * remembered width, and the "stacked?" question.
 *
 * The panel sits RIGHT of the handle, so dragging left WIDENS it. Widths are
 * clamped against the live container on every interaction; the initial
 * restore clamps against window.innerWidth (the container is not measured
 * yet — a mildly generous bound, tightened by the first drag).
 */
import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import {
  LIVE_PANEL_DEFAULT_WIDTH,
  LIVE_PANEL_MIN_WIDTH,
  clampPanelWidth,
  maxPanelWidth,
  nudgePanelWidth,
  readStoredPanelWidth,
  writeStoredPanelWidth,
  type WidthStorage,
} from '../utils/splitWidth';

/** Must match the split-stacking tier in styles.css: below it the panels
 *  stack, the handle is meaningless, and no width may be applied. */
const STACKED_QUERY = '(max-width: 56.25rem)';

// One MediaQueryList for the app's lifetime — the query is a constant. Built
// lazily-and-guardedly because vitest imports utils, never this hook, but the
// module must survive any non-browser import too.
let stackedQuerySingleton: MediaQueryList | null = null;
function stackedQuery(): MediaQueryList | null {
  if (stackedQuerySingleton === null && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    stackedQuerySingleton = window.matchMedia(STACKED_QUERY);
  }
  return stackedQuerySingleton;
}

// useSyncExternalStore instead of a matchMedia listener + setState: the
// documented set-state-in-effect lint floor must not grow.
function subscribeStacked(onStoreChange: () => void): () => void {
  const mql = stackedQuery();
  if (!mql) return () => {};
  mql.addEventListener('change', onStoreChange);
  return () => mql.removeEventListener('change', onStoreChange);
}

function getStackedSnapshot(): boolean {
  return stackedQuery()?.matches ?? false;
}

// The viewport width snapshot behind the separator's aria-valuemax: reading
// window.innerWidth (or the container ref) in the render body trips the
// purity/ref rules, and a resize listener + setState would be a new
// lint-floored site. A number snapshot re-renders only when the width
// actually changes. (Viewport, not container — a mildly generous max, the
// same approximation the mount-time restore uses; the clamps on every real
// interaction are exact.)
function subscribeViewportWidth(onStoreChange: () => void): () => void {
  window.addEventListener('resize', onStoreChange);
  return () => window.removeEventListener('resize', onStoreChange);
}

function getViewportWidthSnapshot(): number {
  return window.innerWidth;
}

/** localStorage is unconditionally available in the renderer, but a throwing
 *  accessor or a blocked store stays a silent no-op (utils/splitWidth.ts). */
function getPanelStorage(): WidthStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

interface DragState {
  pointerId: number;
  /** clientX at pointerdown. */
  startX: number;
  /** Panel width in px when the drag began (measured, so CSS-driven and
   *  restored widths behave the same). */
  startWidth: number;
  /** Latest clamped width this drag produced — persisted on pointerup. */
  lastWidth: number;
}

export interface ResizeHandleProps {
  role: 'separator';
  'aria-orientation': 'vertical';
  'aria-label': string;
  tabIndex: number;
  'aria-valuenow': number;
  'aria-valuemin': number;
  'aria-valuemax': number;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}

export interface ResizablePanel {
  /** Attach to the `.main-panel__split` row — the width the clamps measure
   *  against. Callback refs rather than RefObjects: react-hooks v7 refuses
   *  a component reading or holding ref objects during render, and this
   *  keeps the hook's surface plain values + setters. */
  attachContainer: (element: HTMLDivElement | null) => void;
  /** Attach to the live output panel root — its rendered width is the drag
   *  baseline and the aria value truth. */
  attachPanel: (element: HTMLDivElement | null) => void;
  /** Below the stacking breakpoint: no inline width, no handle. */
  stacked: boolean;
  /** The user's width, or null while the CSS default still applies. */
  panelWidth: number | null;
  handleProps: ResizeHandleProps;
}

export function useResizablePanel(): ResizablePanel {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const stacked = useSyncExternalStore(subscribeStacked, getStackedSnapshot);
  const viewportWidth = useSyncExternalStore(subscribeViewportWidth, getViewportWidthSnapshot);

  const attachContainer = useCallback((element: HTMLDivElement | null) => {
    containerRef.current = element;
  }, []);

  const attachPanel = useCallback((element: HTMLDivElement | null) => {
    panelRef.current = element;
  }, []);

  const [panelWidth, setPanelWidth] = useState<number | null>(() => {
    const stored = readStoredPanelWidth(getPanelStorage());
    return stored === null ? null : clampPanelWidth(stored, window.innerWidth);
  });

  const currentWidth = useCallback((): number => {
    // The rendered width is the truth whether it came from CSS, the stored
    // restore, or a previous drag.
    const measured = panelRef.current?.getBoundingClientRect().width ?? 0;
    if (measured > 0) return measured;
    return panelWidth ?? LIVE_PANEL_DEFAULT_WIDTH;
  }, [panelWidth]);

  const availableWidth = useCallback((): number => {
    return containerRef.current?.getBoundingClientRect().width ?? window.innerWidth;
  }, []);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    // Keep the browser from starting a text selection on the drag.
    event.preventDefault();
    const startWidth = currentWidth();
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth, lastWidth: startWidth };
    // Capture: every subsequent pointer event for this pointer lands on the
    // handle, so the listeners below need no window-level subscriptions and
    // the pointer may wander over the panels mid-drag.
    event.currentTarget.setPointerCapture(event.pointerId);
  }, [currentWidth]);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    // Panel is right of the handle → moving the handle left widens it.
    const next = clampPanelWidth(drag.startWidth + (drag.startX - event.clientX), availableWidth());
    drag.lastWidth = next;
    setPanelWidth(next);
  }, [availableWidth]);

  const endDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>, persist: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    // Pointer capture releases implicitly on up/cancel — nothing to release.
    // One storage write per drag, not one per move.
    if (persist) writeStoredPanelWidth(getPanelStorage(), Math.round(drag.lastWidth));
  }, []);

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    endDrag(event, true);
  }, [endDrag]);

  const onPointerCancel = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    endDrag(event, false);
  }, [endDrag]);

  const onKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home') return;
    event.preventDefault();
    const next = nudgePanelWidth(currentWidth(), event.key, availableWidth());
    setPanelWidth(next);
    writeStoredPanelWidth(getPanelStorage(), Math.round(next));
  }, [currentWidth, availableWidth]);

  return {
    attachContainer,
    attachPanel,
    stacked,
    panelWidth,
    handleProps: {
      role: 'separator',
      'aria-orientation': 'vertical',
      'aria-label': 'Resize the output panel',
      tabIndex: 0,
      // The separator behaves like a slider over the panel's width. The max
      // is viewport-based (see getViewportWidthSnapshot); every real clamp —
      // pointer, keyboard, restore — measures the actual container instead.
      'aria-valuenow': panelWidth ?? LIVE_PANEL_DEFAULT_WIDTH,
      'aria-valuemin': LIVE_PANEL_MIN_WIDTH,
      'aria-valuemax': maxPanelWidth(viewportWidth),
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onKeyDown,
    },
  };
}
