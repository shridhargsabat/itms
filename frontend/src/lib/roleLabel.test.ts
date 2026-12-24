import { describe, expect, it } from 'vitest';
import { roleLabel } from './roleLabel';

const ROLES = [
  { code: 'AGENT', name: 'IT Support Engineer' },
  { code: 'OPS_LEAD', name: 'Ops Lead' },
];

describe('roleLabel', () => {
  it('returns the API name when the roles list has the code', () => {
    expect(roleLabel('AGENT', ROLES)).toBe('IT Support Engineer');
    expect(roleLabel('OPS_LEAD', ROLES)).toBe('Ops Lead');
  });

  it('falls back to built-in names when roles are unavailable (loading/error)', () => {
    expect(roleLabel('ADMIN')).toBe('Administrator');
    expect(roleLabel('AGENT')).toBe('IT Support Engineer');
    expect(roleLabel('EMPLOYEE')).toBe('Employee');
    expect(roleLabel('AGENT', undefined)).toBe('IT Support Engineer');
    expect(roleLabel('AGENT', null)).toBe('IT Support Engineer');
    expect(roleLabel('AGENT', [])).toBe('IT Support Engineer');
  });

  it('returns the raw code for unknown/custom roles not in either source', () => {
    expect(roleLabel('CUSTOM_ROLE')).toBe('CUSTOM_ROLE');
    expect(roleLabel('CUSTOM_ROLE', ROLES)).toBe('CUSTOM_ROLE');
  });

  it('renders empty for a missing code', () => {
    expect(roleLabel(undefined)).toBe('');
    expect(roleLabel(null)).toBe('');
    expect(roleLabel('')).toBe('');
  });
});
