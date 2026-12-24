import { describe, expect, it } from 'vitest';
import { ApiError, shouldRetryQuery } from '@/api/client';

// R3-CT-07 (#294): the global QueryClient retry must never refire after a
// 401 — apiFetch's 401 path already purged the session and bounced to
// /login, so a retry is a second unauthenticated request post-purge.
describe('shouldRetryQuery (global retry policy)', () => {
  it('never retries a 401 ApiError, at any failure count', () => {
    const err = new ApiError(401, 'Session expired — please sign in again');
    expect(shouldRetryQuery(0, err)).toBe(false);
    expect(shouldRetryQuery(1, err)).toBe(false);
  });

  it('retries non-401 ApiErrors exactly once', () => {
    expect(shouldRetryQuery(0, new ApiError(500, 'boom'))).toBe(true);
    expect(shouldRetryQuery(1, new ApiError(500, 'boom'))).toBe(false);
  });

  it('retries unknown/network errors exactly once', () => {
    expect(shouldRetryQuery(0, new TypeError('Failed to fetch'))).toBe(true);
    expect(shouldRetryQuery(1, new TypeError('Failed to fetch'))).toBe(false);
    expect(shouldRetryQuery(0, 'nope')).toBe(true);
  });
});
