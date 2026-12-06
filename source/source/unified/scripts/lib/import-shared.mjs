// Общие утилиты импорта контента: используются add-marker.mjs (одиночный
// маркер с рендером) и import-inbox.mjs (массовый импорт из inbox/).

import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

// Исходники чертежей-маркеров (локальные, в dist/ не попадают).
export const MARKERS_DIR = join(ROOT, 'dev_resources/textures/markers')
export const PUBLIC_DIR = join(ROOT, 'public')

export const IMAGE_EXTS = ['.png', '.jpg', '.jpeg']

// Форматы карт окружения (HDRI). Импорт копирует их как есть, рантайм
// выбирает загрузчик по расширению (см. src/environment.ts).
export const ENV_EXTS = ['.hdr', '.exr']

// Все выходные пути контента выводятся из одного каталога public/. Это
// позволяет переопределить его (npm run import -- --out <папка>) и писать
// результат в песочницу, не трогая рабочий public/.
export function createPaths(publicDir = PUBLIC_DIR) {
    return {
        publicDir,
        modelsDir: join(publicDir, 'models'),
        thumbsDir: join(publicDir, 'models', 'thumbnails'),
        targetsDir: join(publicDir, 'image-targets'),
        environmentsDir: join(publicDir, 'environments'),
        infoDir: join(publicDir, 'info'),
        configPath: join(publicDir, 'config/models.json'),
        buildingsPath: join(publicDir, 'config/buildings.json'),
        environmentsPath: join(publicDir, 'config/environments.json'),
    }
}

const NAME_RE = /^[\p{L}\p{N}_-]+$/u

export function validateMarkerName(name) {
    return NAME_RE.test(name)
}

// Читает JSON-чанк GLB, не разбирая остальное: достаточно первых байтов.
// Возвращает null, если файл не GLB или JSON-чанк не влез в прочитанное.
export function readGlbJson(file) {
    const head = Buffer.alloc(20)
    let fd
    try {
        fd = openSync(file, 'r')
        if (readSync(fd, head, 0, 20, 0) !== 20) return null
        if (head.readUInt32LE(0) !== 0x46546c67) return null // 'glTF'
        if (head.readUInt32LE(16) !== 0x4e4f534a) return null // 'JSON'
        const length = head.readUInt32LE(12)
        if (length === 0 || length > 64 * 1024 * 1024) return null
        const json = Buffer.alloc(length)
        if (readSync(fd, json, 0, length, 20) !== length) return null
        return JSON.parse(json.toString('utf8'))
    } catch {
        return null
    } finally {
        if (fd !== undefined) closeSync(fd)
    }
}

// Модель уже сжата meshopt (её собрал Контур: lossless-meshopt-only). Наш
// пайплайн читает атрибуты напрямую из буферов (паддинг текстур, dedup/weld),
// поэтому на сжатых данных он работать не умеет — такую модель копируем как
// есть, сохраняя байты. Контур после импорта сверяет SHA256 и ждёт копию.
export function isMeshoptPacked(file) {
    const json = readGlbJson(file)
    if (!json) return false
    if ((json.extensionsRequired || []).includes('EXT_meshopt_compression')) return true
    // Резервная проверка: расширение объявлено, но данные всё равно лежат в
    // сжатых bufferView (fallback-буферы).
    return (json.bufferViews || []).some(
        (view) => view.extensions && view.extensions.EXT_meshopt_compression
    )
}

// На чистом клоне контента ещё нет и config/models.json отсутствует —
// это нормально, начинаем с пустой конфигурации.
export function readConfig(configPath) {
    let raw
    try {
        raw = readFileSync(configPath, 'utf8')
    } catch (err) {
        if (err.code === 'ENOENT') return {}
        throw err
    }
    try {
        return JSON.parse(raw)
    } catch (err) {
        throw new Error(
            `Не удалось разобрать ${configPath}: ${err.message}. ` +
            'Это строгий JSON — убери комментарии (//) и висячие запятые.'
        )
    }
}

export function writeConfig(configPath, config) {
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(configPath, JSON.stringify(config, null, 4) + '\n')
}

const round = (value, digits) => Number(value.toFixed(digits))

// Нормализует калибровку привязки к единому виду и проверяет типы. Точность
// совпадает с тем, что отдаёт панель калибровки, чтобы значения в JSON не
// «дрожали» после автосохранения с телефона.
export function sanitizeAnchor(anchor) {
    if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) {
        throw new Error('anchor должен быть объектом { scale, offset, rotationY }')
    }
    const scale = Number(anchor.scale)
    const offset = Array.isArray(anchor.offset) ? anchor.offset : []
    const offsetX = Number(offset[0])
    const offsetY = Number(offset[1])
    const rotationY = Number(anchor.rotationY)
    if (!Number.isFinite(scale) || scale <= 0) {
        throw new Error('anchor.scale должен быть положительным числом')
    }
    if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) {
        throw new Error('anchor.offset должен быть массивом [x, y] из чисел')
    }
    if (!Number.isFinite(rotationY)) {
        throw new Error('anchor.rotationY должен быть числом')
    }
    return {
        scale: Number(scale.toPrecision(6)),
        offset: [round(offsetX, 4), round(offsetY, 4)],
        rotationY: round(rotationY, 1),
    }
}

