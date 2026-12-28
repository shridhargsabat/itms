import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Select from './Select';

afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).matchMedia;
});

/** Stub a coarse (touch) primary pointer for the iOS combobox path. */
function stubCoarsePointer() {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes('pointer: coarse'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}

// jsdom lacks Element.scrollIntoView (Select.toggle calls it on open).
window.HTMLElement.prototype.scrollIntoView = vi.fn();

describe('Select menu readability', () => {
  it('renders the open menu as an opaque solid surface (no translucent glass-chrome)', () => {
    render(
      <Select
        value="MEDIUM"
        onChange={vi.fn()}
        options={[
          { value: 'LOW', label: 'LOW' },
          { value: 'MEDIUM', label: 'MEDIUM' },
          { value: 'HIGH', label: 'HIGH' },
          { value: 'URGENT', label: 'URGENT' },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button'));
    const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.className).toContain('bg-surface');
    expect(menu.className).not.toContain('glass-chrome');
    expect(screen.getByText('URGENT')).toBeInTheDocument();
  });
});

describe('Select mobile viewport clamping (Bug #2)', () => {
  it('clamps left so a wide menu from a right-column trigger never overflows a 375px viewport', () => {
    // 375px viewport (iPhone SE-class), trigger in a right-hand column.
    Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 667, configurable: true });
    const rect = {
      left: 195,
      top: 100,
      right: 355,
      bottom: 140,
      width: 160,
      height: 40,
      x: 195,
      y: 100,
      toJSON: () => {},
    } as DOMRect;
    const gbr = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rect);
    // Wide menu content: the measured menu is 300px wide.
    const origOW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        return 300;
      },
    });
    try {
      render(
        <Select
          value=""
          onChange={vi.fn()}
          options={[{ value: 'A', label: 'A very long option label' }]}
        />,
      );
      fireEvent.click(screen.getByRole('button'));
      const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
      expect(menu).not.toBeNull();
      const left = parseFloat(menu.style.left);
      // Menu must stay 8px inside the right edge: left + width <= 375 - 8.
      expect(left + 300).toBeLessThanOrEqual(375 - 8);
      // And it must actually have moved left of the trigger x=195.
      expect(left).toBeLessThan(195);
    } finally {
      gbr.mockRestore();
      if (origOW) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOW);
      delete (window as unknown as Record<string, unknown>).innerWidth;
      delete (window as unknown as Record<string, unknown>).innerHeight;
    }
  });
});

describe('Select Escape layering (Bug #3)', () => {
  it('Escape closes ONLY the Select menu and does not invoke a parent window keydown listener', () => {
    const parentClose = vi.fn();
    window.addEventListener('keydown', parentClose);
    try {
      render(
        <Select
          value=""
          onChange={vi.fn()}
          options={[{ value: 'A', label: 'A' }]}
        />,
      );
      fireEvent.click(screen.getByRole('button'));
      expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
      // Dispatch from the page body so the event travels the real path:
      // window (capture: Select) -> ... -> body -> bubble back to window (parent).
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();
      expect(parentClose).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', parentClose);
    }
  });
});

describe('Select aria-label wiring (TFE-33)', () => {
  const options = [
    { value: 'LOW', label: 'LOW' },
    { value: 'MEDIUM', label: 'MEDIUM' },
  ];

  it('forwards ariaLabel to the trigger button as its accessible name', () => {
    render(<Select ariaLabel="Ticket priority" value="MEDIUM" onChange={vi.fn()} options={options} />);
    const trigger = screen.getByRole('button', { name: 'Ticket priority' });
    expect(trigger).toBeInTheDocument();
    expect(trigger.getAttribute('aria-label')).toBe('Ticket priority');
  });

  it("supports the 'aria-label' alias", () => {
    render(<Select aria-label="Rows per page" value="" onChange={vi.fn()} options={options} />);
    expect(screen.getByRole('button', { name: 'Rows per page' })).toBeInTheDocument();
  });
});

