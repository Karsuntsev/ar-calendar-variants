#!/usr/bin/env node
// Портал загрузки моделей: локальный сервер для пользователей.
//
// Зачем: файлы моделей нужно класть в inbox/<объект>/models/ руками, а импорт
// запускать командой. Портал даёт пользователю страницу в браузере (та же сеть):
// выбрать объект, перетащить .glb, увидеть результат. Сервер сам раскладывает
// файлы по правилам inbox и запускает точечный импорт (--only) с живым логом.
//
// Что deliberately НЕ делает: не публикует (dist/ обновляется, деплой — вручную).
// Портал — модели, превью, данные объекта (info.json), вложения (assets/) и
// карты окружения (HDRI); запись — исключительно в inbox/ (public/ и dist/ —
// через импорт). Удаление — тоже через inbox/: модель, превью, вложение, карта
// или объект целиком уезжают в inbox/.trash/ (ничего не стирается молча),
// затем точечный импорт вычищает public/ и dist/.
//
// Запуск: npm run portal (или start-portal.cmd / start-portal.sh — двойной клик).
// Флаги: --host <адрес> --port <порт>, по умолчанию 0.0.0.0:8090.
//        --no-auth — без входа по коду (доверенная машина, тесты);
//        --new-code — сменить код доступа; --access/--log <путь> — файлы
//        кода и журнала (по умолчанию private/);
//        --inbox <путь> --public <путь> — песочница для тестов (по умолчанию
//        рабочие inbox/ и public/ проекта).
// Вход по коду включён по умолчанию: код печатается в консоли, сессии живут
// в памяти до перезапуска (scripts/lib/portal-auth.mjs), журнал — кто, когда и
// что загрузил — пишется в private/portal-log.jsonl. Это защита от случайных
// заходов в локальной сети, а не от целенаправленного доступа (границы — в
// docs/portal.md).
// Без зависимостей: node:http и утилиты импорта (scripts/lib/import-shared.mjs).
import http from 'node:http'
import {
    appendFileSync,
    closeSync,
    createReadStream,
    createWriteStream,
    existsSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    readSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { pathToFileURL } from 'node:url'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import {
    ENV_EXTS,
    ROOT,
    createPaths,
    isMeshoptPacked,
    naturalCompare,
    parseArgs,
    readAnchorFile,
    readBuildingInfo,
    readConfig,
    sanitizeAnchor,
    validateMarkerName,
    writeAnchorFile,
} from './lib/import-shared.mjs'
import { createAuth, normalizeUserName } from './lib/portal-auth.mjs'
import { assemblyFiles, readAssembly } from './lib/assembly-import.mjs'
import { assemblyFileName } from './lib/assembly-naming.mjs'
import { editAssembly, putAssemblyVariant, previewAssemblyBatch, assemblyAnchorKey } from './lib/portal-assembly.mjs'
import { readGlbJson } from './lib/import-shared.mjs'
import { createRemarksStore, serveRemarks } from './lib/remarks-store.mjs'
import { injectPortalBase, normalizePortalBase, portalLoginLocation, portalSessionCookie } from './lib/portal-base.mjs'

// Каталоги проекта: по умолчанию рабочие inbox/ и public/, флагами
// --inbox/--public их можно направить в песочницу (тесты, эксперименты).
//
// Файлы кода доступа и журнала: по умолчанию в private/ (в git не хранится,
// см. private/README.md), флагами --access/--log можно направить в песочницу.
const ACCESS_FILE = join(ROOT, 'private', 'portal-access.json')
const PORTAL_LOG_FILE = join(ROOT, 'private', 'portal-log.jsonl')
// Журнал не растёт бесконечно: при перевале за 1 МБ старые записи отбрасываются.
const LOG_MAX_BYTES = 1024 * 1024

let portalBase = '/'


function serveHtml(req, res, file, base) {
    const html = injectPortalBase(readFileSync(file, 'utf8'), base)
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Content-Length', Buffer.byteLength(html))
    res.setHeader('Cache-Control', 'no-store')
    res.writeHead(200)
    res.end(req.method === 'HEAD' ? undefined : html)
}

let inboxDir = join(ROOT, 'inbox')
let publicDir = join(ROOT, 'public')
let accessFile = ACCESS_FILE
let portalLogFile = PORTAL_LOG_FILE
const IMPORT_SCRIPT = join(ROOT, 'scripts', 'import-inbox.mjs')

// Вход по коду (scripts/lib/portal-auth.mjs) включается в main(); до этого
// значения — только чтобы модульные проверки могли вызывать хелперы.
let auth = { enabled: false, notice: '', sessionOf: () => ({ name: null }), login: () => ({ ok: false }), logout: () => {} }
let logWriteErrorShown = false

// Журнал портала (private/portal-log.jsonl): JSON-строка на событие — кто
// (имя из входа), когда, куда (объект), что (файл) и результат. Пишется
// синхронно и без блокировки запроса: журнал — вспомогательный, ошибка записи
// не должна ронять загрузку, но один раз предупреждаем в консоли.
function logEvent(entry) {
    const line = JSON.stringify({ time: new Date().toISOString(), ...entry })
    try {
        mkdirSync(dirname(portalLogFile), { recursive: true })
        appendFileSync(portalLogFile, `${line}\n`, 'utf8')
        if (existsSync(portalLogFile) && statSync(portalLogFile).size > LOG_MAX_BYTES) {
            const kept = readFileSync(portalLogFile, 'utf8').trimEnd().split('\n')
            writeFileSync(portalLogFile, `${kept.slice(-2000).join('\n')}\n`, 'utf8')
        }
    } catch (error) {
        if (!logWriteErrorShown) {
            logWriteErrorShown = true
            console.warn(`[portal] журнал не пишется (${portalLogFile}): ${error.message}`)
        }
    }
}

// Имя из сессии для журнала: при --no-auth входа нет — пишем «без входа».
const actorOf = (req) => auth.sessionOf(req)?.name || (auth.enabled ? '—' : 'без входа')

// Маркер и превью принимаются в форматах, которые понимает импорт
// (IMAGE_EXTS в import-shared.mjs) — webp там не поддерживается.
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg']
const MODEL_MAX = 300 * 1024 * 1024
// GitHub не принимает файлы крупнее 100 МБ: модель такого размера не уедет
// в публикацию. Не запрещаем (вдруг это временная диагностика), но предупреждаем.
const MODEL_WARN = 100 * 1024 * 1024
const IMAGE_MAX = 64 * 1024 * 1024
// PDF-презентация: файл тоже уезжает в публикацию GitHub (100 МБ — предел
// файла), но для презентации и это много — предупреждаем с 30 МБ.
const DOC_MAX = 300 * 1024 * 1024
const DOC_WARN = 30 * 1024 * 1024
// HDRI: на телефоне крупная карта долго качается и разбирается (см. импорт).
// Потолок 16 МБ (≈ 2–4k .hdr): исходник 16k (150+ МБ) телефон не разбирает —
// фон осмотра не появляется, а приложение тормозит.
const ENV_MAX = 16 * 1024 * 1024
const ENV_WARN = 5 * 1024 * 1024
const JSON_MAX = 256 * 1024
const INFO_MAX = 1024 * 1024
const LOG_LIMIT = 3000
const TMP_PREFIX = '.portal-upload-'
const TRASH_DIR = '.trash'

const GLB_MAGIC = [0x67, 0x6c, 0x54, 0x46] // "glTF"
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47]
const JPEG_MAGIC = [0xff, 0xd8, 0xff]
const WEBP_RIFF = [0x52, 0x49, 0x46, 0x46] // "RIFF"
const WEBP_TAG = [0x57, 0x45, 0x42, 0x50] // "WEBP"
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46] // "%PDF"
const EXR_MAGIC = [0x76, 0x2f, 0x31, 0x01] // EXR 2.0

// --- мелкие утилиты ----------------------------------------------------------

const mb = (bytes) => `${(bytes / 1048576).toFixed(2)} МБ`
const httpError = (status, message) => Object.assign(new Error(message), { status })
const send = (res, status, payload) => {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(payload))
}
const isModel = (file) => file.toLowerCase().endsWith('.glb')
const isImage = (file) => IMAGE_EXTS.includes(extname(file).toLowerCase())

