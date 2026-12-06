import { fileURLToPath } from 'node:url';
import { build } from './source/node_modules/vite/dist/node/index.js';

const local = relative => fileURLToPath(new URL(relative, import.meta.url));
await build({
  configFile: false,
  root: local('./editor-source/'),
  base: './',
  resolve: {
    alias: [
      { find: /^three$/, replacement: local('./source/node_modules/three/build/three.module.js') },
      { find: /^three\/addons\//, replacement: local('./source/node_modules/three/examples/jsm/') },
    ],
  },
  build: { outDir: local('./editor/'), emptyOutDir: false },
});
