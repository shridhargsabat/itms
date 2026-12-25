/**
 * Downloadable CSV template for the Assets import flow. Extracted verbatim
 * from the glass Assets view so every design family offers the identical
 * template alongside its import input.
 */
export function downloadAssetsTemplateCsv() {
  const esc = (v: string) =>
    v.includes(',') || v.includes('"') ? `"${v.replace(/"/g, '""')}"` : v;
  const tpl = [
    ['name', 'category', 'serial_number', 'status', 'purchase_date', 'warranty_expiry', 'asset_tag', 'assigned_to', 'specs'].join(','),
    [
      'Dell Latitude 7420',
      'LAPTOP',
      'SN-DELL-001',
      'IN_STOCK',
      '2026-01-15',
      '2029-01-15',
      '',
      'admin@itms.local',
      esc(JSON.stringify({ cpu: 'i7-1185G7', ram: '16GB' })),
    ].join(','),
    ['HP ProBook 450', 'DESKTOP', 'SN-HP-002', 'ASSIGNED', '2025-08-01', '2028-08-01', '', 'pratik@sonalapparels.in', ''].join(','),
  ].join('\n');
  const blob = new Blob([tpl], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'assets-template.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
