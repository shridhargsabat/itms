import type { ReactNode } from 'react';
import { Search } from 'lucide-react';
import { cn, inputCls } from '@/lib/utils';
import FilterBar from '@/components/FilterBar';
import Select, { type SelectOption } from '@/components/Select';

export interface MasterToolbarSearch {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Accessible name for the search input (aria-label). */
  label?: string;
  name?: string;
  /** Render a leading search icon inside the input (opus Masters, R27). */
  icon?: boolean;
}

export interface MasterToolbarFilter {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  ariaLabel?: string;
  /** Minimum width of the filter on sm+ viewports (e.g. '130px'). */
  minWidth?: string;
}

interface MasterToolbarProps {
  search?: MasterToolbarSearch;
  filters?: MasterToolbarFilter[];
  /** Primary actions (callers pass the shared Button with a Plus icon). */
  actions?: ReactNode;
  className?: string;
}

/**
 * The one standardized toolbar for every Masters tab (Users, Roles,
 * Vendors, Locations, Templates, Lookups), shared by all four design
 * families. It renders on the shared FilterBar surface (token-driven
 * `glass-card`), which each family re-skins via its scoped
 * `.master-toolbar` override — so the bar looks right in glass, calm,
 * console and neu without importing any family-only classes. The search
 * input sits in a `role="search"` form (submit is a no-op: filtering is
 * live), filters are the shared app-native Select, and actions are
 * right-aligned on desktop. On narrow viewports every control wraps to
 * its own full-width row, so nothing overflows horizontally.
 */
export default function MasterToolbar({ search, filters, actions, className }: MasterToolbarProps) {
  const searchInput = search ? (
    <input
      name={search.name ?? 'search'}
      type="search"
      inputMode="search"
      aria-label={search.label}
      className={cn(inputCls, 'master-search min-w-0 w-full', search.icon ? 'pl-10' : 'sm:w-56')}
      placeholder={search.placeholder}
      value={search.value}
      onChange={(e) => search.onChange(e.target.value)}
    />
  ) : null;
  return (
    <FilterBar className={cn('master-toolbar', className)}>
      {search && (
        <form role="search" onSubmit={(e) => e.preventDefault()} className="contents">
          {search.icon ? (
            <span className="relative block w-full min-w-0 sm:w-56">
              <Search aria-hidden="true" className="master-search-icon pointer-events-none absolute top-1/2 left-3 h-4 w-4 shrink-0 -translate-y-1/2" />
              {searchInput}
            </span>
          ) : searchInput}
        </form>
      )}
      {filters?.map((f, i) => (
        <span
          key={i}
          className="w-full min-w-0 sm:w-auto"
          style={f.minWidth ? { minWidth: f.minWidth } : undefined}
        >
          <Select
            className="w-full"
            ariaLabel={f.ariaLabel}
            value={f.value}
            onChange={f.onChange}
            options={f.options}
          />
        </span>
      ))}
      {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
    </FilterBar>
  );
}