// Имя файла из свободного текста (подпись модели, имя маркера): убираем
// разделители путей и символы, недопустимые в именах Windows или значащие
// в URL (+, %, #, &), режем длину. Имя файла уезжает в публикацию как URL.
const sanitizeBase = (value) =>
    String(value ?? '')
        .normalize('NFC')
        .replace(/[<>:"/\\|?*+%#&\u0000-\u001f]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[.\s]+|[.\s]+$/g, '')
        .slice(0, 120)
        .trim()

// Подпись модели: из неё получается имя файла. Ведущий номер («01 …»)
// отбрасываем — нумерацию расставляет сервер.
const sanitizeLabel = (value) =>
    sanitizeBase(value)
        .replace(/^\d+[_.\- ]+/, '')
        .slice(0, 80)
        .trim()

function dirBytes(dir, filter) {
    if (!existsSync(dir)) return 0
    let sum = 0
    for (const file of readdirSync(dir)) {
        if (filter && !filter(file)) continue
        const stat = statSync(join(dir, file))
        if (stat.isFile()) sum += stat.size
    }
    return sum
}

function countModels(dir) {
    return existsSync(dir) ? readdirSync(dir).filter(isModel).length : 0
}

// Проверка сигнатуры файла: GLB/PNG/JPEG определяются по первым байтам,
// расширению из запроса не доверяем.
function hasMagic(file, magic) {
    const buffer = Buffer.alloc(magic.length)
    let fd
    try {
        fd = openSync(file, 'r')
        readSync(fd, buffer, 0, magic.length, 0)
        return buffer.equals(Buffer.from(magic))
    } catch {
        return false
    } finally {
        if (fd !== undefined) closeSync(fd)
    }
}

const imageExtOf = (file) => {
    if (hasMagic(file, PNG_MAGIC)) return '.png'
    if (hasMagic(file, JPEG_MAGIC)) return '.jpg'
    return null
}

// Картинки панели «Информация» принимаются и в webp (форматы assets/ в импорте),
// маркер-чертёж — нет (его читает sharp и CLI 8th Wall только png/jpg).
const panelImageExtOf = (file) => {
    const basic = imageExtOf(file)
    if (basic) return basic
    if (hasMagic(file, WEBP_RIFF)) {
        // WebP: "RIFF" <размер:4> "WEBP" — тег на позиции 8.
        const buffer = Buffer.alloc(12)
        let fd
        try {
            fd = openSync(file, 'r')
            readSync(fd, buffer, 0, 12, 0)
            if (buffer.subarray(8, 12).equals(Buffer.from(WEBP_TAG))) return '.webp'
        } catch {
            // не webp — ниже вернём null
        } finally {
            if (fd !== undefined) closeSync(fd)
        }
    }
    return null
}

// HDRI: .hdr (RGBE) начинается с "#?RADIANCE"/"#?RGBE", .exr — с магии 0x762f3101.
// Расширению из имени файла не доверяем, но и расширение учитываем: карта
// обязана быть .hdr/.exr (иначе импорт её не увидит).
function envExtOf(file) {
    if (hasMagic(file, EXR_MAGIC)) return '.exr'
    const head = Buffer.alloc(16)
    let fd
    try {
        fd = openSync(file, 'r')
        const read = readSync(fd, head, 0, 16, 0)
        if (read >= 8 && head.subarray(0, 2).toString('latin1') === '#?') {
            const tag = head.subarray(0, 16).toString('latin1')
            if (/^#\?(RADIANCE|RGBE)/.test(tag)) return '.hdr'
        }
    } catch {
        // не читается — ниже вернём null
    } finally {
        if (fd !== undefined) closeSync(fd)
    }
    return null
}

// --- inbox: пути и перенос в треш -------------------------------------------

// Удаление в портале — не rm, а перенос в inbox/.trash/: ошибку можно отыграть
// руками, а импорт треш не сканирует (папки с точкой пропускаются). Имя в
// треше уникально (суффикс времени), структура подпапок сохраняется.
function toTrash(absPath) {
    const trashRoot = join(inboxDir, TRASH_DIR)
    const rel = relative(inboxDir, absPath)
    const target = join(trashRoot, rel)
    mkdirSync(dirname(target), { recursive: true })
    let final = target
    if (existsSync(final)) {
        const ext = extname(target)
        final = `${target.slice(0, -ext.length || undefined)}.${Date.now()}${ext}`
    }
    renameSync(absPath, final)
    console.log(`[portal] в треш: ${rel}`)
}

// info.json объекта читаем как «произвольный объект»: форма портала правит
// только свои поля (name/version/address/…/facts), остальное (variants,
// image, document, markerImage) сохраняется как есть — источник правды для
// них остаётся за вложениями и импортом.
function readInfoFile(building) {
    const file = join(inboxDir, building, 'info.json')
    if (!existsSync(file)) return { exists: false, data: {} }
    let raw
    try {
        raw = readFileSync(file, 'utf8')
    } catch (error) {
        throw httpError(500, `Не удалось прочитать данные объекта: ${error.message}`)
    }
    let data
    try {
        data = JSON.parse(raw)
    } catch {
        throw httpError(400, 'Данные объекта повреждены. Обратитесь к администратору.')
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw httpError(400, 'Данные объекта имеют неверный формат. Обратитесь к администратору.')
    }
    return { exists: true, data }
}

// Поля формы данных объекта. "name" обязательное, остальные — строки, пустое
// значение удаляет поле (панель «Информация» опускает пустые строки).
const INFO_TEXT_FIELDS = ['version', 'address', 'architect', 'stage', 'modelDate', 'description']

// Низкоуровневая запись info.json: temp-файл, проверка тем же читателем, что
// и импорт (readBuildingInfo), затем переименование — сломанный JSON никогда
// не попадает на диск.
function saveInfoData(building, data) {
    const file = join(inboxDir, building, 'info.json')
    const tmp = join(inboxDir, building, `${TMP_PREFIX}info-${randomBytes(4).toString('hex')}.json`)
    try {
        writeFileSync(tmp, JSON.stringify(data, null, 4) + '\n')
        readBuildingInfo(tmp, `info.json для "${building}"`)
        renameSync(tmp, file)
    } catch (error) {
        rmSync(tmp, { force: true })
        throw error
    }
    return data
}

function writeInfoFields(building, values) {
    const { data } = readInfoFile(building)
    const next = { ...data }
    const name = String(values.name ?? '').trim()
    if (!name) {
        throw httpError(400, 'Название объекта обязательно — оно показывается в шапке приложения')
    }
    if (name.length > 200) throw httpError(400, 'Название длиннее 200 символов')
    next.name = name
    for (const field of INFO_TEXT_FIELDS) {
        if (!(field in values)) continue
        const text = String(values[field] ?? '').trim()
        if (field === 'description' && text.length > 2000) {
            throw httpError(400, 'Описание длиннее 2000 символов — сократи')
        }
        if (text) next[field] = text
        else delete next[field]
    }
    if (Array.isArray(values.facts)) {
        if (values.facts.length > 24) {
            throw httpError(400, 'Показателей не может быть больше 24')
        }
        const facts = []
        for (const fact of values.facts) {
            const label = String(fact?.label ?? '').trim()
            const value = String(fact?.value ?? '').trim()
            // Полностью пустая строка — не показатель: молча пропускаем.
            if (!label && !value) continue
            if (!label || !value) throw httpError(400, 'У показателя должны быть заполнены и название, и значение')
            if (label.length > 200 || value.length > 500) throw httpError(400, 'Показатель слишком длинный')
            facts.push({ label, value })
        }
        if (facts.length > 0) next.facts = facts
        else delete next.facts
    }
    saveInfoData(building, next)
    console.log(`[portal] ${building}: данные объекта сохранены ("${name}")`)
    return next
}

// Точечная правка одного поля info.json (вложения): не трогает остальные поля.
// Если info.json ещё не заполняли, подставляем запасное название (из собранного
// конфига или id объекта) — иначе импорт отклонил бы файл, а вложение потерялось.
// Флаг fallbackName сообщает странице, что название стоит заменить.
function patchInfoField(building, field, value) {
    const { data } = readInfoFile(building)
    const next = { ...data }
    if (value === null) delete next[field]
    else next[field] = value
    let name = typeof next.name === 'string' ? next.name.trim() : ''
    let fallbackName = false
    if (!name) {
        name = building
        try {
            const titles = readConfig(join(publicDir, 'config', 'buildings.json'))
            if (titles[building]?.name) name = titles[building].name
        } catch {
            // Конфига ещё нет — обойдёмся именем папки.
        }
        fallbackName = true
    }
    next.name = name
    saveInfoData(building, next)
    return { info: next, fallbackName }
}

// Превью модели: картинка в models/ с тем же базовым именем (как findPreview
// в импорте; png в приоритете).
function findPreview(modelsDir, stem) {
    const candidates = readdirSync(modelsDir).filter((file) => {
        if (!isImage(file)) return false
        return file.slice(0, -extname(file).length) === stem
    })
    if (candidates.length === 0) return null
    const rank = (file) => (extname(file).toLowerCase() === '.png' ? 0 : 1)
    return candidates.sort((a, b) => rank(a) - rank(b) || naturalCompare(a, b))[0]
}

// Следующий номер модели в меню: «01_», «02_»… Если в папке уже лежат модели
// без номеров (например, одна модель из Контура), новым номер не даём — иначе
// нумерованное имя встало бы перед ними и новая модель стала бы основной
// (порядок в меню = порядок имён файлов).
function nextModelNumber(files) {
    if (files.length === 0) return 1
    let max = 0
    let numbered = 0
    for (const file of files) {
        const match = /^\s*(\d{1,3})[_.\- ]/.exec(file)
        if (match) {
            max = Math.max(max, Number(match[1]))
            numbered += 1
        }
    }
    return numbered > 0 ? max + 1 : null
}

// Новое имя при замене модели: «02_Крыло B.glb» -> «02_Крыло B_v2.glb».
// Версия в имени заставляет браузер телефона скачать свежий .glb (файлы
// кэшируются, и тихая перезапись приводила бы к старой модели на телефоне).
function replaceName(files, oldFile) {
    const stem = oldFile.slice(0, -extname(oldFile).length)
    const base = stem.replace(/_v\d+$/i, '')
    let version = 1
    const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const versioned = new RegExp(`^${escaped}_v(\\d+)$`, 'i')
    for (const file of files) {
        const other = file.slice(0, -extname(file).length)
        if (other.toLowerCase() === base.toLowerCase()) version = Math.max(version, 1)
        const match = versioned.exec(other)
        if (match) version = Math.max(version, Number(match[1]))
    }
    return `${base}_v${version + 1}.glb`
}

// Защита от совпадения имён (в т.ч. регистронезависимого — Windows): если имя
// занято, наращиваем версию.
function ensureUnique(modelsDir, name, files) {
    const taken = (candidate) =>
        files.some((file) => file.toLowerCase() === candidate.toLowerCase()) ||
        existsSync(join(modelsDir, candidate))
    if (!taken(name)) return name
    const stem = name.slice(0, -4)
    const base = stem.replace(/_v\d+$/i, '')
    let version = 2
    while (taken(`${base}_v${version}.glb`)) version++
    return `${base}_v${version}.glb`
}

// --- приём тела запроса ------------------------------------------------------

// Пишет тело запроса во временный файл, не давая ему превысить лимит. При
// превышении или обрыве чтение останавливается, temp-файл удаляется, а
// клиенту уходит понятная ошибка (сокет не рвём вручную — ответ с
// Connection: close отдастся, и соединение закроется после него).
function readBodyToFile(req, tmpPath, limit, label) {
    return new Promise((resolvePromise, reject) => {
        const stream = createWriteStream(tmpPath)
        let received = 0
        let settled = false
        const fail = (error) => {
            if (settled) return
            settled = true
            stream.destroy()
            rmSync(tmpPath, { force: true })
            req.pause()
            reject(error)
        }
        req.on('data', (chunk) => {
            if (settled) return
            received += chunk.length
            if (received > limit) {
                fail(httpError(413, `${label} больше ${Math.round(limit / 1048576)} МБ — для телефона это слишком много`))
                return
            }
            stream.write(chunk)
        })
        req.on('end', () => {
            if (settled) return
            stream.end(() => {
                if (settled) return
                settled = true
                resolvePromise(received)
            })
        })
        req.on('aborted', () => fail(httpError(400, 'Загрузка прервана — попробуйте ещё раз')))
        req.on('error', fail)
        stream.on('error', fail)
    })
}

function readJson(req, limit = JSON_MAX) {
    return new Promise((resolvePromise, reject) => {
        let size = 0
        let raw = ''
        let settled = false
        const fail = (error) => {
            if (settled) return
            settled = true
            req.pause()
            reject(error)
        }
        req.on('data', (chunk) => {
            if (settled) return
            size += chunk.length
            if (size > limit) {
                fail(httpError(413, 'Тело запроса слишком большое'))
                return
            }
            raw += chunk
        })
        req.on('end', () => {
            if (settled) return
            settled = true
            try {
                resolvePromise(raw ? JSON.parse(raw) : {})
            } catch (error) {
                reject(httpError(400, `Некорректный JSON: ${error.message}`))
            }
        })
        req.on('aborted', () => fail(httpError(400, 'Запрос прерван')))
        req.on('error', fail)
    })
}

// --- импорт (точечный, с живым логом) ----------------------------------------

// Задачи импорта: только в памяти сервера. Страница забирает лог по смещению
// (offset), поэтому SSE и веб-сокеты не нужны.
const jobs = new Map()
let jobSeq = 0
let importChain = Promise.resolve()

function addJobLine(job, line) {
    if (line.length === 0) return
    job.lines.push(line)
    if (job.lines.length > LOG_LIMIT) job.lines.shift()
}

function summarize(building) {
    const srcDir = join(inboxDir, building, 'models')
    const outDir = join(publicDir, 'models', building)
    return {
        models: countModels(srcDir),
        inboxBytes: dirBytes(srcDir, isModel),
        outBytes: dirBytes(outDir, isModel),
    }
}

function runJob(job) {
    return new Promise((resolvePromise) => {
        job.status = 'running'
        job.startedAt = Date.now()
        const args = job.kind === 'env'
            ? [IMPORT_SCRIPT, '--env-only']
            : job.kind === 'remove'
                ? [IMPORT_SCRIPT, '--remove', job.building]
                : [IMPORT_SCRIPT, '--only', job.building]
        // Песочница (--inbox/--public): импорт должен писать в те же папки,
        // что и портал, иначе файлы разъедутся между рабочими и тестовыми.
        if (inboxDir !== join(ROOT, 'inbox')) args.push('--dir', inboxDir)
        if (publicDir !== join(ROOT, 'public')) args.push('--out', publicDir, '--no-sync')
        const child = spawn(process.execPath, args, { cwd: ROOT })
        let buffer = ''
        const push = (chunk) => {
            buffer += chunk.toString('utf8')
            const lines = buffer.split('\n')
            buffer = lines.pop() ?? ''
            for (const line of lines) addJobLine(job, line)
        }
        child.stdout.on('data', push)
        child.stderr.on('data', push)
        child.on('error', (error) => {
            addJobLine(job, `Не удалось запустить импорт: ${error.message}`)
        })
        child.on('close', (code) => {
            if (buffer) addJobLine(job, buffer)
            job.exitCode = code
            job.status = code === 0 ? 'done' : 'failed'
            job.finishedAt = Date.now()
            job.summary = code === 0
                ? job.kind === 'env'
                    ? { models: 0, inboxBytes: 0, outBytes: dirBytes(join(publicDir, 'environments')) }
                    : summarize(job.building)
                : null
            if (code === 0) {
                if (job.kind === 'env') {
                    console.log(`[portal] импорт карт окружения: готово (${mb(job.summary.outBytes)})`)
                } else if (job.kind === 'remove') {
                    console.log(`[portal] импорт: объект ${job.building} вычищен`)
                } else {
                    const { inboxBytes, outBytes, models } = job.summary
                    console.log(
                        `[portal] импорт ${job.building}: готово, моделей ${models}, ` +
                        `${mb(inboxBytes)} -> ${mb(outBytes)}`
                    )
                }
            } else {
                console.warn(`[portal] импорт ${job.building ?? 'карт окружения'}: ошибка (код ${code})`)
            }
            resolvePromise()
        })
    })
}

// Импорт запускается после порции загрузок. Все запуски сериализуются: два
// импорта одновременно писали бы общие конфиги (read-modify-write).
// kind: 'building' — точечный --only (модели/данные/вложения/карты здания),
// 'env' — --env-only (корневые карты окружения; building тогда null),
// 'remove' — --remove после переноса папки здания в треш.
function requestImport(building, kind = 'building') {
    jobSeq += 1
    const job = {
        id: `job-${jobSeq}`,
        kind,
        building,
        status: 'queued',
        lines: [],
        exitCode: null,
        summary: null,
        startedAt: null,
        finishedAt: null,
    }
    jobs.set(job.id, job)
    importChain = importChain
        .catch(() => {})
        .then(() => runJob(job))
    return job
}

function isBusy(building) {
    for (const job of jobs.values()) {
        if (job.kind !== 'building') continue
        if (job.building === building && (job.status === 'queued' || job.status === 'running')) {
            return true
        }
    }
    return false
}

// Есть ли задача импорта этого объекта, которая ещё не начала выполняться:
// такая задача подхватит свежий anchor.json, и новая не нужна. Если импорт
// уже идёт (status running), он мог прочитать anchor.json до правки, поэтому
// нужна ещё одна задача.
function hasQueuedImport(building) {
    for (const job of jobs.values()) {
        if (job.kind === 'building' && job.building === building && job.status === 'queued') {
            return true
        }
    }
    return false
}

// Любой незавершённый импорт: общие карты окружения меняются в каждом импорте
// (даже точечном), поэтому их нельзя менять, пока хоть что-то импортируется.
function anyImportActive() {
    for (const job of jobs.values()) {
        if (job.status === 'queued' || job.status === 'running') return true
    }
    return false
}

function pruneJobs() {
    if (jobs.size <= 100) return
    for (const [id, job] of jobs) {
        if (job.status === 'done' || job.status === 'failed') jobs.delete(id)
        if (jobs.size <= 50) break
    }
}

// --- список объектов -----------------------------------------------------------

// Сводка вложений из info.json: какие слоты панели «Информация» заполнены.
// Пути info.json относительны папки здания (assets/… или info/…). Читаем
// inbox-версию (свежая правка не требует импорта); повреждённый JSON не
// роняет список — портал покажет статус без вложений. Запасной вариант из
// buildings.json берём только если info.json нет вовсе: иначе удалённое
// вложение «воскрешало» бы подпись старой записью конфига до конца импорта.
function assetStateOf(building, fallback) {
    try {
        const { exists, data } = readInfoFile(building)
        if (exists) {
            return {
                image: data.image || null,
                document: data.document || null,
                markerImage: data.markerImage || null,
            }
        }
        if (!fallback) return null
        return {
            image: fallback.image || null,
            document: fallback.document || null,
            markerImage: fallback.markerImage || null,
        }
    } catch {
        return fallback ? {
            image: fallback.image || null,
            document: fallback.document || null,
            markerImage: fallback.markerImage || null,
        } : null
    }
}

// Состояние карт окружения: день/ночь объекта и корневые default/night.
// Файлы ищем в inbox (источник правды), имена показываем в портале.
function envStateOf(building) {
    const buildingDir = join(inboxDir, building)
    const files = existsSync(buildingDir) ? readdirSync(buildingDir, { withFileTypes: true }) : []
    const envFiles = files
        .filter((e) => e.isFile() && ENV_EXTS.includes(extname(e.name).toLowerCase()))
        .map((e) => e.name)
    const isNight = (file) => file.slice(0, -extname(file).length).toLowerCase() === 'night'
    return {
        day: envFiles.filter((f) => !isNight(f)).sort(naturalCompare)[0] ?? null,
        night: envFiles.filter(isNight).sort(naturalCompare)[0] ?? null,
    }
}

function rootEnvState() {
    if (!existsSync(inboxDir)) return { day: null, night: null }
    const envFiles = readdirSync(inboxDir, { withFileTypes: true })
        .filter((e) => e.isFile() && ENV_EXTS.includes(extname(e.name).toLowerCase()))
        .map((e) => e.name)
    const isNight = (file) => file.slice(0, -extname(file).length).toLowerCase() === 'night'
    return {
        day: envFiles.find((f) => f.slice(0, -extname(f).length).toLowerCase() === 'default') ?? null,
        night: envFiles.find(isNight) ?? null,
    }
}

function portalAssembly(building) {
    const dir = join(inboxDir, building, 'assembly')
    if (!existsSync(dir)) return null
    const files = assemblyFiles(dir)
    const manifest = join(dir, 'assembly.json')
    if (!files.length && !existsSync(manifest)) return null
    const value = existsSync(manifest) && !JSON.parse(readFileSync(manifest, 'utf8'))?.layers?.length
        ? { layers: [] } : readAssembly(dir)
    return { layers: value.layers.map(layer => ({ ...layer, parts: layer.parts.map(part => ({ ...part, variants: part.variants.map(variant => {
        const stat = statSync(join(dir, variant.file))
        return { ...variant, size: stat.size, date: stat.mtime.toISOString() }
    }) })) })) }
}
function writePortalAssembly(building, value) {
    const dir = join(inboxDir, building, 'assembly')
    mkdirSync(dir, { recursive: true })
    const tmp = join(dir, `${TMP_PREFIX}${randomBytes(6).toString('hex')}.json`)
    try { writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n'); renameSync(tmp, join(dir, 'assembly.json')) }
    finally { rmSync(tmp, { force: true }) }
}
function assemblySource(building) {
    const value = portalAssembly(building)
    return value || { layers: [] }
}
async function changePortalAssembly(req, res) {
    const body = await readJson(req)
    const building = enforceBuilding(body.building)
    ensureNotBusy(building)
    if (typeof body.action !== 'string') throw httpError(400, 'Не указана правка сборки')
    if (body.action.startsWith('delete-') && body.confirm !== true) throw httpError(400, 'Нужно подтвердить удаление')
    let result
    try { result = editAssembly(assemblySource(building), body) }
    catch (error) { throw httpError(400, error.message) }
    if (!result.assembly.layers.length) throw httpError(400, 'Нельзя удалить последнюю часть сборки — сначала загрузите новую или удалите объект целиком')
    // Сначала манифест: после сбоя удалённый вариант не вернётся автораскладкой.
    writePortalAssembly(building, result.assembly)
    for (const file of result.removed) toTrash(join(inboxDir, building, 'assembly', file))
    logEvent({ action: 'assembly', actor: actorOf(req), building, result: 'ok', detail: body.action })
    const job = requestImport(building)
    send(res, 200, { ok: true, jobId: job.id })
}
// ── Этажи: inbox/<объект>/floors/floors.json (формат — src/floors.ts просмотрщика) ──
// Планировки по этажам и разделы; в осмотре появляются, когда выделено здание.
// Каждый GLB — в координатах модели здания, на своей отметке (y, м).
const FLOORS_MAX = 40
const floorsManifestPath = building => join(inboxDir, building, 'floors', 'floors.json')
function readFloorsManifest(building) {
    try { return JSON.parse(readFileSync(floorsManifestPath(building), 'utf8')) } catch { return null }
}
function writeFloorsManifest(building, data) {
    const dir = join(inboxDir, building, 'floors')
    mkdirSync(dir, { recursive: true })
    data.floors.sort((a, b) => a.y - b.y)
    const tmp = join(dir, `${TMP_PREFIX}floors.json.tmp`)
    writeFileSync(tmp, JSON.stringify(data, null, 2))
    renameSync(tmp, floorsManifestPath(building))
}
function portalFloors(building) {
    const data = readFloorsManifest(building)
    if (!data) return null
    const size = file => { try { return statSync(join(inboxDir, building, 'floors', file)).size } catch { return 0 } }
    return {
        attach: data.attach || '',
        stack: data.mode === 'stack',
        floors: (data.floors || []).map(f => ({ id: f.id, label: f.label, y: f.y, file: f.file, size: size(f.file) })),
        layers: (data.layers || []).map(l => ({ id: l.id, label: l.label, file: l.file, size: size(l.file) })),
    }
}
// Нижняя отметка модели по min accessor'ов POSITION (без трансформаций узлов) — подсказка отметки этажа
function glbMinY(json) {
    let min = Infinity
    for (const mesh of json?.meshes || []) for (const prim of mesh.primitives || []) {
        const value = json.accessors?.[prim.attributes?.POSITION]?.min?.[1]
        if (Number.isFinite(value)) min = Math.min(min, value)
    }
    return Number.isFinite(min) ? Math.round(min * 100) / 100 : 0
}
const floorLabel = value => String(value || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40)
async function uploadFloor(req, res, url) {
    const building = enforceBuilding(url.searchParams.get('building'))
    ensureNotBusy(building)
    const kind = url.searchParams.get('kind') === 'layer' ? 'layer' : 'floor'
    const dir = join(inboxDir, building, 'floors')
    mkdirSync(dir, { recursive: true })
    const tmp = join(dir, `${TMP_PREFIX}${randomBytes(6).toString('hex')}.tmp`)
    try {
        const size = await readBodyToFile(req, tmp, MODEL_MAX, kind === 'layer' ? 'Раздел' : 'Этаж')
        ensureNotBusy(building)
        if (!hasMagic(tmp, GLB_MAGIC)) throw httpError(400, 'Это не файл GLB')
        const json = readGlbJson(tmp)
        if (!json || json.asset?.version !== '2.0') throw httpError(400, 'Некорректный GLB 2.0')
        if (!json.meshes?.some(mesh => mesh.primitives?.length)) throw httpError(400, 'В файле нет геометрии')
        const data = readFloorsManifest(building) || { version: 1, cut: 1.2, attach: '', floors: [], layers: [] }
        delete data.mode  // загрузка через портал — этажи со срезом здания по отметке
        data.floors ||= []; data.layers ||= []
        const list = kind === 'layer' ? data.layers : data.floors
        const replace = url.searchParams.get('replace')
        const file = `${kind}_${randomBytes(6).toString('hex')}.glb`
        if (replace) {
            const item = list.find(entry => entry.id === replace)
            if (!item) throw httpError(404, 'Этаж не найден')
            renameSync(tmp, join(dir, file))
            toTrash(join(dir, item.file))
            item.file = file
        } else {
            if (list.length >= FLOORS_MAX) throw httpError(400, 'Слишком много этажей')
            const label = floorLabel(url.searchParams.get('label')) || (kind === 'layer' ? 'Раздел' : `Этаж ${data.floors.length + 1}`)
            const yParam = Number(url.searchParams.get('y'))
            const id = `${kind === 'layer' ? 'l' : 'f'}${Date.now().toString(36)}${randomBytes(2).toString('hex')}`
            renameSync(tmp, join(dir, file))
            list.push(kind === 'layer' ? { id, label, file }
                : { id, label, file, y: url.searchParams.has('y') && Number.isFinite(yParam) ? yParam : glbMinY(json) })
        }
        writeFloorsManifest(building, data)
        logEvent({ action: 'floor-upload', actor: actorOf(req), building, file, size, result: 'ok', detail: kind })
        send(res, 200, { ok: true, file })
    } finally { rmSync(tmp, { force: true }) }
}
async function changeFloors(req, res) {
    const body = await readJson(req)
    const building = enforceBuilding(body.building)
    ensureNotBusy(building)
    const data = readFloorsManifest(building)
    if (!data) throw httpError(404, 'Этажей нет')
    data.floors ||= []; data.layers ||= []
    const list = body.kind === 'layer' ? data.layers : data.floors
    const item = list.find(entry => entry.id === body.id)
    if (body.action === 'attach') {
        data.attach = typeof body.attach === 'string' ? body.attach.slice(0, 160) : ''
    } else if (!item) {
        throw httpError(404, 'Этаж не найден')
    } else if (body.action === 'rename') {
        const label = floorLabel(body.label)
        if (!label) throw httpError(400, 'Пустое название')
        item.label = label
    } else if (body.action === 'y') {
        const y = Number(body.y)
        if (!Number.isFinite(y) || Math.abs(y) > 1000) throw httpError(400, 'Отметка — число в метрах')
        item.y = Math.round(y * 100) / 100
    } else if (body.action === 'delete') {
        if (body.confirm !== true) throw httpError(400, 'Нужно подтвердить удаление')
        list.splice(list.indexOf(item), 1)
        toTrash(join(inboxDir, building, 'floors', item.file))
    } else throw httpError(400, 'Неизвестная правка этажей')
    writeFloorsManifest(building, data)
    logEvent({ action: 'floors', actor: actorOf(req), building, result: 'ok', detail: body.action })
    const job = requestImport(building)
    send(res, 200, { ok: true, jobId: job.id })
}
async function uploadAssembly(req, res, url) {
    const building = enforceBuilding(url.searchParams.get('building'))
    ensureNotBusy(building)
    const dir = join(inboxDir, building, 'assembly')
    const tmp = join(inboxDir, building, `${TMP_PREFIX}${randomBytes(6).toString('hex')}.tmp`)
    try {
        const size = await readBodyToFile(req, tmp, MODEL_MAX, 'Часть')
        ensureNotBusy(building)
        if (!hasMagic(tmp, GLB_MAGIC)) throw httpError(400, 'Это не файл GLB')
        const json = readGlbJson(tmp)
        if (!json || json.asset?.version !== '2.0') throw httpError(400, 'Некорректный GLB 2.0')
        const parsed = assemblyFileName(url.searchParams.get('name') || 'model.glb', Boolean(json?.meshes?.some(mesh => mesh.primitives?.length)))
        if (parsed.skip) { send(res, 200, { skipped: true, warning: parsed.warning }); return }
        const layer = url.searchParams.get('layer'), part = url.searchParams.get('part'), variant = url.searchParams.get('variant')
        const file = `${layer}/${sanitizeBase(part) || 'part'}_${sanitizeBase(variant) || 'variant'}_${randomBytes(6).toString('hex')}.glb`
        let result
        try { result = putAssemblyVariant(assemblySource(building), { layer, part, variant, label: url.searchParams.get('label') }, file, url.searchParams.get('replace') === 'true') }
        catch (error) { throw httpError(400, error.message) }
        mkdirSync(join(dir, layer), { recursive: true })
        renameSync(tmp, join(dir, file))
        try { writePortalAssembly(building, result.assembly) }
        catch (error) { toTrash(join(dir, file)); throw error }
        for (const old of result.removed) toTrash(join(dir, old))
        logEvent({ action: 'assembly-upload', actor: actorOf(req), building, file, size, result: 'ok' })
        send(res, 200, { ok: true, file, warning: size > MODEL_WARN ? 'Файл крупнее 100 МБ — проверьте ограничения публикации' : undefined })
    } finally { rmSync(tmp, { force: true }) }
}

function listBuildings() {
    let titles = {}
    try {
        titles = readConfig(join(publicDir, 'config', 'buildings.json'))
    } catch {
        // Нестрогий случай: конфиг ещё не собран или сломан — обойдёмся именами папок.
    }
    const buildings = []
    if (!existsSync(inboxDir)) return buildings
    for (const entry of readdirSync(inboxDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const dir = join(inboxDir, entry.name)
        const rootFiles = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile())
        const markerFile = rootFiles.find((e) => isImage(e.name))?.name ?? null
        const modelsDir = join(dir, 'models')
        const files = existsSync(modelsDir) ? readdirSync(modelsDir).filter(isModel).sort(naturalCompare) : []
        const models = files.map((file) => {
            const path = join(modelsDir, file)
            // Превью нужно странице, чтобы показать удаление картинки только
            // там, где она есть (кнопка «Удалить превью…» рядом с «Превью»).
            const preview = findPreview(modelsDir, file.slice(0, -4))
            return { file, size: statSync(path).size, packed: isMeshoptPacked(path), preview }
        })
        const assembly = portalAssembly(entry.name)
        const hasAssembly = Boolean(assembly?.layers.length)
        buildings.push({
            assembly,
            floors: portalFloors(entry.name),
            id: entry.name,
            title: titles[entry.name]?.name || entry.name,
            markerFile,
            models,
            bytes: models.reduce((sum, model) => sum + model.size, 0) + (assembly?.layers.flatMap(layer => layer.parts.flatMap(part => part.variants)).reduce((sum, variant) => sum + variant.size, 0) || 0),
            busy: isBusy(entry.name),
            assets: assetStateOf(entry.name, titles[entry.name]),
            env: envStateOf(entry.name),
            // Привязка доступна, когда есть модели и подготовленный маркер
            // в public/ (после импорта) — иначе кнопка заблокирована.
            anchor: {
                ready: (models.length > 0 || hasAssembly) && existsSync(join(publicDir, 'image-targets', `${entry.name}.json`)),
                editor: editorState.ready,
                reason: models.length === 0 && !hasAssembly
                    ? 'Сначала загрузите модель'
                    : !existsSync(join(publicDir, 'image-targets', `${entry.name}.json`))
                        ? 'Дождитесь подготовки генплана'
                        : !editorState.ready
                            ? 'Страница привязки недоступна'
                            : null,
            },
        })
    }
    buildings.sort((a, b) => naturalCompare(a.title, b.title))
    return buildings
}

// --- загрузки ----------------------------------------------------------------

function enforceBuilding(value) {
    const id = String(value ?? '').trim()
    if (!validateMarkerName(id)) {
        throw httpError(400, 'Некорректное имя объекта (буквы, цифры, «_» и «-»)')
    }
    const dir = join(inboxDir, id)
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
        throw httpError(404, `Объект «${id}» не найден — обновите список объектов`)
    }
    return id
}

async function uploadModel(req, res, url) {
    const building = enforceBuilding(url.searchParams.get('building'))
    const modelsDir = join(inboxDir, building, 'models')
    mkdirSync(modelsDir, { recursive: true })
    const tmp = join(modelsDir, `${TMP_PREFIX}${randomBytes(6).toString('hex')}.tmp`)
    try {
        const size = await readBodyToFile(req, tmp, MODEL_MAX, 'Модель')
        if (!hasMagic(tmp, GLB_MAGIC)) {
            throw httpError(400, 'Это не файл .glb — экспортируйте модель из Blender в формате glTF 2.0 (.glb).')
        }
        const files = readdirSync(modelsDir).filter(isModel)
        const replace = url.searchParams.get('replace')
        let finalName
        let replacedFrom = null
        if (replace) {
            if (!files.includes(replace)) {
                throw httpError(400, `Модель «${replace}» не найдена — обновите список и попробуйте снова`)
            }
            finalName = replaceName(files, replace)
            replacedFrom = replace
        } else {
            const label =
                sanitizeLabel(url.searchParams.get('label')) ||
                sanitizeLabel(url.searchParams.get('name')) ||
                'модель'
            const number = nextModelNumber(files)
            finalName = number === null ? `${label}.glb` : `${String(number).padStart(2, '0')}_${label}.glb`
        }
        finalName = ensureUnique(modelsDir, finalName, files)
        renameSync(tmp, join(modelsDir, finalName))

        if (replacedFrom) {
            // Превью заменяемой модели переносим на новое имя — иначе замена
            // модели молча теряла бы картинку в меню.
            const oldStem = replacedFrom.slice(0, -4)
            const newStem = finalName.slice(0, -4)
            const oldPreview = findPreview(modelsDir, oldStem)
            if (oldPreview) {
                renameSync(join(modelsDir, oldPreview), join(modelsDir, `${newStem}${extname(oldPreview).toLowerCase()}`))
            }
            rmSync(join(modelsDir, replacedFrom), { force: true })
        }

        const packed = isMeshoptPacked(join(modelsDir, finalName))
        console.log(
            `[portal] ${building}: модель ${finalName} (${mb(size)}${packed ? ', уже сжат meshopt' : ''}` +
            `${replacedFrom ? `, замена ${replacedFrom}` : ''})`
        )
        logEvent({
            action: 'model',
            actor: actorOf(req),
            building,
            file: finalName,
            size,
            result: 'ok',
            detail: replacedFrom ? `замена ${replacedFrom}` : packed ? 'уже сжат Контуром' : undefined,
        })
        send(res, 200, {
            building,
            file: finalName,
            stem: finalName.slice(0, -4),
            size,
            packed: Boolean(packed),
            warning: size > MODEL_WARN
                ? `Файл крупнее 100 МБ — такая модель может не попасть в публикацию. Попробуйте уменьшить модель (текстуры до 2048 px, лишняя геометрия).`
                : undefined,
            replacedFrom,
        })
    } catch (error) {
        rmSync(tmp, { force: true })
        throw error
    }
}

async function uploadMarker(req, res, url) {
    const building = enforceBuilding(url.searchParams.get('building'))
    const dir = join(inboxDir, building)
    const tmp = join(dir, `${TMP_PREFIX}${randomBytes(6).toString('hex')}.tmp`)
    try {
        const size = await readBodyToFile(req, tmp, IMAGE_MAX, 'Картинка')
        const ext = imageExtOf(tmp)
        if (!ext) throw httpError(400, 'Картинка должна быть PNG или JPEG')

        // Габариты маркера: CLI 8th Wall после обрезки требует минимум 480×640,
        // поэтому исходник меньше ловится сюда, а не в непонятной ошибке импорта.
        let width = 0
        let height = 0
        let format = ''
        try {
            const { default: sharp } = await import('sharp')
            const meta = await sharp(tmp).metadata()
            width = meta.width || 0
            height = meta.height || 0
            format = meta.format || ''
        } catch (error) {
            throw httpError(400, `Не удалось разобрать картинку: ${error.message}`)
        }
        if (width < 480 || height < 640) {
            throw httpError(
                400,
                `Чертёж ${width}×${height} слишком мал: генератору маркера нужно минимум ` +
                '480×640 (лучше 1000 px и больше по длинной стороне).'
            )
        }
        const warnings = []
        if (Math.max(width, height) < 1000) {
            warnings.push(`Изображение ${width}×${height}: лучше не меньше 1000 px по длинной стороне — распознавание будет надёжнее.`)
        }
        if (format === 'jpeg') {
            warnings.push('Сохранён JPEG — PNG обычно лучше держит контраст при печати.')
        }
        const requested = sanitizeBase(url.searchParams.get('name')).replace(/\.(png|jpe?g)$/i, '')
        const finalName = `${requested || 'marker'}${ext}`
        // Маркер — ровно одна картинка в корне папки здания. Прежние увозим
        // в архив (портал ничего не стирает молча), затем кладём новый.
        const oldImages = readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isFile() && isImage(entry.name))
            .map((entry) => entry.name)
        for (const file of oldImages) toTrash(join(dir, file))
        renameSync(tmp, join(dir, finalName))
        // Если «Генплан» ссылается на сам чертёж (случай объектов из Контура),
        // после замены ссылка должна вести на новый файл — иначе вложение
        // исчезнет из карточки. Ссылки в assets/ не трогаем. Правка info.json —
        // вспомогательная: сломанный файл не должен ронять саму замену чертежа.
        try {
            const { data } = readInfoFile(building)
            if (
                typeof data.markerImage === 'string' &&
                !data.markerImage.includes('/') &&
                oldImages.includes(data.markerImage)
            ) {
                patchInfoField(building, 'markerImage', finalName)
            }
        } catch (error) {
            console.warn(`[portal] ${building}: ссылка «Генплан» не обновлена (${error.message})`)
        }
        const replaced = oldImages.length > 0
        console.log(`[portal] ${building}: маркер ${finalName} (${mb(size)}, ${width}×${height})${replaced ? ` — заменён ${oldImages.join(', ')}` : ''}`)
        logEvent({
            action: 'marker',
            actor: actorOf(req),
            building,
            file: finalName,
            size,
            result: 'ok',
            detail: replaced ? `заменён ${oldImages.join(', ')}` : undefined,
        })
        send(res, 200, { building, file: finalName, size, width, height, replaced, warning: warnings[0] })
    } catch (error) {
        rmSync(tmp, { force: true })
        throw error
    }
}

async function uploadPreview(req, res, url) {
    const building = enforceBuilding(url.searchParams.get('building'))
    const stem = String(url.searchParams.get('stem') ?? '').trim()
    const modelsDir = join(inboxDir, building, 'models')
    const models = existsSync(modelsDir) ? readdirSync(modelsDir).filter(isModel) : []
    const model = models.find((file) => file.slice(0, -4) === stem)
    if (!model) throw httpError(400, 'Сначала загрузи модель, потом её превью')
    const tmp = join(modelsDir, `${TMP_PREFIX}${randomBytes(6).toString('hex')}.tmp`)
    try {
        const size = await readBodyToFile(req, tmp, IMAGE_MAX, 'Превью')
        const ext = imageExtOf(tmp)
        if (!ext) throw httpError(400, 'Превью должно быть PNG или JPEG')
        const old = findPreview(modelsDir, stem)
        if (old && old !== `${stem}${ext}`) rmSync(join(modelsDir, old), { force: true })
        renameSync(tmp, join(modelsDir, `${stem}${ext}`))
        console.log(`[portal] ${building}: превью ${stem}${ext} (${mb(size)})`)
        logEvent({ action: 'preview', actor: actorOf(req), building, file: `${stem}${ext}`, size, result: 'ok' })
        send(res, 200, { building, file: `${stem}${ext}`, size })
    } catch (error) {
        rmSync(tmp, { force: true })
        throw error
    }
}

// --- вложения панели «Информация» (assets/) ----------------------------------

// Слот → поле info.json, фиксированное имя в assets/ (как у импорта:
// render.*, presentation.pdf, marker.*) и допустимые форматы.
const ASSET_KINDS = {
    image: { field: 'image', stem: 'render', images: true, label: 'Рендер объекта' },
    document: { field: 'document', stem: 'presentation', images: false, label: 'PDF-презентация' },
    markerImage: { field: 'markerImage', stem: 'marker', images: true, label: 'Генплан-маркер' },
}

async function uploadAsset(req, res, url) {
    const building = enforceBuilding(url.searchParams.get('building'))
    const kindName = String(url.searchParams.get('kind') ?? '')
    const kind = ASSET_KINDS[kindName]
    if (!kind) throw httpError(400, 'Неизвестный тип вложения (image, document или markerImage)')
    const assetsDir = join(inboxDir, building, 'assets')
    mkdirSync(assetsDir, { recursive: true })
    const tmp = join(assetsDir, `${TMP_PREFIX}${randomBytes(6).toString('hex')}.tmp`)
    try {
        const size = await readBodyToFile(req, tmp, kind.images ? IMAGE_MAX : DOC_MAX, kind.label)
        let ext = null
        if (kind.images) {
            ext = panelImageExtOf(tmp)
            if (!ext) throw httpError(400, `${kind.label}: нужен PNG, JPEG или WebP`)
        } else {
            if (!hasMagic(tmp, PDF_MAGIC)) throw httpError(400, 'PDF-презентация должна быть файлом .pdf')
            ext = '.pdf'
        }

        // Старый файл слота — в треш, ничего не стираем молча.
        const { data } = readInfoFile(building)
        const previous = typeof data[kind.field] === 'string' && data[kind.field].startsWith('assets/')
            ? data[kind.field].slice('assets/'.length)
            : null
        const file = `${kind.stem}${ext}`
        if (previous && previous !== file && existsSync(join(assetsDir, previous))) {
            toTrash(join(assetsDir, previous))
        }
        renameSync(tmp, join(assetsDir, file))

        // Путь в info.json — относительно папки здания (формат assets/).
        const patched = patchInfoField(building, kind.field, `assets/${file}`)
        console.log(`[portal] ${building}: ${kindName} ${file} (${mb(size)})`)
        const warnings = []
        if (patched.fallbackName) {
            warnings.push('Сначала впиши название в разделе «Данные объекта»: пока подставлено временное.')
        }
        if (!kind.images && size > DOC_WARN) {
            warnings.push('PDF крупнее 30 МБ — на телефоне открывается небыстро, а в публикацию GitHub такой файл может не уехать.')
        }
        logEvent({ action: kindName, actor: actorOf(req), building, file, size, result: 'ok' })
        send(res, 200, { building, kind: kindName, file, size, warning: warnings[0] })
    } catch (error) {
        rmSync(tmp, { force: true })
        throw error
    }
}

// --- карты окружения (HDRI) --------------------------------------------------

// Карты здания: день — любое имя (в папке здания одна дневная, как в импорте),
// ночь — строго "night". Корень inbox/: строго default/night. Приёмка — по
// магии файла (EXR-магия или "#?RADIANCE"/"#?RGBE" в начале), не по расширению;
// расширение задаёт сервер: оно обязано быть .hdr/.exr, иначе импорт не увидит.
const ENV_NAMES = {
    'building:day': (name) => name,
    'building:night': () => 'night',
    'inbox:day': () => 'default',
    'inbox:night': () => 'night',
}

async function uploadEnvironment(req, res, url) {
    const scope = url.searchParams.get('scope') === 'inbox' ? 'inbox' : 'building'
    const card = url.searchParams.get('card') === 'night' ? 'night' : 'day'
    const key = `${scope}:${card}`
    const building = scope === 'inbox' ? null : enforceBuilding(url.searchParams.get('building'))
    const dir = building ? join(inboxDir, building) : inboxDir
    const tmp = join(dir, `${TMP_PREFIX}${randomBytes(6).toString('hex')}.tmp`)
    try {
        const size = await readBodyToFile(req, tmp, ENV_MAX, 'Карта окружения')
        const ext = envExtOf(tmp)
        if (!ext) {
            throw httpError(400, 'Это не HDRI: нужен файл .hdr (Radiance) или .exr. Скачайте карту в этом формате и не пересохраняйте в другой.')
        }

        // Одна дневная карта на здание: прежнюю уносим в треш. Ночь — строго
        // night.<ext>; если обе версии (.hdr и .exr) — лишнюю тоже в треш,
        // чтобы импорт не выбирал между двумя файлами с предупреждением.
        const isNight = (file) => file.slice(0, -extname(file).length).toLowerCase() === 'night'
        for (const name of readdirSync(dir, { withFileTypes: true })) {
            if (!name.isFile()) continue
            const file = name.name
            if (!ENV_EXTS.includes(extname(file).toLowerCase())) continue
            const priorNight = isNight(file)
            if (card === 'night' ? priorNight : !priorNight) {
                // Для корня day — только default.*, night — только night.*;
                // карты с другими именами импорт игнорирует, их не трогаем.
                const stem = file.slice(0, -extname(file).length).toLowerCase()
                const owned = scope === 'inbox'
                    ? (card === 'day' ? stem === 'default' : stem === 'night')
                    : true
                if (owned) toTrash(join(dir, file))
            }
        }
        // Дневная карта не может называться "night" (это служебное имя ночной).
        let requestedName = sanitizeBase(url.searchParams.get('name')) || 'scene'
        if (card === 'day' && requestedName.toLowerCase() === 'night') requestedName = 'scene'
        const base = ENV_NAMES[key](requestedName)
        const file = `${base}${ext}`
        renameSync(tmp, join(dir, file))

        const warnings = []
        if (size > ENV_WARN) {
            warnings.push(`${mb(size)} — крупная карта: на телефоне будет долго грузиться. Советуем equirect 1–2k и .hdr`)
        }
        if (ext === '.exr') {
            warnings.push('.exr разбирается на телефоне в разы медленнее .hdr — для публикации лучше .hdr')
        }
        console.log(`[portal] ${building ?? 'inbox'}: карта ${card} ${file} (${mb(size)})`)
        logEvent({
            action: 'environment',
            actor: actorOf(req),
            building: building ?? 'inbox',
            file,
            size,
            result: 'ok',
            detail: `${card}${scope === 'inbox' ? ', для всех объектов' : ''}`,
        })
        send(res, 200, { building, scope, card, file, size, warning: warnings[0] })
    } catch (error) {
        rmSync(tmp, { force: true })
        throw error
    }
}
// --- удаление отдельных файлов ------------------------------------------------
// Удаление в портале — всегда перенос в inbox/.trash/ (toTrash), никогда не
// rm: файл можно вернуть руками, импорт треш не сканирует. После удаления
// страница запускает точечный импорт — он вычищает файлы из public/ и dist/.
// Тело запроса у всех операций подтверждается confirm: true (как у удаления
// объекта) — случайный вызов без явного намерения отклоняется.

async function requireConfirm(req) {
    const body = await readJson(req)
    if (body.confirm !== true) throw httpError(400, 'Удаление не подтверждено')
    return body
}

function ensureNotBusy(building) {
    if (isBusy(building)) {
        throw httpError(409, 'Сейчас идёт обновление этого объекта — подождите и попробуйте снова')
    }
}

// Удаление модели (и её превью, если есть). Последнюю модель удалять нельзя:
// объект без моделей не импортируется, а в приложении осталась бы старая
// сборка без понятного состояния — пользователю предлагается сначала
// загрузить новую модель.
async function deleteModel(req, res) {
    const body = await requireConfirm(req)
    const building = enforceBuilding(body.building)
    ensureNotBusy(building)
    const file = String(body.file ?? '')
    const modelsDir = join(inboxDir, building, 'models')
    const files = existsSync(modelsDir) ? readdirSync(modelsDir).filter(isModel) : []
    if (!files.includes(file)) {
        throw httpError(404, 'Модель не найдена — обновите страницу и попробуйте снова')
    }
    if (files.length <= 1) {
        throw httpError(409, 'Это единственная модель объекта — сначала загрузите новую, потом удаляйте эту')
    }
    const preview = findPreview(modelsDir, file.slice(0, -4))
    if (preview) toTrash(join(modelsDir, preview))
    toTrash(join(modelsDir, file))
    console.log(`[portal] ${building}: удалена модель ${file}${preview ? ` (с превью)` : ''}`)
    logEvent({
        action: 'delete-model',
        actor: actorOf(req),
        building,
        file,
        result: 'ok',
        detail: preview ? `превью ${preview}` : undefined,
    })
    send(res, 200, { building, file, preview })
}

// Удаление превью модели: картинка в models/ с тем же именем, что у .glb.
// Сама модель остаётся (в меню будет заглушка, как у моделей без превью).
async function deletePreview(req, res) {
    const body = await requireConfirm(req)
    const building = enforceBuilding(body.building)
    ensureNotBusy(building)
    const stem = String(body.stem ?? '').trim()
    const modelsDir = join(inboxDir, building, 'models')
    if (!existsSync(modelsDir) || !stem) {
        throw httpError(404, 'Превью не найдено — обновите страницу')
    }
    const preview = findPreview(modelsDir, stem)
    if (!preview) throw httpError(404, 'Превью не найдено — обновите страницу')
    toTrash(join(modelsDir, preview))
    console.log(`[portal] ${building}: удалено превью ${preview}`)
    logEvent({ action: 'delete-preview', actor: actorOf(req), building, file: preview, result: 'ok' })
    send(res, 200, { building, stem, file: preview })
}

// Удаление вложения: из assets/ файл уезжает в треш, ссылка из info.json
// убирается. Если файл лежит вне assets/ (у объектов из Контура «Генплан»
// указывает на корневой чертёж-маркер — он же распознаётся камерой), файл не
// трогаем: убираем только ссылку. То же — если на файл ссылается другой слот.
async function deleteAsset(req, res) {
    const body = await requireConfirm(req)
    const building = enforceBuilding(body.building)
    ensureNotBusy(building)
    const kindName = String(body.kind ?? '')
    const kind = ASSET_KINDS[kindName]
    if (!kind) throw httpError(400, 'Неизвестный тип вложения (image, document или markerImage)')
    const { data } = readInfoFile(building)
    const value = data[kind.field]
    if (typeof value !== 'string' || !value.trim()) {
        // Ссылки уже нет — считаем операцию выполненной (страница обновится).
        return send(res, 200, { building, kind: kindName, file: null, removed: false })
    }
    const parts = value.split('/')
    const file = parts[parts.length - 1]
    const inAssets = parts.length === 2 && parts[0] === 'assets' && file !== '' && file !== '.' && file !== '..'
    let removed = false
    let warning = null
    if (!inAssets) {
        warning = 'Этот файл — чертёж объекта: он нужен для распознавания, поэтому оставлен. Убрана только ссылка.'
    } else if (['image', 'document', 'markerImage'].some((field) => field !== kind.field && data[field] === value)) {
        warning = 'Этот файл используется другим вложением — он оставлен, убрана только ссылка.'
    } else if (existsSync(join(inboxDir, building, 'assets', file))) {
        toTrash(join(inboxDir, building, 'assets', file))
        removed = true
    }
    patchInfoField(building, kind.field, null)
    console.log(`[portal] ${building}: удалено вложение ${kindName}${removed ? ` (${file} в треш)` : ' (только ссылка)'}`)
    logEvent({
        action: 'delete-asset',
        actor: actorOf(req),
        building,
        file: inAssets ? file : undefined,
        result: 'ok',
        detail: removed ? undefined : warning || undefined,
    })
    send(res, 200, { building, kind: kindName, file: inAssets ? file : null, removed, warning })
}

// Имена карт окружения в папке (для удаления: день/ночь объекта, default/night
// в корне inbox/). Ищем по тем же правилам, что импорт.
const envFilesIn = (dir) =>
    existsSync(dir)
        ? readdirSync(dir, { withFileTypes: true })
            .filter((e) => e.isFile() && ENV_EXTS.includes(extname(e.name).toLowerCase()))
            .map((e) => e.name)
        : []
const envStemOf = (file) => file.slice(0, -extname(file).length).toLowerCase()

// Удаление карты окружения: у объекта — дневная (любое имя, кроме night) или
// ночная (строго night); в корне inbox/ — общие default.*/night.* «для всех
// объектов». Уносим все файлы этого назначения (импорт выбрал бы один из
// нескольких, оставшийся молча стал бы новой картой).
async function deleteEnvironment(req, res) {
    const body = await requireConfirm(req)
    const scope = body.scope === 'inbox' ? 'inbox' : 'building'
    const card = body.card === 'night' ? 'night' : 'day'
    const building = scope === 'inbox' ? null : enforceBuilding(body.building)
    if (building) {
        ensureNotBusy(building)
    } else if (anyImportActive()) {
        throw httpError(409, 'Сейчас идёт обновление — подождите и попробуйте снова')
    }
    const dir = building ? join(inboxDir, building) : inboxDir
    const files = envFilesIn(dir)
    const targets = scope === 'inbox'
        ? files.filter((file) => envStemOf(file) === (card === 'day' ? 'default' : 'night'))
        : files.filter((file) => (card === 'night' ? envStemOf(file) === 'night' : envStemOf(file) !== 'night'))
    for (const file of targets) toTrash(join(dir, file))
    console.log(
        `[portal] ${building ?? 'inbox'}: удалена карта ${card}` +
        (targets.length ? ` (${targets.join(', ')})` : ' (файла не было)')
    )
    logEvent({
        action: 'delete-environment',
        actor: actorOf(req),
        building: building ?? 'inbox',
        file: targets.join(', ') || undefined,
        result: 'ok',
        detail: `${card}${scope === 'inbox' ? ', для всех объектов' : ''}`,
    })
    send(res, 200, { building, scope, card, files: targets })
}

const STATIC = new Map([
    ['/', ['portal/index.html', 'text/html; charset=utf-8']],
    ['/index.html', ['portal/index.html', 'text/html; charset=utf-8']],
    ['/portal.css', ['portal/portal.css', 'text/css; charset=utf-8']],
    ['/assembly.js', ['portal/assembly.js', 'text/javascript; charset=utf-8']],
    ['/floors.js', ['portal/floors.js', 'text/javascript; charset=utf-8']],
    ['/portal.js', ['portal/portal.js', 'text/javascript; charset=utf-8']],
    ['/login', ['portal/login.html', 'text/html; charset=utf-8']],
    ['/login.html', ['portal/login.html', 'text/html; charset=utf-8']],
    ['/login.js', ['portal/login.js', 'text/javascript; charset=utf-8']],
])

// --- привязка к генплану: страница /editor/ и её контент ----------------------

// Страница редактора собирается отдельным конфигом в portal-editor/dist/
// (в git не хранится) — инструмент не попадает в публичный dist/ приложения.
// Сервер проверяет свежесть сборки по времени исходников и при необходимости
// пересобирает один раз при старте (см. ensureEditorBuild).
const EDITOR_DIST = join(ROOT, 'portal-editor', 'dist')
const EDITOR_CONFIG = join(ROOT, 'vite.portal-editor.config.js')
const EDITOR_SOURCES = join(ROOT, 'src')
let editorState = { ready: false, message: 'страница привязки ещё не собрана' }

const EDITOR_MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.wasm': 'application/wasm',
}

// Что отдаём странице редактора из public/: модель (GLB) и картинки маркера.
// Остальные типы (PDF, HDRI, вложения) странице не нужны — не раздаём.
const CONTENT_MIME = {
    '.glb': 'model/gltf-binary',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
}

// Самая свежая mtime в дереве или у файла: по ней понимаем, устарела ли
// сборка редактора. Дерево маленькое, обход дешёвый. skip — папка, которую
// не считаем (собственный dist при проверке исходников).
function newestMtime(target, skip = null) {
    let newest = 0
    try {
        const stat = statSync(target)
        if (stat.isFile()) return stat.mtimeMs
    } catch {
        return 0
    }
    const walk = (current) => {
        let entries
        try {
            entries = readdirSync(current, { withFileTypes: true })
        } catch {
            return
        }
        for (const entry of entries) {
            const full = join(current, entry.name)
            if (skip && full === skip) continue
            if (entry.isDirectory()) {
                walk(full)
            } else if (entry.isFile()) {
                try {
                    const stat = statSync(full)
                    if (stat.mtimeMs > newest) newest = stat.mtimeMs
                } catch {
                    // файл исчез во время обхода — не важно
                }
            }
        }
    }
    walk(target)
    return newest
}

// Сборка страницы редактора: отдельный конфиг Vite (vite.portal-editor.config.js).
// Vite лежит в devDependencies и есть на машине проекта (без node_modules
// импорт всё равно не работает); сборка занимает секунды и идёт один раз при
// старте. Флаг --no-editor-build отключает проверку (тесты, ручная сборка).
function ensureEditorBuild() {
    const viteBin = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js')
    if (!existsSync(viteBin) || !existsSync(EDITOR_CONFIG)) {
        editorState = { ready: false, message: 'нет node_modules/vite — выполните npm install' }
        return false
    }
    const indexFile = join(EDITOR_DIST, 'index.html')
    const built = newestMtime(EDITOR_DIST)
    const fresh = existsSync(indexFile)
        && built >= newestMtime(EDITOR_SOURCES)
        && built >= newestMtime(join(ROOT, 'portal-editor'), EDITOR_DIST)
        && built >= newestMtime(EDITOR_CONFIG)
    if (fresh) {
        editorState = { ready: true, message: '' }
        return true
    }
    console.log('[portal] собираю страницу привязки к генплану…')
    const result = spawnSync(process.execPath, [viteBin, 'build', '--config', EDITOR_CONFIG, '--logLevel', 'warn'], {
        cwd: ROOT,
        encoding: 'utf8',
    })
    if (result.error || result.status !== 0 || !existsSync(indexFile)) {
        const detail = (result.stderr || result.stdout || result.error?.message || '').trim()
        console.warn(`[portal] сборка страницы привязки не удалась${detail ? `: ${detail.split('\n').slice(-3).join(' ')}` : ''}`)
        editorState = { ready: false, message: 'страница не собралась — проверьте npm install и запустите npm run portal снова' }
        return false
    }
    console.log(`[portal] страница привязки готова: ${portalBase}editor/`)
    editorState = { ready: true, message: '' }
    return true
}

function serveEditor(req, res, url) {
    if (!editorState.ready) throw httpError(503, editorState.message)
    const relativePath = decodeURIComponent(url.pathname.replace(/^\/editor\/?/, '')) || 'index.html'
    const normalized = relativePath.endsWith('/') ? `${relativePath}index.html` : relativePath
    const file = resolve(EDITOR_DIST, normalized)
    if (!file.startsWith(EDITOR_DIST + sep) || !existsSync(file) || !statSync(file).isFile()) {
        throw httpError(404, 'Не найдено')
    }
    if (extname(file).toLowerCase() === '.html') {
        serveHtml(req, res, file, `${portalBase}editor/`)
        return
    }
    const stat = statSync(file)
    res.setHeader('Content-Type', EDITOR_MIME[extname(file).toLowerCase()] || 'application/octet-stream')
    res.setHeader('Content-Length', stat.size)
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'HEAD') {
        res.writeHead(200)
        res.end()
        return
    }
    res.writeHead(200)
    createReadStream(file).on('error', () => res.destroy()).pipe(res)
}

