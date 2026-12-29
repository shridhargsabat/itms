import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import Modal from '@/components/Modal';
import { Button } from '@/components/Button';
import { OpusModal } from '@/opus/OpusDialog';
import { useMe } from '@/lib/useMe';
import { useThemeFamily } from '@/views/familyRegistry';
import { formatWhatsNewDate, humaniseWhatsNewTitle, useWhatsNew, type WhatsNewItem } from '@/lib/whatsNew';
import { staggerProps } from '@/motion/Stagger';

/**
 * "What's new" sheet — read-only change list from the deploy-time
 * manifest. Renders through OpusModal under the opus family and the
 * shared glass Modal everywhere else (UpdateToast mounts in every
 * shell); both primitives own focus trap / Escape / focus restore.
 * The one host instance lives in main.tsx (WhatsNewHost) so Account and
 * UpdateToast open the same sheet via the shared store.
 */

interface WhatsNewSheetProps {
  open: boolean;
  build: string;
  items: WhatsNewItem[];
  onClose: () => void;
}

/** The popup shows only the most recent items — the manifest now carries
 * the FULL history (hundreds of entries), which belongs on /changelog. */
export const WHATS_NEW_SHEET_LIMIT = 30;

/** Group consecutive items by their DISPLAYED (Intl-formatted) date, so
 * grouping always matches what the reader sees. */
function groupByDate(items: WhatsNewItem[]): Array<{ date: string; label: string; items: WhatsNewItem[] }> {
  const groups: Array<{ date: string; label: string; items: WhatsNewItem[] }> = [];
  for (const item of items) {
    const label = formatWhatsNewDate(item.date);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(item);
    else groups.push({ date: item.date, label, items: [item] });
  }
  return groups;
}

export default function WhatsNewSheet({ open, build, items, onClose }: WhatsNewSheetProps) {
  const family = useThemeFamily();
  const isOpus = family === 'opus';

  // OpusModal has no body scroll lock of its own; lock while open.
  useEffect(() => {
    if (!open || !isOpus) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open, isOpus]);

  if (!open) return null;

  const recent = items.slice(0, WHATS_NEW_SHEET_LIMIT);
  // Flat offsets so the glass-path stagger (C3) counts across date groups;
  // the opus path keeps its own C2 motion and gets no stagger props.
  const groups = groupByDate(recent);
  const groupOffsets: number[] = [];
  let flatAcc = 0;
  for (const g of groups) {
    groupOffsets.push(flatAcc);
    flatAcc += g.items.length;
  }
  const body = (
    <>
      <p className={isOpus ? 'op-wn-build' : 'text-xs text-muted'}>build {build}</p>
      {recent.length === 0 ? (
        <p className={isOpus ? 'op-wn-empty' : 'text-sm text-secondary'}>No change notes for this build.</p>
      ) : (
        <div className={isOpus ? 'op-wn-list' : 'grid max-h-[60dvh] gap-4 overflow-y-auto pr-1'}>
          {groups.map((group, gi) => (
            <div key={group.label || 'undated'} className={isOpus ? 'op-wn-group' : ''}>
              {group.label && <p className={isOpus ? 'op-wn-date' : 'mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted'}>{group.label}</p>}
              <ul className={isOpus ? 'op-wn-items' : 'grid gap-2'}>
                {group.items.map((item, i) => {
                  const { label, kind } = humaniseWhatsNewTitle(item.title);
                  return (
                    <li key={`${item.sha}-${item.pr ?? 'x'}-${i}`} {...(isOpus ? {} : staggerProps(groupOffsets[gi] + i))} className={isOpus ? 'op-wn-item' : 'flex flex-wrap items-baseline gap-x-2 text-sm text-primary'}>
                      <span>{label}</span>
                      {kind && <span className={isOpus ? 'op-wn-chip' : 'rounded-full glass-dense px-2 py-0.5 text-xs font-medium text-secondary'}>{kind}</span>}
                      {item.pr != null && <span className={isOpus ? 'op-wn-pr' : 'text-xs text-muted'}>#{item.pr}</span>}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
      {isOpus ? (
        <div className="op-dialog-actions">
          <Link to="/changelog" className="op-btn" onClick={onClose}>
            See all changes
          </Link>
          <button type="button" className="op-btn primary" onClick={onClose}>
            Got it
          </button>
        </div>
      ) : (
        <div className="flex items-center justify-end gap-3">
          <Link to="/changelog" className="text-sm font-medium text-accent underline-offset-2 hover:underline" onClick={onClose}>
            See all changes
          </Link>
          <Button variant="primary" onClick={onClose}>
            Got it
          </Button>
        </div>
      )}
    </>
  );

  if (isOpus) {
    return (
      <OpusModal label="What's new" onClose={onClose} className="op-wn-modal">
        {body}
      </OpusModal>
    );
  }
  return (
    <Modal title="What's new" onClose={onClose}>
      {body}
    </Modal>
  );
}

/**
 * Single sheet host: mounted once in main.tsx inside the router. Auto-open
 * is gated on a signed-in user and never on /login (evaluation is also
 * suppressed while disabled — see useWhatsNew).
 */
export function WhatsNewHost() {
  const location = useLocation();
  const user = useMe();
  const enabled = Boolean(user) && location.pathname !== '/login';
  const { open, build, items, dismiss } = useWhatsNew({ userId: user?.id ?? null, enabled });
  if (!open) return null;
  return <WhatsNewSheet open build={build} items={items} onClose={dismiss} />;
}
