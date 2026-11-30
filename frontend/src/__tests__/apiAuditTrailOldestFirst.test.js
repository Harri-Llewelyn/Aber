import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The Audit Trail read in either order. Newest first goes through `audit_trail_page()` with a
 * `before_` cursor, as it always has. `order=oldest` goes through `audit_trail_page_ordered()`
 * (0348) with `p_oldest_first` and an `after_` cursor, sent as the function names it, and with every
 * filter the newest first read sends.
 */

const state = { rpc: [] };

vi.mock('../lib/supabaseClient', () => ({
  SUPABASE_URL: 'http://stack.test',
  SUPABASE_GATEWAY_KEY: 'sb_publishable_test',
  supabase: {
    rpc: vi.fn(async (name, args) => {
      state.rpc.push({ name, args });
      return { data: { events: [], total_matching: 0, next_cursor: null }, error: null };
    }),
  },
}));

const { api } = await import('../api');

const FILTERS = '&entity_type=DEVICE&action=UPDATE&class=operational&search=Pump&since=2026-05-01T00:00:00Z&counts=true';

beforeEach(() => { state.rpc = []; });

describe('the Audit Trail read, in either order', () => {
  it('reads newest first through audit_trail_page, with a before_ cursor', async () => {
    await api.get(`/api/v1/audit-trail?limit=200${FILTERS}&before_recorded_at=2026-05-01T00:03:00Z&before_id=41`);
    expect(state.rpc).toHaveLength(1);
    expect(state.rpc[0].name).toBe('audit_trail_page');
    expect(state.rpc[0].args).toMatchObject({ p_before_recorded_at: '2026-05-01T00:03:00Z', p_before_id: 41 });
    expect(state.rpc[0].args).not.toHaveProperty('p_oldest_first');
    expect(state.rpc[0].args).not.toHaveProperty('p_cursor_id');
  });

  it('reads oldest first through audit_trail_page_ordered, with the same filters and an after_ cursor', async () => {
    await api.get(`/api/v1/audit-trail?limit=200${FILTERS}`);
    const newest = state.rpc[0].args;
    await api.get(`/api/v1/audit-trail?limit=200${FILTERS}&order=oldest&after_recorded_at=2026-05-01T00:03:00Z&after_id=41`);
    expect(state.rpc[1].name).toBe('audit_trail_page_ordered');
    const { p_oldest_first: oldest, p_cursor_recorded_at: at, p_cursor_id: id, ...rest } = state.rpc[1].args;
    expect(oldest).toBe(true);
    expect(at).toBe('2026-05-01T00:03:00Z');
    // A number: p_cursor_id is bigint, and the row comparison needs one.
    expect(id).toBe(41);
    expect(rest).toEqual(newest);
    expect(state.rpc[1].args).not.toHaveProperty('p_before_id');
  });

  it('sends no cursor oldest first without one, and ignores a before_ cursor there', async () => {
    await api.get('/api/v1/audit-trail?limit=200&order=oldest&before_recorded_at=2026-05-01T00:03:00Z&before_id=41');
    expect(state.rpc[0].name).toBe('audit_trail_page_ordered');
    expect(state.rpc[0].args).not.toHaveProperty('p_cursor_recorded_at');
    expect(state.rpc[0].args).not.toHaveProperty('p_cursor_id');
  });

  it('ignores an after_ cursor newest first', async () => {
    await api.get('/api/v1/audit-trail?limit=200&after_recorded_at=2026-05-01T00:03:00Z&after_id=41');
    expect(state.rpc[0].name).toBe('audit_trail_page');
    expect(state.rpc[0].args).not.toHaveProperty('p_before_id');
  });
});
