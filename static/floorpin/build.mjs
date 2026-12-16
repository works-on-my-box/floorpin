// Сборка интерфейса: esbuild собирает src/index.jsx в build/main.js; html, стили и значок копируются как есть.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'build');
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(here, 'src', 'index.jsx')],
  outfile: join(out, 'main.js'),
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020'],
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'none',
  logLevel: 'warning',
});

for (const f of ['index.html', 'style.css', 'icon.svg']) copyFileSync(join(here, f), join(out, f));

for (const f of ['main.js', 'style.css']) console.log(`${f}: ${statSync(join(out, f)).size} bytes`);
