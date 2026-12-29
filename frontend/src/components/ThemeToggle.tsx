import { useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode, type RefObject } from 'react';
import {
  Check,
  FileText,
  Flower2,
  Gauge,
  Leaf,
  Layers,
  Moon,
  MoonStar,
  Palette,
  Shell,
  Sparkles,
  SquareTerminal,
  Sun,
  Terminal,
  Zap,
} from 'lucide-react';
import {
  applyTheme,
  getThemeMode,
  onThemeChanged,
  setThemeMode,
  watchSystemTheme,
  type ThemeMode,
} from '@/lib/theme';
import { THEME_REGISTRY, type ThemeMeta as RegistryMeta } from '@/lib/theme-registry';
import { Button } from '@/components/Button';
import { dismissedBySameGesture, hidePopoverEl, useNativePopover } from '@/lib/popover';
import { useExitGhost } from '@/motion/useExitGhost';
import { cn } from '@/lib/utils';

const MODE_ICONS: Record<ThemeMode, typeof Sun> = {
  light: Sun,
  dark: Moon,
  system: Sparkles,
  'ledgerly-light': Sparkles,
  ledgerly: Palette,
  paper: FileText,
  console: Terminal,
  bold: Zap,
  shell: Shell,
  terminal: SquareTerminal,
  clarity: Sun,
  'clarity-dark': Moon,
  'calm-light': Leaf,
  'ops-console': Gauge,
  'neu-light': Layers,
  'opus-light': Flower2,
  'opus-dark': MoonStar,
};

const GROUPS: Array<{ heading: 'Design' | 'New' | 'Classic'; modes: RegistryMeta[] }> = [
  { heading: 'Design', modes: Object.values(THEME_REGISTRY).filter((m) => m.group === 'design') },
  { heading: 'New', modes: Object.values(THEME_REGISTRY).filter((m) => m.group === 'new') },
  { heading: 'Classic', modes: Object.values(THEME_REGISTRY).filter((m) => m.group === 'classic') },
];

/**
 * Menu surface as its own component so useExitGhost's cleanup runs on
 * unmount (C3). Strip effect declared BEFORE the ghost hook: removes
 * `popover` first so the clone is not `display:none` outside the top
 * layer; setup re-asserts it for StrictMode remounts. Placement and
 * popover wiring stay in ThemeToggle untouched.
 */
