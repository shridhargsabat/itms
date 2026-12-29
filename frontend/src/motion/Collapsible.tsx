import type { ReactNode } from 'react';

/**
 * Expanding panel via grid-template-rows 0fr -> 1fr. Documented layout
 * exception (plan B5 rule 4): one user-triggered panel at a time.
 * Closed panels are inert + aria-hidden so focus/keyboard never land inside.
 */
export function Collapsible({
  open,
  id,
  children,
  className,
}: {
  open: boolean;
  id?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      id={id}
      className={className ? `mo-collapsible ${className}` : 'mo-collapsible'}
      data-open={open ? 'true' : 'false'}
      data-mo-collapsible=""
      aria-hidden={!open || undefined}
      inert={!open || undefined}
    >
      <div className="mo-collapsible-inner">{children}</div>
    </div>
  );
}
