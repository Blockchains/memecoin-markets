// Builds web/wallet/app.js and web/wallet/app.css from wallet/src. Run: cd wallet && npm ci && npm run build
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'web', 'wallet');
await build({
  entryPoints: [path.join(here, 'src/meme/main.tsx')], bundle: true, minify: true, format: 'esm', target: 'es2020',
  outfile: path.join(out, 'app.js'), alias: { '@': path.join(here, 'src'), '@tanstack/react-start': path.join(here, 'src/meme/shims/react-start.ts') }, jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.SSR': 'false' },
  legalComments: 'none', logLevel: 'info',
});
execFileSync(path.join(here, 'node_modules/.bin/tailwindcss'), ['-i', path.join(here, 'src/meme/styles.css'), '-o', path.join(out, 'app.css'), '--minify'], { stdio: 'inherit', cwd: here });
