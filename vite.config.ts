import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import { fileURLToPath } from 'node:url';

import fs from 'node:fs';
import type {Plugin} from 'vite';

// Keep worker, language data and both LSTM CPU variants on our origin. Never
// use a CDN, load a worker from a blob, or read a caller-supplied filename.
function localChartAssets():Plugin {
  const files=new Map(Object.entries({
    'worker.min.js':'tesseract.js/dist/worker.min.js',
    'worker.min.js.LICENSE.txt':'tesseract.js/dist/worker.min.js.LICENSE.txt',
    'tesseract-core-lstm.wasm.js':'tesseract.js-core/tesseract-core-lstm.wasm.js',
    'tesseract-core-simd-lstm.wasm.js':'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
    'eng.traineddata.gz':'@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
    'core-license.txt':'tesseract.js-core/LICENSE',
    'tesseract-license.txt':'tesseract.js/LICENSE.md',
  }));
  const read=(file:string)=>fs.readFileSync(path.join(projectRoot,'node_modules',file));
  return {
    name:'bundled-chart-ocr',
    configureServer(server) {
      server.middlewares.use('/chart-ocr',(req,res,next)=>{
        const file=files.get((req.url??'').slice(1));
        if(req.method!=='GET'||!file)return next();
        res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.gz')?'application/gzip':'text/plain');
        res.end(read(file));
      });
    },
    generateBundle(){
      for(const [name,file] of files)this.emitFile({type:'asset',fileName:'chart-ocr/'+name,source:read(file)});
    },
  };
}

const projectRoot = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig(() => {
  return {
    root: projectRoot,
    plugins: [react(), tailwindcss(), localChartAssets()],
    resolve: {
      preserveSymlinks: true,
      alias: {
        '@': path.resolve(projectRoot, '.'),
      },
    },
    build: {
      outDir: 'dist/client',
      target: 'esnext',
      sourcemap: false,
      chunkSizeWarningLimit: 2000,
      reportCompressedSize: false,
      minify: 'terser' as const,
      rollupOptions: {
        output: {
          manualChunks: {
            // Keep the shared schema validator separate; do not manual-chunk
            // recharts because that hoists React into a large eager chart chunk.
            validation: ['zod'],
          },
        },
      },
    },
    server: {
      fs: { strict: true, allow: [projectRoot] },
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