// Читает anchor.json (калибровка привязки моделей здания). Файл необязательный;
// ключи — имена моделей без ".glb" либо "default" (общий для всех моделей).
export function readAnchorFile(anchorPath, label = 'anchor.json') {
    if (!existsSync(anchorPath)) return {}
    let parsed
    try {
        parsed = JSON.parse(readFileSync(anchorPath, 'utf8'))
    } catch (err) {
        throw new Error(`${label}: ${err.message} (это строгий JSON)`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`${label}: ожидается объект { "<модель>": { scale, offset, rotationY } }`)
    }
    return parsed
}

export function writeAnchorFile(anchorPath, anchors) {
    mkdirSync(dirname(anchorPath), { recursive: true })
    writeFileSync(anchorPath, JSON.stringify(anchors, null, 4) + '\n')
}

// Читает facades.json — варианты фасадов внутри одной модели (авторские меши:
// у Рублёвского, например, Main и MainV2 в одном GLB). Формат тот же, что у
// anchor.json: ключ — имя модели без ".glb" либо "default" (все модели).
export function readFacadesFile(facadesPath, label = 'facades.json') {
    if (!existsSync(facadesPath)) return {}
    let parsed
    try {
        parsed = JSON.parse(readFileSync(facadesPath, 'utf8'))
    } catch (err) {
        throw new Error(`${label}: ${err.message} (это строгий JSON)`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`${label}: ожидается объект { "<модель>": { defaultId?, variants, hiddenNodes? } }`)
    }
    return parsed
}

// Проверяет и нормализует блок facades одной модели. Структура совпадает с
// ModelOption.facades (src/facade-meshes.ts): {
//   defaultId?: string,                  // id начального варианта (иначе первый)
//   variants: [{ id, label?, nodes }],   // узлы модели по вариантам
//   hiddenNodes?: string[]               // служебные узлы (скрыты всегда)
// }
export function sanitizeFacades(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`${label}: ожидается объект { defaultId?, variants, hiddenNodes? }`)
    }
    if (!Array.isArray(value.variants) || value.variants.length < 2) {
        throw new Error(`${label}: "variants" — массив из двух и более вариантов`)
    }
    const ids = new Set()
    const usedNodes = new Map()
    const variants = value.variants.map((variant, index) => {
        const variantLabel = `${label} → variants[${index}]`
        if (!variant || typeof variant !== 'object' || Array.isArray(variant)) {
            throw new Error(`${variantLabel}: ожидается объект { id, label, nodes }`)
        }
        const id = typeof variant.id === 'string' ? variant.id.trim() : ''
        if (!id) throw new Error(`${variantLabel}: поле "id" обязательно`)
        if (ids.has(id)) throw new Error(`${variantLabel}: повтор id "${id}"`)
        ids.add(id)
        const labelText = typeof variant.label === 'string' && variant.label.trim()
            ? variant.label.trim()
            : id
        if (!Array.isArray(variant.nodes) || variant.nodes.length === 0) {
            throw new Error(`${variantLabel}: "nodes" — непустой массив имён узлов модели`)
        }
        const nodes = [...new Set(variant.nodes.map((node) => {
            if (typeof node !== 'string' || !node.trim()) {
                throw new Error(`${variantLabel}: имя узла — непустая строка`)
            }
            return node.trim()
        }))]
        for (const node of nodes) {
            const owner = usedNodes.get(node)
            if (owner !== undefined) {
                throw new Error(`${label}: узел "${node}" указан в вариантах "${owner}" и "${id}"`)
            }
            usedNodes.set(node, id)
        }
        return { id, label: labelText, nodes }
    })
    let defaultId
    if (value.defaultId !== undefined) {
        if (typeof value.defaultId !== 'string' || !ids.has(value.defaultId)) {
            throw new Error(`${label}: "defaultId" должен совпадать с одним из id вариантов`)
        }
        defaultId = value.defaultId
    }
    const hiddenNodes = []
    if (value.hiddenNodes !== undefined) {
        if (!Array.isArray(value.hiddenNodes)) {
            throw new Error(`${label}: "hiddenNodes" — массив имён служебных узлов`)
        }
        for (const node of value.hiddenNodes) {
            if (typeof node !== 'string' || !node.trim()) {
                throw new Error(`${label}: имя скрытого узла — непустая строка`)
            }
            const name = node.trim()
            if (usedNodes.has(name)) {
                throw new Error(`${label}: узел "${name}" не может быть и фасадом, и скрытым`)
            }
            if (!hiddenNodes.includes(name)) hiddenNodes.push(name)
        }
    }
    const result = {}
    if (defaultId !== undefined) result.defaultId = defaultId
    result.variants = variants
    if (hiddenNodes.length > 0) result.hiddenNodes = hiddenNodes
    return result
}

