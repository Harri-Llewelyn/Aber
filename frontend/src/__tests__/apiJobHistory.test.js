import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The Capture page's History reads finished jobs from the top, as many as it has shown, through the
 * view of each kind (0347), newest first or in the order a sortable header asks for. Show more asks
 * again for more, so any order pages without a cursor.
 */

const calls = vi.hoisted(() => ({ log: [], answer: { data: [], error: null, count: 0 } }));

vi.mock('../lib/supabaseClient', () => {
  const builder = (table) => {
    const query = {
      then: (resolve, reject) => Promise.resolve(calls.answer).then(resolve, reject)
    };
    for (const method of ['select', 'in', 'eq', 'or', 'order', 'limit']) {
      query[method] = (...args) => {
        calls.log.push([method, ...args]);
        return query;
      };
    }
    calls.log.push(['from', table]);
    return query;
  };
  return {
    SUPABASE_URL: 'http://stack.test',
    SUPABASE_GATEWAY_KEY: 'sb_publishable_test',
    supabase: { from: vi.fn(builder), rpc: vi.fn(), auth: { getSession: vi.fn() } }
  };
});

import { api } from '../api';

const ID = '00000000-0000-4000-8000-0000000000aa';
const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: `row-${i}` }));

beforeEach(() => {
  calls.log.length = 0;
  calls.answer = { data: [], error: null, count: 0 };
});

describe('jobHistory', () => {
  it('reads one more than the page, newest first, finished jobs only, with the count', async () => {
    calls.answer = { data: rows(21), error: null, count: 57 };
    const page = await api.jobHistory('capture', { limit: 20 });
    expect(page.rows).toHaveLength(20);
    expect(page).toMatchObject({ total: 57, more: true });
    expect(calls.log).toEqual([
      ['from', 'capture_job_list'],
      ['select', '*', { count: 'exact' }],
      ['in', 'status', ['COMPLETED', 'FAILED', 'CANCELLED']],
      ['order', 'created_at', { ascending: false }],
      ['order', 'id', { ascending: false }],
      ['limit', 21]
    ]);
  });

  it('reads more from the top for Show more, never from a cursor or an offset', async () => {
    calls.answer = { data: rows(40), error: null, count: 40 };
    const page = await api.jobHistory('playback', { limit: 40 });
    expect(page).toMatchObject({ total: 40, more: false });
    expect(page.rows).toHaveLength(40);
    expect(calls.log[0]).toEqual(['from', 'playback_job_list']);
    expect(calls.log).toContainEqual(['limit', 41]);
    expect(calls.log.some(([method]) => method === 'or' || method === 'range')).toBe(false);
  });

  it('reads one job alone by its id, among the finished ones, and the count says whether it is there', async () => {
    calls.answer = { data: [{ id: ID }], error: null, count: 1 };
    const page = await api.jobHistory('playback', { job: ID, limit: 1 });
    expect(page).toEqual({ rows: [{ id: ID }], total: 1, more: false });
    expect(calls.log).toEqual([
      ['from', 'playback_job_list'],
      ['select', '*', { count: 'exact' }],
      ['in', 'status', ['COMPLETED', 'FAILED', 'CANCELLED']],
      ['eq', 'id', ID],
      ['order', 'created_at', { ascending: false }],
      ['order', 'id', { ascending: false }],
      ['limit', 2]
    ]);
  });

  it('reads nothing for an id that is not one, rather than writing it into the filter', async () => {
    for (const job of ['not-a-job', `${ID},status.eq.PENDING`, '']) {
      expect(await api.jobHistory('capture', { job })).toEqual({ rows: [], total: 0, more: false });
    }
    expect(calls.log).toEqual([]);
  });

  it('says which history could not be read', async () => {
    calls.answer = { data: null, error: { message: '' }, count: null };
    await expect(api.jobHistory('playback')).rejects.toThrow('Could not read the playback history');
  });
});
