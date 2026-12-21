// Build: bundle TypeScript with esbuild into dist/, copy static files,
// and (with --package) zip dist/ into an installable .xpi.
import { build } from 'esbuild';
import { zipSync } from 'fflate';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const dist = 'dist';
const watch = process.argv.includes('--watch');
const pkg = process.argv.includes('--package');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
cpSync('static', dist, { recursive: true });

const options = {
  entryPoints: { background: 'src/background.ts', manager: 'src/manager.ts' },
  outdir: dist,
  bundle: true,
  format: 'iife',
  target: 'firefox128',
  sourcemap: watch ? 'inline' : false,
  logLevel: 'info',
};

if (watch) {
  const { context } = await import('esbuild');
  const ctx = await context(options);
  await ctx.watch();
  console.log('Watching… (static/ is copied once; restart after changing it)');
} else {
  await build(options);
}

if (pkg) {
  const { version } = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
  const files = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else files[relative(dist, full).split('\\').join('/')] = readFileSync(full);
    }
  };
  walk(dist);
  mkdirSync('web-ext-artifacts', { recursive: true });
  const out = join('web-ext-artifacts', `gmail-filter-manager-${version}.xpi`);
  writeFileSync(out, zipSync(files, { level: 9 }));
  console.log(`Packaged ${out}`);
}
