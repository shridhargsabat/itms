import { useEffect, useId, useRef, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { aiTextAssist, getCachedUser } from '@/api/client';
import type { AiAssistField, AiAssistMode } from '@/api/types';
import { Button } from '@/components/Button';
import { useMotionMode } from '@/motion';
import { cn } from '@/lib/utils';

export const AI_ASSIST_MODES: ReadonlyArray<{ mode: AiAssistMode; label: string }> = [
  { mode: 'proofread', label: 'Fix spelling & grammar' },
  { mode: 'reframe', label: 'Rewrite' },
  { mode: 'concise', label: 'Shorter' },
  { mode: 'formal', label: 'More formal' },
];

export const AI_ASSIST_MIN_CHARS = 10;

/** Pure helpers (unit-tested directly; prompt-free — the backend owns prompts). */
export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).filter(Boolean).length : 0;
}

export function isAiAssistReady(text: string): boolean {
  return text.trim().length >= AI_ASSIST_MIN_CHARS;
}

export function aiAssistSummary(snapshot: string, suggestion: string): string {
  return suggestion.trim() === snapshot.trim()
    ? 'No changes suggested'
    : `${countWords(suggestion)} words`;
}

export const AI_ASSIST_UNAVAILABLE = 'Writing assistant is unavailable right now — try again';

export interface AiWriteAssistProps {
  /** Current textarea value. */
  value: string;
  /** Called only when the user explicitly picks "Use suggestion" — never auto-applied. */
  onApply: (suggestion: string) => void;
  field: AiAssistField;
  /** Id of the host textarea; "Use suggestion" returns focus there. */
  textareaId?: string;
  /** Host-level disable (saving/pending/read-only). */
  disabled?: boolean;
  className?: string;
}

type AssistStatus = 'loading' | 'ready' | 'error';
type FocusTarget = 'trigger' | 'textarea' | 'none';

/**
 * Shared Grammarly-style writing assistant for every free-text composer.
 *
 * Placement choice: the panel renders INLINE directly under the trigger
 * (not a top-layer popover), so it can never be clipped by a sheet/modal
 * scroll container and never hits the iOS top-layer focus/keyboard traps
 * that #532/#538 had to work around for Select. Source-edit choice: editing
 * the host textarea while the panel is open closes the panel (the snapshot
 * is stale) without stealing focus from the-field.
 */