// Сверяет имена узлов из facades с реальными узлами GLB: опечатка или модель
// без второго фасада не ломают импорт, но стрелки в осмотре не появятся —
// предупреждаем сразу, а не на телефоне. Узел должен быть ровно один.
export function warnFacadesNodes(modelPath, facades, label) {
    const json = readGlbJson(modelPath)
    if (!json) {
        console.warn(`[facades] ${label}: не удалось прочитать GLB — имена узлов не проверены`)
        return
    }
    const counts = new Map()
    for (const node of json.nodes || []) {
        if (typeof node.name !== 'string' || !node.name) continue
        counts.set(node.name, (counts.get(node.name) || 0) + 1)
    }
    const names = [
        ...facades.variants.flatMap((variant) => variant.nodes),
        ...(facades.hiddenNodes || []),
    ]
    for (const name of new Set(names)) {
        const count = counts.get(name) || 0
        if (count === 0) {
            console.warn(`[facades] ${label}: узел "${name}" не найден в модели — вариант не переключится`)
        } else if (count > 1) {
            console.warn(`[facades] ${label}: узел "${name}" встречается в модели ${count} раза — нужен ровно один`)
        }
    }
}

// Читает info.json здания — человекочитаемые данные для шапки и панели
// «Информация о проекте». Файл необязательный: нет файла — null.
//
// Поля верхнего уровня: "name" (обязательное, непустая строка), строковые
// "version", "address", "architect", "stage", "modelDate", "description",
// "image" (имя файла из подпапки info/), и "variants" — перекрытия по
// фасадам: ключ = имя файла модели без ".glb", значение — объект с теми же
// строковыми полями (без "name"; подпись фасада берётся из модели). Пустые
// строки отбрасываются, неизвестные поля игнорируются с предупреждением.
const INFO_STRING_FIELDS = ['version', 'address', 'architect', 'stage', 'modelDate', 'description']
const INFO_IMAGE_FIELD = 'image'

function readInfoFields(parsed, label) {
    const info = {}
    for (const field of INFO_STRING_FIELDS) {
        const value = parsed[field]
        if (value === undefined) continue
        if (typeof value !== 'string') {
            throw new Error(`${label}: поле "${field}" должно быть строкой`)
        }
        const text = value.trim()
        if (text) info[field] = text
    }
    return info
}

// Имя файла картинки: только имя (без путей) — файлы живут в info/ рядом.
function readInfoImage(parsed, label, allowRelative = false) {
    const value = parsed[INFO_IMAGE_FIELD]
    if (value === undefined) return null
    if (typeof value !== 'string') {
        throw new Error(`${label}: поле "${INFO_IMAGE_FIELD}" должно быть строкой (имя файла из папки info/)`)
    }
    const image = value.trim()
    if (!image) return null
    if (image.includes('\\') || image.split('/').some(part => part === '..' || !part) || (!allowRelative && image.includes('/'))) {
        throw new Error(`${label}: поле "${INFO_IMAGE_FIELD}" — только имя файла из папки info/ (без путей)`)
    }
    return image
}

const KNOWN_INFO_KEYS = new Set(['name', ...INFO_STRING_FIELDS, INFO_IMAGE_FIELD, 'variants', 'document', 'markerImage', 'facts'])

function warnUnknownKeys(parsed, label) {
    const unknown = Object.keys(parsed).filter((key) => !KNOWN_INFO_KEYS.has(key))
    if (unknown.length > 0) {
        console.warn(`[info] ${label}: неизвестные поля пропущены: ${unknown.join(', ')}`)
    }
}