// Раздача содержимого public/ странице редактора: модели и картинки маркера.
// Пути проверяются на выход за пределы public/, типы — по белому списку;
// ничего не кэшируется (редактор открывают после импорта).
function serveContent(req, res, url) {
    const relativePath = decodeURIComponent(url.pathname.replace(/^\/content\/?/, ''))
    if (!relativePath) throw httpError(404, 'Не найдено')
    const root = resolve(publicDir)
    const file = resolve(root, relativePath)
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
        throw httpError(404, 'Не найдено')
    }
    const mime = CONTENT_MIME[extname(file).toLowerCase()]
    if (!mime) throw httpError(403, 'Этот тип файла не поддерживается')
    const stat = statSync(file)
    res.setHeader('Content-Type', mime)
    res.setHeader('Content-Length', stat.size)
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'HEAD') {
        res.writeHead(200)
        res.end()
        return
    }
    res.writeHead(200)
    createReadStream(file).on('error', () => res.destroy()).pipe(res)
}

// --- привязка к генплану: API -----------------------------------------------

// Имя файла модели так, как его видит импорт (sanitizeFileName в
// scripts/import-inbox.mjs): сравнение нужно, чтобы связать запись
// config/models.json с исходным файлом в inbox/models/.
const sanitizeStemName = (name) => name.replace(/[^\p{L}\p{N}._-]+/gu, '_')