function ThemeMenuSurface({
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
 * Header/footer theme control (#169, #179, #185).
 * Accessible 17-option dropdown listing every THEME_REGISTRY mode grouped
 * Design/New/Classic. Selecting applies immediately (local fast path + server push
 * via setThemeMode — these are logged-in surfaces).
 * showLabel renders the current mode name (wide sidebar footer); icon-only
 * everywhere else (header, collapsed rail).
 * direction controls which way the menu opens: the sidebar footer sits at
 * the bottom of the viewport so it must open upward ('up'); the header
 * toggle opens downward ('down', default).
 * variant styles the trigger: icon-only surfaces (header, collapsed rail)
 * use the default 'secondary' glass pill; the wide sidebar footer passes
 * 'ghost' so the row matches its ghost siblings (collapse/sign-out/account).
 *
 * The menu is a native `popover` (`popover="auto"`): top-layer promotion,
 * light-dismiss and Escape are browser-owned. Placement is measured-fixed
 * from the trigger rect (a top-layer popover positions against the
 * viewport, not its offset parent, so the old absolute classes can't hold);
 * measured the same way as Select/NotificationsBell.
 */
const MENU_WIDTH = 240; // w-60
const MENU_GAP = 8; // mt-2 / mb-2

export default function ThemeToggle({ className, showLabel, direction = 'down', variant = 'secondary' }: { className?: string; showLabel?: boolean; direction?: 'up' | 'down'; variant?: 'secondary' | 'ghost' }) {
  const [mode, setMode] = useState<ThemeMode>(getThemeMode());
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Mount-once: device follower + cross-surface sync subscription.
  useEffect(() => {
    watchSystemTheme();
    // Server hydration (login / me) can change the theme from elsewhere —
    // keep the icon/state in sync instead of showing a stale mode.
    return onThemeChanged(() => setMode(getThemeMode()));
  }, []);

  // Re-apply only when the picked mode changes.
  useEffect(() => {
    applyTheme();
  }, [mode]);

  // Measure + place synchronously after the menu commits (before paint),
  // same pattern as Select's placement effect.
  useLayoutEffect(() => {
    if (!open) return;
    const r = triggerRef.current?.getBoundingClientRect();
    if (!r) return;
    // Down: right-aligned to the trigger (old `right-0`); up: left-aligned
    // (old `left-0`). Clamped 8px inside the viewport.
    const left =
      direction === 'down'
        ? Math.max(8, Math.min(r.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8))
        : Math.max(8, Math.min(r.left, window.innerWidth - MENU_WIDTH - 8));
    setPos(
      direction === 'down'
        ? { top: r.bottom + MENU_GAP, left }
        : { bottom: window.innerHeight - r.top + MENU_GAP, left },
    );
  }, [open, direction]);

  // Native popover wiring: show on mount, sync state on light-dismiss /
  // Escape via `toggle`, manual fallback where the API is unsupported.
  useNativePopover(menuRef, { open, onNativeDismiss: () => setOpen(false), insideRefs: [rootRef, menuRef] });

  const close = () => {
    hidePopoverEl(menuRef.current);
    setOpen(false);
  };

  const info = THEME_REGISTRY[mode] ?? THEME_REGISTRY.system;
  const Icon = MODE_ICONS[mode] ?? Sun;

  const choose = (value: ThemeMode) => {
    setThemeMode(value);
    setMode(value);
    close();
  };

  const closeOnEscape = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };

  const labelText = `Theme: ${info.label}`;

  // Measured-fixed popover style. The unused inset sides reset to auto to
  // override the UA popover stylesheet (`inset: 0` pins all four sides; an
  // over-constrained box ignores bottom/right, so a UA top:0/left:0 would
  // defeat bottom/right anchors), and margin:0 overrides its auto-centering.
  const menuStyle: React.CSSProperties = {
    ...(direction === 'down'
      ? { position: 'fixed', margin: 0, top: pos?.top ?? 0, left: pos?.left ?? 0, bottom: 'auto', right: 'auto' }
      : { position: 'fixed', margin: 0, bottom: pos?.bottom ?? 0, left: pos?.left ?? 0, top: 'auto', right: 'auto' }),
    // mo-menu grows from the trigger edge it attaches to (C3).
    ['--mo-origin' as string]: direction === 'down' ? 'top right' : 'bottom left',
  };

  return (
    <div ref={rootRef} className="relative">
      <Button
        ref={triggerRef}
        type="button"
        aria-label={labelText}
        title={labelText}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (open) close();
          else if (!dismissedBySameGesture(rootRef.current)) setOpen(true);
        }}
        onKeyDown={closeOnEscape}
        variant={variant}
        size="icon"
        className={className}
      >
        <Icon className={showLabel ? 'h-5 w-5 shrink-0' : 'h-4 w-4'} />
        {showLabel && <span className="truncate">{info.label}</span>}
      </Button>
      {open && (
        // Measured-fixed popover (style carries the UA-stylesheet resets).
        <ThemeMenuSurface
          menuRef={menuRef}
          role="menu"
          aria-label="Theme"
          onKeyDown={closeOnEscape}
          style={menuStyle}
          className="mo-menu z-50 max-h-96 w-60 overflow-auto rounded-xl border border-edge bg-surface p-1.5 shadow-xl"
        >
          {GROUPS.map((g) => (
            <div key={g.heading}>
              <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
                {g.heading}
              </p>
              {g.modes.map((m) => {
                const checked = m.value === mode;
                const ItemIcon = MODE_ICONS[m.value];
                return (
                  <button
                    key={m.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={checked}
                    onClick={() => choose(m.value)}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                      checked ? 'bg-accent/10 text-primary' : 'text-secondary hover:bg-elevated hover:text-primary',
                    )}
                  >
                    <ItemIcon className={cn('h-4 w-4 shrink-0', checked ? 'text-accent' : 'text-muted')} />
                    <span className="flex-1 truncate">{m.label}</span>
                    {checked && <Check className="h-4 w-4 shrink-0 text-accent" />}
                  </button>
                );
              })}
            </div>
          ))}
        </ThemeMenuSurface>
      )}
    </div>
  );
}