export function readBuildingInfo(infoPath, label = 'info.json') {
    if (!existsSync(infoPath)) return null
    let parsed
    try {
        parsed = JSON.parse(readFileSync(infoPath, 'utf8'))
    } catch (err) {
        throw new Error(`${label}: ${err.message} (это строгий JSON)`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`${label}: ожидается объект { "name": "…", "version": "…", "variants": {…} }`)
    }
    const name = typeof parsed.name === 'string' ? parsed.name.trim() : ''
    if (!name) {
        throw new Error(`${label}: поле "name" обязательно и должно быть непустой строкой`)
    }

    warnUnknownKeys(parsed, label)

    const info = { name, ...readInfoFields(parsed, label) }
    const image = readInfoImage(parsed, label, true)
    if (image) info.image = image
    for (const key of ['document', 'markerImage']) {
        if (parsed[key] === undefined) continue
        if (typeof parsed[key] !== 'string' || parsed[key].length > 500) throw new Error(`${label}: некорректное поле ${key}`)
        if (parsed[key].trim()) info[key] = parsed[key].trim()
    }
    if (parsed.facts !== undefined) {
        if (!Array.isArray(parsed.facts) || parsed.facts.length > 24) throw new Error(`${label}: facts — массив до 24 показателей`)
        info.facts = parsed.facts.map(fact => {
            if (!fact || typeof fact.label !== 'string' || !fact.label.trim() || fact.label.length > 200 || typeof fact.value !== 'string' || !fact.value.trim() || fact.value.length > 500) throw new Error(`${label}: показатель должен содержать label и value`)
            return {label: fact.label.trim(), value: fact.value.trim()}
        })
    }

    // Перекрытия по фасадам (ключ = имя файла модели без ".glb"): заданные
    // поля заменяют поля здания, остальные берутся у здания (слияние в
    // рантайме). "name" варианта не читаем — подпись фасада есть в модели.
    if (parsed.variants !== undefined) {
        if (!parsed.variants || typeof parsed.variants !== 'object' || Array.isArray(parsed.variants)) {
            throw new Error(`${label}: "variants" должен быть объектом { "<модель>": {…} }`)
        }
        const variants = {}
        Object.entries(parsed.variants).forEach(([key, value]) => {
            const variantLabel = `${label} → variants["${key}"]`
            if (!value || typeof value !== 'object' || Array.isArray(value)) {
                throw new Error(`${variantLabel}: ожидается объект с полями фасада`)
            }
            if ('name' in value) {
                console.warn(
                    `[info] ${variantLabel}: поле "name" не поддерживается — ` +
                    'подпись фасада берётся из имени файла модели'
                )
            }
            const variant = readInfoFields(value, variantLabel)
            const variantImage = readInfoImage(value, variantLabel)
            if (variantImage) variant.image = variantImage
            const unknown = Object.keys(value).filter(
                (field) => !INFO_STRING_FIELDS.includes(field) && field !== INFO_IMAGE_FIELD && field !== 'name'
            )
            if (unknown.length > 0) {
                console.warn(`[info] ${variantLabel}: неизвестные поля пропущены: ${unknown.join(', ')}`)
            }
            variants[key] = variant
        })
        if (Object.keys(variants).length > 0) info.variants = variants
    }

    return info
}

// Числовая сортировка имён файлов: "2_..." раньше "10_...".
export function naturalCompare(a, b) {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
}

export function parseArgs(argv) {
    const out = {}
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (!arg.startsWith('--')) continue
        const key = arg.slice(2)
        const next = argv[i + 1]
        if (next && !next.startsWith('--')) {
            out[key] = next
            i++
        } else {
            out[key] = true
        }
    }
    return out
}

export function run(cmd, cmdArgs, options = {}) {
    return new Promise((resolvePromise, reject) => {
        const child = spawn(cmd, cmdArgs, {
            stdio: 'inherit',
            // На Windows npm/npx/blender — это файлы .cmd/.exe, которые без
            // shell spawn не резолвит (ENOENT). На POSIX shell не нужен.
            shell: process.platform === 'win32',
            ...options,
        })
        child.on('error', reject)
        child.on('close', (code) => {
            if (code === 0) resolvePromise()
            else reject(new Error(`"${cmd}" завершился с кодом ${code}`))
        })
    })
}

// Запускает CLI 8th Wall неинтерактивно: ответы на вопросы (путь к картинке,
// тип flat, кроп по умолчанию, выходная папка, имя маркера) передаются в stdin.
export function runImageTargetCli(imagePath, name, targetsDir) {
    const cliIndex = join(ROOT, 'node_modules/@8thwall/image-target-cli/src/index.js')
    // Для локального node-пути shell не нужен (cmd = node.exe), а вот npx на
    // Windows — это npx.cmd, без shell его не запустить.
    const [cmd, cmdArgs, shell] = existsSync(cliIndex)
        ? [process.execPath, [cliIndex], false]
        : ['npx', ['@8thwall/image-target-cli@latest'], process.platform === 'win32']

    const answers = `${imagePath}\n\n\n${targetsDir}\n${name}\n`
    console.log(`[cli] генерация метаданных маркера "${name}"...`)

    return new Promise((resolvePromise, reject) => {
        const child = spawn(cmd, cmdArgs, {
            stdio: ['pipe', 'inherit', 'inherit'],
            env: { ...process.env, OVERWRITE_FILES: 'true' },
            shell,
        })
        child.on('error', reject)
        child.on('close', (code) => {
            if (code === 0) resolvePromise()
            else reject(new Error(`image-target-cli завершился с кодом ${code}`))
        })
        child.stdin.write(answers)
        child.stdin.end()
    })
}