// Записи моделей объекта из public/config/models.json: в ответе редактору —
// ссылки на /content/, ключ anchor.json и текущая привязка. Если моделей в
// конфиге ещё нет (импорт не завершился), страница не откроется — редактору
// нечего грузить.
function alignModels(id) {
    let config
    try {
        config = readConfig(join(publicDir, 'config', 'models.json'))
    } catch (error) {
        throw httpError(500, `Не удалось прочитать models.json: ${error.message}`)
    }
    const list = Array.isArray(config[id]) ? config[id] : []
    if (!list.length) throw httpError(409, 'В объекте ещё нет моделей — дождитесь импорта или загрузите модель в портале')
    const rawStems = new Map()
    const modelsDir = join(inboxDir, id, 'models')
    if (existsSync(modelsDir)) {
        for (const file of readdirSync(modelsDir)) {
            if (!isModel(file)) continue
            rawStems.set(sanitizeStemName(file.slice(0, -4)).toLowerCase(), file.slice(0, -4))
        }
    }
    return list.map((model, index) => {
        if (model.assembly) return {
            id: String(model.id || `${id}__assembly`), label: 'Вся сборка', modelKey: 'assembly',
            anchor: model.anchor, isDefault: true, assembly: {
                ...model.assembly,
                layers: model.assembly.layers.map(layer => ({ ...layer, parts: layer.parts.map(part => ({ ...part, variants: part.variants.map(variant => ({ ...variant, url: `content/${variant.url}` })) })) })),
            },
        }
        const url = String(model.url || '')
        const destStem = basename(url).replace(/\.glb$/i, '')
        const modelKey = rawStems.get(destStem.toLowerCase()) || destStem
        return {
            id: String(model.id || `${id}__${destStem}`),
            label: String(model.label || destStem),
            url: `content/${url}`,
            anchor: model.anchor,
            modelKey,
            isDefault: Boolean(model.isDefault) || index === 0,
        }
    })
}

