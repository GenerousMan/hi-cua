import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import test from 'node:test';
import { activate } from './bridge.mjs';
import { tools } from './service.mjs';
import { createCuaServer } from './mcp.mjs';

const mac = { id: 'mac', name: 'Mac', platform: 'macos' };
const phone = { id: 'android', name: 'Phone', platform: 'android' };
const window = { deviceId: mac.id, appId: 'example.app', windowId: 7 };
const image = {
  mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
};
function adapter() {
  return {
    calls: [],
    list: async () => [mac, phone],
    async invoke(id, action) {
      this.calls.push([id, action]);
      if (action.type === 'status') return { ok: true, accessibility: true };
      if (action.type === 'observe')
        return {
          ok: true,
          tree: 'Card',
          width: 32,
          height: 16,
          image,
          screenshotPath: '/untrusted/device/path',
          observationId: 'from-device',
        };
      return { ok: true };
    },
  };
}

async function mcp(t, devices) {
  const server = createCuaServer(devices, new AbortController().signal);
  const client = new Client({ name: 'contract-test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(() => Promise.all([client.close(), server.close()]));
  await server.connect(a);
  await client.connect(b);
  assert.deepEqual(
    (await client.listTools()).tools.map((t) => t.name),
    tools.map((t) => t.name),
  );
  return async (tool, args = {}) => {
    const response = await client.callTool({ name: 'cua_' + tool, arguments: args });
    const data = JSON.parse(response.content[0].text);
    if (data.ok && (tool === 'observe' || tool === 'act'))
      assert.deepEqual(response.content[1], { type: 'image', ...image });
    return data;
  };
}

test('MCP discovery, image transport, window binding and switching between devices', async (t) => {
  const devices = adapter();
  const call = await mcp(t, devices);
  assert.equal((await call('observe', window)).error, 'unknown_device');
  assert.deepEqual(
    (await call('devices')).devices.map((d) => d.deviceId),
    ['mac', 'android'],
  );
  assert.equal(
    (await call('open', { deviceId: 'mac', appId: 'example.app' })).error,
    'unsupported_action',
  );
  const frame = await call('observe', window);
  assert.equal(frame.screenshotPath, undefined);
  assert.notEqual(frame.observationId, 'from-device');
  const click = { observationId: frame.observationId, x: 2, y: 3 };
  assert.equal((await call('click', { ...click, deviceId: phone.id })).error, 'invalid_arguments');
  assert.equal((await call('click', { ...click, y: 16 })).error, 'point_out_of_bounds');
  assert.equal((await call('click', click)).ok, true);
  assert.deepEqual(devices.calls.at(-1), [
    mac.id,
    { type: 'click', appId: window.appId, windowId: 7, x: 2, y: 3 },
  ]);
  assert.equal((await call('click', click)).error, 'observe_again');
  const { observationId } = await call('observe', { ...window, windowId: 8 });
  const key = { observationId, key: 'l', modifiers: ['cmd'] };
  assert.equal((await call('key', key)).ok, true);
  assert.deepEqual(devices.calls.at(-1), [
    mac.id,
    { type: 'key', appId: window.appId, windowId: 8, key: 'l', modifiers: ['cmd'] },
  ]);
  assert.equal((await call('key', key)).error, 'observe_again');
  assert.equal((await call('click', click)).error, 'observe_again');
  const app = { deviceId: phone.id, appId: window.appId };
  await call('open', app);
  assert.deepEqual(devices.calls.slice(-2), [
    [mac.id, { type: 'release' }],
    [phone.id, { type: 'open', appId: window.appId }],
  ]);
  const next = await call('observe', { ...app, windowId: 7 });
  assert.equal((await call('click', click)).error, 'observe_again');
  assert.equal((await call('type', { observationId: next.observationId, text: 'hello' })).ok, true);
  assert.deepEqual(devices.calls.at(-1), [
    phone.id,
    { type: 'type', appId: window.appId, windowId: 7, text: 'hello' },
  ]);
  devices.list = async () => [{ ...phone, id: 'reconnected' }];
  await call('devices');
  assert.equal(
    (await call('key', { observationId: next.observationId, key: 'enter' })).error,
    'observe_again',
  );
});

test('MCP validates a sequence before input and returns one new observation', async (t) => {
  const devices = adapter();
  const call = await mcp(t, devices);
  await call('devices');
  const { observationId } = await call('observe', window);
  const actions = [
    { type: 'click', x: 2, y: 3 },
    { type: 'type', text: 'hello' },
    { type: 'key', key: 'enter' },
    { type: 'long_press', x: 7, y: 1, durationMs: 750 },
    { type: 'double_click', x: 10, y: 4 },
    { type: 'swipe', fromX: 1, fromY: 12, toX: 1, toY: 2 },
    { type: 'drag', fromX: 1, fromY: 2, toX: 18, toY: 2, durationMs: 300 },
  ];
  const start = devices.calls.length;
  const act = (steps) => call('act', { observationId, actions: steps });
  assert.equal(
    (await act([...actions, { ...actions[0], windowId: 8 }])).error,
    'invalid_arguments',
  );
  assert.equal((await act([...actions, { ...actions[0], y: 16 }])).error, 'point_out_of_bounds');
  const drag = actions.at(-1);
  const swipe = actions.at(-2);
  assert.deepEqual(await act([...actions, { ...swipe, durationMs: 500 }]), {
    ok: false,
    error: 'unsupported_action',
    completedActions: 0,
  });
  assert.equal((await act([...actions, { ...drag, toX: 32 }])).error, 'point_out_of_bounds');
  assert.equal((await act([...actions, { ...drag, toX: drag.fromX }])).error, 'invalid_arguments');
  assert.equal(
    (await call('long_press', { observationId, x: 1, y: 2, durationMs: 0 })).error,
    'invalid_arguments',
  );
  assert.equal(
    (await act([...actions, { type: 'type', text: 'a\nb' }])).error,
    'invalid_arguments',
  );
  assert.equal(devices.calls.length, start);
  const result = await act(actions);
  assert.equal(result.completedActions, actions.length);
  assert.equal(result.tree, 'Card');
  assert.notEqual(result.observationId, observationId);
  assert.deepEqual(
    devices.calls.slice(start),
    [...actions, { type: 'observe' }].map((step) => [
      mac.id,
      { ...step, appId: window.appId, windowId: window.windowId },
    ]),
  );
  assert.equal((await act(actions)).error, 'observe_again');
  assert.equal((await call('click', { observationId: result.observationId, x: 1, y: 1 })).ok, true);
});

test('mobile swipes accept movement durations alone and in a sequence', async (t) => {
  const devices = adapter();
  const call = await mcp(t, devices);
  await call('devices');
  const target = { ...window, deviceId: phone.id };
  const { observationId } = await call('observe', target);
  const swipe = { fromX: 2, fromY: 8, toX: 3, toY: 1, durationMs: 500 };
  assert.equal(
    (await call('swipe', { ...swipe, observationId, durationMs: 99 })).error,
    'invalid_arguments',
  );
  assert.equal((await call('swipe', { ...swipe, observationId })).ok, true);
  const next = await call('observe', target);
  const actions = [{ ...swipe, type: 'swipe', durationMs: 900 }];
  assert.equal(
    (await call('act', { observationId: next.observationId, actions })).completedActions,
    1,
  );
  assert.deepEqual(
    devices.calls.filter(([, a]) => a.type === 'swipe').map(([, a]) => a.durationMs),
    [500, 900],
  );
});

test('mobile screen observations follow the foreground after input and bind to its actual window', async (t) => {
  const devices = adapter();
  const call = await mcp(t, devices);
  const invoke = devices.invoke.bind(devices);
  const screen = { deviceId: phone.id };
  const launcher = { appId: 'launcher', windowId: 0, width: 32, height: 16 };
  const dialog = { appId: 'confirmation', windowId: 9, width: 16, height: 32 };
  let active = launcher;
  devices.invoke = async (id, action) => {
    const reply = await invoke(id, action);
    if (action.type === 'windows') return { ok: true, windows: [{ ...active, path: 'ignored' }] };
    if (action.type === 'observe') return { ...reply, ...active };
    if (action.type === 'click') active = dialog;
    return reply;
  };
  await call('devices');
  assert.deepEqual(await call('windows', screen), { ok: true, windows: [launcher] });
  assert.deepEqual(devices.calls.at(-2), [phone.id, { type: 'windows' }]);
  const before = await call('observe', screen);
  assert.equal(before.appId, launcher.appId);
  assert.equal(before.windowId, 0);
  const click = { type: 'click', x: 24, y: 4 };
  const after = await call('act', { observationId: before.observationId, actions: [click] });
  assert.equal(after.completedActions, 1);
  assert.equal(after.appId, dialog.appId);
  assert.equal(after.windowId, dialog.windowId);
  assert.deepEqual(devices.calls.slice(-3), [
    [phone.id, { type: 'observe' }],
    [phone.id, { ...click, appId: launcher.appId, windowId: 0 }],
    [phone.id, { type: 'observe' }],
  ]);
  const tap = { observationId: after.observationId, x: 2, y: 24 };
  assert.equal((await call('click', { ...tap, x: 16 })).error, 'point_out_of_bounds');
  assert.ok((await call('click', tap)).ok);
  assert.deepEqual(devices.calls.at(-1), [
    phone.id,
    { type: 'click', appId: dialog.appId, windowId: 9, x: 2, y: 24 },
  ]);
});

test('untargeted observation requires a mobile device and a complete frame identity', async (t) => {
  const devices = adapter();
  const call = await mcp(t, devices);
  await call('devices');
  const screen = { deviceId: phone.id };
  const start = devices.calls.length;
  for (const args of [
    { deviceId: mac.id },
    { ...window, windowId: 0 },
    { ...screen, appId: 'app' },
    { ...screen, windowId: 1 },
  ])
    assert.equal((await call('observe', args)).error, 'invalid_arguments');
  assert.equal((await call('windows', { deviceId: mac.id })).error, 'invalid_arguments');
  assert.equal(devices.calls.length, start);
  assert.equal((await call('observe', screen)).error, 'invalid_device_reply');
  assert.deepEqual(devices.calls.at(-1), [phone.id, { type: 'release' }]);
  const invoke = devices.invoke.bind(devices);
  devices.invoke = async (id, action) => ({
    ...(await invoke(id, action)),
    appId: 'actual.app',
    windowId: 0,
  });
  const target = { ...window, ...screen };
  assert.equal((await call('observe', target)).error, 'invalid_device_reply');
  const frame = await call('observe', { ...target, appId: 'actual.app' });
  assert.ok((await call('key', { observationId: frame.observationId, key: 'enter' })).ok);
  assert.deepEqual(devices.calls.at(-1), [
    phone.id,
    { type: 'key', key: 'enter', appId: 'actual.app', windowId: 0 },
  ]);
});

test('global keys need no window, respect platform support and can only end a sequence', async (t) => {
  const devices = adapter();
  const ios = { id: 'ios', platform: 'ios', name: 'Simulator' };
  devices.list = async () => [mac, phone, ios];
  const call = await mcp(t, devices);
  const invoke = devices.invoke.bind(devices);
  devices.invoke = async (id, action) => {
    const reply = await invoke(id, action);
    if (action.type === 'observe' && !action.appId)
      return { ...reply, appId: 'launcher', windowId: 12 };
    return reply;
  };
  await call('devices');
  const screen = { deviceId: phone.id };
  const start = devices.calls.length;
  for (const args of [
    { key: 'home' },
    { ...screen, key: 'enter' },
    { ...screen, key: 'home', observationId: 'stale' },
    { ...screen, key: 'home', modifiers: ['cmd'] },
    { deviceId: mac.id, key: 'home' },
    { deviceId: ios.id, key: 'recents' },
  ])
    assert.equal((await call('key', args)).ok, false);
  assert.equal(devices.calls.length, start);
  for (const [deviceId, key] of [
    [ios.id, 'home'],
    [phone.id, 'back'],
    [phone.id, 'recents'],
  ]) {
    assert.ok((await call('key', { deviceId, key })).ok);
    assert.deepEqual(devices.calls.at(-1), [deviceId, { type: 'key', key }]);
  }
  const { observationId } = await call('observe', { ...window, ...screen });
  const click = { type: 'click', x: 1, y: 2 };
  const home = { type: 'key', key: 'home' };
  const act = (actions) => call('act', { observationId, actions });
  const before = devices.calls.length;
  assert.equal((await act([click, home, click])).error, 'invalid_arguments');
  assert.equal(devices.calls.length, before);
  assert.equal((await act([click, home])).appId, 'launcher');
  assert.deepEqual(devices.calls.slice(-2), [
    [phone.id, home],
    [phone.id, { type: 'observe' }],
  ]);
  const frame = await call('observe', window);
  assert.ok((await call('key', { observationId: frame.observationId, key: 'home' })).ok);
  assert.deepEqual(devices.calls.at(-1), [mac.id, { ...home, appId: window.appId, windowId: 7 }]);
});

test('a lost response prevents replay with the previous image', async (t) => {
  const devices = adapter();
  const call = await mcp(t, devices);
  await call('devices');
  const { observationId } = await call('observe', window);
  let attempts = 0;
  devices.invoke = async (id, action) => {
    if (action.type === 'release') return { ok: true };
    attempts++;
    throw new Error('disconnected');
  };
  const key = { observationId, key: 'enter' };
  assert.equal((await call('key', key)).outcome, 'unknown');
  assert.equal((await call('key', key)).error, 'observe_again');
  assert.equal(attempts, 1);
});

async function extension(t, devices) {
  const handlers = new Map();
  let event;
  await activate({
    devices,
    signal: new AbortController().signal,
    hooks: {
      on: (topic, callback) => {
        assert.equal(topic, 'conversation');
        event = callback;
      },
    },
    resources: { defer: (cleanup) => t.after(cleanup) },
    tools: { register: (tool, handler) => handlers.set(tool.name, handler) },
  });
  return {
    call: (name, input = {}, runId = 'turn', extra) =>
      handlers.get('cua_' + name)({
        runId,
        origin:
          extra === null
            ? undefined
            : {
                runId,
                conversationId: 'c',
                trigger: { kind: 'human', messageId: 'm' },
                ...extra,
              },
        input,
      }),
    end: (state, runId = 'turn') => event({ type: 'turn.updated', turn: { runId, state } }),
  };
}

test('an Android preview follows its chat turn through takeover and handback', async (t) => {
  const devices = adapter();
  const base = devices.invoke.bind(devices);
  const { call, end } = await extension(t, devices);
  let probes = 0;
  let taps = 0;
  let manual = false;
  devices.invoke = async (id, action) => {
    const reply = await base(id, action);
    if (action.type === 'status') {
      if (++probes === 1) throw new Error('Status timeout');
      const status = { ...reply, runPreview: true, manual };
      manual = false;
      return status;
    }
    if (action.type === 'apps') return { ...reply, apps: [] };
    if (action.type === 'click' && ++taps === 2) {
      manual = true;
      return { ok: false, error: 'manual_control' };
    }
    return reply;
  };
  const target = { ...window, deviceId: phone.id };
  const tap = { type: 'click', x: 1, y: 2 };
  assert.equal((await call('devices')).devices[1].status, 'unknown');
  await call('apps', { deviceId: phone.id });
  assert.deepEqual(devices.calls.slice(-2), [
    [phone.id, { type: 'apps' }],
    [phone.id, { type: 'release' }],
  ]);
  await call('devices', {}, 'other');
  await call('open', { deviceId: phone.id, appId: target.appId });
  await call('apps', { deviceId: phone.id });
  assert.equal((await call('observe', target, 'other')).error, 'device_busy');
  const { observationId } = await call('observe', target);
  const result = await call('act', { observationId, actions: [tap, tap, tap] });
  assert.equal(result.error, 'observe_again');
  assert.match(result.hint, /cua_observe/);
  assert.equal(result.completedActions, 1);
  assert.equal(taps, 2);
  assert.equal((await call('click', { observationId, x: 1, y: 2 })).error, 'observe_again');
  const fresh = await call('observe', target);
  assert.ok((await call('click', { observationId: fresh.observationId, x: 1, y: 2 })).ok);
  await end('succeeded');
  assert.deepEqual(
    devices.calls.slice(-10).map(([, { type, runId }]) => [type, runId]),
    [
      'open',
      'apps',
      'observe',
      'click',
      'click',
      'status',
      'status',
      'observe',
      'click',
      'release',
    ].map((type) => [type, type === 'apps' || type === 'status' ? undefined : 'turn']),
  );
});

test('Android preview cleanup covers switching devices, idle timeout and errors', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const devices = adapter();
  const base = devices.invoke.bind(devices);
  devices.invoke = async (id, action) => {
    const reply = await base(id, action);
    if (action.type === 'status') return { ...reply, runPreview: true };
    if (action.type === 'key') return { ok: false, error: 'locked' };
    return reply;
  };
  const { call } = await extension(t, devices);
  const app = { deviceId: phone.id, appId: window.appId };
  const release = [phone.id, { type: 'release', runId: 'turn' }];
  await call('devices');
  await call('open', app);
  await call('observe', window);
  assert.deepEqual(devices.calls.at(-2), release);
  await call('open', app);
  const count = devices.calls.length;
  t.mock.timers.tick(90000);
  await new Promise(setImmediate);
  assert.deepEqual(devices.calls.slice(count), [release]);
  await call('devices');
  await call('open', app);
  assert.equal((await call('key', { deviceId: phone.id, key: 'back' })).error, 'locked');
  assert.deepEqual(devices.calls.at(-1), release);
});

test('a sequence stops on an uncertain input and distinguishes a failed final capture', async (t) => {
  const devices = adapter();
  const { call } = await extension(t, devices);
  const invoke = devices.invoke.bind(devices);
  await call('devices');
  const target = { ...window, deviceId: phone.id };
  const { observationId } = await call('observe', target);
  const click = { type: 'click', x: 2, y: 3 };
  let taps = 0;
  devices.invoke = async (id, action) => {
    if (action.type === 'click' && ++taps === 2)
      return { ok: false, error: 'device_action_failed' };
    return invoke(id, action);
  };
  assert.deepEqual(await call('act', { observationId, actions: [click, click, click] }), {
    ok: false,
    error: 'device_action_failed',
    completedActions: 1,
    outcome: 'unknown',
  });
  assert.equal(taps, 2);
  const next = await call('observe', target);
  devices.invoke = async (id, action) =>
    action.type === 'observe' ? { ok: false, error: 'capture_failed' } : invoke(id, action);
  assert.deepEqual(await call('act', { observationId: next.observationId, actions: [click] }), {
    ok: false,
    error: 'capture_failed',
    completedActions: 1,
  });
});

test('a focus change keeps the mobile session, invalidates the frame and exposes safe diagnostics', async (t) => {
  const devices = adapter();
  const { call } = await extension(t, devices);
  const invoke = devices.invoke.bind(devices);
  const screen = { deviceId: phone.id };
  const surface = { appId: 'launcher', windowId: 1, width: 32, height: 16 };
  let failure;
  devices.invoke = async (id, action) => {
    const reply = await invoke(id, action);
    if (action.type === 'open')
      return {
        ok: false,
        error: 'App did not receive focus',
        foregroundAppId: surface.appId,
        windows: [{ ...surface, title: 'untrusted' }],
        image,
        screenshotPath: '/untrusted',
      };
    if (failure && action.type === failure.type) return { ok: false, error: failure.error };
    if (action.type === 'observe') return { ...reply, ...surface };
    return reply;
  };
  await call('devices');
  await call('devices', {}, 'other');
  assert.deepEqual(await call('open', { ...screen, appId: 'target' }), {
    ok: false,
    error: 'App did not receive focus',
    foregroundAppId: surface.appId,
    windows: [surface],
  });
  assert.equal((await call('observe', screen, 'other')).error, 'device_busy');
  assert.ok((await call('key', { ...screen, key: 'recents' })).ok);
  const frame = await call('observe', screen);
  failure = { type: 'type', error: 'Foreground app changed' };
  const type = { observationId: frame.observationId, text: 'hello' };
  assert.equal((await call('type', type)).error, failure.error);
  assert.equal((await call('type', type)).error, 'observe_again');
  const { observationId } = await call('observe', screen);
  failure = { type: 'observe', error: 'Window not focused' };
  assert.deepEqual(await call('act', { observationId, actions: [{ type: 'key', key: 'enter' }] }), {
    ok: false,
    error: failure.error,
    completedActions: 1,
  });
  assert.equal(
    devices.calls.some(([, action]) => action.type === 'release'),
    false,
  );
  failure = { type: 'observe', error: 'locked' };
  assert.equal((await call('observe', screen)).error, 'locked');
  assert.deepEqual(devices.calls.at(-1), [phone.id, { type: 'release' }]);
  failure = undefined;
  assert.ok((await call('observe', screen, 'other')).ok);
});

test('discovery reports paired and unavailable devices without sending them commands', async (t) => {
  const devices = adapter();
  const { call } = await extension(t, devices);
  const statuses = ['ready', 'locked', 'accessibility_required', 'unknown', 'busy'];
  devices.list = async (options) => {
    assert.equal(options.includePaired, true);
    return [
      ...statuses.map((id) => ({ ...phone, id })),
      { ...phone, id: 'old', connected: false, online: false },
      { ...phone, id: 'sync', connected: false, online: true },
    ];
  };
  devices.invoke = async (id, action) => {
    devices.calls.push([id, action.type]);
    if (id === 'unknown') throw new Error('Disconnected');
    if (id === 'busy') throw Object.assign(new Error('Busy'), { code: 'conflict' });
    return { ok: true, accessibility: id !== 'accessibility_required', unlocked: id !== 'locked' };
  };
  const list = await call('devices', {}, 'turn', null);
  assert.deepEqual(
    list.devices.map((d) => d.status),
    [...statuses, 'offline', 'executor_unavailable'],
  );
  assert.equal((await call('apps', { deviceId: 'old' })).error, 'offline');
  assert.equal((await call('apps', { deviceId: 'sync' })).error, 'executor_unavailable');
  assert.deepEqual(
    devices.calls,
    statuses.map((id) => [id, 'status']),
  );
  const open = (deviceId) => call('open', { deviceId, appId: window.appId });
  assert.equal((await open('busy')).error, 'device_busy');
  assert.equal((await open('unknown')).error, 'device_unavailable');
  assert.deepEqual(devices.calls.slice(statuses.length), [
    ['busy', 'status'],
    ['unknown', 'status'],
  ]);
});

test('concurrent lookups in one run share one list and status probe', async (t) => {
  const devices = adapter();
  const { call } = await extension(t, devices);
  const pending = Promise.withResolvers();
  let count = 0;
  devices.list = async () => {
    count++;
    return pending.promise;
  };
  const first = call('devices');
  const second = call('devices');
  pending.resolve([phone]);
  assert.deepEqual(await first, await second);
  assert.equal(count, 1);
  assert.deepEqual(devices.calls, [[phone.id, { type: 'status' }]]);
  await call('devices');
  assert.equal(count, 2);
});

test('a failed action or standalone lookup leaves the phone free for the next run', async (t) => {
  const devices = adapter();
  const { call } = await extension(t, devices);
  const app = { deviceId: phone.id, appId: window.appId };
  const invoke = devices.invoke.bind(devices);
  let blocked = 'locked';
  devices.invoke = async (id, action) => {
    if (action.type === 'open' && blocked) return { ok: false, error: blocked };
    if (action.type === 'apps') return { ok: true, apps: [] };
    if (action.type === 'windows') return { ok: true, windows: [] };
    return invoke(id, action);
  };
  await call('devices');
  await call('devices', {}, 'other');
  assert.equal((await call('open', app)).error, blocked);
  assert.equal((await call('apps', { deviceId: phone.id }, 'other')).ok, true);
  assert.equal((await call('windows', app)).ok, true);
  blocked = 'accessibility_required';
  assert.equal((await call('open', app, 'other')).error, blocked);
  blocked = undefined;
  assert.equal((await call('open', app)).ok, true);
});

test('independent runs can discover and act on different devices with private frames', async (t) => {
  const devices = adapter();
  const { call, end } = await extension(t, devices);
  const background = { trigger: { kind: 'platform' }, backgroundTask: true };
  const list = await call('devices', {}, 'turn', background);
  assert.equal(list.devices[1].status, 'ready');
  const first = await call('observe', window, 'turn', background);
  assert.deepEqual(await readFile(first.screenshotPath), Buffer.from(image.data, 'base64'));
  assert.equal((await stat(first.screenshotPath)).mode & 0o077, 0);
  assert.equal((await call('devices', {}, 'other', { trigger: undefined })).ok, true);
  assert.equal((await call('observe', window, 'other')).error, 'device_busy');
  const other = await call('observe', { ...window, deviceId: phone.id }, 'other', {
    goalSession: true,
  });
  const last = await call('act', {
    observationId: first.observationId,
    actions: [
      { type: 'key', key: 'l', modifiers: ['cmd'] },
      { type: 'type', text: 'example.com' },
    ],
  });
  assert.equal(last.completedActions, 2);
  assert.equal(basename(first.screenshotPath), '1.png');
  assert.equal(basename(last.screenshotPath), '2.png');
  assert.equal(basename(other.screenshotPath), '1.png');
  assert.notEqual(dirname(first.screenshotPath), dirname(other.screenshotPath));
  assert.deepEqual(await readFile(last.screenshotPath), Buffer.from(image.data, 'base64'));
  await assert.rejects(stat(first.screenshotPath), { code: 'ENOENT' });
  await end('succeeded');
  await assert.rejects(stat(last.screenshotPath), { code: 'ENOENT' });
  assert.deepEqual(devices.calls.at(-1), [mac.id, { type: 'release' }]);
  assert.equal(
    (await call('click', { observationId: last.observationId, x: 1, y: 1 }, 'other')).error,
    'observe_again',
  );
  assert.equal(
    (await call('click', { observationId: other.observationId, x: 1, y: 1 }, 'other')).ok,
    true,
  );
  await end('cancelled', 'other');
  await assert.rejects(stat(other.screenshotPath), { code: 'ENOENT' });
});

test('cancelling during the final render wait skips capture and preserves acknowledged inputs', async (t) => {
  const devices = adapter();
  const { call, end } = await extension(t, devices);
  await call('devices');
  const { observationId } = await call('observe', window);
  const click = { type: 'click', x: 2, y: 3 };
  const pending = call('act', { observationId, actions: [click, click] });
  await new Promise(setImmediate);
  await end('cancelled');
  assert.deepEqual(await pending, { ok: false, error: 'turn_ended', completedActions: 2 });
  assert.deepEqual(
    devices.calls.slice(-3).map(([, action]) => action.type),
    ['click', 'click', 'release'],
  );
});

test('cancelling an in-flight turn aborts the adapter and releases the target', async (t) => {
  const devices = adapter();
  const started = Promise.withResolvers();
  const releasing = Promise.withResolvers();
  const { call, end } = await extension(t, devices);
  await call('devices');
  const invoke = devices.invoke.bind(devices);
  devices.invoke = async (id, action, signal) => {
    if (action.type === 'release') return releasing.promise;
    started.resolve(signal);
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    throw new Error('aborted');
  };
  const pending = call('observe', window);
  const signal = await started.promise;
  devices.list = async () => [mac];
  assert.equal((await call('devices', {}, 'other')).ok, true);
  assert.equal((await call('devices')).ok, true);
  const closing = end('cancelling');
  devices.invoke = invoke;
  assert.equal((await call('observe', window, 'other')).error, 'device_busy');
  releasing.resolve({ ok: true });
  await closing;
  assert.equal(signal.aborted, true);
  assert.equal((await pending).ok, false);
  assert.equal((await call('observe', window, 'other')).ok, true);
});
