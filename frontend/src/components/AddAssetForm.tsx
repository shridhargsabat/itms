import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X, FileUp } from 'lucide-react';
import { createAsset, getMasters, listVendors, listLocations } from '@/api/client';
import { assetCategoryOptions, ASSET_STATUSES } from '@/api/types';
import type { CreateAssetInput } from '@/api/types';
import { cn, inputCls, labelCls } from '@/lib/utils';
import { Button } from '@/components/Button';
import { FieldError, errProps } from '@/components/FieldError';
import Select from '@/components/Select';
import DatePicker from '@/components/DatePicker';
import InvoiceAssetUpload from '@/components/InvoiceAssetUpload';
import UserPicker from '@/components/UserPicker';

/**
 * Shared Add-Asset form used by BOTH the Dashboard and Assets page (via
 * AddAssetButton). Merged superset of the two prior divergent forms:
 *  - Dashboard: Asset Tag, dynamic Specifications rows, manual|invoice mode
 *  - Assets:    Location + Vendor selects
 * Single source of truth — a user sees the identical dialog + behavior
 * regardless of which page they add the asset from.
 */
export default function AddAssetForm({
  onDone,
  defaultTab = 'manual',
}: {
  onDone: () => void;
  defaultTab?: 'manual' | 'invoice';
}) {
  const qc = useQueryClient();
  // manual (default) keeps the original form byte-for-byte; invoice
  // swaps in the PDF line-item upload flow.
  const [mode, setMode] = useState<'manual' | 'invoice'>(defaultTab);
  const [form, setForm] = useState<CreateAssetInput>({
    name: '',
    asset_tag: '',
    serial_number: '',
    category: 'LAPTOP',
    status: 'IN_STOCK',
  });
  const [specRows, setSpecRows] = useState<Array<[string, string]>>([]);
  const [purchaseDate, setPurchaseDate] = useState('');
  const [warrantyExpiry, setWarrantyExpiry] = useState('');
  const [unitCost, setUnitCost] = useState('');
  const [expectedEol, setExpectedEol] = useState('');
  const [locationId, setLocationId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [assignedTo, setAssignedTo] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ name?: string; unitCost?: string; assignedTo?: string }>({});
  const manualTabRef = useRef<HTMLButtonElement>(null);
  const invoiceTabRef = useRef<HTMLButtonElement>(null);
  const onTabKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = e.key === 'ArrowRight' ? 'invoice' : 'manual';
    setMode(next);
    (next === 'manual' ? manualTabRef : invoiceTabRef).current?.focus();
  };

  const locationsQ = useQuery({ queryKey: ['locations'], queryFn: () => listLocations() });
  const vendorsQ = useQuery({ queryKey: ['vendors'], queryFn: () => listVendors() });
  // FORM-09: Masters-backed Category options (same local-fetch approach as
  // the Requests department select), falling back to the static list when
  // Masters has no asset_category rows yet.
  const mastersQ = useQuery({ queryKey: ['masters'], queryFn: getMasters, staleTime: 30_000 });
  const mastersCats = mastersQ.data?.asset_category ?? [];
  // GL-CT-05: masters-driven options (static seed list only as fallback
  // while Masters is empty/loading/failed — see assetCategoryOptions).
  const categoryOptions = assetCategoryOptions(mastersCats);
  if (!categoryOptions.some((o) => o.value === form.category)) {
    categoryOptions.push({ value: form.category, label: form.category.replace(/_/g, ' ') });
  }

  const mutation = useMutation({
    mutationFn: () => {
      const specs: Record<string, string> = {};
      for (const [k, v] of specRows) {
        const key = k.trim();
        if (key) specs[key] = v.trim();
      }
      return createAsset({
        ...form,
        purchase_date: purchaseDate || undefined,
        warranty_expiry: warrantyExpiry || undefined,
        unit_cost: unitCost === '' ? undefined : Number(unitCost),
        expected_eol: expectedEol || undefined,
        specs: Object.keys(specs).length ? specs : undefined,
        location_id: locationId || null,
        vendor_id: vendorId || null,
        // ASSIGNED assets must name their assignee (backend 422s otherwise);
        // every other status sends an explicit null.
        assigned_to_user_id: form.status === 'ASSIGNED' ? assignedTo : null,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['assets'] });
      qc.invalidateQueries({ queryKey: ['metrics'] });
      qc.invalidateQueries({ queryKey: ['cmdb'] });
      onDone();
    },
  });
  const set = <K extends keyof CreateAssetInput>(k: K, v: CreateAssetInput[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  return (
    <div className="space-y-4">
      {/* segmented mode toggle — the manual form below stays exactly
          as it was whenever 'manual' mode is active. */}
      <div className="grid grid-cols-2 gap-1 rounded-lg glass-dense p-1" role="tablist" aria-label="Add asset mode">
        <button
          type="button"
          ref={manualTabRef}
          role="tab"
          aria-selected={mode === 'manual'}
          onClick={() => setMode('manual')}
          onKeyDown={onTabKeyDown}
          className={cn(
            'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
            mode === 'manual'
              ? 'bg-accent text-on-accent'
              : 'text-secondary hover:text-primary',
          )}
        >
          Fill manually
        </button>
        <button
          type="button"
          ref={invoiceTabRef}
          role="tab"
          aria-selected={mode === 'invoice'}
          onClick={() => setMode('invoice')}
          onKeyDown={onTabKeyDown}
          className={cn(
            'flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
            mode === 'invoice'
              ? 'bg-accent text-on-accent'
              : 'text-secondary hover:text-primary',
          )}
        >
          <FileUp className="h-3.5 w-3.5" />
          Upload invoice
        </button>
      </div>

      {mode === 'invoice' ? (
        <InvoiceAssetUpload onDone={onDone} onSwitchManual={() => setMode('manual')} />
      ) : (
      <form
      className="space-y-4"
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        // FORM-02: submit-time inline validation replaces native-required-only.
        const e: { name?: string; unitCost?: string; assignedTo?: string } = {};
        if (!form.name.trim()) e.name = 'Asset name is required';
        if (form.status === 'ASSIGNED' && !assignedTo) {
          e.assignedTo = 'Select a user to assign this asset to';
        }
        if (unitCost !== '' && (Number.isNaN(Number(unitCost)) || Number(unitCost) < 0)) {
          e.unitCost = 'Unit cost must be a number of 0 or more';
        }
        setErrors(e);
        if (e.name) {
          document.getElementById('asset-name')?.focus();
          return;
        }
        if (e.assignedTo) {
          document.getElementById('asset-assigned-to-user')?.focus();
          return;
        }
        if (e.unitCost) {
          document.getElementById('asset-unit-cost')?.focus();
          return;
        }
        mutation.mutate();
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor="asset-name">Name <span aria-hidden="true">*</span></label>
          <input
            id="asset-name"
            name="name"
            aria-required="true"
            {...errProps('asset-name', errors.name)}
            className={inputCls}
            value={form.name}
            onChange={(e) => {
              set('name', e.target.value);
              if (errors.name) setErrors((er) => ({ ...er, name: undefined }));
            }}
            placeholder="e.g. Dell XPS 15"
          />
          <FieldError id="asset-name-error" error={errors.name} />
        </div>
        <div>
          <label className={labelCls} htmlFor="asset-tag">Asset Tag</label>
          <input
            id="asset-tag"
            name="asset-tag"
            className={inputCls}
            value={form.asset_tag ?? ''}
            onChange={(e) => set('asset_tag', e.target.value)}
            placeholder="e.g. IT-0001"
          />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor="asset-serial">Serial Number</label>
          <input
            id="asset-serial"
            name="serial-number"
            className={inputCls}
            value={form.serial_number ?? ''}
            onChange={(e) => set('serial_number', e.target.value)}
            placeholder="Optional"
          />
        </div>
        <div>
          <label className={labelCls} htmlFor="asset-category">Category</label>
          <Select
            id="asset-category"
            className="w-full"
            value={form.category}
            onChange={(v) => set('category', v as CreateAssetInput['category'])}
            options={categoryOptions}
          />
        </div>
      </div>
      <div>
        <label className={labelCls}>Status</label>
        <Select
          className="w-full"
          value={form.status ?? ''}
          onChange={(v) => {
            set('status', v as CreateAssetInput['status']);
            // Leaving ASSIGNED clears the assignee (and its error) — the
            // picker unmounts below, so no stale selection can ride along.
            if (v !== 'ASSIGNED') {
              setAssignedTo(null);
              if (errors.assignedTo) setErrors((er) => ({ ...er, assignedTo: undefined }));
            }
          }}
          options={ASSET_STATUSES.map((s) => ({ value: s, label: s.replace('_', ' ') }))}
        />
      </div>
      {form.status === 'ASSIGNED' && (
        <div>
          <label className={labelCls} htmlFor="asset-assigned-to-user">
            Assigned to <span aria-hidden="true">*</span>
          </label>
          <UserPicker
            idPrefix="asset-assigned-to"
            ariaLabel="Assigned to"
            required
            error={errors.assignedTo}
            value={assignedTo}
            onChange={(id) => {
              setAssignedTo(id);
              if (id && errors.assignedTo) setErrors((er) => ({ ...er, assignedTo: undefined }));
            }}
          />
          <FieldError id="asset-assigned-to-user-error" error={errors.assignedTo} />
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor="asset-purchase-date">Purchase Date</label>
          <DatePicker
            id="asset-purchase-date"
            name="purchase-date"
            ariaLabel="Purchase Date"
            value={purchaseDate}
            onChange={setPurchaseDate}
          />
        </div>
        <div>
          <label className={labelCls} htmlFor="asset-warranty-expiry">Warranty Expiry</label>
          <DatePicker
            id="asset-warranty-expiry"
            name="warranty-expiry"
            ariaLabel="Warranty Expiry"
            value={warrantyExpiry}
            onChange={setWarrantyExpiry}
          />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor="asset-unit-cost">Unit Cost (₹)</label>
          <input
            id="asset-unit-cost"
            name="unit-cost"
            type="number"
            min="0"
            step="0.01"
            className={inputCls}
            value={unitCost}
            {...errProps('asset-unit-cost', errors.unitCost)}
            onChange={(e) => {
              setUnitCost(e.target.value);
              if (errors.unitCost) setErrors((er) => ({ ...er, unitCost: undefined }));
            }}
            placeholder="Optional"
          />
          <FieldError id="asset-unit-cost-error" error={errors.unitCost} />
        </div>
        <div>
          <label className={labelCls} htmlFor="asset-expected-eol">Expected EOL</label>
          <DatePicker
            id="asset-expected-eol"
            name="expected-eol"
            ariaLabel="Expected EOL"
            value={expectedEol}
            onChange={setExpectedEol}
          />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls}>Location</label>
          <Select
            className="w-full"
            value={locationId}
            onChange={setLocationId}
            options={[
              { value: '', label: '— unplaced —' },
              ...(locationsQ.data ?? []).map((l) => ({
                value: l.id,
                label: [l.site, l.building, l.floor, l.room].filter(Boolean).join(' / ') || l.id.slice(0, 8),
              })),
            ]}
          />
        </div>
        <div>
          <label className={labelCls}>Vendor</label>
          <Select
            className="w-full"
            value={vendorId}
            onChange={setVendorId}
            options={[
              { value: '', label: '— none —' },
              ...(vendorsQ.data ?? []).map((v) => ({ value: v.id, label: v.name })),
            ]}
          />
        </div>
      </div>
      <div>
        <label className={labelCls}>Specifications</label>
        <div className="space-y-2">
          {specRows.map(([k, v], i) => (
            <div key={i} className="flex items-center gap-2">
              <input
                name="spec-key"
                aria-label={`Specification key ${i + 1}`}
                className={cn(inputCls, 'w-2/5')}
                placeholder="Key (e.g. processor)"
                value={k}
                onChange={(e) =>
                  setSpecRows((rows) => rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))
                }
              />
              <input
                name="spec-value"
                aria-label={`Specification value ${i + 1}`}
                className={cn(inputCls, 'flex-1')}
                placeholder="Value (e.g. Intel i7-13700H)"
                value={v}
                onChange={(e) =>
                  setSpecRows((rows) => rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))
                }
              />
              <Button
                type="button"
                aria-label={`Remove spec ${k || i + 1}`}
                onClick={() => setSpecRows((rows) => rows.filter((_, j) => j !== i))}
                variant="ghost"
                className="shrink-0 border border-edge p-2 hover:text-red-400"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            onClick={() => setSpecRows((rows) => [...rows, ['', '']])}
            variant="secondary"
            size="sm"
            className="border-dashed"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
          >
            Add specification
          </Button>
        </div>
      </div>
      {mutation.isError && (
        <p role="alert" className="text-xs text-red-400">
          {mutation.error instanceof Error ? mutation.error.message : 'Failed to create asset.'}
        </p>
      )}
      <div className="flex justify-end gap-2 pt-1">
        <Button
          type="button"
          onClick={onDone}
          variant="secondary"
        >
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={mutation.isPending}
          loading={mutation.isPending}
          variant="primary"
        >
          Add Asset
        </Button>
      </div>
    </form>
      )}
    </div>
  );
}