// Отпечаток состояния объекта только по источникам истины в inbox/ (модели +
// anchor.json). Импорт меняет public/config, но не inbox/, поэтому отпечаток
// остаётся стабильным между импортами и не мешает повторным автосохранениям.
// Меняется отпечаток тогда, когда объект реально правили (загрузка/замена
// модели, другое сохранение привязки, удаление) — устаревшее сохранение из
// старой вкладки отклоняется.
function buildingRevision(id) {
    let models = []
    const modelsDir = join(inboxDir, id, 'models')
    if (existsSync(modelsDir)) {
        models = readdirSync(modelsDir).filter(isModel).sort()
    } else {
        // Моделей в inbox ещё нет (загрузка «мимо» портала) — берём конфиг.
        try {
            const config = readConfig(join(publicDir, 'config', 'models.json'))
            const list = Array.isArray(config[id]) ? config[id] : []
            models = list.map((model) => basename(String(model.url || '')))
        } catch {
            models = []
        }
    }
    let anchors = {}
    try {
        anchors = readAnchorFile(join(inboxDir, id, 'anchor.json'))
    } catch {
        anchors = {}
    }
    const assemblyDir = join(inboxDir, id, 'assembly')
    const assembly = existsSync(assemblyDir) ? {
        manifest: existsSync(join(assemblyDir, 'assembly.json')) ? readFileSync(join(assemblyDir, 'assembly.json'), 'utf8') : null,
        files: assemblyFiles(assemblyDir).map(file => { const stat = statSync(join(assemblyDir, file)); return [file, stat.size, stat.mtimeMs] }),
    } : null
    return createHash('sha256').update(JSON.stringify({ models, anchors, assembly })).digest('hex').slice(0, 16)
}

