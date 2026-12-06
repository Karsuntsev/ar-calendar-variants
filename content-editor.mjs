import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EditorError, publishChanges, withWriteLock } from './calendar-month.mjs';
import { editorError, isSameOrigin, reply } from './editor-api.mjs';
import { buildOffline, serialize } from './offline-export.mjs';

const MiB = 1024 * 1024;
const prefix = 'const calendarContent = ';
const fields = ['motion', 'ar', 'voice', 'dates'];
const text = (value, limit) => {
  if (typeof value !== 'string' || value.length > limit) throw new EditorError(400, 'Проверьте длину текста.');
  return value.trim();
};

async function getState(site) {
  const file = await readFile(join(site, 'content-data.js'), 'utf8');
  if (!file.startsWith(prefix)) throw new Error('Unknown calendar data format');
  const data = JSON.parse(file.trimEnd().slice(prefix.length, -1));
  return { data, revision: createHash('sha256').update(file).digest('hex') };
}

async function formData(request) {
  const contentType = request.headers['content-type'];
  if (!contentType?.startsWith('multipart/form-data;')) throw new EditorError(400, 'Выберите файлы или настройки.');
  let bytes = 0;
  const parts = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 50*MiB) throw new EditorError(413, 'Превышен размер пакета, максимум 50 МБ.');
    parts.push(chunk);
  }
  try {
    return await new Response(Buffer.concat(parts), { headers: { 'Content-Type': contentType } }).formData();
  } catch {
    throw new EditorError(400, 'Форма отправлена в неподдерживаемом формате.');
  }
}

function storyInput(body, previous) {
  const heading = text(body.heading, 120);
  const description = text(body.text, 4000);
  const source = text(body.source, 1200);
  const sourceName = text(body.sourceName, 160);
  if (!heading || !description) throw new EditorError(400, 'Введите заголовок и текст карточки.');
  if (source) {
    const url = URL.parse(source);
    if (url?.protocol !== 'https:' || url.username || url.password) throw new EditorError(400, 'Источник должен быть HTTPS-ссылкой.');
  }
  const year = body.year === '' || body.year === null ? undefined : Number(body.year);
  if (year !== undefined && (!Number.isInteger(year) || year < 1 || year > 9999)) {
    throw new EditorError(400, 'Укажите год цифрами.');
  }
  return {
    id: previous?.id ?? 'note-' + randomUUID(), heading, text: description, source, sourceName, year,
    ...(previous?.day ? { day: previous.day } : {}),
    audio: description === previous?.text ? previous.audio : null,
  };
}

function format(bytes, field) {
  const word = (offset, value) => bytes.toString('ascii', offset, offset + value.length) === value;
  const webp = word(0, 'RIFF') && word(8, 'WEBP');
  if (field === 'animation' && webp && bytes.includes(Buffer.from('ANIM'), 12)) return 'webp';
  if (field === 'animation' && word(4, 'ftyp')) return 'mp4';
  if (field === 'poster' && webp) return 'webp';
  if (field === 'poster' && bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if (field === 'poster' && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg';
  if (field === 'audio' && (word(0, 'ID3') || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0))) return 'mp3';
  throw new EditorError(422, 'Анимация — MP4 или анимированный WebP, изображение — PNG, JPG или WebP, озвучка — MP3.');
}

export async function serveContent(request, response, installation, site) {
  try {
    if (request.method === 'GET') return reply(response, 200, await getState(site));
    if (request.method !== 'POST') return reply(response, 405, { error: 'Метод недоступен.' }, { Allow: 'GET, POST' });
    if (!isSameOrigin(request, 'http')) return reply(response, 403, { error: 'Откройте настройки в локальном редакторе.' });
    const form = await formData(request);
    let body;
    try { body = JSON.parse(form.get('settings')); }
    catch { throw new EditorError(400, 'Не удалось прочитать настройки.'); }
    const saved = await withWriteLock(installation, async () => {
      const { revision, data } = await getState(site);
      if (revision !== body?.revision) throw new EditorError(409, 'Настройки изменились. Обновите редактор.');
      const title = text(body.title, 90);
      if (!title) throw new EditorError(400, 'Введите заголовок листа.');
      if (!fields.every(key => typeof body.features?.[key] === 'boolean')) {
        throw new EditorError(400, 'Проверьте переключатели функций.');
      }
      data.title = title;
      data.instructions = text(body.instructions, 240);
      data.features = Object.fromEntries(fields.map(key => [key, body.features[key]]));
      const index = data.stories.findIndex(story => story.id === body.story?.id);
      const chosen = body.story ? storyInput(body.story, data.stories[index]) : null;
      if (chosen) {
        if (index >= 0) data.stories[index] = chosen;
        else data.stories.push(chosen);
      }
      const installed = [];
      try {
        for (const [field, limit] of [['poster', 6], ['animation', 30], ['audio', 8]]) {
          const file = form.get(field);
          if (!file || typeof file === 'string' || !file.size) continue;
          if (file.size > limit*MiB) throw new EditorError(413, `Файл превышает ${limit} МБ.`);
          if (field === 'audio' && !chosen) throw new EditorError(400, 'Выберите карточку для озвучки.');
          const bytes = Buffer.from(await file.arrayBuffer());
          const extension = format(bytes, field);
          const relative = `media/${field}-${randomUUID()}.${extension}`;
          const destination = join(site, relative);
          await mkdir(join(site, 'media'), { recursive: true });
          await writeFile(destination, bytes, { flag: 'wx' });
          installed.push(destination);
          if (field === 'audio') chosen.audio = relative;
          else data.assets[field] = relative;
        }
        const offline = await buildOffline(site, data);
        await publishChanges([
          [join(site, 'content-data.js'), prefix + serialize(data) + ';\n'],
          [join(site, 'january-classicism-offline.html'), offline],
        ]);
      } catch (error) {
        await Promise.allSettled(installed.map(file => rm(file, { force: true })));
        throw error;
      }
      return getState(site);
    });
    reply(response, 200, saved);
  } catch (error) { editorError(response, error, 'Не удалось сохранить материалы листа.'); }
}
