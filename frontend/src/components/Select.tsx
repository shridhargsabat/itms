import { useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type ComponentPropsWithoutRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { cn, inputCls } from '@/lib/utils';
import { clampMenuTop, dismissSoftKeyboard, dismissedBySameGesture, hasCoarsePointer, hidePopoverEl, layoutViewportBox, menuShouldClose, subscribeVisualViewport, useNativePopover, viewportBox } from '@/lib/popover';
import { useExitGhost } from '@/motion/useExitGhost';

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  className?: string;
  /** Forwarded to the trigger button so a <label htmlFor> can target it. */
  id?: string;
  /** Classes for the trigger BUTTON (size/typography overrides). The outer
   *  wrapper is styled by `className`; the trigger is otherwise fixed by
   *  inputCls + py-2.5, which is too tall for compact controls (e.g. the
   *  DataTable pagination footer). */
  triggerClassName?: string;
  /** Accessible name for the trigger button (TFE-33/C3). Applied as aria-label. */
  ariaLabel?: string;
  /** Accessible label forwarded to the trigger button (e.g. "Rows per page"). Alias of ariaLabel. */
  'aria-label'?: string;
  /** When true, renders a filter input at the top of the menu that filters
   *  options by label (case-insensitive substring). The keyboard model is
   *  unchanged — arrows/Home/End/Enter/Escape/Tab operate on the filtered
   *  list. Default false. */
  searchable?: boolean;
  /** Name for the searchable filter input (MWG forms). Defaults to
   *  'filter-options'; the Select trigger itself is a button, so this names
   *  only the transient option-filter box, never the field value. */
  name?: string;
  /** R4-FE-02 (#310): native disabled on the trigger — click/Enter/Space and
   *  arrow-open are inert and the control leaves the tab order. */
  disabled?: boolean;
}

/**
 * The listbox surface as its own component so useExitGhost's cleanup runs
 * when the menu unmounts (C3). The strip effect is declared BEFORE the
 * ghost hook: on unmount it removes `popover` from the real node first, so
 * the ghost clone is not `display:none` outside the top layer. Its setup
 * re-asserts the attribute for StrictMode's simulated remount (child
 * effects run before the parent's useNativePopover show). Placement,
 * geometry and popover wiring stay in Select untouched.
 */
function SelectMenuSurface({
  menuRef,
  children,
  ...rest
}: { menuRef: RefObject<HTMLDivElement | null>; children: ReactNode } & ComponentPropsWithoutRef<'div'>) {
  useLayoutEffect(() => {
    menuRef.current?.setAttribute('popover', 'auto');
    return () => {
      menuRef.current?.removeAttribute('popover');
    };
  }, [menuRef]);
  useExitGhost(menuRef, 'menu');
  return (
    <div ref={menuRef} popover="auto" {...rest}>
      {children}
    </div>
  );
}

/**
 * App-native dropdown (no native <select>). The menu is a native `popover`
 * (`popover="auto"`), so the browser owns top-layer promotion (it escapes
 * scroll containers, modal sheets and tables — no portal needed),
 * light-dismiss, and Escape. React stays in sync through the popover's
 * `toggle` event; measured `position: fixed` placement is kept because CSS
 * anchor positioning is not baseline yet.
 * Closes on: outside light-dismiss, Escape, Tab, selection.
 *
 * Keyboard model (FE-08): the menu is OUT of the tab order
 * (options are tabIndex -1) but fully keyboard-operable — focus moves into
 * the menu on open, ArrowUp/Down/Home/End move the active option (exposed
 * via aria-activedescendant), Enter/Space selects, Tab closes and resumes
 * the natural tab order from the trigger, Escape closes returning focus to
 * the trigger.
 *
 * When `searchable` is set, a filter input renders at the top of the menu
 * (focused on open with a fine pointer so typing starts immediately).
 * On a coarse/touch pointer that input must NOT live in the popover:
 * iOS Safari never raises the soft keyboard for focus/text entry inside
 * top-layer popover content, so the trigger itself becomes a combobox
 * `<input>` in normal DOM (inside the sheet) — tapping it focuses it
 * (keyboard rises), typing filters, and the popover renders options only.
 * Desktop fine-pointer keeps the filter-in-menu behaviour. It filters
 * options by label; navigation keys operate on the filtered list — except
 * Space in a text field, which types filter text instead of selecting.
 */
