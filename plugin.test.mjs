import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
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
    if (data.ok && tool === 'observe')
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
  assert.deepEqual(devices.calls[1], [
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

test('a lost response prevents replay with the previous image', async (t) => {
  const devices = adapter();
  const call = await mcp(t, devices);
  await call('devices');
  const { observationId } = await call('observe', window);
  let attempts = 0;
  devices.invoke = async () => {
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
        origin: {
          runId,
          conversationId: 'c',
          trigger: { kind: 'human', messageId: 'm' },
          ...extra,
        },
        input,
      }),
    end: (state) => event({ type: 'turn.updated', turn: { runId: 'turn', state } }),
  };
}

test('the JSON bridge owns a private image for only the active turn', async (t) => {
  const devices = adapter();
  const { call, end } = await extension(t, devices);
  assert.equal(
    (await call('devices', {}, 'turn', { backgroundTask: true })).error,
    'interactive_chat_required',
  );
  assert.equal(
    (await call('devices', {}, 'turn', { trigger: undefined })).error,
    'interactive_chat_required',
  );
  await call('devices');
  const first = await call('observe', window);
  assert.deepEqual(await readFile(first.screenshotPath), Buffer.from(image.data, 'base64'));
  assert.equal((await stat(first.screenshotPath)).mode & 0o077, 0);
  assert.equal((await call('devices', {}, 'other')).error, 'device_busy');
  const last = await call('observe', window);
  await assert.rejects(stat(first.screenshotPath), { code: 'ENOENT' });
  await end('succeeded');
  await assert.rejects(stat(last.screenshotPath), { code: 'ENOENT' });
  assert.deepEqual(devices.calls.at(-1), [mac.id, { type: 'release' }]);
  assert.equal(
    (await call('click', { observationId: last.observationId, x: 1, y: 1 }, 'other')).error,
    'observe_again',
  );
});

test('cancelling an in-flight turn aborts the adapter and releases the target', async (t) => {
  const devices = adapter();
  const started = Promise.withResolvers();
  const { call, end } = await extension(t, devices);
  await call('devices');
  devices.invoke = async (id, action, signal) => {
    if (action.type === 'release') return { ok: true };
    started.resolve(signal);
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    throw new Error('aborted');
  };
  const pending = call('observe', window);
  const signal = await started.promise;
  await end('cancelling');
  assert.equal(signal.aborted, true);
  assert.equal((await pending).ok, false);
});
