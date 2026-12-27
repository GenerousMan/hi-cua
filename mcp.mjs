import { Server } from '@modelcontextprotocol/server';
import { createSession, tools } from './service.mjs';
import pkg from './package.json' with { type: 'json' };

export function createCuaServer(devices, signal) {
  signal.throwIfAborted();
  const session = createSession(devices);
  const server = new Server(
    { name: 'hi-cua', version: pkg.version },
    { capabilities: { tools: {} } },
  );
  const close = () => server.close().catch((error) => server.onerror?.(error));
  signal.addEventListener('abort', close, { once: true });
  server.onclose = () => {
    signal.removeEventListener('abort', close);
    session.release().catch((error) => server.onerror?.(error));
  };

  server.setRequestHandler('tools/list', async () => ({ tools }));
  server.setRequestHandler('tools/call', async ({ params }, { mcpReq }) => {
    const { image, ...data } = await session.invoke(
      params.name,
      params.arguments ?? {},
      AbortSignal.any([signal, mcpReq.signal]),
    );
    return {
      isError: !data.ok,
      content: [
        { type: 'text', text: JSON.stringify(data) },
        ...(image ? [{ type: 'image', ...image }] : []),
      ],
    };
  });
  return server;
}
