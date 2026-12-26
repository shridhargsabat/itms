import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, THEME_REGISTRY, familyForTheme, isThemeFamily, skinForTheme, type ThemeMode } from './theme-registry';

const ALL: ThemeMode[] = ['light','dark','ledgerly','ledgerly-light','system','paper','console','bold','shell','terminal','clarity','clarity-dark','calm-light','ops-console','neu-light','opus-light','opus-dark'];
const GLASS_ONLY: ThemeMode[] = ALL.filter((m) => m !== 'calm-light' && m !== 'ops-console' && m !== 'neu-light' && m !== 'opus-light' && m !== 'opus-dark');
describe('theme registry', () => {
  it('covers exactly 17 modes with default opus-light', () => {
    expect(Object.keys(THEME_REGISTRY).sort()).toEqual([...ALL].sort());
    expect(DEFAULT_THEME).toBe('opus-light');
    expect(familyForTheme(DEFAULT_THEME)).toBe('opus');
  });
  it('has no duplicate mode values', () => {
    const values = Object.values(THEME_REGISTRY).map((m) => m.value);
    expect(new Set(values).size).toBe(values.length);
    expect(new Set(ALL).size).toBe(17);
  });
  it('assigns the glass family to all 12 pre-redesign modes', () => {
    GLASS_ONLY.forEach((m) => expect(THEME_REGISTRY[m].family).toBe('glass'));
    expect(GLASS_ONLY).toHaveLength(12);
  });
  it('registers the calm and ops-console design-family modes', () => {
    const calm = THEME_REGISTRY['calm-light'];
    expect(calm.label).toBe('Calm');
    expect(calm.family).toBe('calm');
    expect(calm.group).toBe('design');
    expect(calm.dark).toBe(false);
    expect(calm.classes).toEqual(['theme-clarity']);
    expect(calm.themeColor).toBe('#f7f7f5');
    expect(calm.skin).toBe('calm');
    expect(calm.glass).toBe(false);
    const ops = THEME_REGISTRY['ops-console'];
    expect(ops.label).toBe('Console (Ops)');
    expect(ops.family).toBe('console');
    expect(ops.group).toBe('design');
    expect(ops.dark).toBe(true);
    expect(ops.classes).toEqual(['dark', 'theme-console']);
    expect(ops.themeColor).toBe('#0b0f14');
    expect(ops.skin).toBe('console');
    expect(ops.glass).toBe(false);
    // The pre-existing 'console' mode stays glass family — no collision.
    expect(THEME_REGISTRY.console.family).toBe('glass');
  });
  it('registers the neu-light design-family mode (P6 slice 1 + N7 login skin)', () => {
    const neu = THEME_REGISTRY['neu-light'];
    expect(neu.label).toBe('Neu');
    expect(neu.family).toBe('neu');
    expect(neu.group).toBe('design');
    expect(neu.dark).toBe(false);
    expect(neu.classes).toEqual([]);
    expect(neu.themeColor).toBe('#e2e5e8');
    // N7: login routes to the NeuLogin skin, mirroring calm-light → calm.
    expect(neu.skin).toBe('neu');
    expect(neu.glass).toBe(false);
    expect(familyForTheme('neu-light')).toBe('neu');
    expect(isThemeFamily('neu')).toBe(true);
    expect(skinForTheme('neu-light')).toBe('neu');
  });
  it('registers the opus-light/opus-dark design-family modes (F1, #447)', () => {
    const light = THEME_REGISTRY['opus-light'];
    expect(light.label).toBe('Opus');
    expect(light.family).toBe('opus');
    expect(light.group).toBe('design');
    expect(light.dark).toBe(false);
    expect(light.classes).toEqual([]);
    expect(light.themeColor).toBe('#ffcdbd');
    // F11 (#457): login routes to the OpusLogin skin, mirroring calm-light → calm.
    expect(light.skin).toBe('opus');
    expect(light.glass).toBe(false);
    const dark = THEME_REGISTRY['opus-dark'];
    expect(dark.label).toBe('Opus Dark');
    expect(dark.family).toBe('opus');
    expect(dark.dark).toBe(true);
    expect(dark.classes).toEqual(['dark']);
    expect(dark.themeColor).toBe('#1c1120');
    expect(dark.skin).toBe('opus');
    expect(dark.glass).toBe(false);
    expect(familyForTheme('opus-light')).toBe('opus');
    expect(familyForTheme('opus-dark')).toBe('opus');
    expect(isThemeFamily('opus')).toBe(true);
    expect(skinForTheme('opus-light')).toBe('opus');
    expect(skinForTheme('opus-dark')).toBe('opus');
  });
  it('resolves families and rejects unknown family strings', () => {
    expect(familyForTheme('calm-light')).toBe('calm');
    expect(familyForTheme('ops-console')).toBe('console');
    expect(familyForTheme('light')).toBe('glass');
    expect(familyForTheme('system')).toBe('glass');
    expect(isThemeFamily('calm')).toBe(true);
    expect(isThemeFamily('console')).toBe(true);
    expect(isThemeFamily('glass')).toBe(true);
    expect(isThemeFamily('banana')).toBe(false);
    expect(isThemeFamily('')).toBe(false);
    expect(isThemeFamily(undefined)).toBe(false);
    expect(isThemeFamily(null)).toBe(false);
  });
  it('maps dark families correctly', () => {
    expect(THEME_REGISTRY.console.dark).toBe(true);
    expect(THEME_REGISTRY.bold.dark).toBe(true);
    expect(THEME_REGISTRY.terminal.dark).toBe(true);
    expect(THEME_REGISTRY.paper.dark).toBe(false);
    expect(THEME_REGISTRY.shell.dark).toBe(false);
    expect(THEME_REGISTRY.console.classes).toContain('.dark'.slice(1));
  });
  it('pins PWA theme colors', () => {
    expect(THEME_REGISTRY.paper.themeColor).toBe('#f6f5f1');
    expect(THEME_REGISTRY.console.themeColor).toBe('#09090b');
    expect(THEME_REGISTRY.bold.themeColor).toBe('#0d0716');
    expect(THEME_REGISTRY.shell.themeColor).toBe('#ffffff');
    expect(THEME_REGISTRY.terminal.themeColor).toBe('#0a0f0d');
  });
  it('routes skins: new modes to own skin, legacy to legacy', () => {
    expect(skinForTheme('paper')).toBe('paper');
    expect(skinForTheme('terminal')).toBe('terminal');
    expect(skinForTheme('clarity')).toBe('clarity');
    expect(skinForTheme('clarity-dark')).toBe('clarity');
    expect(skinForTheme('calm-light')).toBe('calm');
    expect(skinForTheme('neu-light')).toBe('neu');
    expect(skinForTheme('opus-light')).toBe('opus');
    expect(skinForTheme('opus-dark')).toBe('opus');
    expect(skinForTheme('ops-console')).toBe('console');
    expect(skinForTheme('light')).toBe('legacy');
    expect(skinForTheme('ledgerly')).toBe('legacy');
    expect(skinForTheme('system')).toBe('legacy');
  });
  it('registers Clarity light and dark modes', () => {
    const light = THEME_REGISTRY.clarity;
    expect(light.label).toBe('Clarity');
    expect(light.group).toBe('new');
    expect(light.dark).toBe(false);
    expect(light.classes).toEqual(['theme-clarity']);
    expect(light.themeColor).toBe('#f6f7f9');
    expect(light.skin).toBe('clarity');
    expect(light.glass).toBe(false);
    const dark = THEME_REGISTRY['clarity-dark'];
    expect(dark.label).toBe('Clarity Dark');
    expect(dark.group).toBe('new');
    expect(dark.dark).toBe(true);
    expect(dark.classes).toEqual(['dark', 'theme-clarity-dark']);
    expect(dark.themeColor).toBe('#0b0d10');
    expect(dark.skin).toBe('clarity');
    expect(dark.glass).toBe(false);
  });
});
