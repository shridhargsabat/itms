/**
 * Theme registry: single source of truth for all 17 theme modes.
 *
 * Consumed by Tasks 2, 6, 12, 13. Legacy entries (group 'classic') copy
 * labels verbatim from ThemeManager.tsx and theme colors from theme.ts —
 * legacy theme code is never restyled, only extended.
 *
 * Two axes live here:
 * - skin (`skin` + `classes`): the CSS token set a mode paints with.
 * - family (`family`): the design direction (calm | glass | console | neu |
 *   opus) that
 *   selects per-route view components via views/familyRegistry.tsx. All 12
 *   pre-redesign modes are family 'glass' (today's views, pixel-identical).
 *
 * Naming note: the family is called `console`, but a ThemeMode `'console'`
 * already exists (a glass-family skin), so the console-FAMILY mode value is
 * `'ops-console'`; likewise the calm-family mode is `'calm-light'` (not
 * `'calm'`) so mode values never collide with family names.
 */

export type ThemeMode =
  | 'light'
  | 'dark'
  | 'ledgerly'
  | 'ledgerly-light'
  | 'system'
  | 'paper'
  | 'console'
  | 'bold'
  | 'shell'
  | 'terminal'
  | 'clarity'
  | 'clarity-dark'
  | 'calm-light'
  | 'ops-console'
  | 'neu-light'
  | 'opus-light'
  | 'opus-dark';

/** Design family axis: which per-family view set a route resolves to. */
export type ThemeFamily = 'calm' | 'glass' | 'console' | 'neu' | 'opus';

export const THEME_FAMILIES: readonly ThemeFamily[] = ['calm', 'glass', 'console', 'neu', 'opus'];

export function isThemeFamily(v: unknown): v is ThemeFamily {
  return typeof v === 'string' && (THEME_FAMILIES as readonly string[]).includes(v);
}

export type SkinName = 'legacy' | 'paper' | 'console' | 'bold' | 'shell' | 'terminal' | 'clarity' | 'calm' | 'neu' | 'opus';

export interface ThemeMeta {
  value: ThemeMode;
  label: string;
  group: 'new' | 'classic' | 'design';
  family: ThemeFamily;
  dark: boolean;
  classes: string[];
  themeColor: string;
  skin: SkinName;
  glass: boolean;
}

/** Default for new/absent/unknown values: the Opus family. `'light'`
 *  (Liquid Glass Light) remains a selectable theme; stored prefs are
 *  never remapped — only values with no stored preference land here. */
export const DEFAULT_THEME: ThemeMode = 'opus-light';

