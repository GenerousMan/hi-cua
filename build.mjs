import { readdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

// Local trials install self-contained modules, without resolving node_modules.
const result = await build({
  entryPoints: ['bridge.mjs', 'mcp.mjs'],
  outdir: 'dist',
  splitting: true,
  chunkNames: 'shared',
  format: 'esm',
  platform: 'node',
  target: 'node22',
  bundle: true,
  minify: true,
  legalComments: 'inline',
  metafile: true,
});

const origins = new Set(
  Object.keys(result.metafile.inputs)
    .filter((file) => file.startsWith('node_modules/'))
    .map((file) =>
      file
        .split('/')
        .slice(0, file.startsWith('node_modules/@') ? 3 : 2)
        .join('/'),
    ),
);
const licenses = [];
for (const origin of origins) {
  const name = (await readdir(origin)).find((file) => /^licen[sc]e(\.md|\.txt)?$/i.test(file));
  if (!name) throw new Error('Missing license for ' + origin);
  licenses.push(origin.slice(13) + '\n' + (await readFile(origin + '/' + name, 'utf8')));
}
await writeFile('dist/THIRD_PARTY.txt', licenses.join('\n\n'));
