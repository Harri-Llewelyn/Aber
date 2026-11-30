import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `/api/v1/sparkplug-topics`: every device's row of device_sparkplug_topics (0346), which the Devices
 * drawer shows as the Sparkplug Topic Path. The topic is the view's, never built here.
 */

const calls = vi.hoisted(() => ({ from: [], select: [], answer: { data: [], error: null } }));

vi.mock('../lib/supabaseClient', () => ({
  SUPABASE_URL: 'http://stack.test',
  SUPABASE_GATEWAY_KEY: 'sb_publishable_test',
  supabase: {
    auth: { getSession: vi.fn() },
    from: vi.fn((table) => {
      calls.from.push(table);
      return { select: vi.fn((columns) => { calls.select.push(columns); return Promise.resolve(calls.answer); }) };
    })
  }
}));

import { api } from '../api';

beforeEach(() => {
  calls.from.length = 0;
  calls.select.length = 0;
  calls.answer = { data: [], error: null };
});

describe('the devices\' Sparkplug topics through the API layer', () => {
  it('reads the view, with the topic and its parts', async () => {
    const row = {
      device_id: 'dev-1', group_id: 'Wales', edge_node_id: 'gwy1', topic_device_id: 'dev1',
      ddata_topic: 'spBv1.0/Wales/DDATA/gwy1/dev1'
    };
    calls.answer = { data: [row], error: null };
    await expect(api.get('/api/v1/sparkplug-topics')).resolves.toEqual([row]);
    expect(calls.from).toEqual(['device_sparkplug_topics']);
    expect(calls.select).toEqual(['device_id, group_id, edge_node_id, topic_device_id, ddata_topic']);
  });

  it('answers an empty list for no rows, and throws what the read refused', async () => {
    calls.answer = { data: null, error: null };
    await expect(api.get('/api/v1/sparkplug-topics')).resolves.toEqual([]);
    calls.answer = { data: null, error: new Error('permission denied for view device_sparkplug_topics') };
    await expect(api.get('/api/v1/sparkplug-topics')).rejects.toThrow(/permission denied/);
  });
});
