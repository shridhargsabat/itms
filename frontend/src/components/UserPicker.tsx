import { forwardRef, useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listUsers } from '@/api/client';
import type { UserRecord } from '@/api/types';
import { inputCls } from '@/lib/utils';
import { dismissedBySameGesture, hidePopoverEl, useNativePopover } from '@/lib/popover';
import { useExitGhost } from '@/motion/useExitGhost';

export interface UserPickerProps {
  /** Selected user id, or null when no user is selected. */
  value: string | null;
  onChange: (userId: string | null) => void;
  /** Accessible name for the combobox input. */
  ariaLabel?: string;
  placeholder?: string;
  /** Prefix for element ids: input `${idPrefix}-user`, listbox
   *  `${idPrefix}-listbox`, options `${idPrefix}-opt-<userId>`. */
  idPrefix: string;
  /** Form field name for the input. */
  name?: string;
  className?: string;
  /** 'up' opens the list above the input (sheet-footer pickers);
   *  'down' (default) opens it below. */
  listPlacement?: 'up' | 'down';
  disabled?: boolean;
  required?: boolean;
  /** When set, the input gets aria-invalid + aria-describedby pointing at
   *  `${idPrefix}-user-error` (render the matching FieldError alongside). */
  error?: string | null;
  /** Gate the users query (defaults to enabled while mounted). */
  enabled?: boolean;
}

function userLabel(u: UserRecord): string {
  return `${u.name} (${u.email})`;
}

/**
 * Listbox surface as its own component so useExitGhost's cleanup runs on
 * unmount (C3). Strip effect declared BEFORE the ghost hook: removes
 * `popover` first so the clone is not `display:none` outside the top
 * layer; setup re-asserts it for StrictMode remounts. Placement/filter/
 * keyboard logic stays in UserPicker untouched.
 */
function UserPickerListSurface({
  listRef,
  children,
  ...rest
}: { listRef: RefObject<HTMLDivElement | null>; children: ReactNode } & ComponentPropsWithoutRef<'div'>) {
  useLayoutEffect(() => {
    listRef.current?.setAttribute('popover', 'auto');
    return () => {
      listRef.current?.removeAttribute('popover');
    };
  }, [listRef]);
  useExitGhost(listRef, 'menu');
  return (
    <div ref={listRef} popover="auto" {...rest}>
      {children}
    </div>
  );
}

/**
 * Shared searchable user combobox (extracted from AssetSpecModal's assign
 * picker): filter-as-you-type over `listUsers`, full keyboard support
 * (ArrowDown/ArrowUp wrap, IME-safe Enter to select, Escape dismisses
 * without closing any host dialog), measured-fixed native-popover list.
 * Clearing the text clears the selection (onChange(null)).
 */