describe('Select keyboard model (FE-08, issue 152)', () => {
  const options = [
    { value: 'LOW', label: 'LOW' },
    { value: 'MEDIUM', label: 'MEDIUM' },
    { value: 'HIGH', label: 'HIGH' },
    { value: 'URGENT', label: 'URGENT' },
  ];

  function openMenu(value = 'MEDIUM', onChange = vi.fn()) {
    render(<Select ariaLabel="Priority" value={value} onChange={onChange} options={options} />);
    const trigger = screen.getByRole('button', { name: 'Priority' });
    fireEvent.click(trigger);
    const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
    expect(menu).not.toBeNull();
    return { trigger, menu, onChange };
  }

  function activeOption(menu: HTMLElement) {
    const id = menu.getAttribute('aria-activedescendant');
    expect(id).toBeTruthy();
    return document.getElementById(id as string) as HTMLElement;
  }

  it('moves focus into the menu on open and exposes the selection via aria-activedescendant', () => {
    const { menu } = openMenu();
    expect(document.activeElement).toBe(menu);
    expect(menu.getAttribute('tabindex')).toBe('-1');
    // Selected MEDIUM (index 1) is the initial active option.
    expect(activeOption(menu)).toHaveTextContent('MEDIUM');
    // Options stay out of the tab order — arrows, not Tab, move between them.
    for (const opt of screen.getAllByRole('option')) {
      expect(opt.getAttribute('tabindex')).toBe('-1');
    }
  });

  it('ArrowDown/ArrowUp move the active option without selecting', () => {
    const { menu, onChange } = openMenu();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(activeOption(menu)).toHaveTextContent('HIGH');
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(activeOption(menu)).toHaveTextContent('URGENT');
    // Clamps at the last option.
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(activeOption(menu)).toHaveTextContent('URGENT');
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(activeOption(menu)).toHaveTextContent('HIGH');
    expect(onChange).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it('Home/End jump to the first/last option', () => {
    const { menu } = openMenu();
    fireEvent.keyDown(menu, { key: 'End' });
    expect(activeOption(menu)).toHaveTextContent('URGENT');
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(activeOption(menu)).toHaveTextContent('LOW');
  });

  it('Enter selects the active option, closes, and returns focus to the trigger', () => {
    const { menu, trigger, onChange } = openMenu();
    fireEvent.keyDown(menu, { key: 'ArrowDown' }); // MEDIUM -> HIGH
    fireEvent.keyDown(menu, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('HIGH');
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('Space selects the active option', () => {
    const { menu, onChange } = openMenu('LOW');
    fireEvent.keyDown(menu, { key: 'End' });
    fireEvent.keyDown(menu, { key: ' ' });
    expect(onChange).toHaveBeenCalledWith('URGENT');
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
  });

  it('Escape closes and returns focus to the trigger', () => {
    const { menu, trigger, onChange } = openMenu();
    expect(document.activeElement).toBe(menu);
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it('Escape with focus outside the menu closes without stealing focus (drawer traps keep working)', () => {
    const { menu } = openMenu();
    // Focus moved elsewhere (e.g. tabbed to another drawer control).
    menu.blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it('Tab closes and resumes the tab order from the trigger', () => {
    const { menu, trigger } = openMenu();
    fireEvent.keyDown(menu, { key: 'Tab' });
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('ArrowDown on a closed trigger opens the menu and focuses it', () => {
    render(<Select ariaLabel="Priority" value="" onChange={vi.fn()} options={options} />);
    const trigger = screen.getByRole('button', { name: 'Priority' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(document.activeElement).toBe(menu);
    // No selection → first option active.
    expect(activeOption(menu)).toHaveTextContent('LOW');
  });

  it('ArrowUp on a closed trigger opens with the last option active', () => {
    render(<Select ariaLabel="Priority" value="" onChange={vi.fn()} options={options} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Priority' }), { key: 'ArrowUp' });
    const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
    expect(activeOption(menu)).toHaveTextContent('URGENT');
  });

  it('mouse hover syncs the active option (aria-activedescendant follows)', () => {
    const { menu } = openMenu();
    fireEvent.mouseEnter(screen.getByRole('option', { name: 'LOW' }));
    expect(activeOption(menu)).toHaveTextContent('LOW');
  });
});

describe('Select native popover (MWG wave C)', () => {
  const options = [
    { value: 'LOW', label: 'LOW' },
    { value: 'MEDIUM', label: 'MEDIUM' },
  ];

  it('renders the menu as a shown native popover with measured-fixed placement', () => {
    render(<Select ariaLabel="Priority" value="" onChange={vi.fn()} options={options} />);
    fireEvent.click(screen.getByRole('button', { name: 'Priority' }));
    const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
    expect(menu.getAttribute('popover')).toBe('auto');
    expect(menu.hasAttribute('data-popover-open')).toBe(true);
    expect(menu.style.position).toBe('fixed');
    expect(menu.style.margin).toBe('0px');
  });

  it('native light-dismiss (toggle closed) unmounts the menu without selecting or stealing focus', () => {
    const onChange = vi.fn();
    render(<Select ariaLabel="Priority" value="" onChange={onChange} options={options} />);
    const trigger = screen.getByRole('button', { name: 'Priority' });
    fireEvent.click(trigger);
    const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
    expect(menu).not.toBeNull();
    // Focus moved elsewhere (the user clicked outside) before the browser
    // dismisses — the sync close must not yank focus back to the trigger.
    menu.blur();
    expect(document.activeElement).toBe(document.body);
    act(() => { menu.hidePopover(); });
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('same-gesture echo: a press that light-dismisses on pointerdown does not reopen on its click', () => {
    render(<Select ariaLabel="Priority" value="" onChange={vi.fn()} options={options} />);
    const trigger = screen.getByRole('button', { name: 'Priority' });
    // Open with a real press sequence.
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
    expect(menu).not.toBeNull();
    // Second press on the OPEN trigger: pointerdown light-dismisses the
    // popover (toggle closed commits open=false) BEFORE the click lands.
    fireEvent.pointerDown(trigger);
    act(() => { menu.hidePopover(); });
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    // The click ending that same press must NOT reopen the menu.
    fireEvent.click(trigger);
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    // A fresh press (new pointerdown) opens it on the first tap.
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it('Escape-close does not arm the echo guard: a bare click right after re-opens', () => {
    render(<Select ariaLabel="Priority" value="" onChange={vi.fn()} options={options} />);
    const trigger = screen.getByRole('button', { name: 'Priority' });
    // Pointer-open with the full press sequence, finger lifted.
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    fireEvent.pointerUp(trigger);
    const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
    expect(menu).not.toBeNull();
    // Escape-style native dismiss (toggle closed, no press in flight).
    act(() => { menu.hidePopover(); });
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    // A pointer-less click (keyboard Enter/Space) immediately after
    // must NOT be swallowed by the stale echo guard.
    fireEvent.click(trigger);
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it('keyboard-open, Escape, keyboard reopen all work with no pointerdown at all', () => {
    render(<Select ariaLabel="Priority" value="" onChange={vi.fn()} options={options} />);
    const trigger = screen.getByRole('button', { name: 'Priority' });
    // Enter/Space on a button dispatch click with no pointerdown.
    fireEvent.click(trigger);
    const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
    expect(menu).not.toBeNull();
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    fireEvent.click(trigger);
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it('trigger toggle closes through the popover and the menu can reopen cleanly', () => {
    render(<Select ariaLabel="Priority" value="" onChange={vi.fn()} options={options} />);
    const trigger = screen.getByRole('button', { name: 'Priority' });
    fireEvent.click(trigger);
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
    fireEvent.click(trigger);
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    fireEvent.click(trigger);
    const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.hasAttribute('data-popover-open')).toBe(true);
  });
});

describe('Select id passthrough (UX-02, issue 176)', () => {
  it('forwards id to the trigger button so a <label htmlFor> can target it', () => {
    render(
      <Select
        id="new-ticket-priority"
        value="MEDIUM"
        onChange={vi.fn()}
        options={[{ value: 'MEDIUM', label: 'MEDIUM' }]}
      />,
    );
    expect(screen.getByRole('button')).toHaveAttribute('id', 'new-ticket-priority');
  });
});

describe('Select searchable filter (UX-04, issue 178)', () => {
  const options = [
    { value: 'LOW', label: 'LOW' },
    { value: 'MEDIUM', label: 'MEDIUM' },
    { value: 'HIGH', label: 'HIGH' },
    { value: 'URGENT', label: 'URGENT' },
  ];

  function openSearchable(onChange = vi.fn()) {
    render(<Select ariaLabel="Assignee" value="" onChange={onChange} options={options} searchable />);
    fireEvent.click(screen.getByRole('button', { name: 'Assignee' }));
    const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
    expect(menu).not.toBeNull();
    return { menu, onChange };
  }

  function filterInput() {
    return screen.getByRole('textbox', { name: 'Filter options' });
  }

  it('renders no filter input by default (searchable defaults to false)', () => {
    render(<Select ariaLabel="Priority" value="" onChange={vi.fn()} options={options} />);
    fireEvent.click(screen.getByRole('button', { name: 'Priority' }));
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Filter options' })).not.toBeInTheDocument();
  });

  it('renders a filter input in the menu when searchable and focuses it on open', () => {
    const { menu } = openSearchable();
    const input = filterInput();
    expect(menu.contains(input)).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it('coarse (touch) pointer: trigger is a combobox in normal DOM; focus stays on it, menu holds no input', () => {
    // iOS Safari never raises the keyboard for an <input> inside the
    // top-layer popover, so on a coarse pointer the searchable trigger
    // itself is the editable combobox (normal DOM, inside the sheet) and
    // the popover renders options only. Focus must NOT move into the menu.
    stubCoarsePointer();
    try {
      const onChange = vi.fn();
      render(<Select id="req" ariaLabel="Assignee" value="" onChange={onChange} options={options} searchable />);
      const combo = screen.getByRole('combobox', { name: 'Assignee' }) as HTMLInputElement;
      expect(combo.id).toBe('req');
      expect(screen.queryByRole('button', { name: 'Assignee' })).not.toBeInTheDocument();
      combo.focus();
      fireEvent.click(combo);
      const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
      expect(menu).not.toBeNull();
      expect(menu.contains(combo)).toBe(false);
      expect(menu.querySelector('input')).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Filter options' })).not.toBeInTheDocument();
      expect(document.activeElement).toBe(combo);
      // The menu keyboard model works from the combobox input.
      fireEvent.keyDown(combo, { key: 'ArrowDown' });
      fireEvent.keyDown(combo, { key: 'Enter' });
      expect(onChange).toHaveBeenCalledWith('MEDIUM');
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();
      expect(document.activeElement).toBe(combo);
    } finally {
      delete (window as unknown as Record<string, unknown>).matchMedia;
    }
  });

  it('filters options by label, case-insensitively', () => {
    openSearchable();
    fireEvent.change(filterInput(), { target: { value: 'urg' } });
    expect(screen.getByRole('option', { name: 'URGENT' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'LOW' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'MEDIUM' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'HIGH' })).not.toBeInTheDocument();
  });

  it('clearing the filter restores all options', () => {
    openSearchable();
    const input = filterInput();
    fireEvent.change(input, { target: { value: 'urg' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getAllByRole('option')).toHaveLength(4);
  });

  it('Space typed in the filter is filter text, not "select"', () => {
    const { onChange } = openSearchable();
    const input = filterInput() as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'UR ' } });
    fireEvent.keyDown(input, { key: ' ' });
    expect(input.value).toBe('UR ');
    expect(onChange).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it('IME-confirming Enter in the filter does not select (MWG ime-safe-enter-submit)', () => {
    const { onChange } = openSearchable();
    const input = filterInput();
    fireEvent.change(input, { target: { value: 'urg' } });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(onChange).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onChange).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
    // A real Enter still selects the filtered option.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('URGENT');
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
  });

  it('Enter with IME flags on the menu itself still selects (guard is input-scoped)', () => {
    // Scoping pin: the IME guard applies to the filter INPUT only —
    // menu/option Enter activation never composes text and stays unguarded.
    const { menu, onChange } = openSearchable();
    fireEvent.keyDown(menu, { key: 'Enter', keyCode: 229 });
    expect(onChange).toHaveBeenCalledWith('LOW');
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
  });

  it('ArrowDown/Enter operate on the filtered list and return focus to the trigger', () => {
    const { onChange } = openSearchable();
    const input = filterInput();
    fireEvent.change(input, { target: { value: 'g' } }); // HIGH, URGENT
    expect(screen.getAllByRole('option')).toHaveLength(2);
    fireEvent.keyDown(input, { key: 'ArrowDown' }); // HIGH -> URGENT
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('URGENT');
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Assignee' }));
  });

  it('Escape from the filter closes without selecting', () => {
    const { onChange } = openSearchable();
    const input = filterInput();
    fireEvent.change(input, { target: { value: 'urg' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('Tab from the filter closes and resumes the tab order from the trigger', () => {
    openSearchable();
    fireEvent.keyDown(filterInput(), { key: 'Tab' });
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Assignee' }));
  });

  it('shows an empty state when nothing matches and Enter selects nothing', () => {
    const { onChange } = openSearchable();
    const input = filterInput();
    fireEvent.change(input, { target: { value: 'zzz-no-match' } });
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    expect(screen.getByText('No matching options')).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it('resets the filter on close so reopening shows all options', () => {
    openSearchable();
    fireEvent.change(filterInput(), { target: { value: 'urg' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.keyDown(filterInput(), { key: 'Escape' });
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Assignee' }));
    expect(screen.getAllByRole('option')).toHaveLength(4);
    expect((filterInput() as HTMLInputElement).value).toBe('');
  });
});

describe('Select searchable combobox on coarse pointers (iOS popover keyboard fix)', () => {
  const options = [
    { value: 'LOW', label: 'LOW' },
    { value: 'MEDIUM', label: 'MEDIUM' },
    { value: 'HIGH', label: 'HIGH' },
    { value: 'URGENT', label: 'URGENT' },
  ];

  function renderCombo(onChange = vi.fn(), value = '') {
    stubCoarsePointer();
    const utils = render(
      <Select id="new-ticket-requester" ariaLabel="Requester" value={value} onChange={onChange} options={options} searchable />,
    );
    const combo = screen.getByRole('combobox', { name: 'Requester' }) as HTMLInputElement;
    return { ...utils, combo, onChange };
  }

  it('closed combobox shows the selected label and carries combobox semantics', () => {
    try {
      const { combo } = renderCombo(vi.fn(), 'MEDIUM');
      expect(combo.value).toBe('MEDIUM');
      expect(combo).toHaveAttribute('aria-expanded', 'false');
      expect(combo).toHaveAttribute('aria-autocomplete', 'list');
      expect(combo.id).toBe('new-ticket-requester');
    } finally {
      delete (window as unknown as Record<string, unknown>).matchMedia;
    }
  });

  it('combobox input carries the select-trigger hook so it takes the opus 44/36/12 scale', () => {
    try {
      const { combo } = renderCombo(vi.fn(), 'MEDIUM');
      // QA #538: the coarse combobox input rendered at the base inputCls
      // 8px radius while sibling button triggers measured 12px, because
      // only the button carried select-trigger. Pin both hook tokens as
      // separate class-list entries (a fused substring would not match).
      const tokens = (combo.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
      expect(tokens).toContain('select-trigger');
      expect(tokens).toContain('select-combo');
    } finally {
      delete (window as unknown as Record<string, unknown>).matchMedia;
    }
  });

  it('opening clears the displayed label (placeholder keeps it) so typing replaces it', () => {
    try {
      const { combo } = renderCombo(vi.fn(), 'MEDIUM');
      combo.focus();
      fireEvent.click(combo);
      expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
      expect(combo.value).toBe('');
      expect(combo.placeholder).toBe('MEDIUM');
      expect(combo).toHaveAttribute('aria-expanded', 'true');
      expect(combo).toHaveAttribute('aria-controls', document.body.querySelector('[role="listbox"]')!.id);
      expect(combo.getAttribute('aria-activedescendant')).toBeTruthy();
    } finally {
      delete (window as unknown as Record<string, unknown>).matchMedia;
    }
  });

  it('typing in the combobox filters options; the listbox contains no input', () => {
    try {
      const { combo } = renderCombo();
      combo.focus();
      fireEvent.click(combo);
      fireEvent.change(combo, { target: { value: 'urg' } });
      expect(screen.getByRole('option', { name: 'URGENT' })).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: 'LOW' })).not.toBeInTheDocument();
      const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
      expect(menu.querySelector('input')).toBeNull();
    } finally {
      delete (window as unknown as Record<string, unknown>).matchMedia;
    }
  });

  it('Enter selects the filtered option and the closed field shows its label, not the filter text', () => {
    try {
      const onChange = vi.fn();
      const { combo, rerender } = renderCombo(onChange);
      combo.focus();
      fireEvent.click(combo);
      fireEvent.change(combo, { target: { value: 'urg' } });
      fireEvent.keyDown(combo, { key: 'Enter' });
      expect(onChange).toHaveBeenCalledWith('URGENT');
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();
      rerender(<Select id="new-ticket-requester" ariaLabel="Requester" value="URGENT" onChange={onChange} options={options} searchable />);
      expect((screen.getByRole('combobox', { name: 'Requester' }) as HTMLInputElement).value).toBe('URGENT');
    } finally {
      delete (window as unknown as Record<string, unknown>).matchMedia;
    }
  });

  it('tapping an option selects it and the field shows the label', () => {
    try {
      const onChange = vi.fn();
      const { combo, rerender } = renderCombo(onChange);
      combo.focus();
      fireEvent.click(combo);
      fireEvent.click(screen.getByRole('option', { name: 'HIGH' }));
      expect(onChange).toHaveBeenCalledWith('HIGH');
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();
      rerender(<Select id="new-ticket-requester" ariaLabel="Requester" value="HIGH" onChange={onChange} options={options} searchable />);
      expect((screen.getByRole('combobox', { name: 'Requester' }) as HTMLInputElement).value).toBe('HIGH');
    } finally {
      delete (window as unknown as Record<string, unknown>).matchMedia;
    }
  });

  it('ArrowUp/Down/Home/End move the active option from the combobox', () => {
    try {
      const { combo } = renderCombo(vi.fn(), 'MEDIUM');
      combo.focus();
      fireEvent.click(combo);
      const activeText = () =>
        document.getElementById(combo.getAttribute('aria-activedescendant') as string)?.textContent;
      expect(activeText()).toBe('MEDIUM');
      fireEvent.keyDown(combo, { key: 'End' });
      expect(activeText()).toBe('URGENT');
      fireEvent.keyDown(combo, { key: 'Home' });
      expect(activeText()).toBe('LOW');
      fireEvent.keyDown(combo, { key: 'ArrowUp' });
      expect(activeText()).toBe('LOW');
      fireEvent.keyDown(combo, { key: 'ArrowDown' });
      expect(activeText()).toBe('MEDIUM');
    } finally {
      delete (window as unknown as Record<string, unknown>).matchMedia;
    }
  });

  it('Escape closes and keeps focus on the combobox; Tab closes without stealing focus', () => {
    try {
      const { combo } = renderCombo();
      combo.focus();
      fireEvent.click(combo);
      expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
      fireEvent.keyDown(combo, { key: 'Escape' });
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();
      expect(document.activeElement).toBe(combo);
      fireEvent.click(combo);
      expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
      fireEvent.keyDown(combo, { key: 'Tab' });
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();
      expect(document.activeElement).toBe(combo);
    } finally {
      delete (window as unknown as Record<string, unknown>).matchMedia;
    }
  });

  it('clicking the open combobox again does not close it (tap-to-type keeps menu up)', () => {
    try {
      const { combo } = renderCombo();
      combo.focus();
      fireEvent.click(combo);
      expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
      fireEvent.click(combo);
      expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
      expect(combo).toHaveAttribute('aria-expanded', 'true');
    } finally {
      delete (window as unknown as Record<string, unknown>).matchMedia;
    }
  });

  it('disabled combobox does not open on click or typing', () => {
    stubCoarsePointer();
    try {
      render(<Select ariaLabel="Requester" value="" onChange={vi.fn()} options={options} searchable disabled />);
      const combo = screen.getByRole('combobox', { name: 'Requester' }) as HTMLInputElement;
      expect(combo).toBeDisabled();
      fireEvent.click(combo);
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    } finally {
      delete (window as unknown as Record<string, unknown>).matchMedia;
    }
  });
});

describe('Select disabled (R4-FE-02, issue 310)', () => {
  const options = [
    { value: 'LOW', label: 'LOW' },
    { value: 'MEDIUM', label: 'MEDIUM' },
  ];

  it('renders a natively disabled trigger that does not open on click', () => {
    render(<Select ariaLabel="Ticket priority" value="MEDIUM" onChange={vi.fn()} options={options} disabled />);
    const trigger = screen.getByRole('button', { name: 'Ticket priority' });
    expect(trigger).toBeDisabled();
    fireEvent.click(trigger);
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });

  it('ignores ArrowDown/Enter/Space keyboard opening while disabled', () => {
    const onChange = vi.fn();
    render(<Select ariaLabel="Ticket priority" value="MEDIUM" onChange={onChange} options={options} disabled />);
    const trigger = screen.getByRole('button', { name: 'Ticket priority' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.keyDown(trigger, { key: ' ' });
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('closes an open menu when it becomes disabled', () => {
    const { rerender } = render(
      <Select ariaLabel="Ticket priority" value="MEDIUM" onChange={vi.fn()} options={options} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ticket priority' }));
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
    rerender(<Select ariaLabel="Ticket priority" value="MEDIUM" onChange={vi.fn()} options={options} disabled />);
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
  });
});

// iOS soft-keyboard / visual-viewport behaviour (t_4d7cf722): jsdom has no
// visualViewport, so stub it with a plain EventTarget carrying the metrics.
type VvStub = EventTarget & { width: number; height: number; offsetTop: number; offsetLeft: number };
function stubVisualViewport(init: { width: number; height: number; offsetTop: number }): VvStub {
  const vv = Object.assign(new EventTarget(), { width: init.width, height: init.height, offsetTop: init.offsetTop, offsetLeft: 0, scale: 1 }) as VvStub;
  Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
  return vv;
}
function removeVisualViewport() {
  delete (window as unknown as Record<string, unknown>).visualViewport;
}
function rectStub(top: number, bottom: number, left = 20, width = 160) {
  return {
    left, top, right: left + width, bottom, width, height: bottom - top, x: left, y: top, toJSON: () => {},
  } as DOMRect;
}

describe('Select iOS visual viewport (soft keyboard)', () => {
  const options = [
    { value: 'LOW', label: 'LOW' },
    { value: 'MEDIUM', label: 'MEDIUM' },
  ];

  it('blurs a focused textarea on open (dismisses the soft keyboard)', () => {
    render(
      <>
        <textarea aria-label="Description" />
        <Select ariaLabel="Requester" value="" onChange={vi.fn()} options={options} />
      </>,
    );
    const ta = screen.getByLabelText('Description');
    ta.focus();
    expect(document.activeElement).toBe(ta);
    fireEvent.click(screen.getByRole('button', { name: 'Requester' }));
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
    expect(document.activeElement).not.toBe(ta);
  });

  it('never blurs a focused button on open', () => {
    render(
      <>
        <button type="button">Other action</button>
        <Select ariaLabel="Requester" value="" onChange={vi.fn()} options={options} />
      </>,
    );
    const other = screen.getByRole('button', { name: 'Other action' });
    const blurSpy = vi.spyOn(other, 'blur');
    other.focus();
    expect(document.activeElement).toBe(other);
    fireEvent.click(screen.getByRole('button', { name: 'Requester' }));
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
    expect(blurSpy).not.toHaveBeenCalled();
  });

  it('clamps the menu top inside a stubbed visualViewport box (not innerHeight)', () => {
    stubVisualViewport({ width: 375, height: 400, offsetTop: 100 });
    Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    // Trigger at y=400..440 inside vv box [100,500): 60px below, so the menu
    // flips above the trigger: 400 - 224 (fallback mh) - 6 = 170.
    const gbr = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rectStub(400, 440));
    try {
      render(<Select ariaLabel="Requester" value="" onChange={vi.fn()} options={options} />);
      fireEvent.click(screen.getByRole('button', { name: 'Requester' }));
      const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
      expect(menu).not.toBeNull();
      const top = parseFloat(menu.style.top);
      expect(top).toBe(170);
      expect(top).toBeGreaterThanOrEqual(100 + 8);
      expect(top).toBeLessThanOrEqual(500 - 224 - 8);
    } finally {
      gbr.mockRestore();
      removeVisualViewport();
      delete (window as unknown as Record<string, unknown>).innerWidth;
      delete (window as unknown as Record<string, unknown>).innerHeight;
    }
  });

  it('repositions when visualViewport fires resize (keyboard pan)', async () => {
    const vv = stubVisualViewport({ width: 375, height: 600, offsetTop: 0 });
    const gbr = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rectStub(100, 140));
    try {
      render(<Select ariaLabel="Requester" value="" onChange={vi.fn()} options={options} />);
      fireEvent.click(screen.getByRole('button', { name: 'Requester' }));
      const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
      expect(menu).not.toBeNull();
      expect(menu.style.top).toBe('146px'); // 140 + 6, placed below
      // Keyboard pans: trigger moves to y=200..240, vv shrinks to [100,500).
      gbr.mockReturnValue(rectStub(200, 240));
      vv.height = 400;
      vv.offsetTop = 100;
      act(() => {
        vv.dispatchEvent(new Event('resize'));
      });
      await vi.waitFor(() => expect(menu.style.top).toBe('246px'));
    } finally {
      gbr.mockRestore();
      removeVisualViewport();
    }
  });

  it('closes instead of misplacing when the trigger is outside the visual viewport', () => {
    // t_bd17106f: outside the *visual* box alone no longer closes (that is
    // the iOS keyboard pan — see the stays-open test below). This test now
    // pins the genuine scroll-away case: the layout viewport is also only
    // 400px tall, so a trigger at 500..540 has left layout too.
    stubVisualViewport({ width: 375, height: 300, offsetTop: 0 });
    Object.defineProperty(window, 'innerHeight', { value: 400, configurable: true });
    const gbr = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rectStub(500, 540));
    try {
      render(<Select ariaLabel="Requester" value="" onChange={vi.fn()} options={options} />);
      fireEvent.click(screen.getByRole('button', { name: 'Requester' }));
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    } finally {
      gbr.mockRestore();
      removeVisualViewport();
      delete (window as unknown as Record<string, unknown>).innerHeight;
    }
  });

  it('closes when the visible space above+below the trigger is under 120px', () => {
    stubVisualViewport({ width: 375, height: 150, offsetTop: 0 });
    const gbr = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rectStub(60, 100));
    try {
      render(<Select ariaLabel="Requester" value="" onChange={vi.fn()} options={options} />);
      fireEvent.click(screen.getByRole('button', { name: 'Requester' }));
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    } finally {
      gbr.mockRestore();
      removeVisualViewport();
    }
  });

  it('keyboard shrink: stays open and clamps inside the shrunken visual box (t_bd17106f)', async () => {
    // Layout viewport 844 tall; trigger near the sheet bottom at 600..640.
    const vv = stubVisualViewport({ width: 375, height: 844, offsetTop: 0 });
    Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true });
    const gbr = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rectStub(600, 640));
    try {
      render(<Select ariaLabel="Requester" value="" onChange={vi.fn()} options={options} />);
      fireEvent.click(screen.getByRole('button', { name: 'Requester' }));
      const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
      expect(menu).not.toBeNull();
      // Soft keyboard rises: visual box shrinks to [0,400), covering the
      // trigger (600..640) but the trigger is still inside layout [0,844).
      // Pre-fix this closed the menu; now it re-places, clamped inside the
      // remaining visual space: top = 400 - 224 (fallback mh) - 8 = 168.
      vv.height = 400;
      act(() => {
        vv.dispatchEvent(new Event('resize'));
      });
      await vi.waitFor(() => expect(menu.style.top).toBe('168px'));
      expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
      // Keyboard covers more: visual box [0,200). The panel must shrink to
      // the available space (maxHeight 200-16=184) and sit at top 8, so its
      // bottom (192) stays inside the visual box — never over the keyboard.
      vv.height = 200;
      act(() => {
        vv.dispatchEvent(new Event('resize'));
      });
      await vi.waitFor(() => expect(menu.style.top).toBe('8px'));
      expect(menu.style.maxHeight).toBe('184px');
      expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
    } finally {
      gbr.mockRestore();
      removeVisualViewport();
      delete (window as unknown as Record<string, unknown>).innerHeight;
    }
  });

  it('closes when the trigger scrolls out of the layout viewport while open', async () => {
    const vv = stubVisualViewport({ width: 375, height: 844, offsetTop: 0 });
    Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true });
    const gbr = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rectStub(100, 140));
    try {
      render(<Select ariaLabel="Requester" value="" onChange={vi.fn()} options={options} />);
      fireEvent.click(screen.getByRole('button', { name: 'Requester' }));
      expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();
      // Genuine scroll-away: trigger at 900..940 is below the layout
      // viewport bottom (844) — close instead of following it off-screen.
      gbr.mockReturnValue(rectStub(900, 940));
      act(() => {
        vv.dispatchEvent(new Event('resize'));
      });
      await vi.waitFor(() =>
        expect(document.body.querySelector('[role="listbox"]')).toBeNull(),
      );
    } finally {
      gbr.mockRestore();
      removeVisualViewport();
      delete (window as unknown as Record<string, unknown>).innerHeight;
    }
  });
});
