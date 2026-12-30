import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');
const manifestPath = path.join(root, 'public/manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const version = manifest.version || '1.0.0';
const outputZip = path.join(root, `legenda-pt-br-chrome-extension-v${version}.zip`);

if (!fs.existsSync(distDir)) {
  console.error('dist/ não encontrado. Execute npm run build primeiro.');
  process.exit(1);
}

for (const entry of fs.readdirSync(root)) {
  if (entry.startsWith('legenda-pt-br-chrome-extension') && entry.endsWith('.zip')) {
    fs.rmSync(path.join(root, entry), { force: true });
  }
}

execFileSync('zip', ['-r', '-9', outputZip, '.'], {
  cwd: distDir,
  stdio: 'inherit',
});

const stats = fs.statSync(outputZip);
const sizeMb = (stats.size / (1024 * 1024)).toFixed(2);
console.log(`Pacote gerado: ${path.basename(outputZip)} (${sizeMb} MB)`);
