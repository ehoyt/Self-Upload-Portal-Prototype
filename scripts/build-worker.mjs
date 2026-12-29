import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { rolldown } from 'rolldown';

const web = 'dist';
const server = join(web, 'server');
const metadata = join(web, '.openai');
const files = (await readdir(web, { recursive: true })).filter((file) => /\.(?:html|js|css|xlsx)$/.test(file));
const assets = Object.fromEntries(await Promise.all(files.map(async (file) => [
  '/' + file,
  (await readFile(join(web, file))).toString('base64'),
])));
if (!assets['/index.html']) throw new Error('Missing built frontend entrypoint');

await Promise.all([mkdir(server, { recursive: true }), mkdir(metadata, { recursive: true })]);
const bundle = await rolldown({ input: 'worker/index.js', platform: 'browser' });
try {
  const { output } = await bundle.generate({ format: 'es', codeSplitting: false });
  if (output.length !== 1 || output[0].type !== 'chunk') throw new Error('Expected one Worker module');
  await Promise.all([
    writeFile(join(server, 'index.js'), 'const assets = ' + JSON.stringify(assets) + ';\n' + output[0].code),
    writeFile(join(metadata, 'hosting.json'), await readFile('.openai/hosting.json')),
  ]);
} finally {
  await bundle.close();
}
