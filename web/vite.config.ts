import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// versione dell'interfaccia: la pagina la confronta con quella del server e si ricarica se non coincidono
const VERSION = readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim();

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(VERSION) },
  server: { proxy: { '/api': 'http://127.0.0.1:8765', '/ws': { target: 'ws://127.0.0.1:8765', ws: true } } },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
});