export default function Select({
  value,
  onChange,
  options,
  placeholder = 'Select…',
  className,
  id,
  triggerClassName,
  ariaLabel,
  'aria-label': ariaLabelAttr,
  searchable = false,
  name = 'filter-options',
  disabled = false,
}: SelectProps) {
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<{ top: number; left: number; width: number; maxWidth: number; maxHeight?: number } | null>(null);
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState('');
  const menuHeight = useRef(0);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const comboRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // Coarse (touch) pointer + searchable → trigger is a combobox input in
  // normal DOM (see header). Evaluated lazily at mount and kept in sync
  // with the media query (hybrid devices can flip primary pointer).
  const [coarse, setCoarse] = useState(() => searchable && hasCoarsePointer());
  useEffect(() => {
    if (!searchable) return;
    setCoarse(hasCoarsePointer());
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(pointer: coarse)');
    const onChange = (e: MediaQueryListEvent) => setCoarse(e.matches);
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
    else if (typeof mq.addListener === 'function') mq.addListener(onChange);
    return () => {
      if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', onChange);
      else if (typeof mq.removeListener === 'function') mq.removeListener(onChange);
    };
  }, [searchable]);
  const comboMode = searchable && coarse;
  const listId = useId();
  const optId = (i: number) => `${listId}-opt-${i}`;

  // UX-04: the searchable filter narrows by label (case-insensitive
  // substring). Everything below — keyboard nav, aria-activedescendant,
  // choose() — operates on `visible`, never the full list.
  const needle = query.trim().toLowerCase();
  const visible = searchable && needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;

  const selectedIndex = visible.findIndex((o) => o.value === value);
  // Guard against the option list shrinking while the menu is open.
  const safeActive = visible.length === 0 ? 0 : Math.min(Math.max(active, 0), visible.length - 1);

  const close = () => {
    // Hide the native popover first (fires `toggle`, which re-enters this
    // same close idempotently), then unmount the menu.
    hidePopoverEl(menuRef.current);
    setOpen(false);
    setMenu(null);
    setQuery('');
  };

  const closeReturnFocus = () => {
    // Return focus to the trigger only when it was inside the menu (or
    // already on the trigger): if focus moved elsewhere — e.g. a drawer
    // control tabbed past the open menu — Escape/choose must not yank it
    // back (FE-03/TFE-32 traps keep working on the real focused element).
    const activeEl = document.activeElement;
    const triggerEl = comboMode ? comboRef.current : triggerRef.current;
    const reclaim =
      activeEl != null &&
      (activeEl === triggerEl || (menuRef.current?.contains(activeEl) ?? false));
    close();
    if (reclaim) triggerEl?.focus();
  };

  const openMenu = (initialActive?: number, opts?: { keepQuery?: boolean }) => {
    if (disabled) return;
    // iOS: tapping the trigger doesn't blur a focused textarea/input, so the
    // soft keyboard would stay up under the menu (and pan the visual
    // viewport out from under the placement). Dismiss it first — scoped to
    // INPUT/TEXTAREA, never our own editable field (menu filter on desktop,
    // combobox input on touch, where the keyboard is the point).
    dismissSoftKeyboard(comboMode ? comboRef.current : searchRef.current);
    if (!opts?.keepQuery) setQuery('');
    setActive(initialActive ?? (selectedIndex >= 0 ? selectedIndex : 0));
    setOpen(true);
  };

  const choose = (index: number) => {
    const o = visible[index];
    if (!o) return;
    onChange(o.value);
    closeReturnFocus();
  };

  /** Keep the keyboard-active option visible inside the scrollable menu. */
  const reveal = (index: number) => {
    document.getElementById(optId(index))?.scrollIntoView?.({ block: 'nearest' });
  };

  const onMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    switch (e.key) {
      case 'ArrowDown': {
        e.preventDefault();
        if (!visible.length) return;
        const next = Math.min(safeActive + 1, visible.length - 1);
        setActive(next);
        reveal(next);
        break;
      }
      case 'ArrowUp': {
        e.preventDefault();
        if (!visible.length) return;
        const next = Math.max(safeActive - 1, 0);
        setActive(next);
        reveal(next);
        break;
      }
      case 'Home': {
        e.preventDefault();
        if (!visible.length) return;
        setActive(0);
        reveal(0);
        break;
      }
      case 'End': {
        e.preventDefault();
        if (!visible.length) return;
        setActive(visible.length - 1);
        reveal(visible.length - 1);
        break;
      }
      case 'Enter':
      case ' ': {
        // UX-04: a Space typed in the filter input is filter text, not "select".
        if (e.key === ' ' && (e.target as HTMLElement | null)?.tagName === 'INPUT') return;
        e.preventDefault();
        // IME-safe: the Enter that confirms an IME conversion candidate in
        // the filter input must not select (MWG ime-safe-enter-submit).
        // Scoped to the filter INPUT only — menu/option Enter activation
        // never composes text and stays unguarded.
        if (
          e.key === 'Enter' &&
          (e.target as HTMLElement | null)?.tagName === 'INPUT' &&
          (e.nativeEvent.isComposing || e.keyCode === 229)
        ) {
          return;
        }
        choose(safeActive);
        break;
      }
      case 'Escape':
        // Normally intercepted by the window capture listener below (which
        // also swallows the event so parent dialogs stay open); this is the
        // fallback for events that never travel through window.
        e.preventDefault();
        e.stopPropagation();
        closeReturnFocus();
        break;
      case 'Tab':
        // Resume the natural tab order from the trigger: focus it now (the
        // menu unmounts) and let the default Tab advance past it.
        closeReturnFocus();
        break;
    }
  };

  const onTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || open) return;
    // (Enter/Space on the trigger natively fire click → toggle → open.)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      ref.current?.scrollIntoView({ block: 'nearest' });
      openMenu(e.key === 'ArrowDown' ? (selectedIndex >= 0 ? selectedIndex : 0) : Math.max(visible.length - 1, 0));
    }
  };

  // Coarse-pointer combobox (searchable + touch): the input in normal DOM
  // owns focus for the whole interaction — the popover never takes it, so
  // the iOS soft keyboard stays up while typing filters the options.
  const onComboClick = () => {
    if (disabled || open) return;
    if (dismissedBySameGesture(ref.current)) return;
    ref.current?.scrollIntoView({ block: 'nearest' });
    openMenu();
  };

  const onComboChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (disabled) return;
    setQuery(e.target.value);
    setActive(0);
    // Typing into a closed combobox (e.g. tabbed to, then typed) opens it.
    if (!open) openMenu(0, { keepQuery: true });
  };

  const onComboKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault();
        if (!open) {
          ref.current?.scrollIntoView({ block: 'nearest' });
          openMenu(e.key === 'ArrowDown' ? (selectedIndex >= 0 ? selectedIndex : 0) : Math.max(visible.length - 1, 0));
        } else if (visible.length) {
          const next = e.key === 'ArrowDown' ? Math.min(safeActive + 1, visible.length - 1) : Math.max(safeActive - 1, 0);
          setActive(next);
          reveal(next);
        }
        break;
      }
      case 'Home':
      case 'End': {
        if (!open || !visible.length) return;
        e.preventDefault();
        const next = e.key === 'Home' ? 0 : visible.length - 1;
        setActive(next);
        reveal(next);
        break;
      }
      case 'Enter': {
        e.preventDefault();
        if (!open) {
          openMenu();
          return;
        }
        // IME-safe: confirming a candidate must not select (see menu handler).
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        choose(safeActive);
        break;
      }
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        closeReturnFocus();
        break;
      case 'Tab':
        // Focus is already on the combobox — just close and let the
        // default Tab advance from here.
        if (open) close();
        break;
    }
  };

  const placeMenu = () => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // Place against the *visual* viewport: on iOS the soft keyboard
    // shrinks/pans it without window resize/scroll, so innerHeight goes
    // stale while the trigger moves (menu landed on top of the trigger).
    const box = viewportBox();
    // Close only on a genuine scroll-away (trigger left the *layout*
    // viewport). A trigger still in layout but outside the visual box is
    // the iOS keyboard pan — re-place/clamp below instead of self-closing
    // the just-opened menu (t_bd17106f).
    if (menuShouldClose(r, box, layoutViewportBox())) {
      close();
      return;
    }
    const mh = menuHeight.current || 224;
    const spaceBelow = box.bottom - r.bottom;
    // Cap the panel at the space actually visible in the visual box so the
    // whole (scrollable) menu stays above the soft keyboard instead of
    // overflowing behind it when the keyboard shrinks the box.
    const availH = Math.max(0, box.height - 16);
    const effMh = availH > 0 ? Math.min(mh, availH) : mh;
    // Cap: never wider than 340px nor wider than the viewport (minus a
    // small margin). The menu grows to fit its longest option up to this.
    const cappedW = Math.min(340, box.width - 16);
    const actualW = Math.min(
      cappedW,
      Math.max(r.width, menuRef.current?.offsetWidth || r.width),
    );
    const clampedLeft = Math.max(box.left + 8, Math.min(r.left, box.right - actualW - 8));
    setMenu({
      // Flip upward only when the menu wouldn't fit below; exact height
      // (measured, not guessed) so there's never a floating gap. Clamped
      // inside the visual viewport box either way.
      top: clampMenuTop(spaceBelow >= effMh + 12 ? r.bottom + 6 : r.top - effMh - 6, box, effMh),
      left: clampedLeft,
      width: r.width,
      maxWidth: cappedW,
      maxHeight: availH > 0 ? Math.min(256, availH) : undefined,
    });
  };

  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const reposition = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        placeMenu();
      });
    };
    // Outside dismissal is native now (popover light-dismiss → `toggle`
    // sync in useNativePopover below) — no mousedown listener needed.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        closeReturnFocus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    // Follow the trigger while the page scrolls instead of closing
    // (mobile users scroll under an open dropdown all the time).
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    // iOS keyboard pans/resizes the *visual* viewport with no window
    // scroll/resize — reposition (or close, via placeMenu) on those too.
    const unsubscribeVv = subscribeVisualViewport(reposition);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
      unsubscribeVv();
      cancelAnimationFrame(raf);
    };
  }, [open]);

  // Native popover wiring: show on mount, sync state on light-dismiss /
  // Escape via `toggle` (plain close — a light-dismiss must never yank
  // focus), manual fallback where the API is unsupported.
  useNativePopover(menuRef, { open, onNativeDismiss: close, insideRefs: [ref, menuRef] });

  // Measure + place SYNCHRONOUSLY after the menu is committed to the DOM.
  // (A rAF here races React's commit — the menu ref can still be null when
  // it fires, the height silently falls back to the 224px guess, and a
  // flipped menu lands ~70px above its trigger: "the dropdown shows at the
  // field above". useLayoutEffect runs after the commit, before paint, so
  // the measurement is always real and the placement is exact.)
  // FE-08: also move focus into the menu (a top-layer popover lives outside
  // the natural tab order) so arrows/Enter work immediately.
  useLayoutEffect(() => {
    if (!open) return;
    if (menuRef.current) menuHeight.current = menuRef.current.offsetHeight;
    placeMenu();
    // UX-04: searchable menus focus the filter so typing starts immediately;
    // navigation keys bubble from the input to the menu handler unchanged.
    // Coarse-pointer combobox: NEVER move focus into the popover — the
    // input in normal DOM keeps focus (and the iOS keyboard) for the whole
    // interaction; it already has focus from the tap/key that opened.
    if (comboMode) {
      // keep focus on the combobox input
    } else if (searchable) searchRef.current?.focus({ preventScroll: true });
    else menuRef.current?.focus({ preventScroll: true });
  }, [open]);

  const toggle = () => {
    if (disabled) return;
    if (open) {
      close();
      return;
    }
    // Same-gesture echo: this press's pointerdown already light-dismissed
    // the menu (React committed open=false) — opening now would reopen it.
    if (dismissedBySameGesture(ref.current)) return;
    const el = ref.current;
    if (!el) return;
    el.scrollIntoView({ block: 'nearest' });
    openMenu();
  };

  const selected = options.find((o) => o.value === value);

  // R4-FE-02 (#310): becoming disabled while open closes the menu.
  useEffect(() => {
    if (disabled && open) close();
  }, [disabled, open]);

  return (
    <div ref={ref} className={cn('relative', className)}>
      {comboMode ? (
        <div className="relative">
          <input
            ref={comboRef}
            id={id}
            type="text"
            name={name}
            value={open ? query : (selected?.label ?? '')}
            placeholder={open && selected ? selected.label : placeholder}
            disabled={disabled}
            autoComplete="off"
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={open && visible.length ? optId(safeActive) : undefined}
            aria-autocomplete="list"
            aria-label={ariaLabelAttr ?? ariaLabel}
            onChange={onComboChange}
            onClick={onComboClick}
            onKeyDown={onComboKeyDown}
            className={cn(inputCls, 'select-trigger select-combo py-2.5 pr-9', triggerClassName)}
          />
          <ChevronDown
            className={cn(
              'pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted transition-transform duration-[var(--mo-fast)]',
              open && 'rotate-180',
            )}
          />
        </div>
      ) : (
      <button
        ref={triggerRef}
        type="button"
        id={id}
        disabled={disabled}
        onClick={toggle}
        onKeyDown={onTriggerKeyDown}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={ariaLabelAttr ?? ariaLabel}
        className={cn(inputCls, 'select-trigger flex items-center justify-between gap-2 py-2.5 text-left disabled:cursor-not-allowed disabled:opacity-60', triggerClassName)}
      >
        <span className={cn('truncate', selected ? 'text-primary' : 'text-muted')}>
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown
          className={cn(
            'h-4 w-4 shrink-0 text-muted transition-transform duration-[var(--mo-fast)]',
            open && 'rotate-180',
          )}
        />
      </button>
      )}
      {open && (
          <SelectMenuSurface
            menuRef={menuRef}
            id={listId}
            style={{
              position: 'fixed',
              // Override the UA popover stylesheet: `inset: 0` pins all four
              // sides and `margin: auto` centers. The unused sides must reset
              // to auto — an over-constrained box ignores bottom/right, so a
              // UA top:0/left:0 would defeat bottom/right anchors.
              margin: 0,
              bottom: 'auto',
              right: 'auto',
              // Provisional 0,0 while the layout effect measures + places
              // (before first paint — never visible).
              top: menu?.top ?? 0,
              left: menu?.left ?? 0,
              // Menu is at least as wide as the trigger, grows to fit its
              // longest option (max-content), capped so it never overflows
              // the viewport on narrow screens.
              minWidth: menu?.width ?? 0,
              width: 'max-content',
              maxWidth: menu?.maxWidth ?? 0,
              // Shrinks to the visible visual-viewport space (see placeMenu)
              // so the panel never extends behind the iOS soft keyboard.
              maxHeight: menu?.maxHeight ?? undefined,
            }}
            role="listbox"
            tabIndex={-1}
            aria-activedescendant={visible.length ? optId(safeActive) : undefined}
            onKeyDown={onMenuKeyDown}
            className="mo-menu z-[70] max-h-64 overflow-auto rounded-lg border border-edge bg-surface p-1 shadow-xl outline-none"
          >
            {searchable && !comboMode && (
              <div className="sticky -top-1 bg-surface pb-1 pt-1">
                <input
                  ref={searchRef}
                  name={name}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActive(0);
                  }}
                  placeholder="Filter options"
                  aria-label="Filter options"
                  className={cn(inputCls, 'py-1.5')}
                />
              </div>
            )}
            {visible.length === 0 && searchable && needle ? (
              <p className="px-3 py-2 text-sm text-muted">No matching options</p>
            ) : (
              visible.map((o, i) => {
              const highlighted = i === safeActive;
              const isSelected = o.value === value;
              return (
                <button
                  key={o.value}
                  id={optId(i)}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={isSelected}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(i)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 overflow-hidden whitespace-nowrap rounded-md px-3 py-2 text-left text-sm transition-colors',
                    highlighted || isSelected
                      ? 'bg-elevated2/70 text-primary'
                      : 'text-secondary hover:bg-elevated2/40 hover:text-primary',
                  )}
                >
                  <span className="min-w-0 truncate">{o.label}</span>
                  {isSelected && <Check className="h-4 w-4 shrink-0 text-accent" />}
                </button>
              );
              }))
            }
          </SelectMenuSurface>
        )}
    </div>
  );
}
