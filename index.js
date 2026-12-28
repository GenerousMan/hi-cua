import { activate } from './dist/bridge.js';

export default {
  manifest: {
    id: 'hi-cua',
    name: 'Computer use',
    version: '1.4.0',
    kind: 'extension',
    contractVersion: 1,
    implementation: 'implemented',
    description: 'Observe and operate connected devices through their native adapters.',
    capabilities: ['tools:register', 'hooks:listen', 'devices:invoke'],
  },
  create: activate,
};
