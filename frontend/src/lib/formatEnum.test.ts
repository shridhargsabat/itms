import { describe, expect, it } from 'vitest';
import { formatAuditAction, formatEnum, formatEnumSentence } from './formatEnum';

describe('formatEnum', () => {
  it('title-cases underscore enums', () => {
    expect(formatEnum('SERVICE_REQUEST')).toBe('Service Request');
    expect(formatEnum('NETWORK_DEVICE')).toBe('Network Device');
  });
  it('passes through already-clean strings', () => {
    expect(formatEnum('Article')).toBe('Article');
  });
  it('keeps the CI acronym in snake_case values (audit #17)', () => {
    expect(formatEnum('ci_relationship')).toBe('CI Relationship');
  });
});

describe('formatEnumSentence', () => {
  it('sentence-cases statuses and types', () => {
    expect(formatEnumSentence('IN_PROGRESS')).toBe('In progress');
    expect(formatEnumSentence('CLOSED')).toBe('Closed');
    expect(formatEnumSentence('INCIDENT')).toBe('Incident');
    expect(formatEnumSentence('SERVICE_REQUEST')).toBe('Service request');
    expect(formatEnumSentence('DATA_WIPE')).toBe('Data wipe');
  });
  it('sentence-cases audit target types, preserving CI', () => {
    expect(formatEnumSentence('ci_relationship')).toBe('CI relationship');
    expect(formatEnumSentence('onboarding_event')).toBe('Onboarding event');
    expect(formatEnumSentence('onboarding_task')).toBe('Onboarding task');
    expect(formatEnumSentence('request_catalog_item')).toBe('Request catalog item');
    expect(formatEnumSentence('discovered_app')).toBe('Discovered app');
    expect(formatEnumSentence('service_request')).toBe('Service request');
  });
  it('passes friendly labels through untouched', () => {
    expect(formatEnumSentence('In progress')).toBe('In progress');
    expect(formatEnumSentence('')).toBe('');
  });
  it('formats mixed-case snake and camelCase tokens deterministically (PR #526 round 2)', () => {
    expect(formatEnumSentence('ci_Relationship')).toBe('CI relationship');
    expect(formatEnumSentence('Mixed_CASE_token')).toBe('Mixed case token');
    expect(formatEnumSentence('ticketSeatGranted')).toBe('Ticket seat granted');
    expect(formatEnumSentence('TICKET_SEAT_GRANTED')).toBe('Ticket seat granted');
    expect(formatEnum('ticketSeatGranted')).toBe('Ticket Seat Granted');
  });
});

describe('formatAuditAction (audit #17)', () => {
  it('maps the reported raw actions to human phrases', () => {
    expect(formatAuditAction('ONBOARDING_TASK_UPDATE')).toBe('Onboarding task updated');
    expect(formatAuditAction('CI_RELATIONSHIP_DELETED')).toBe('CI relationship deleted');
    expect(formatAuditAction('CI_RELATIONSHIP_CREATED')).toBe('CI relationship created');
  });
  it('past-tenses present-tense verbs and keeps past-tense codes', () => {
    expect(formatAuditAction('ASSET_CREATE')).toBe('Asset created');
    expect(formatAuditAction('ASSET_CREATED')).toBe('Asset created');
    expect(formatAuditAction('LICENSE_DELETE')).toBe('License deleted');
    expect(formatAuditAction('LICENSE_REVOKE')).toBe('License revoked');
    expect(formatAuditAction('ONBOARDING_TASK_ADD')).toBe('Onboarding task added');
    expect(formatAuditAction('TICKET_DELETED')).toBe('Ticket deleted');
    expect(formatAuditAction('ROLE_UPDATE')).toBe('Role updated');
  });
  it('special-cases status-change and bulk actions', () => {
    expect(formatAuditAction('TICKET_STATUS')).toBe('Ticket status changed');
    expect(formatAuditAction('REQUEST_STATUS')).toBe('Request status changed');
    expect(formatAuditAction('ASSET_BULK_DELETE')).toBe('Assets deleted in bulk');
  });
  it('never returns the raw code for unknown actions', () => {
    expect(formatAuditAction('SOME_NEW_THING_DOING')).toBe('Some new thing doing');
    expect(formatAuditAction('')).toBe('');
  });
});
