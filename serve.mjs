import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, join, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await realpath(fileURLToPath(new URL('./site/', import.meta.url)));
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.pdf': 'application/pdf',
};

function inSite(file) {
  const subpath = relative(root, file);
  return !isAbsolute(subpath) && subpath !== '..' && !subpath.startsWith('..' + sep);
}

const server = createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  try {
    const url = new URL(req.url, 'http://localhost');
    let path = await realpath(join(root, decodeURIComponent(url.pathname)));
    if (!inSite(path)) throw new Error('Path outside site');
    let info = await stat(path);
    if (info.isDirectory()) {
      if (!url.pathname.endsWith('/')) {
        res.writeHead(308, { Location: url.pathname + '/' + url.search }).end();
        return;
      }
      path = await realpath(join(path, 'index.html'));
      if (!inSite(path)) throw new Error('Path outside site');
      info = await stat(path);
    }
    if (!info.isFile()) throw new Error('Not a file');
    res.writeHead(200, {
      'Content-Type': types[extname(path)] ?? 'application/octet-stream',
      'Content-Length': info.size,
    });
    if (req.method === 'HEAD') res.end();
    else createReadStream(path).on('error', () => res.destroy()).pipe(res);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Файл не найден');
  }
});

server.listen(8080, '127.0.0.1', () => {
  const url = 'http://localhost:8080/';
  console.log('Календарь: ' + url);
  if (process.platform === 'win32' && process.argv.includes('--open')) {
    const open = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
      windowsHide: true, detached: true, stdio: 'ignore',
    });
    open.on('error', () => {});
    open.unref();
  }
});