function buildingTitle(id) {
    try {
        const titles = readConfig(join(publicDir, 'config', 'buildings.json'))
        const name = titles?.[id]?.name
        if (typeof name === 'string' && name.trim()) return name.trim()
    } catch {
        // нет конфига — покажем техническое имя
    }
    return id
}

// Данные для страницы /editor/: модель-варианты, метаданные маркера и
// отпечаток состояния. Всё — из public/ (то, что видит телефон после импорта).
function alignPayload(id) {
    const models = alignModels(id)
    const markerPath = join(publicDir, 'image-targets', `${id}.json`)
    if (!existsSync(markerPath)) {
        throw httpError(409, 'Генплан объекта ещё не подготовлен — дождитесь импорта')
    }
    let metadata
    try {
        metadata = JSON.parse(readFileSync(markerPath, 'utf8'))
    } catch (error) {
        throw httpError(500, `Не удалось прочитать метаданные генплана: ${error.message}`)
    }
    const originalImage = metadata?.resources?.originalImage
    if (typeof originalImage !== 'string' || !originalImage || /[\\/]/.test(originalImage) || originalImage === '..') {
        throw httpError(500, 'В метаданных генплана нет исходного изображения')
    }
    return {
        ok: true,
        building: id,
        title: buildingTitle(id),
        revision: buildingRevision(id),
        marker: { metadata, originalImage },
        models,
    }
}

