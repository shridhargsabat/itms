import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  createTicket,
  getCachedUser,
  listAssets,
  listTemplates,
  listUsers,
  suggestArticles,
} from '@/api/client';
import { PRIORITIES, TICKET_TYPES } from '@/api/types';
import type { CreateTicketInput, TicketTemplate } from '@/api/types';
import { Button } from '@/components/Button';
import AiWriteAssist from '@/components/AiWriteAssist';
import { FieldError, errProps } from '@/components/FieldError';
import Select from '@/components/Select';
import { cn, inputCls, labelCls } from '@/lib/utils';
import { Collapsible } from '@/motion';

// CT-06: backend title cap is 255 — the UI must allow the same.
const TITLE_MAX = 255;
const DESCRIPTION_MAX = 4000;

export default function NewTicketForm({
  onDone,
  onNewTicket,
  onPendingChange,
}: {
  onDone: () => void;
  /** TFE-14/C4: called with the created ticket id on success (parent toast/nav hook). */
  onNewTicket?: (id: string) => void;
  /** R4-FE-05 (#313): parent Modal uses this to block dismissal while pending. */
  onPendingChange?: (pending: boolean) => void;
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState<CreateTicketInput>({
    title: '',
    description: '',
    ticket_type: 'INCIDENT',
    priority: 'MEDIUM',
    requester_id: getCachedUser()?.id ?? '',
  });
  const me = getCachedUser();
  // TFE-06: the server forces requester=self for EMPLOYEE — hide the picker.
  const isEmployee = me?.role === 'EMPLOYEE';
  const users = useQuery({
    queryKey: ['users', 'picker'],
    queryFn: () => listUsers({ limit: 200 }),
    // TFE-06: employees never see the requester picker — don't fetch it either.
    enabled: !isEmployee,
  });
  const assets = useQuery({ queryKey: ['assets', 'picker'], queryFn: () => listAssets({ limit: 200 }) });
  const [titleError, setTitleError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  // TFE-15: type/priority always hold a value (defaults), so track whether the
  // user picked them — templates fill only untouched fields.
  const [customType, setCustomType] = useState(false);
  const [customPriority, setCustomPriority] = useState(false);
  const mutation = useMutation({
    mutationFn: createTicket,
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ['tickets'] });
      qc.invalidateQueries({ queryKey: ['metrics'] });
      qc.invalidateQueries({ queryKey: ['service-queue'] });
      if (created?.id) onNewTicket?.(created.id);
      onDone();
    },
  });
  // R4-FE-05 (#313): mirror pending to the parent so its Modal can block
  // scrim/X/Escape dismissal while the create is in flight.
  const onPendingChangeRef = useRef(onPendingChange);
  onPendingChangeRef.current = onPendingChange;
  useEffect(() => {
    onPendingChangeRef.current?.(mutation.isPending);
  }, [mutation.isPending]);
  const set = <K extends keyof CreateTicketInput>(k: K, v: CreateTicketInput[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  // CT-03: the backend 422s tickets filed with an inactive requester — only
  // offer active users. The "(You)" fallback covers a self missing from the
  // page, unless the page knows self as inactive.
  const allUsers = users.data?.items ?? [];
  const activeUsers = allUsers.filter((u) => u.active);
  const meKnownInactive = me ? allUsers.some((u) => u.id === me.id && !u.active) : false;
  // UX-41 (#215): exactly ONE self option — the '' "Current user (default)"
  // row submitted requester=self just like the preselected self row, so it
  // was dropped. Self resolves via its explicit row (or the (You) fallback
  // when off-page).
  const requesterOptions = [
    ...(me && !meKnownInactive && !activeUsers.some((u) => u.id === me.id)
      ? [{ value: me.id, label: `${me.name} (You)` }]
      : []),
    ...activeUsers.map((u) => ({
      value: u.id,
      label: `${u.name} (${u.department})`,
    })),
  ];
  const assetOptions = [
    { value: '', label: 'None (optional)' },
    ...(assets.data?.items ?? []).map((a) => ({
      value: a.id,
      label: `${a.asset_tag} · ${a.name}`,
    })),
  ];

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        // GL-TKT-FE-02 (#343): never double-submit while a create is in flight.
        if (mutation.isPending) return;
        // TFE-17: native `required` passes whitespace — check the trimmed value.
        const title = form.title.trim();
        if (!title) {
          setTitleError('Title is required.');
          // UX-03: focus-first-invalid — move focus to the failing field.
          titleRef.current?.focus();
          return;
        }
        setTitleError(null);
        mutation.mutate({
          ...form,
          title,
          description: form.description ?? '',
          requester_id: isEmployee ? me?.id : form.requester_id || me?.id || undefined,
          asset_id: form.asset_id || undefined,
        });
      }}
    >
      <TemplatePicker
        disabled={mutation.isPending}
        // TFE-15: fill only untouched fields — never overwrite typed/picked values.
        onApply={(t) => setForm((f) => ({
          ...f,
          ticket_type: customType ? f.ticket_type : (t.ticket_type as CreateTicketInput['ticket_type']),
          priority: customPriority ? f.priority : (t.priority as CreateTicketInput['priority']),
          description: f.description?.trim() ? f.description : t.description || f.description,
        }))}
      />
      {/* GL-TKT-FE-02 (#343): every field below is disabled while the create
          is pending — submit snapshots the form, so mid-flight edits would
          otherwise be silently discarded when onSuccess closes the modal. */}
      <div>
        <label className={labelCls} htmlFor="new-ticket-title">
          Title *
        </label>
        <input
          ref={titleRef}
          id="new-ticket-title"
          name="title"
          required
          disabled={mutation.isPending}
          maxLength={TITLE_MAX}
          className={inputCls}
          value={form.title}
          onChange={(e) => {
            set('title', e.target.value);
            if (titleError) setTitleError(null);
          }}
          // UX-03: same trimmed validation on blur as on submit — empty and
          // whitespace-only titles surface the identical FieldError alert.
          onBlur={() => {
            setTitleError(form.title.trim() ? null : 'Title is required.');
          }}
          placeholder="What's the issue?"
          {...errProps('new-ticket-title', titleError)}
        />
        <FieldError id="new-ticket-title-error" error={titleError} />
      </div>
      <div>
        <div className="flex items-start justify-between gap-2">
          <label className={cn(labelCls, 'mb-0 shrink-0 pt-2')} htmlFor="new-ticket-description">
            Description
          </label>
          <AiWriteAssist
            value={form.description ?? ''}
            onApply={(suggestion) => set('description', suggestion)}
            field="ticket_description"
            textareaId="new-ticket-description"
            disabled={mutation.isPending}
            className="min-w-0 flex-1"
          />
        </div>
        <textarea
          id="new-ticket-description"
          name="description"
          disabled={mutation.isPending}
          className={inputCls}
          rows={3}
          maxLength={DESCRIPTION_MAX}
          value={form.description ?? ''}
          onChange={(e) => set('description', e.target.value)}
          placeholder="Details (optional)"
        />
      </div>
      <SuggestionPanel query={form.title} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor="new-ticket-type">
            Type
          </label>
          <Select
            id="new-ticket-type"
            className="w-full"
            disabled={mutation.isPending}
            value={form.ticket_type}
            onChange={(v) => {
              setCustomType(true);
              set('ticket_type', v as CreateTicketInput['ticket_type']);
            }}
            options={TICKET_TYPES.map((t) => ({ value: t, label: t.replace('_', ' ') }))}
            ariaLabel="Type"
          />
        </div>
        <div>
          <label className={labelCls} htmlFor="new-ticket-priority">
            Priority
          </label>
          <Select
            id="new-ticket-priority"
            className="w-full"
            disabled={mutation.isPending}
            value={form.priority}
            onChange={(v) => {
              setCustomPriority(true);
              set('priority', v as CreateTicketInput['priority']);
            }}
            options={PRIORITIES.map((p) => ({ value: p, label: p }))}
            ariaLabel="Priority"
          />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {!isEmployee && (
          <div>
            <label className={labelCls} htmlFor="new-ticket-requester">
              Requester
            </label>
            <Select
              id="new-ticket-requester"
              className="w-full"
              disabled={mutation.isPending}
              value={form.requester_id ?? ''}
              onChange={(v) => set('requester_id', v)}
              options={requesterOptions}
              ariaLabel="Requester"
              searchable
            />
            {users.isError && (
              <PickerLoadError label="users" error={users.error} onRetry={() => users.refetch()} />
            )}
            {users.data && users.data.total > activeUsers.length && (
              <p className="mt-1 text-xs text-muted">
                Showing {activeUsers.length} active of {users.data.total} users
              </p>
            )}
          </div>
        )}
        <div>
          <label className={labelCls} htmlFor="new-ticket-asset">
            Linked Asset
          </label>
          <Select
            id="new-ticket-asset"
            className="w-full"
            disabled={mutation.isPending}
            value={form.asset_id ?? ''}
            onChange={(v) => set('asset_id', v)}
            options={assetOptions}
            ariaLabel="Linked Asset"
            searchable
          />
          {assets.isError && (
            <PickerLoadError label="assets" error={assets.error} onRetry={() => assets.refetch()} />
          )}
          {assets.data && assets.data.total > assets.data.items.length && (
            <p className="mt-1 text-xs text-muted">
              Showing first {assets.data.items.length} of {assets.data.total} assets
            </p>
          )}
        </div>
      </div>
      {mutation.isError && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-400">
          {mutation.error instanceof Error ? mutation.error.message : 'Failed to create ticket.'}
        </p>
      )}
      {/* UX-14b (#188): 44px modal-action targets at 390px. */}
      <div className="flex justify-end gap-2 pt-1">
        <Button
          type="button"
          onClick={onDone}
          disabled={mutation.isPending}
          variant="secondary"
          className="min-h-[44px]"
        >
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={mutation.isPending}
          loading={mutation.isPending}
          variant="primary"
          className="min-h-[44px]"
        >
          Create Ticket
        </Button>
      </div>
    </form>
  );
}

