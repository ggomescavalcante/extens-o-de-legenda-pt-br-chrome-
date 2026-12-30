import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');

function copyDirContents(srcDir, dstDir, filterFn) {
  if (!fs.existsSync(srcDir)) return 0;
  fs.mkdirSync(dstDir, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (filterFn && !filterFn(entry.name)) continue;
    fs.copyFileSync(path.join(srcDir, entry.name), path.join(dstDir, entry.name));
    count++;
  }
  return count;
}

async function run() {
  console.log('Cleaning dist/...');
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });

  console.log('Build A: ES Modules (popup, options, offscreen, background, whisper-worker)...');
  await build({
    root,
    configFile: false,
    base: './',
    publicDir: false,
    build: {
      outDir: distDir,
      emptyOutDir: false,
      target: 'es2022',
      sourcemap: false,
      minify: 'esbuild',
      rollupOptions: {
        input: {
          popup: path.join(root, 'popup.html'),
          options: path.join(root, 'options.html'),
          offscreen: path.join(root, 'offscreen.html'),
          background: path.join(root, 'src/background/index.ts'),
          'whisper-worker': path.join(root, 'src/offscreen/whisper-worker.ts'),
        },
        output: {
          format: 'es',
          entryFileNames: '[name].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: (assetInfo) => {
            const name = assetInfo.names?.[0] ?? assetInfo.name ?? '';
            if (name.endsWith('.wasm')) {
              return 'ort/[name][extname]';
            }
            return 'assets/[name]-[hash][extname]';
          },
        },
      },
    },
  });

  console.log('Build B: IIFE Content Script (content.js)...');
  await build({
    root,
    configFile: false,
    publicDir: false,
    build: {
      outDir: distDir,
      emptyOutDir: false,
      target: 'es2022',
      sourcemap: false,
      minify: 'esbuild',
      lib: {
        entry: path.join(root, 'src/content/index.ts'),
        name: 'LegendaPtBrContent',
        formats: ['iife'],
        fileName: () => 'content.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  console.log('Build C: IIFE AudioWorklet (audio-processor.js)...');
  await build({
    root,
    configFile: false,
    publicDir: false,
    build: {
      outDir: distDir,
      emptyOutDir: false,
      target: 'es2022',
      sourcemap: false,
      minify: 'esbuild',
      lib: {
        entry: path.join(root, 'src/offscreen/audio-processor.ts'),
        name: 'LegendaAudioProcessor',
        formats: ['iife'],
        fileName: () => 'audio-processor.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  console.log('Copying manifest.json and icons...');
  fs.copyFileSync(path.join(root, 'public/manifest.json'), path.join(distDir, 'manifest.json'));
  const iconCount = copyDirContents(
    path.join(root, 'public/icons'),
    path.join(distDir, 'icons'),
    (name) => name.endsWith('.png'),
  );
  console.log(`Copied ${iconCount} icon files.`);

  console.log('Ensuring Chrome ONNX Runtime Web asyncify pair in dist/ort/...');
  const ortSrc = path.join(root, 'node_modules/onnxruntime-web/dist');
  const ortDst = path.join(distDir, 'ort');
  fs.mkdirSync(ortDst, { recursive: true });

  const asyncifyMjs = 'ort-wasm-simd-threaded.asyncify.mjs';
  const asyncifyWasm = 'ort-wasm-simd-threaded.asyncify.wasm';

  fs.copyFileSync(path.join(ortSrc, asyncifyMjs), path.join(ortDst, asyncifyMjs));
  let copiedWasm = false;
  if (!fs.existsSync(path.join(ortDst, asyncifyWasm))) {
    fs.copyFileSync(path.join(ortSrc, asyncifyWasm), path.join(ortDst, asyncifyWasm));
    copiedWasm = true;
  }
  console.log(
    `Copied ${asyncifyMjs}; ${copiedWasm ? `copied ${asyncifyWasm}` : `${asyncifyWasm} already emitted by Vite (no duplication)`}.`,
  );
  console.log('Build completed successfully!');
}

run().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