// Сохранение привязки: пишем только inbox/<объект>/anchor.json (источник
// правды), затем запускаем точечный импорт — public/ и dist/ обновит он.
// Двойная запись: ключ-имя модели из inbox/models (как читает импорт) и
// санитизированный вариант, если имена разошлись.
//
// Сохранение не блокируется, пока идёт импорт: anchor.json — источник правды,
// а импорт читает его в начале. Лишние импорты не плодятся: если для объекта
// уже стоит задача в очереди, она подхватит свежий файл (см. hasQueuedImport).
function saveAnchor(id, body) {
    const modelKey = String(body?.modelKey || '').trim()
    if (!modelKey || /[\\/]/.test(modelKey) || modelKey.includes('..')) {
        throw httpError(400, 'Некорректный ключ модели')
    }
    const models = alignModels(id)
    if (!models.some((model) => assemblyAnchorKey(model) === modelKey)) {
        throw httpError(400, 'Модель не найдена в объекте — обновите страницу')
    }
    const expected = typeof body?.expectedRevision === 'string' ? body.expectedRevision : ''
    if (expected && expected !== buildingRevision(id)) {
        throw httpError(409, 'Объект изменился, пока редактор был открыт. Обновите страницу и повторите.')
    }
    let anchor
    try {
        anchor = sanitizeAnchor(body?.anchor)
    } catch (error) {
        throw httpError(400, error.message)
    }
    const anchorPath = join(inboxDir, id, 'anchor.json')
    let anchors
    try {
        anchors = readAnchorFile(anchorPath, `anchor.json для "${id}"`)
        if (!anchors || typeof anchors !== 'object' || Array.isArray(anchors)) anchors = {}
    } catch (error) {
        throw httpError(500, error.message)
    }
    anchors[modelKey] = anchor
    const sanitized = sanitizeStemName(modelKey)
    if (sanitized !== modelKey) anchors[sanitized] = anchor
    writeAnchorFile(anchorPath, anchors)
    const job = hasQueuedImport(id) ? null : requestImport(id)
    console.log(`[portal] ${id}: привязка ${modelKey} -> ${JSON.stringify(anchor)}${job ? ', запущен импорт' : ', импорт уже в очереди'}`)
    logEvent({
        action: 'anchor',
        actor: 'редактор',
        building: id,
        file: modelKey,
        result: 'ok',
        detail: JSON.stringify(anchor),
    })
    // Ревизия после записи: страница обновит свой expectedRevision, чтобы
    // следующее автосохранение не считалось устаревшим.
    return { ok: true, building: id, modelKey, anchor, revision: buildingRevision(id), jobId: job?.id ?? null }
}


const FONT_RE = /^\/fonts\/(TTFirsNeue-(Regular|Medium|DemiBold|Bold)\.woff2)$/

function serveStatic(req, res, url) {
    let target = STATIC.get(url.pathname)
    if (!target) {
        const font = FONT_RE.exec(url.pathname)
        if (font) target = [`src/fonts/${font[1]}`, 'font/woff2']
    }
    if (!target) throw httpError(404, 'Не найдено')
    const file = join(ROOT, target[0])
    if (!existsSync(file)) throw httpError(404, 'Не найдено')
    if (target[1].startsWith('text/html')) {
        serveHtml(req, res, file, portalBase)
        return
    }
    const stat = statSync(file)
    res.setHeader('Content-Type', target[1])
    res.setHeader('Content-Length', stat.size)
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'HEAD') {
        res.writeHead(200)
        res.end()
        return
    }
    res.writeHead(200)
    createReadStream(file).on('error', () => res.destroy()).pipe(res)
}

// --- маршрутизация -----------------------------------------------------------

// IP клиента для ограничения попыток входа (IPv4-mapped IPv6 приводим к IPv4).
function clientIp(req) {
    const raw = req.socket?.remoteAddress ?? 'unknown'
    return raw.startsWith('::ffff:') ? raw.slice('::ffff:'.length) : raw
}

// Проверка Origin для не-GET/HEAD запросов: браузерные запросы с чужой
// страницы отсекаются (CSRF). Запросы без Origin (curl, скрипты) пропускаем:
// сессия и так идёт в HttpOnly-cookie, чужая страница её не прочитает.
function sameOrigin(req) {
    const origin = req.headers.origin
    if (!origin) return true
    try {
        return new URL(origin).host === req.headers.host
    } catch {
        return false
    }
}

// Пути, доступные без входа: страница входа, её стили + шрифт и сам вход.
const LOGIN_PATHS = new Set(['/login', '/login.html', '/login.js'])
const PUBLIC_API = new Set(['/api/login', '/api/session', '/api/health'])
const PUBLIC_STATIC = new Set(['/portal.css'])
// Шрифты страницы входа: не секрет, а без них вход выглядит сломанным.
const isPublicStatic = (pathname) => PUBLIC_STATIC.has(pathname) || FONT_RE.test(pathname)

