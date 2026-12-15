import { describe, it, expect } from 'vitest';
import { COARSE_POINTER, TOUCH_TARGET, getTheme } from '../theme.js';

type Rule = Record<string, unknown>;

/** A component's `root` style override as a plain object (the theme's overrides here are objects, not functions) */
function rootOverride(name: string, mode: 'light' | 'dark'): Rule {
  const components = getTheme(mode).components as Record<
    string,
    { styleOverrides?: { root?: unknown } } | undefined
  >;
  const root = components[name]?.styleOverrides?.root;
  if (typeof root === 'function') {
    return (root as (args: unknown) => Rule)({
      ownerState: { color: 'default', variant: 'filled' },
      theme: getTheme(mode),
    });
  }
  return (root ?? {}) as Rule;
}

const CONTROLS = [
  'MuiButton',
  'MuiIconButton',
  'MuiTab',
  'MuiTabs',
  'MuiToggleButton',
  'MuiOutlinedInput',
  'MuiMenuItem',
  'MuiListItemButton',
  'MuiPaginationItem',
  'MuiCheckbox',
  'MuiRadio',
  'MuiFormControlLabel',
  'MuiChip',
] as const;

describe.each(['light', 'dark'] as const)('touch targets of the %s theme (REV-214)', (mode) => {
  it('the target is 44px and the query is the pointer, not the width', () => {
    expect(TOUCH_TARGET).toBe(44);
    expect(COARSE_POINTER).toBe('@media (pointer: coarse)');
  });

  it.each(CONTROLS)('%s grows to 44px only under a coarse pointer', (name) => {
    const root = rootOverride(name, mode);
    const coarse = root[COARSE_POINTER] as Rule | undefined;
    expect(coarse, `${name} has no ${COARSE_POINTER} rule`).toBeDefined();
    const sized = coarse?.['&.MuiChip-clickable'] ?? coarse;
    expect((sized as Rule).minHeight).toBe(TOUCH_TARGET);
    // A fine pointer keeps the desktop size: nothing outside the query demands 44px
    for (const [key, value] of Object.entries(root)) {
      if (key === COARSE_POINTER) continue;
      expect(value, `${name}.${key} must not set a 44px size`).not.toBe(TOUCH_TARGET);
    }
  });

  it('icon-only controls also get a 44px width', () => {
    for (const name of ['MuiIconButton', 'MuiToggleButton', 'MuiCheckbox', 'MuiRadio']) {
      expect((rootOverride(name, mode)[COARSE_POINTER] as Rule).minWidth).toBe(TOUCH_TARGET);
    }
  });
});

describe.each(['light', 'dark'] as const)(
  'alert actions on a phone, %s theme (REV-214)',
  (mode) => {
    const theme = getTheme(mode);
    const root = (theme.components?.MuiAlert?.styleOverrides as { root: (args: unknown) => Rule })
      .root;
    const phone = theme.breakpoints.down('sm');
    const styleFor = (action: unknown) =>
      root({ ownerState: { severity: 'error', variant: 'standard', action }, theme });

    it('puts an alert action under the message below sm only', () => {
      const rule = styleFor('button')[phone] as Rule;
      expect(rule.flexWrap).toBe('wrap');
      expect((rule['& .MuiAlert-action'] as Rule).width).toBe('100%');
      // Nothing outside the phone query moves the action
      expect(styleFor('button')['& .MuiAlert-action']).toBeUndefined();
    });

    it('leaves an alert without an action (only a close button) alone', () => {
      expect(styleFor(undefined)[phone]).toBeUndefined();
    });

    it('lets long words in the message wrap', () => {
      expect((styleFor(undefined)['& .MuiAlert-message'] as Rule).overflowWrap).toBe('anywhere');
    });
  },
);