export const THEME_REGISTRY: Record<ThemeMode, ThemeMeta> = {
  light: {
    value: 'light',
    label: 'Liquid Glass Light',
    group: 'classic',
    family: 'glass',
    dark: false,
    classes: [],
    themeColor: '#ffffff',
    skin: 'legacy',
    glass: true,
  },
  dark: {
    value: 'dark',
    label: 'Liquid Glass Dark',
    group: 'classic',
    family: 'glass',
    dark: true,
    classes: ['dark'],
    themeColor: '#020617',
    skin: 'legacy',
    glass: true,
  },
  system: {
    value: 'system',
    label: 'Liquid Glass (Auto)',
    group: 'classic',
    family: 'glass',
    dark: false,
    classes: [],
    themeColor: '#ffffff',
    skin: 'legacy',
    glass: true,
  },
  'ledgerly-light': {
    value: 'ledgerly-light',
    label: 'Ledgerly Light',
    group: 'classic',
    family: 'glass',
    dark: false,
    classes: ['ledgerly-light'],
    themeColor: '#f6f5f1',
    skin: 'legacy',
    glass: false,
  },
  ledgerly: {
    value: 'ledgerly',
    label: 'Ledgerly',
    group: 'classic',
    family: 'glass',
    dark: true,
    classes: ['dark', 'ledgerly-dark'],
    themeColor: '#141311',
    skin: 'legacy',
    glass: false,
  },
  paper: {
    value: 'paper',
    label: 'Paper',
    group: 'new',
    family: 'glass',
    dark: false,
    classes: ['theme-paper'],
    themeColor: '#f6f5f1',
    skin: 'paper',
    glass: false,
  },
  console: {
    value: 'console',
    label: 'Console',
    group: 'new',
    family: 'glass',
    dark: true,
    classes: ['dark', 'theme-console'],
    themeColor: '#09090b',
    skin: 'console',
    glass: false,
  },
  bold: {
    value: 'bold',
    label: 'Bold',
    group: 'new',
    family: 'glass',
    dark: true,
    classes: ['dark', 'theme-bold'],
    themeColor: '#0d0716',
    skin: 'bold',
    glass: false,
  },
  shell: {
    value: 'shell',
    label: 'Shell',
    group: 'new',
    family: 'glass',
    dark: false,
    classes: ['theme-shell'],
    themeColor: '#ffffff',
    skin: 'shell',
    glass: false,
  },
  terminal: {
    value: 'terminal',
    label: 'Terminal',
    group: 'new',
    family: 'glass',
    dark: true,
    classes: ['dark', 'theme-terminal'],
    themeColor: '#0a0f0d',
    skin: 'terminal',
    glass: false,
  },
  clarity: {
    value: 'clarity',
    label: 'Clarity',
    group: 'new',
    family: 'glass',
    dark: false,
    classes: ['theme-clarity'],
    themeColor: '#f6f7f9',
    skin: 'clarity',
    glass: false,
  },
  'clarity-dark': {
    value: 'clarity-dark',
    label: 'Clarity Dark',
    group: 'new',
    family: 'glass',
    dark: true,
    classes: ['dark', 'theme-clarity-dark'],
    themeColor: '#0b0d10',
    skin: 'clarity',
    glass: false,
  },
  // Design-family entries (P0): existing skin token sets as the base; only
  // the family axis (data-family + view registry) differed at P0. Calm now
  // owns its login skin (P2-E); ops-console still rides the console skin.
  'calm-light': {
    value: 'calm-light',
    label: 'Calm',
    group: 'design',
    family: 'calm',
    dark: false,
    classes: ['theme-clarity'],
    themeColor: '#f7f7f5',
    skin: 'calm',
    glass: false,
  },
  'ops-console': {
    value: 'ops-console',
    label: 'Console (Ops)',
    group: 'design',
    family: 'console',
    dark: true,
    classes: ['dark', 'theme-console'],
    themeColor: '#0b0f14',
    skin: 'console',
    glass: false,
  },
  // Neu family (P6 slice 1; login skin N7): no legacy skin class — neu.css
  // maps the --t-* tokens under [data-family="neu"]. Login routes to the
  // NeuLogin skin (skin: 'neu'), mirroring CalmLogin for calm-light.
  'neu-light': {
    value: 'neu-light',
    label: 'Neu',
    group: 'design',
    family: 'neu',
    dark: false,
    classes: [],
    themeColor: '#e2e5e8',
    skin: 'neu',
    glass: false,
  },
  // Opus family (prototype port F1, #447): warm peach field, aubergine ink.
  // No legacy skin class — opus.css maps the --t-* tokens under
  // [data-family="opus"] (dark via the .dark class). Login routes to the
  // OpusLogin skin (skin: 'opus', F11 #457), mirroring calm-light → calm.
  'opus-light': {
    value: 'opus-light',
    label: 'Opus',
    group: 'design',
    family: 'opus',
    dark: false,
    classes: [],
    themeColor: '#ffcdbd',
    skin: 'opus',
    glass: false,
  },
  'opus-dark': {
    value: 'opus-dark',
    label: 'Opus Dark',
    group: 'design',
    family: 'opus',
    dark: true,
    classes: ['dark'],
    themeColor: '#1c1120',
    skin: 'opus',
    glass: false,
  },
};

/** New modes route to their own login skin; legacy modes share the legacy skin. */
export function skinForTheme(mode: ThemeMode): SkinName {
  return THEME_REGISTRY[mode].skin;
}

/** Design family for a mode ('system' reports its light placeholder's family). */
export function familyForTheme(mode: ThemeMode): ThemeFamily {
  return THEME_REGISTRY[mode].family;
}