/** GL-TKT-FE-03 (#344): inline picker fetch failure + Retry. */
function PickerLoadError({ label, error, onRetry }: { label: string; error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="mt-1 flex flex-wrap items-center gap-2">
      <p className="text-xs text-red-700 dark:text-red-400">
        Couldn't load {label}. {error instanceof Error ? error.message : 'Something went wrong.'}
      </p>
      <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

function TemplatePicker({ onApply, disabled = false }: { onApply: (t: TicketTemplate) => void; disabled?: boolean }) {
  const templates = useQuery({ queryKey: ['templates', 'active'], queryFn: () => listTemplates(true) });
  const [selected, setSelected] = useState('');
  if (templates.isLoading) {
    // Reserved-height skeleton so the form below doesn't jump when the
    // picker resolves. Loaded-but-empty still renders null (no shift — the
    // picker never appears).
    return (
      <div className="min-h-[68px]" aria-busy="true">
        <label className={labelCls} htmlFor="new-ticket-template">
          Start from a template
        </label>
        <div className="pointer-events-none opacity-60" aria-disabled="true">
          <Select
            id="new-ticket-template"
            className="w-full"
            value=""
            onChange={() => {}}
            options={[]}
            placeholder="Loading templates…"
            // FORM-10: the skeleton trigger keeps its loading name — the
            // UX-02 htmlFor label ("Start from a template") must not rename it.
            ariaLabel="Loading templates…"
          />
        </div>
      </div>
    );
  }
  if (templates.isError) {
    return (
      <div>
        <label className={labelCls} htmlFor="new-ticket-template">
          Start from a template
        </label>
        <PickerLoadError label="templates" error={templates.error} onRetry={() => templates.refetch()} />
      </div>
    );
  }
  if (!templates.data?.length) return null;
  // UX-42 (#216): the applied template stays visible — persistent Select
  // value plus a caption naming it (was: reset to '' leaving no trace).
  const applied = templates.data.find((x) => x.id === selected) ?? null;
  return (
    <div>
      <label className={labelCls} htmlFor="new-ticket-template">
        Start from a template
      </label>
      <Select
        id="new-ticket-template"
        className="w-full"
        disabled={disabled}
        value={selected}
        placeholder="Choose a template…"
        ariaLabel="Choose a template"
        onChange={(v) => {
          const t = templates.data?.find((x) => x.id === v);
          if (t) {
            const normalizedType = (t.ticket_type === 'REQUEST' ? 'SERVICE_REQUEST' : t.ticket_type) as CreateTicketInput['ticket_type'];
            onApply({ ...t, ticket_type: normalizedType });
          }
          setSelected(v);
        }}
        options={templates.data.map((t) => ({ value: t.id, label: `${t.name} — ${t.ticket_type} / ${t.priority}` }))}
      />
      {applied && <p className="mt-1 text-xs text-muted">Applied template: {applied.name}</p>}
    </div>
  );
}

function SuggestionPanel({ query }: { query: string }) {
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 400);
    return () => clearTimeout(t);
  }, [query]);
  const suggestions = useQuery({
    queryKey: ['kb-suggest', debounced],
    queryFn: () => suggestArticles(debounced),
    enabled: debounced.length >= 3,
  });
  const open = debounced.length >= 3 && (suggestions.data?.length ?? 0) > 0;
  return (
    <Collapsible open={open}>
      {open && (
      <div className="rounded-lg glass-card border-accent/20 bg-accent/5 p-2.5">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-accent">
          Maybe this already exists in the KB?
        </p>
        <div className="mt-1.5 space-y-1">
          {(suggestions.data ?? []).slice(0, 3).map((a) => (
          <Link
            key={a.id}
            to={`/kb?open=${a.id}`}
            target="_blank"
            rel="noreferrer"
            className="block truncate text-xs text-secondary hover:text-accent hover:underline"
            title={a.body}
          >
            <span className="mr-1.5 rounded bg-accent/15 px-1 py-0.5 text-[9px] font-medium text-accent">
              {a.ticket_type}
            </span>
            {a.title}
          </Link>
        ))}
        </div>
      </div>
      )}
    </Collapsible>
  );
}