async function handleApi(req, res, url) {
    const path = url.pathname
    if (req.method === 'GET' && path === '/api/session') {
        const session = auth.sessionOf(req)
        return send(res, 200, {
            auth: auth.enabled,
            loggedIn: !auth.enabled || Boolean(session),
            name: session?.name ?? null,
        })
    }
    if (req.method === 'POST' && path === '/api/login') {
        if (!auth.enabled) throw httpError(400, 'Вход не требуется')
        const body = await readJson(req)
        const name = normalizeUserName(body.name)
        if (!name) throw httpError(400, 'Введите имя')
        const result = auth.login(name, body.code, clientIp(req))
        if (!result.ok) {
            logEvent({ action: 'login', actor: name, result: 'err', detail: result.error })
            throw httpError(result.status, result.error)
        }
        res.setHeader('Set-Cookie', portalSessionCookie(result.token, portalBase))
        logEvent({ action: 'login', actor: name, result: 'ok' })
        console.log(`[portal] вход: ${name} (${clientIp(req)})`)
        return send(res, 200, { name })
    }
    if (req.method === 'POST' && path === '/api/logout') {
        const session = auth.sessionOf(req)
        auth.logout(session?.token)
        res.setHeader('Set-Cookie', portalSessionCookie(null, portalBase))
        if (session?.name) {
            logEvent({ action: 'logout', actor: session.name, result: 'ok' })
            console.log(`[portal] выход: ${session.name}`)
        }
        return send(res, 200, { ok: true })
    }
    if (req.method === 'GET' && path === '/api/health') {
        // Без входа — только «сервер жив» и режим входа: пути проекта не светим.
        const session = auth.sessionOf(req)
        if (!auth.enabled || session) {
            return send(res, 200, { ok: true, root: ROOT, inbox: inboxDir, auth: auth.enabled })
        }
        return send(res, 200, { ok: true, auth: true })
    }
    if (req.method === 'GET' && path === '/api/buildings') {
        pruneJobs()
        return send(res, 200, {
            root: ROOT,
            inbox: inboxDir,
            public: publicDir,
            // В песочнице (--inbox/--public) импорт пишет в --out и dist/ не трогает.
            sandbox: inboxDir !== join(ROOT, 'inbox') || publicDir !== join(ROOT, 'public'),
            buildings: listBuildings(),
            rootEnv: rootEnvState(),
        })
    }
    if (req.method === 'POST' && path === '/api/buildings') {
        const body = await readJson(req)
        const id = String(body.id ?? '').trim()
        if (!validateMarkerName(id)) {
            throw httpError(400, 'Имя должно состоять из букв, цифр, «_» и «-» (без пробелов и слэшей). Лучше латиница.')
        }
        const dir = join(inboxDir, id)
        if (existsSync(dir)) throw httpError(409, `Объект «${id}» уже существует`)
        mkdirSync(dir, { recursive: false })
        console.log(`[portal] создан объект inbox/${id}`)
        logEvent({ action: 'create', actor: actorOf(req), building: id, result: 'ok' })
        return send(res, 200, { id })
    }
    // Удаление объекта: папка уезжает в inbox/.trash/ (можно вернуть руками),
    // затем импорт --remove вычищает public/, dist/ и конфиги. Требует явного
    // подтверждения в теле запроса — защита от случайного вызова.
    const deleteMatch = /^\/api\/buildings\/([^/]+)\/delete$/.exec(path)
    if (req.method === 'POST' && deleteMatch) {
        const id = enforceBuilding(decodeURIComponent(deleteMatch[1]))
        const body = await readJson(req)
        if (body.confirm !== true) {
            throw httpError(400, 'Удаление не подтверждено')
        }
        if (isBusy(id)) throw httpError(409, 'Сейчас идёт обновление этого объекта — подождите и попробуйте снова')
        const dir = join(inboxDir, id)
        toTrash(dir)
        const job = requestImport(id, 'remove')
        console.log(`[portal] ${id}: папка перенесена в .trash, запущено удаление из проекта`)
        logEvent({ action: 'delete', actor: actorOf(req), building: id, result: 'ok' })
        return send(res, 200, { jobId: job.id, building: id })
    }
    const infoMatch = /^\/api\/buildings\/([^/]+)\/info$/.exec(path)
    if (infoMatch) {
        const id = enforceBuilding(decodeURIComponent(infoMatch[1]))
        if (req.method === 'GET') {
            const { exists, data } = readInfoFile(id)
            return send(res, 200, { building: id, exists, info: data })
        }
        if (req.method === 'POST') {
            const body = await readJson(req, INFO_MAX)
            const saved = writeInfoFields(id, body)
            logEvent({ action: 'info', actor: actorOf(req), building: id, result: 'ok', detail: saved.name })
            return send(res, 200, { building: id, info: saved })
        }
    }
    // Корневые карты окружения (default/night в inbox/) — для всех зданий.
    if (req.method === 'POST' && path === '/api/environments/import') {
        const job = requestImport(null, 'env')
        return send(res, 200, { jobId: job.id })
    }
    const importMatch = /^\/api\/buildings\/([^/]+)\/import$/.exec(path)
    if (req.method === 'POST' && importMatch) {
        const id = enforceBuilding(decodeURIComponent(importMatch[1]))
        const job = requestImport(id)
        return send(res, 200, { jobId: job.id })
    }
    // Привязка к генплану (страница /editor/): данные для редактора и
    // сохранение привязки. Сохранение идёт в inbox/<объект>/anchor.json,
    // затем точечный импорт обновляет public/ и dist/.
    const alignMatch = /^\/api\/buildings\/([^/]+)\/align$/.exec(path)
    if (req.method === 'GET' && alignMatch) {
        const id = enforceBuilding(decodeURIComponent(alignMatch[1]))
        return send(res, 200, alignPayload(id))
    }
    const anchorMatch = /^\/api\/buildings\/([^/]+)\/anchor$/.exec(path)
    if (req.method === 'POST' && anchorMatch) {
        const id = enforceBuilding(decodeURIComponent(anchorMatch[1]))
        const body = await readJson(req)
        return send(res, 200, saveAnchor(id, body))
    }
    const jobMatch = /^\/api\/jobs\/([^/]+)$/.exec(path)
    if (req.method === 'GET' && jobMatch) {
        const job = jobs.get(jobMatch[1])
        if (!job) throw httpError(404, 'Задача не найдена — обновите страницу')
        const offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0) || 0)
        const lines = job.lines.slice(offset)
        return send(res, 200, {
            id: job.id,
            kind: job.kind,
            building: job.building,
            status: job.status,
            exitCode: job.exitCode,
            lines,
            nextOffset: offset + lines.length,
            totalLines: job.lines.length,
            summary: job.summary,
        })
    }
    if (req.method === 'POST' && path === '/api/assembly/preview') {
        const body = await readJson(req)
        try { send(res, 200, { entries: previewAssemblyBatch(body.files, body.layer) }) }
        catch (error) { throw httpError(400, error.message) }
        return
    }
    if (req.method === 'POST' && path === '/api/assembly/edit') return changePortalAssembly(req, res)
    if (req.method === 'POST' && path === '/api/floors/edit') return changeFloors(req, res)
    if (req.method === 'PUT' && path === '/api/upload/floor') return uploadFloor(req, res, url)
    if (req.method === 'PUT' && path === '/api/upload/assembly') return uploadAssembly(req, res, url)
    if (req.method === 'PUT' && path === '/api/upload/model') return uploadModel(req, res, url)
    if (req.method === 'PUT' && path === '/api/upload/marker') return uploadMarker(req, res, url)
    if (req.method === 'PUT' && path === '/api/upload/preview') return uploadPreview(req, res, url)
    if (req.method === 'PUT' && path === '/api/upload/asset') return uploadAsset(req, res, url)
    if (req.method === 'PUT' && path === '/api/upload/environment') return uploadEnvironment(req, res, url)
    if (req.method === 'POST' && path === '/api/delete/model') return deleteModel(req, res)
    if (req.method === 'POST' && path === '/api/delete/preview') return deletePreview(req, res)
    if (req.method === 'POST' && path === '/api/delete/asset') return deleteAsset(req, res)
    if (req.method === 'POST' && path === '/api/delete/environment') return deleteEnvironment(req, res)
    throw httpError(404, 'Не найдено')
}

async function route(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    try {
        const url = new URL(req.url, 'http://portal.local')
        const isApi = url.pathname.startsWith('/api/')
        const needsAuth = auth.enabled && !LOGIN_PATHS.has(url.pathname)
        const session = needsAuth ? auth.sessionOf(req) : { name: null }

        // Гейт входа: без сессии API отвечает 401, страница уходит на /login.
        // Мелочи остаются открытыми (шрифты, portal.css — общий для входа).
        if (needsAuth && !session && !PUBLIC_API.has(url.pathname) && !isPublicStatic(url.pathname)) {
            if (isApi) {
                throw httpError(401, 'Нужен вход: обновите страницу и введите имя с кодом доступа')
            }
            res.setHeader('Location', portalLoginLocation(portalBase))
            res.statusCode = 303
            res.end()
            return
        }
        // Не-GET запросы — только со своей страницы (CSRF): чужая вкладка не
        // сможет отправить загрузку или удаление от имени открытой сессии.
        if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) {
            throw httpError(403, 'Запрос с чужого адреса отклонён')
        }
        if (isApi) {
            await handleApi(req, res, url)
            return
        }
        // Страница привязки к генплану (отдельный инструмент портала) и
        // содержимое public/ для неё: модели и картинки маркера.
        if (url.pathname === '/editor' || url.pathname.startsWith('/editor/')) {
            serveEditor(req, res, url)
            return
        }
        if (url.pathname.startsWith('/content/')) {
            serveContent(req, res, url)
            return
        }
        if (req.method === 'GET' || req.method === 'HEAD') {
            serveStatic(req, res, url)
            return
        }
        throw httpError(405, 'Метод не поддерживается')
    } catch (error) {
        const status = error.status || 500
        if (status === 500) console.error(`[portal] ошибка: ${error.stack || error.message}`)
        if (!res.headersSent) {
            send(res, status, { error: status === 500 ? 'Внутренняя ошибка сервера' : error.message })
        } else {
            res.destroy()
        }
    }
}

// --- запуск ------------------------------------------------------------------

// Чистка незавершённых загрузок, оставшихся от прошлых запусков: временные
// файлы в корне inbox/, папках зданий, models/ и assets/.
function sweepTempFiles() {
    if (!existsSync(inboxDir)) return
    const sweep = (dir) => {
        if (!existsSync(dir)) return
        for (const file of readdirSync(dir)) {
            if (file.startsWith(TMP_PREFIX)) rmSync(join(dir, file), { force: true })
        }
    }
    sweep(inboxDir)
    for (const entry of readdirSync(inboxDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const dirs = [
            join(inboxDir, entry.name),
            join(inboxDir, entry.name, 'models'),
            join(inboxDir, entry.name, 'assets'),
        ]
        for (const dir of dirs) sweep(dir)
    }
}

async function main() {
    const args = parseArgs(process.argv.slice(2))
    if (args.help || args.h) {
        console.log(
            'Портал загрузки моделей\n\n' +
            '  npm run portal [-- --host 0.0.0.0 --port 8090]\n' +
            '  npm run portal -- --inbox <путь> --public <путь>   (песочница)\n\n' +
            'Открывает страницу для пользователей: выбор объекта, загрузка .glb\n' +
            'и превью, данные объекта, вложения и карты окружения, удаление\n' +
            'файлов (модель, превью, вложение, карта) и объекта; точечный\n' +
            'импорт (npm run import -- --only <объект>)\n' +
            'с живым логом. Пишет в inbox/, импорт обновляет public/ и dist/.\n' +
            'Удаление переносит файлы в inbox/.trash/ — ничего не стирается.\n' +
            'У модели есть «Привязка» — страница /editor/ с редактором\n' +
            'выравнивания по генплану; сохранение пишет inbox/<объект>/anchor.json\n' +
            'и запускает точечный импорт.\n\n' +
            'Вход по коду включён: код печатается при запуске и хранится\n' +
            'в private/portal-access.json. Журнал загрузок — private/portal-log.jsonl.\n\n' +
            '  --base <путь>       — внешний подпуть за nginx (по умолчанию /)\n' +
            '  --no-auth           — без входа (доверенная машина, тесты)\n' +
            '  --new-code          — сменить код доступа (все сессии сбрасываются)\n' +
            '  --access <путь>     — файл кода доступа (по умолчанию private/)\n' +
            '  --log <путь>        — файл журнала (по умолчанию private/)\n' +
            '  --no-editor-build   — не пересобирать страницу привязки при старте\n'
        )
        return
    }
    portalBase = normalizePortalBase(args.base)
    if (args.inbox !== undefined) inboxDir = resolve(ROOT, String(args.inbox))
    if (args.public !== undefined) publicDir = resolve(ROOT, String(args.public))
    if (args.access !== undefined) accessFile = resolve(ROOT, String(args.access))
    if (args.log !== undefined) portalLogFile = resolve(ROOT, String(args.log))
    if (inboxDir === publicDir) throw new Error('--inbox и --public должны быть разными папками')
    if (accessFile === portalLogFile) throw new Error('--access и --log должны быть разными файлами')
    const host = typeof args.host === 'string' ? args.host : '0.0.0.0'
    const port = args.port !== undefined ? Number(args.port) : 8090
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error('--port: порт должен быть числом от 0 до 65535')
    }
    if (args['no-editor-build']) {
        editorState = existsSync(join(EDITOR_DIST, 'index.html'))
            ? { ready: true, message: '' }
            : { ready: false, message: 'Страница привязки не собрана: запустите npm run portal без --no-editor-build' }
        if (editorState.ready) console.log('[portal] страница привязки: используется готовая сборка (--no-editor-build)')
    } else {
        ensureEditorBuild()
    }
    auth = createAuth({
        accessFile,
        enabled: !args['no-auth'],
        rotateCode: Boolean(args['new-code']),
    })
    if (!existsSync(inboxDir)) mkdirSync(inboxDir, { recursive: true })
    sweepTempFiles()

    // Правки по элементам из AR: сервис приложения писать на диск не может,
    // правки хранятся здесь (remarks/ в проекте), доступ — только с 127.0.0.1
    serveRemarks({ store: createRemarksStore(join(ROOT, 'remarks')), port: Number(process.env.PORTAL_REMARKS_PORT) || 8092 })

    const server = http.createServer((req, res) => {
        void route(req, res)
    })
    server.keepAliveTimeout = 65_000
    server.headersTimeout = 67_000
    // Большие модели на медленной машине пользователя могут загружаться долго.
    server.requestTimeout = 10 * 60_000

    await new Promise((done, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
            server.off('error', reject)
            done()
        })
    })

    const actualPort = server.address().port
    const addresses = host === '0.0.0.0' || host === '::'
        ? ['127.0.0.1', ...Object.values(networkInterfaces()).flat()
            .filter((info) => info && !info.internal && info.family === 'IPv4')
            .map((info) => info.address)]
        : [host]
    console.log('\nПортал загрузки моделей запущен.')
    console.log(`Проект: ${ROOT}`)
    for (const address of new Set(addresses)) {
        console.log(`  http://${address}:${actualPort}${portalBase}`)
    }
    console.log(`Журнал: ${portalLogFile}`)
    console.log(auth.notice)
    console.log(editorState.ready
        ? `Привязка к генплану: страница ${portalBase}editor/ доступна у моделей объектов.`
        : `Привязка к генплану: недоступна (${editorState.message}).`)
    console.log(portalBase === '/'
        ? 'Открой адрес в браузере (пользователям — этот же адрес в той же сети).'
        : `Открой внешний адрес nginx с путём ${portalBase} (Node принимает маршруты от корня).`)
    console.log('Остановить: Ctrl+C.\n')

    const stop = () => {
        server.close(() => process.exit(0))
        server.closeAllConnections?.()
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    await main()
}
