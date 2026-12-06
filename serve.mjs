import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, join, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLocalEditorRequest, serveEditorMonths, serveEditorSettings } from './editor-api.mjs';
import { authorizeEditor } from './editor-auth.mjs';
import { serveEditorUpload } from './editor-upload.mjs';
import { serveContent } from './content-editor.mjs';

const root = await realpath(fileURLToPath(new URL('./site/', import.meta.url)));
const installation = fileURLToPath(new URL('./', import.meta.url));
const editor = await realpath(join(installation, 'editor'));
const arSite = join(root, 'ar');
const port = 8080;
const host = '127.0.0.1';
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.pdf': 'application/pdf',
};

function within(directory, file) {
  const subpath = relative(directory, file);
  return !isAbsolute(subpath) && subpath !== '..' && !subpath.startsWith('..' + sep);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let pathname = decodeURIComponent(url.pathname);
    if (pathname.includes('\\') || pathname.split('/').some(part => part.startsWith('.'))) {
      res.writeHead(404).end();
      return;
    }
    let directory = root;
    if (pathname === '/ar/edit' || pathname.startsWith('/ar/edit/')) {
      if (!isLocalEditorRequest(req, host, port)) { res.writeHead(404).end(); return; }
      if (!await authorizeEditor(req, res, installation)) return;
      const month = url.searchParams.get('month');
      if (pathname === '/ar/edit/months') return await serveEditorMonths(req, res, arSite, { title: 'Редактор календаря' });
      if (pathname === '/ar/edit/settings') return await serveEditorSettings(req, res, installation, arSite, 'http', month);
      if (pathname === '/ar/edit/import') return await serveEditorUpload(req, res, installation, arSite, 'http', month);
      if (pathname === '/ar/edit/content-data') return await serveContent(req, res, installation, root);
      directory = editor;
      pathname = pathname.slice('/ar/edit'.length) || '/';
      if (url.pathname === '/ar/edit') { res.writeHead(308, { Location: '/ar/edit/' + url.search }).end(); return; }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    let path = await realpath(join(directory, pathname));
    if (!within(directory, path)) throw new Error('Path outside site');
    let info = await stat(path);
    if (info.isDirectory()) {
      if (!url.pathname.endsWith('/')) {
        res.writeHead(308, { Location: url.pathname + '/' + url.search }).end();
        return;
      }
      path = await realpath(join(path, 'index.html'));
      if (!within(directory, path)) throw new Error('Path outside site');
      info = await stat(path);
    }
    if (!info.isFile()) throw new Error('Not a file');
    res.writeHead(200, {
      'Content-Type': types[extname(path)] ?? 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(directory === editor ? { 'X-Frame-Options': 'DENY' } : {}),
    });
    if (req.method === 'HEAD') res.end();
    else createReadStream(path).on('error', () => res.destroy()).pipe(res);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Файл не найден');
  }
});

server.listen(port, host, () => {
  const url = 'http://localhost:8080/';
  console.log('Календарь: ' + url);
  console.log('Редактор: ' + url + 'ar/edit/');
  if (process.platform === 'win32' && process.argv.includes('--open')) {
    const target = process.argv.includes('--editor') ? url + 'ar/edit/' : url;
    const open = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', target], {
      windowsHide: true, detached: true, stdio: 'ignore',
    });
    open.on('error', () => {});
    open.unref();
  }
});