export default function AiWriteAssist({
  value,
  onApply,
  field,
  textareaId,
  disabled = false,
  className,
}: AiWriteAssistProps) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<AiAssistMode>('proofread');
  const [status, setStatus] = useState<AssistStatus>('loading');
  const [suggestion, setSuggestion] = useState('');
  const [snapshot, setSnapshot] = useState('');

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const snapshotRef = useRef<string | null>(null);
  const seqRef = useRef(0);
  const panelId = useId();
  const motionMode = useMotionMode();

  const signedIn = getCachedUser() !== null;
  const tooShort = !isAiAssistReady(value);
  const triggerDisabled = disabled || tooShort;
  const triggerReason = tooShort
    ? `Add at least ${AI_ASSIST_MIN_CHARS} characters to use the writing assistant`
    : undefined;

  const runRequest = (nextMode: AiAssistMode, textSnapshot: string) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const seq = ++seqRef.current;
    setStatus('loading');
    setSuggestion('');
    void (async () => {
      try {
        const result = await aiTextAssist(
          { mode: nextMode, text: textSnapshot, field },
          { signal: controller.signal },
        );
        if (seqRef.current !== seq || controller.signal.aborted) return;
        setSuggestion(result.suggestion);
        setStatus('ready');
      } catch (err) {
        if (seqRef.current !== seq || controller.signal.aborted) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        setStatus('error');
      }
    })();
  };

  const closePanel = (focusTarget: FocusTarget = 'trigger') => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    seqRef.current += 1;
    setOpen(false);
    if (focusTarget === 'trigger') {
      triggerRef.current?.focus();
    } else if (focusTarget === 'textarea' && textareaId) {
      document.getElementById(textareaId)?.focus();
    }
  };

  const openPanel = () => {
    const textSnapshot = value;
    snapshotRef.current = textSnapshot;
    setSnapshot(textSnapshot);
    setMode('proofread');
    setOpen(true);
    runRequest('proofread', textSnapshot);
  };

  // Focus moves into the panel on open.
  useEffect(() => {
    if (open) panelRef.current?.focus();
  }, [open]);

  // Escape closes ONLY this panel while it is open — including inside a
  // glass Modal / OpusSheet host. Capture-phase on window: Modal's own
  // capture listener registered earlier sees `data-ai-panel-open` (below)
  // and stands down without stopPropagation, so this handler still runs;
  // preventDefault also kills the native <dialog> `cancel` that would
  // otherwise close the modal beneath. A second Escape (panel closed)
  // reaches the host normally.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      closePanel('trigger');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // closePanel only touches refs/setters — stable across renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Abort any in-flight call when the host unmounts the composer.
  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
      seqRef.current += 1;
    };
  }, []);

  // Editing the source while open closes the panel (stale snapshot) — focus
  // stays in the textarea, so never move it here.
  useEffect(() => {
    if (open && snapshotRef.current !== null && value !== snapshotRef.current) {
      closePanel('none');
    }
    // closePanel is intentionally unmemoized-stable via refs/setters only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, open]);

  if (!signedIn) return null;

  const noChanges = status === 'ready' && suggestion.trim() === snapshot.trim();

  return (
    <div
      data-ai-panel-open={open || undefined}
      className={cn('op-ai-root flex flex-col gap-2', className)}
      onKeyDown={(e) => {
        if (open && e.key === 'Escape') {
          // Stop the parent drawer/modal Escape from also firing (Select rule).
          e.preventDefault();
          e.stopPropagation();
          closePanel('trigger');
        }
      }}
    >
      <div className="flex justify-end">
        <span title={triggerReason}>
          <Button
            ref={triggerRef}
            type="button"
            variant="secondary"
            size="sm"
            disabled={triggerDisabled}
            title={triggerReason}
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            onClick={openPanel}
            leftIcon={<Sparkles className="h-4 w-4" aria-hidden="true" />}
            className="op-ai-trigger min-h-[36px]"
          >
            Improve writing
          </Button>
        </span>
      </div>

      {open && (
        <div
          id={panelId}
          ref={panelRef}
          tabIndex={-1}
          role="region"
          aria-label="Writing assistant"
          data-mo-panel={motionMode === 'full' ? '' : undefined}
          className={cn(
            'op-ai-panel w-full rounded-xl border border-edge2/60 bg-surface p-3 text-primary shadow-sm focus:outline-none',
            motionMode === 'full' && 'mo-reveal-sm',
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-sm font-semibold">
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              Writing assistant
            </p>
            <button
              type="button"
              className="op-ai-close inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-secondary hover:bg-elevated hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              aria-label="Close writing assistant"
              onClick={() => closePanel('trigger')}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div role="group" aria-label="Writing mode" className="op-ai-modes mt-2 flex flex-wrap gap-1.5">
            {AI_ASSIST_MODES.map((m) => (
              <button
                key={m.mode}
                type="button"
                aria-pressed={mode === m.mode}
                onClick={() => {
                  setMode(m.mode);
                  runRequest(m.mode, snapshotRef.current ?? snapshot);
                }}
                className={cn(
                  'op-ai-chip mo-pressable inline-flex min-h-[36px] items-center rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors duration-[var(--mo-fast)] ease-[var(--mo-ease-standard)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent',
                  mode === m.mode
                    ? 'border-accent bg-accent text-on-accent'
                    : 'border-edge2/60 bg-transparent text-secondary hover:bg-elevated hover:text-primary',
                )}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div aria-busy={status === 'loading'} className="op-ai-body mt-3">
            {status === 'loading' && (
              <>
                <p className="text-sm text-secondary">Checking your writing…</p>
                <div className="mt-2 grid gap-1.5" aria-hidden="true">
                  <div className="op-ai-skel h-3 w-11/12 animate-pulse rounded bg-elevated" />
                  <div className="op-ai-skel h-3 w-3/4 animate-pulse rounded bg-elevated" />
                  <div className="op-ai-skel h-3 w-1/2 animate-pulse rounded bg-elevated" />
                </div>
              </>
            )}

            {status === 'error' && (
              <p role="alert" className="text-sm text-red-700 dark:text-red-400">
                {AI_ASSIST_UNAVAILABLE}
              </p>
            )}

            {status === 'ready' && (
              <>
                <div
                  key={`${mode}-${suggestion}`}
                  data-mo-suggestion={motionMode === 'full' ? '' : undefined}
                  className={cn(
                    'op-ai-suggestion max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-elevated/50 p-2.5 text-sm leading-relaxed select-text',
                    motionMode === 'full' && 'mo-reveal-sm',
                  )}
                >
                  {suggestion}
                </div>
                <p className="op-ai-quiet mt-1.5 text-xs text-muted">{aiAssistSummary(snapshot, suggestion)}</p>
              </>
            )}
          </div>

          <div aria-live="polite" className="sr-only">
            {status === 'ready' ? 'Suggestion ready' : ''}
          </div>

          <div className="op-ai-actions mt-3 flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-[36px]"
              onClick={() => closePanel('trigger')}
            >
              Dismiss
            </Button>
            {status === 'error' ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-[36px]"
                onClick={() => runRequest(mode, snapshotRef.current ?? snapshot)}
              >
                Retry
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="min-h-[36px]"
                  disabled={status === 'loading'}
                  onClick={() => runRequest(mode, snapshotRef.current ?? snapshot)}
                >
                  Try again
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  className="min-h-[36px]"
                  disabled={status !== 'ready' || noChanges}
                  onClick={() => {
                    const applied = suggestion;
                    closePanel('textarea');
                    onApply(applied);
                  }}
                >
                  Use suggestion
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
