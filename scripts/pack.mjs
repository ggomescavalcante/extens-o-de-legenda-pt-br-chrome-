import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');
const outputZip = path.join(root, 'legenda-pt-br-chrome-extension.zip');

if (!fs.existsSync(distDir)) {
  console.error('dist/ não encontrado. Execute npm run build primeiro.');
  process.exit(1);
}

fs.rmSync(outputZip, { force: true });

execFileSync('zip', ['-r', '-9', outputZip, '.'], {
  cwd: distDir,
  stdio: 'inherit',
});

const stats = fs.statSync(outputZip);
const sizeMb = (stats.size / (1024 * 1024)).toFixed(2);
console.log(`Pacote gerado: ${path.basename(outputZip)} (${sizeMb} MB)`);
