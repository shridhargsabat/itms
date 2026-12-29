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
import { getThemeMode, markLoginThemeChoice, onThemeChanged, setThemeModeLocal, type ThemeMode } from '@/lib/theme';
import { THEME_REGISTRY, type ThemeMeta as RegistryMeta } from '@/lib/theme-registry';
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
 * popover wiring stay in LoginThemeMenu untouched.
 */
function LoginThemeMenuSurface({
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
 * Pre-auth theme menu for /login.
 * Tiny fixed-corner chip so visitors can browse all 15 skins without
 * logging in. Mirrors the accessible dropdown pattern in ThemeToggle,
 * but applies via setThemeModeLocal ONLY — never any network call
 * pre-auth. Styling is theme-agnostic (fixed dark chip) so it stays
 * readable on every skin, including the light ones.
 *
 * The menu is a native `popover` (`popover="auto"`): top-layer promotion,
 * light-dismiss and Escape are browser-owned. It keeps its fixed corner
 * placement (viewport-based, so the top layer doesn't disturb it).
 *
 * Audit #29: on the opus family the fixed black chip read as a dev tool
 * against the peach/aubergine palette — there the trigger is the small
 * icon-only button in opus tokens (`.op-login-theme-btn` in opus.css,
 * the ThemeToggle icon-button shape) with the menu panel matching.
 * Every other family keeps the theme-agnostic dark chip unchanged.
 */
export default function LoginThemeMenu() {
  const [mode, setMode] = useState<ThemeMode>(getThemeMode());
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Stay in sync if the theme changes from elsewhere.
  useEffect(() => onThemeChanged(() => setMode(getThemeMode())), []);

  // Native popover wiring: show on mount, sync state on light-dismiss /
  // Escape via `toggle`, manual fallback where the API is unsupported.
  useNativePopover(menuRef, { open, onNativeDismiss: () => setOpen(false), insideRefs: [rootRef, menuRef] });

  const close = () => {
    hidePopoverEl(menuRef.current);
    setOpen(false);
  };

  const info = THEME_REGISTRY[mode] ?? THEME_REGISTRY.paper;
  const isOpus = info.family === 'opus';
  const TriggerIcon = MODE_ICONS[mode] ?? Palette;

  const choose = (value: ThemeMode) => {
    setThemeModeLocal(value);
    // Task 16: an explicit pre-auth pick must survive login (syncThemeAfterLogin
    // consumes this once and pushes the choice up instead of hydrating over it).
    markLoginThemeChoice();
    setMode(value);
    close();
  };

  const closeOnEscape = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };

  const labelText = `Login theme: ${info.label}`;

  return (
    <div ref={rootRef}>
      <button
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
        className={
          isOpus
            ? 'op-login-theme-btn fixed bottom-4 right-4 z-50'
            : 'fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-full border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-100 shadow-lg'
        }
      >
        {isOpus ? (
          <TriggerIcon className="h-5 w-5 shrink-0" aria-hidden="true" />
        ) : (
          <>
            <Palette className="h-3.5 w-3.5 shrink-0" />
            <span className="max-w-36 truncate">{info.label}</span>
          </>
        )}
      </button>
      {open && (
        // Native popover with the same fixed corner placement. The unused
        // inset sides reset to auto + margin:0 to override the UA popover
        // stylesheet (`inset: 0` pins all four sides and `margin: auto`
        // centers; an over-constrained box ignores bottom/right).
        <LoginThemeMenuSurface
          menuRef={menuRef}
          role="menu"
          aria-label="Login theme"
          onKeyDown={closeOnEscape}
          style={{ margin: 0, top: 'auto', left: 'auto', '--mo-origin': 'bottom right' } as React.CSSProperties}
          className={
            isOpus
              ? 'mo-menu op-login-theme-menu fixed bottom-16 right-4 z-50 max-h-80 w-52 overflow-auto p-1 pb-2'
              : 'mo-menu fixed bottom-16 right-4 z-50 max-h-80 w-52 overflow-auto rounded-xl border border-zinc-700 bg-zinc-900 p-1 pb-2 shadow-xl'
          }
        >
          {GROUPS.map((g) => (
            <div key={g.heading}>
              <p className="px-2 pb-0.5 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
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
                      'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors',
                      isOpus
                        ? cn('op-login-theme-item', checked && 'on')
                        : checked
                          ? 'bg-zinc-800 text-white'
                          : 'text-zinc-300 hover:bg-zinc-800 hover:text-white',
                    )}
                  >
                    <ItemIcon className={cn('h-3.5 w-3.5 shrink-0', checked ? 'text-white' : 'text-zinc-500')} />
                    <span className="flex-1 truncate">{m.label}</span>
                    {checked && <Check className="h-3.5 w-3.5 shrink-0 text-white" />}
                  </button>
                );
              })}
            </div>
          ))}
        </LoginThemeMenuSurface>
      )}
    </div>
  );
}
