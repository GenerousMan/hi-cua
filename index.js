import { activate } from './dist/bridge.js';

export default {
  manifest: {
    id: 'hi-cua',
    name: 'Computer use',
    version: '0.1.0',
    kind: 'extension',
    contractVersion: 1,
    implementation: 'experimental',
    description: 'Observe and operate connected devices through their native adapters.',
    capabilities: ['tools:register', 'hooks:listen', 'devices:invoke'],
  },
  create: activate,
};
