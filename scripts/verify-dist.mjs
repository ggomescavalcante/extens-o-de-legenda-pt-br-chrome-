import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../dist');

const errors = [];
function assert(cond, msg) {
  if (!cond) errors.push(msg);
}

const manifestPath = path.join(distDir, 'manifest.json');
assert(fs.existsSync(manifestPath), 'dist/manifest.json não encontrado');

if (fs.existsSync(manifestPath)) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert(manifest.manifest_version === 3, `manifest_version deve ser 3, obtido ${manifest.manifest_version}`);

  const csp = manifest.content_security_policy?.extension_pages ?? '';
  assert(
    csp.includes("'wasm-unsafe-eval'"),
    `CSP extension_pages deve incluir 'wasm-unsafe-eval', obtido: ${csp}`,
  );

  for (const perm of ['tabCapture', 'offscreen', 'activeTab', 'scripting', 'storage']) {
    assert(
      Array.isArray(manifest.permissions) && manifest.permissions.includes(perm),
      `Permissão obrigatória ausente no manifest: ${perm}`,
    );
  }

  const requiredFiles = [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    manifest.options_page,
    'offscreen.html',
    'whisper-worker.js',
    'audio-processor.js',
    ...(manifest.content_scripts ?? []).flatMap((cs) => cs.js ?? []),
    ...Object.values(manifest.icons ?? {}),
  ].filter(Boolean);

  for (const rel of new Set(requiredFiles)) {
    const abs = path.join(distDir, rel);
    assert(fs.existsSync(abs), `Arquivo referenciado ausente em dist/: ${rel}`);
  }

  // Validate PNG signatures for icons
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  for (const iconRel of Object.values(manifest.icons ?? {})) {
    const abs = path.join(distDir, iconRel);
    if (fs.existsSync(abs)) {
      const buf = fs.readFileSync(abs);
      assert(buf.length >= 24 && buf.subarray(0, 8).equals(pngSig), `Ícone inválido (assinatura PNG): ${iconRel}`);
    }
  }
}

// Ensure content.js and audio-processor.js are classic scripts (no top-level ESM import/export)
for (const classicFile of ['content.js', 'audio-processor.js']) {
  const abs = path.join(distDir, classicFile);
  if (fs.existsSync(abs)) {
    const src = fs.readFileSync(abs, 'utf8').trim();
    assert(
      !/^\s*(import\s|export\s)/m.test(src),
      `${classicFile} não deve conter import/export de ES module no nível superior`,
    );
    assert(
      !/\bexport\s*\{/.test(src),
      `${classicFile} não deve conter bloco export { ... }`,
    );
    assert(src.length > 50, `${classicFile} parece vazio (${src.length} bytes)`);
  }
}

// Ensure dist/ort/ has Chrome's required asyncify pair and zero duplicate .wasm in dist/assets/
const ortDir = path.join(distDir, 'ort');
assert(fs.existsSync(ortDir), 'dist/ort/ não encontrado');
if (fs.existsSync(ortDir)) {
  const ortFiles = fs.readdirSync(ortDir);
  const wasmFiles = ortFiles.filter((f) => f.endsWith('.wasm'));
  const mjsFiles = ortFiles.filter((f) => f.endsWith('.mjs'));
  assert(
    ortFiles.includes('ort-wasm-simd-threaded.asyncify.wasm'),
    'dist/ort/ort-wasm-simd-threaded.asyncify.wasm ausente',
  );
  assert(
    ortFiles.includes('ort-wasm-simd-threaded.asyncify.mjs'),
    'dist/ort/ort-wasm-simd-threaded.asyncify.mjs ausente',
  );
  assert(wasmFiles.length === 1, `Esperado exatamente 1 arquivo .wasm em dist/ort/, encontrado: ${wasmFiles.join(', ')}`);
  assert(mjsFiles.length === 1, `Esperado exatamente 1 arquivo .mjs em dist/ort/, encontrado: ${mjsFiles.join(', ')}`);
  console.log(`ORT assets verified: ${wasmFiles.length} .wasm, ${mjsFiles.length} .mjs (${ortFiles.join(', ')})`);
}

const assetsDir = path.join(distDir, 'assets');
if (fs.existsSync(assetsDir)) {
  const assetWasm = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.wasm'));
  assert(
    assetWasm.length === 0,
    `Duplicação detectada: dist/assets/ não deve conter arquivos .wasm (${assetWasm.join(', ')})`,
  );
}

const workerPath = path.join(distDir, 'whisper-worker.js');
if (fs.existsSync(workerPath)) {
  const workerSrc = fs.readFileSync(workerPath, 'utf8');
  assert(
    !/assets\/ort-wasm[^"'`]*\.wasm/.test(workerSrc),
    'whisper-worker.js ainda referencia um .wasm com hash em assets/',
  );
  assert(
    workerSrc.includes('ort/ort-wasm-simd-threaded.asyncify.wasm'),
    'whisper-worker.js não referencia ort/ort-wasm-simd-threaded.asyncify.wasm',
  );
}

if (errors.length > 0) {
  console.error('Verificação de dist/ falhou:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log('dist/ verificado com sucesso! Todos os artefatos MV3 estão íntegros.');
