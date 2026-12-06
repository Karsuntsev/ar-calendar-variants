import { readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mediaTypes = {
  '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.mp4': 'video/mp4', '.mp3': 'audio/mpeg',
};
export const serialize = value => JSON.stringify(value).replaceAll('<', '\\u003c');

async function inline(site, relative) {
  if (!/^(?:media\/|audio\/)?[a-z0-9._-]+$/i.test(relative)) throw new Error('Invalid asset path');
  const mime = mediaTypes[extname(relative)];
  if (!mime) throw new Error('Invalid asset type');
  return `data:${mime};base64,${(await readFile(join(site, relative))).toString('base64')}`;
}

export async function buildOffline(site, data) {
  const [template, stylesheet, script] = await Promise.all(
    ['index.html', 'calendar.css', 'calendar.js'].map(file => readFile(join(site, file), 'utf8')),
  );
  const offline = {
    poster: await inline(site, data.assets.poster),
    animation: data.features.motion ? await inline(site, data.assets.animation) : null,
    audio: Object.fromEntries(await Promise.all(
      data.stories.filter(row => row.audio && data.features.voice).map(async row => [row.id, await inline(site, row.audio)]),
    )),
  };
  return template
    .replace(/<link rel="stylesheet"[^>]+>/, () => '<style>\n' + stylesheet + '\n</style>')
    .replace(/^\s*<script defer src="\.\/[^"]+"><\/script>/gm, '')
    .replace(/^.*(?:id="download"|data-requires-server).*$/gm, '')
    .replace(/<footer id="presentation-files"[\s\S]*?<\/footer>/, '')
    .replace(/<a class="hotspot facade"[^>]+><\/a>/, '<button id="facade-offline" class="hotspot facade" data-story="facade" type="button" aria-label="История фасада"></button>')
    .replace('src="./calendar-static.webp"', () => 'src="' + offline.poster + '"')
    .replace('</body>', () => `<script>\nconst offlineMedia = ${serialize(offline)};\nconst calendarContent = ${serialize(data)};\n${script}\n</script>\n</body>`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const site = fileURLToPath(new URL('./site/', import.meta.url));
  const file = await readFile(join(site, 'content-data.js'), 'utf8');
  const data = JSON.parse(file.trimEnd().slice('const calendarContent = '.length, -1));
  await writeFile(join(site, 'january-classicism-offline.html'), await buildOffline(site, data));
}