const UserPicker = forwardRef<HTMLInputElement, UserPickerProps>(function UserPicker(
  {
    value,
    onChange,
    ariaLabel,
    placeholder = 'Search users…',
    idPrefix,
    name,
    className,
    listPlacement = 'down',
    disabled = false,
    required = false,
    error,
    enabled = true,
  },
  forwardedRef,
) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // List placement (measured-fixed native popover — see below).
  const [pos, setPos] = useState<{ top: number; bottom: number; left: number; width: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const inputId = `${idPrefix}-user`;
  const listboxId = `${idPrefix}-listbox`;

  const users = useQuery({
    queryKey: ['users', 'assign-picker'],
    queryFn: () => listUsers({ limit: 500 }),
    enabled,
  });
  const userList: UserRecord[] = users.data?.items ?? [];

  // Sync the visible text when the parent changes `value` externally
  // (preset id, or cleared after a successful submit). Changes this picker
  // itself emitted are tracked so typing is never wiped: selecting emits
  // the id (and sets the label text directly), typing emits null (and must
  // keep the typed text). A preset id whose user is not in the loaded
  // directory yet stays un-synced and retries when the list arrives.
  const lastEmittedRef = useRef<string | null>(null);
  const inSyncRef = useRef(false);
  useEffect(() => {
    if (inSyncRef.current && value === lastEmittedRef.current) return;
    if (!value) {
      inSyncRef.current = true;
      lastEmittedRef.current = null;
      setQuery('');
      return;
    }
    const u = userList.find((x) => x.id === value);
    if (u) {
      inSyncRef.current = true;
      lastEmittedRef.current = value;
      setQuery(userLabel(u));
    }
    // userList identity changes when the directory loads — re-run then so a
    // preset id picks up its label once users arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, users.data]);

  const emit = (id: string | null) => {
    inSyncRef.current = true;
    lastEmittedRef.current = id;
    onChange(id);
  };

  const close = () => {
    hidePopoverEl(listRef.current);
    setOpen(false);
  };

  // Measured-fixed native popover: a top-layer popover positions against
  // the viewport, not its offset parent, so placement is computed from the
  // input rect. Unused inset sides reset to auto + margin:0 to override
  // the UA popover stylesheet (`inset: 0` pins all four sides, `margin:
  // auto` centers; an over-constrained box ignores the placement side).
  useLayoutEffect(() => {
    if (!open) return;
    const r = inputRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(r.width, window.innerWidth - 16);
    setPos({
      top: r.bottom + 4,
      bottom: window.innerHeight - r.top + 4,
      left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
      width,
    });
  }, [open, listPlacement]);
  useNativePopover(listRef, {
    open,
    onNativeDismiss: () => setOpen(false),
    insideRefs: [inputRef, listRef],
  });

  // Searchable picker (name + email, filtered as you type).
  const filter = query.trim().toLowerCase();
  const matches = filter
    ? userList.filter(
        (u) => u.name.toLowerCase().includes(filter) || u.email.toLowerCase().includes(filter),
      )
    : userList;

  const selectUser = (u: UserRecord) => {
    emit(u.id);
    setQuery(userLabel(u));
    close();
  };

  const setInputRef = (el: HTMLInputElement | null) => {
    inputRef.current = el;
    if (typeof forwardedRef === 'function') forwardedRef(el);
    else if (forwardedRef) forwardedRef.current = el;
  };

  return (
    <div className={className ?? 'relative'}>
      <input
        ref={setInputRef}
        id={inputId}
        name={name}
        role="combobox"
        aria-label={ariaLabel}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${inputId}-error` : undefined}
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={
          open && matches.length > 0
            ? `${idPrefix}-opt-${matches[Math.min(active, matches.length - 1)].id}`
            : undefined
        }
        autoComplete="off"
        className={inputCls}
        placeholder={placeholder}
        value={query}
        disabled={disabled}
        onFocus={() => {
          if (disabled) return;
          // Same-gesture echo: a press that light-dismissed the list may
          // re-focus this input on its follow-up click — keep it closed.
          // Typing (onChange below) always reopens.
          if (dismissedBySameGesture(inputRef.current)) return;
          // A selection leaves "Name (email)" in the input, which would
          // match nothing — reset the query so reopening the picker shows
          // the full directory (pending selection kept).
          if (value) setQuery('');
          setOpen(true);
          setActive(0);
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          emit(null);
          setOpen(true);
          setActive(0);
        }}
        onBlur={() => close()}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === 'ArrowDown' && matches.length > 0) {
            e.preventDefault();
            setOpen(true);
            setActive((a) => (a + 1) % matches.length);
          } else if (e.key === 'ArrowUp' && matches.length > 0) {
            e.preventDefault();
            setOpen(true);
            setActive((a) => (a - 1 + matches.length) % matches.length);
          } else if (e.key === 'Enter' && open && matches.length > 0) {
            e.preventDefault();
            // IME-safe: the Enter that confirms an IME conversion
            // candidate must not select a user (MWG ime-safe-enter-submit).
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            selectUser(matches[Math.min(active, matches.length - 1)]);
          } else if (e.key === 'Escape') {
            // Don't let a host dialog's window-level Escape handler close
            // the whole dialog when just dismissing the list.
            e.stopPropagation();
            close();
          }
        }}
      />
      {open && (
        <UserPickerListSurface
          listRef={listRef}
          id={listboxId}
          role="listbox"
          aria-label="Matching users"
          style={{
            position: 'fixed',
            margin: 0,
            top: listPlacement === 'up' ? 'auto' : (pos?.top ?? 0),
            bottom: listPlacement === 'up' ? (pos?.bottom ?? 0) : 'auto',
            left: pos?.left ?? 0,
            width: pos?.width ?? 'auto',
            right: 'auto',
          }}
          className="mo-menu z-50 max-h-56 overflow-auto rounded-lg border border-edge bg-surface p-1 shadow-xl"
        >
          {users.isLoading ? (
            <p className="px-3 py-2 text-sm text-muted">Loading users…</p>
          ) : matches.length === 0 ? (
            <p className="px-3 py-2 text-sm text-muted">No users match “{query.trim()}”.</p>
          ) : (
            matches.map((u, i) => (
              <div
                key={u.id}
                id={`${idPrefix}-opt-${u.id}`}
                role="option"
                tabIndex={-1}
                aria-selected={u.id === value}
                title={userLabel(u)}
                onMouseDown={(e) => {
                  // Select on mousedown: blur would close the list
                  // before click fires.
                  e.preventDefault();
                  selectUser(u);
                }}
                onMouseMove={() => setActive(i)}
                className={
                  i === Math.min(active, matches.length - 1)
                    ? 'flex w-full cursor-pointer items-center justify-between gap-2 overflow-hidden whitespace-nowrap rounded-md bg-elevated2/70 px-3 py-2 text-left text-sm text-primary'
                    : 'flex w-full cursor-pointer items-center justify-between gap-2 overflow-hidden whitespace-nowrap rounded-md px-3 py-2 text-left text-sm text-secondary hover:bg-elevated2/40 hover:text-primary'
                }
              >
                <span className="min-w-0 truncate">{userLabel(u)}</span>
              </div>
            ))
          )}
        </UserPickerListSurface>
      )}
    </div>
  );
});

export default UserPicker;
