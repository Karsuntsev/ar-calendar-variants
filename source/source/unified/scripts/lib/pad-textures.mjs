// Паддинг и сжатие текстур GLB: лечит mip-bleeding «запечённых» атласов и
// уменьшает вес картинок, не меняя их разрешение (ресайза здесь нет: модели
// уже экспортируются с минимально приемлемыми размерами текстур).
//
// Проблема: текстуры-атласы в моделях запеклись без margin/dilation, и UV-острова
// разделены чёрными «полями». Вблизи это не видно, но при отдалении и наклоне
// GPU переходит на грубые мипы, подмешивает фон в края островов — по граням
// фейсов появляется тёмная «сетка». Диагностика на телефоне подтвердила: без
// мипмапов артефакт уходит.
//
// Решение: перед выкладкой в public/ заливаем цвета островов во ВСЕ незанятые
// тексели (полная dilation, а не фиксированный margin) и только после этого
// отдаём GLB браузеру — мипмапы строятся уже по «залитой» текстуре, поэтому
// фон не подмешивается ни на одном уровне вплоть до самых грубых. Исходные
// GLB в inbox/ не меняются, поэтому повторный `npm run import` идемпотентен,
// а перезапекать модель в Blender не требуется.
//
// Почему полная заливка, а не margin: mip-тексель уровня L накрывает 2^L
// исходных текселей, и чтобы он не задел фон, паддинг должен быть не меньше
// 2^(L-1). На дальних дистанциях используются мипы 64–128 px — фиксированного
// margin в 16 px не хватало, полосы возвращались при взгляде издалека.
//
// Как строится маска занятых текселей: по геометрии. Для каждого изображения
// собираем примитивы, которые на него ссылаются через материалы, читаем
// TEXCOORD_0/1 и растеризуем UV-треугольники в маску (с учётом wrapping для
// тайловых текстур). Затем BFS-дилатация: каждый незанятый тексель в радиусе
// паддинга получает цвет ближайшего занятого.
//
// Сжатие: после паддинга изображение перекодируется: для цветовых карт —
// PNG / WebP q<quality> / WebP near-lossless / WebP lossless (выбирается
// лучший по качеству вариант, не раздувающий файл), для карт данных (нормали,
// ORM и т.п.) — только lossless, чтобы лоссовое кодирование не давало швов и
// ступенек. Конвертация PNG/JPEG -> WebP оформляется по спецификации glTF:
// mimeType = image/webp и ссылка в texture.extensions.EXT_texture_webp (как
// экспортирует Blender), core texture.source при этом убирается.

import { readFileSync, writeFileSync } from 'node:fs'
import sharp from 'sharp'

const GLB_MAGIC = 0x46546c67
const CHUNK_JSON = 0x4e4f534a
const CHUNK_BIN = 0x004e4942

// Разбирает GLB на JSON и BIN-чанки.
const parseGlb = (buffer) => {
    if (buffer.readUInt32LE(0) !== GLB_MAGIC) throw new Error('не GLB: неверная сигнатура')
    if (buffer.readUInt32LE(4) !== 2) {
        throw new Error(`неподдерживаемая версия GLB: ${buffer.readUInt32LE(4)}`)
    }
    let offset = 12
    let json = null
    let bin = null
    while (offset + 8 <= buffer.length) {
        const length = buffer.readUInt32LE(offset)
        const type = buffer.readUInt32LE(offset + 4)
        offset += 8
        const data = buffer.subarray(offset, offset + length)
        offset += length
        if (type === CHUNK_JSON) json = JSON.parse(data.toString('utf8'))
        else if (type === CHUNK_BIN) bin = data
    }
    if (!json) throw new Error('в GLB нет JSON-чанка')
    return { json, bin: bin || Buffer.alloc(0) }
}

// Собирает GLB обратно: JSON-чанк добивается пробелами, BIN — нулями до 4 байт.
const buildGlb = (json, bin) => {
    const jsonRaw = Buffer.from(JSON.stringify(json), 'utf8')
    const jsonPad = (4 - (jsonRaw.length % 4)) % 4
    const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)])
    const binPad = (4 - (bin.length % 4)) % 4
    const binChunk = Buffer.concat([bin, Buffer.alloc(binPad)])

    const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length
    const out = Buffer.alloc(total)
    out.writeUInt32LE(GLB_MAGIC, 0)
    out.writeUInt32LE(2, 4)
    out.writeUInt32LE(total, 8)
    out.writeUInt32LE(jsonChunk.length, 12)
    out.writeUInt32LE(CHUNK_JSON, 16)
    jsonChunk.copy(out, 20)
    const binHeader = 20 + jsonChunk.length
    out.writeUInt32LE(binChunk.length, binHeader)
    out.writeUInt32LE(CHUNK_BIN, binHeader + 4)
    binChunk.copy(out, binHeader + 8)
    return out
}

const COMPONENTS = {
    5120: { size: 1, read: 'readInt8', max: 127 },
    5121: { size: 1, read: 'readUInt8', max: 255 },
    5122: { size: 2, read: 'readInt16LE', max: 32767 },
    5123: { size: 2, read: 'readUInt16LE', max: 65535 },
    5125: { size: 4, read: 'readUInt32LE', max: 4294967295 },
    5126: { size: 4, read: 'readFloatLE', max: 1 },
}

// Читает VEC2-аксессор (UV) в Float32Array. Поддерживает byteStride и
// нормализованные целочисленные компоненты; sparse-аксессоры в моделях не
// встречаются — на них предупреждаем и пропускаем.
const readUv = (json, bin, accessorIndex) => {
    const accessor = json.accessors[accessorIndex]
    if (!accessor || accessor.bufferView === undefined) return null
    if (accessor.sparse) {
        console.warn(`[tex] sparse-аксессор ${accessorIndex} не поддержан — пропускаю`)
        return null
    }
    const view = json.bufferViews[accessor.bufferView]
    const component = COMPONENTS[accessor.componentType]
    const stride = view.byteStride || component.size * 2
    const start = (view.byteOffset || 0) + (accessor.byteOffset || 0)
    const normalizedDivisor = accessor.normalized ? component.max : 1
    const uv = new Float32Array(accessor.count * 2)
    for (let i = 0; i < accessor.count; i++) {
        for (let c = 0; c < 2; c++) {
            const value = bin[component.read](start + i * stride + c * component.size)
            uv[i * 2 + c] = value / normalizedDivisor
        }
    }
    return uv
}

// Читает индексы примитива в Uint32Array.
const readIndices = (json, bin, accessorIndex) => {
    const accessor = json.accessors[accessorIndex]
    if (!accessor || accessor.bufferView === undefined) return null
    const view = json.bufferViews[accessor.bufferView]
    const component = COMPONENTS[accessor.componentType]
    const stride = view.byteStride || component.size
    const start = (view.byteOffset || 0) + (accessor.byteOffset || 0)
    const indices = new Uint32Array(accessor.count)
    for (let i = 0; i < accessor.count; i++) {
        indices[i] = bin[component.read](start + i * stride)
    }
    return indices
}

// Ключи, которые могут быть у textureInfo в glTF (с учётом расширений вроде
// KHR_texture_transform). Нужны, чтобы отличить ссылку на текстуру от прочих
// объектов с полем index.
const TEXTURE_INFO_KEYS = new Set([
    'index', 'texCoord', 'scale', 'strength', 'channel', 'rotation', 'offset',
    'extensions', 'extras',
])

// Рекурсивно собирает textureInfo-объекты материала (со всеми расширениями).
// slot — имя поля материала, из которого пришла ссылка (baseColorTexture,
// normalTexture, metallicRoughnessTexture…): по нему понимаем, карта данных
// это или цвет.
const collectTextureInfos = (node, out, slot = '') => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
        node.forEach((child) => collectTextureInfos(child, out, slot))
        return
    }
    if (
        Number.isInteger(node.index) &&
        Object.keys(node).every((key) => TEXTURE_INFO_KEYS.has(key))
    ) {
        out.push({
            index: node.index,
            texCoord: Number.isInteger(node.texCoord) ? node.texCoord : 0,
            slot,
        })
        return
    }
    for (const [key, value] of Object.entries(node)) collectTextureInfos(value, out, key)
}

// Карты данных: лоссовое WebP на них даёт артефакты, поэтому жмём lossless.
const DATA_SLOT_RE = /normal|occlusion|metallic|roughness|metalness|height|bump|displacement|specular/i

// Изображение считается картой данных, если все материалы ссылаются на него
// только из «data»-слотов. Неизвестный слот — считаем цветом (безопаснее).
const isDataImage = (slotSet) =>
    slotSet !== undefined && slotSet.size > 0 && [...slotSet].every((slot) => DATA_SLOT_RE.test(slot))

// Изображение текстуры: core-поле source либо WebP/BasisU-расширения.
const imageIndexForTexture = (texture) => {
    const extensions = texture.extensions || {}
    if (extensions.KHR_texture_basisu) return { unsupported: 'KHR_texture_basisu' }
    return { imageIndex: texture.source ?? extensions.EXT_texture_webp?.source }
}

// Для каждого изображения собирает примитивы и UV-наборы, которые на него
// ссылаются через материалы: imageIndex -> [{ meshIndex, primIndex, uvSet }],
// а также наборы слотов: imageIndex -> Set(имя поля материала).
const collectUsage = (json) => {
    const usage = new Map()
    const slots = new Map()
    const unsupported = new Set()
    const materials = json.materials || []

    ;(json.meshes || []).forEach((mesh, meshIndex) => {
        (mesh.primitives || []).forEach((primitive, primIndex) => {
            if (primitive.material === undefined) return
            const material = materials[primitive.material]
            if (!material) return
            const infos = []
            collectTextureInfos(material, infos)
            const seen = new Set()
            for (const info of infos) {
                const key = `${info.index}:${info.texCoord}`
                if (seen.has(key)) continue
                seen.add(key)
                const texture = (json.textures || [])[info.index]
                if (!texture) continue
                const mapped = imageIndexForTexture(texture)
                if (mapped.unsupported) {
                    unsupported.add(mapped.unsupported)
                    continue
                }
                if (mapped.imageIndex === undefined) continue
                if (!usage.has(mapped.imageIndex)) usage.set(mapped.imageIndex, [])
                usage.get(mapped.imageIndex).push({ meshIndex, primIndex, uvSet: info.texCoord })
                if (!slots.has(mapped.imageIndex)) slots.set(mapped.imageIndex, new Set())
                slots.get(mapped.imageIndex).add(info.slot)
            }
        })
    })

    return { usage, slots, unsupported }
}

const inRange = (value, size) => value >= 0 && value < size

// Растеризует UV-треугольники всех примитивов изображения в маску занятых
// текселей. Для тайловых текстур (UV вне [0,1]) координаты оборачиваются по
// модулю — это соответствует повтору текстуры при сэмплировании.
const rasterizeMask = (json, bin, entries, width, height) => {
    const mask = new Uint8Array(width * height)
    const seenTriangles = new Set()
    let tiled = false
    let covered = 0

    const wrapCoord = (value, size) => ((value % size) + size) % size

    for (const { meshIndex, primIndex, uvSet } of entries) {
        const primitive = json.meshes[meshIndex]?.primitives[primIndex]
        const uvAccessor = primitive?.attributes?.[`TEXCOORD_${uvSet}`]
        if (uvAccessor === undefined) continue
        const uv = readUv(json, bin, uvAccessor)
        if (!uv) continue
        const indices = primitive.indices !== undefined
            ? readIndices(json, bin, primitive.indices)
            : null

        for (let i = 0; i < uv.length; i++) {
            if (uv[i] < -1e-3 || uv[i] > 1 + 1e-3) tiled = true
        }

        const triangleCount = indices ? indices.length / 3 : uv.length / 6
        for (let t = 0; t < triangleCount; t++) {
            const ia = indices ? indices[t * 3] : t * 3
            const ib = indices ? indices[t * 3 + 1] : t * 3 + 1
            const ic = indices ? indices[t * 3 + 2] : t * 3 + 2
            const ax = uv[ia * 2]
            const ay = uv[ia * 2 + 1]
            const bx = uv[ib * 2]
            const by = uv[ib * 2 + 1]
            const cx = uv[ic * 2]
            const cy = uv[ic * 2 + 1]

            const denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
            if (Math.abs(denom) < 1e-12) continue

            // Одинаковые UV-треугольники (повторяющиеся окна и т.п.) не
            // растеризуем повторно — экономит время на больших моделях.
            const key = `${ax.toFixed(6)},${ay.toFixed(6)},${bx.toFixed(6)},` +
                `${by.toFixed(6)},${cx.toFixed(6)},${cy.toFixed(6)}`
            if (seenTriangles.has(key)) continue
            seenTriangles.add(key)

            const minX = Math.floor(Math.min(ax, bx, cx) * width - 0.5)
            const maxX = Math.ceil(Math.max(ax, bx, cx) * width - 0.5)
            const minY = Math.floor(Math.min(ay, by, cy) * height - 0.5)
            const maxY = Math.ceil(Math.max(ay, by, cy) * height - 0.5)

            for (let y = minY; y <= maxY; y++) {
                const py = (y + 0.5) / height
                const ty = tiled ? wrapCoord(y, height) : y
                if (!tiled && !inRange(ty, height)) continue
                for (let x = minX; x <= maxX; x++) {
                    const px = (x + 0.5) / width
                    const w0 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / denom
                    if (w0 < -1e-6) continue
                    const w1 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / denom
                    if (w1 < -1e-6 || w0 + w1 > 1 + 1e-6) continue
                    const tx = tiled ? wrapCoord(x, width) : x
                    if (!tiled && !inRange(tx, width)) continue
                    const index = ty * width + tx
                    if (!mask[index]) {
                        mask[index] = 1
                        covered += 1
                    }
                }
            }
        }
    }

    return { mask, covered, tiled }
}

const NEIGHBORS = [[1, 0], [-1, 0], [0, 1], [0, -1]]

// BFS-дилатация: каждый незанятый тексель получает цвет ближайшего занятого
// (полная заливка фона). wrap включается для тайловых текстур — тогда BFS
// корректно перетекает через край текстуры.
const dilate = (pixels, width, height, channels, mask, wrap) => {
    const wrapCoord = (value, size) => ((value % size) + size) % size
    const inBounds = (x, y) => x >= 0 && y >= 0 && x < width && y < height

    let frontier = []
    for (let index = 0; index < mask.length; index++) {
        if (!mask[index]) continue
        const x = index % width
        const y = (index / width) | 0
        for (const [dx, dy] of NEIGHBORS) {
            const nx = x + dx
            const ny = y + dy
            const neighbor = wrap
                ? wrapCoord(ny, height) * width + wrapCoord(nx, width)
                : inBounds(nx, ny) ? ny * width + nx : -1
            if (neighbor !== -1 && !mask[neighbor]) {
                frontier.push(index)
                break
            }
        }
    }

    while (frontier.length > 0) {
        const next = []
        for (const index of frontier) {
            const x = index % width
            const y = (index / width) | 0
            for (const [dx, dy] of NEIGHBORS) {
                const nx = x + dx
                const ny = y + dy
                const neighbor = wrap
                    ? wrapCoord(ny, height) * width + wrapCoord(nx, width)
                    : inBounds(nx, ny) ? ny * width + nx : -1
                if (neighbor === -1 || mask[neighbor]) continue
                for (let c = 0; c < channels; c++) {
                    pixels[neighbor * channels + c] = pixels[index * channels + c]
                }
                mask[neighbor] = 1
                next.push(neighbor)
            }
        }
        frontier = next
    }
}

// Паддит (если нужно) и перекодирует одно изображение. Разрешение не меняется.
// Правила выбора формата:
//   - режим --lossless — только lossless-варианты (PNG / lossless WebP);
//   - источник уже сжат с потерями (WebP/JPEG из Blender) — идём от лучшего
//     качества к худшему и берём первый вариант, который НЕ больше исходника:
//     повторное кодирование вслепую раздувает файл (Letchika: 1.5 МБ -> 2.7 МБ
//     при q95, а lossless-перекодирование нормалей — в 13 раз). Качество
//     подбирается под исходник, ниже пола не опускаемся;
//   - PNG-источник — самый маленький из (PNG, WebP q<quality>, near-lossless,
//     lossless); для карт данных (нормали, ORM) — только PNG/lossless, чтобы
//     не появились швы и ступеньки.
// Возвращает { bytes, format, padded }.
const reencodeImage = async (bytes, {
    mask, tiled, width, height, dataMap, quality, lossless, pad,
}) => {
    const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true })
    const { channels } = info
    const pixels = Buffer.from(data)
    if (pad) dilate(pixels, width, height, channels, Uint8Array.from(mask), tiled)

    // Свежий sharp на каждый вариант: инстансы одноразовые, а из raw-буфера
    // собрать пайплайн дешевле, чем декодировать исходник ещё раз.
    const image = () => sharp(pixels, { raw: { width, height, channels } })
    const encode = async (format, promise) => {
        try {
            return { format, bytes: await promise }
        } catch {
            return null // не закодировалось — вариант не участвует в выборе
        }
    }
    const webpLossless = () => encode('webp', image().webp({ lossless: true, effort: 4 }).toBuffer())
    const webpNear = () => encode('webp', image().webp({ nearLossless: true, quality: 100 }).toBuffer())
    const webpQ = (q) => encode('webp', image().webp({ quality: q, effort: 4 }).toBuffer())
    const png = () => encode('png', image().png({ compressionLevel: 9 }).toBuffer())
    const smallest = (items) => items
        .filter(Boolean)
        .sort((a, b) => a.bytes.length - b.bytes.length)[0]
    const pick = (best) => {
        if (!best) throw new Error('не удалось перекодировать изображение')
        return { ...best, padded: pad }
    }

    const metadata = await sharp(bytes).metadata()

    if (lossless) {
        return pick(smallest([await png(), await webpLossless()]))
    }

    const lossySource = ['webp', 'jpeg', 'jpg'].includes(metadata.format)
    if (lossySource) {
        // Пол качества: карты данных нельзя опускать слишком низко, у цвета
        // запас шире. Лестница идёт от lossless к q65 и останавливается на
        // первом варианте, который влезает в исходный размер.
        const floor = Math.min(dataMap ? 90 : 70, quality)
        const ladder = [
            webpLossless,
            webpNear,
            ...[100, 95, 90, 85, 80, 75, 70, 65]
                .filter((q) => q >= floor && q <= quality)
                .map((q) => () => webpQ(q)),
        ]
        let fallback = null
        for (const make of ladder) {
            const result = await make()
            if (!result) continue
            fallback = result
            if (result.bytes.length <= bytes.length) return pick(result)
        }
        return pick(fallback)
    }

    // Источник без потерь (PNG): карты данных — только PNG/lossless,
    // цветовые — плюс лоссовые варианты.
    const native = await png()
    const candidates = dataMap
        ? [native, await webpLossless()]
        : [native, await webpQ(quality), await webpNear(), await webpLossless()]
    return pick(smallest(candidates))
}

// Переводит изображение на WebP: mimeType + EXT_texture_webp на текстурах,
// которые ссылались на него через core source (как экспортирует Blender).
// Возвращает true, если что-то изменилось.
const convertImageToWebp = (json, imageIndex) => {
    const image = json.images[imageIndex]
    if (image.mimeType === 'image/webp') return false
    image.mimeType = 'image/webp'
    ;(json.textures || []).forEach((texture) => {
        if (texture.source !== imageIndex) return
        texture.extensions = {
            ...texture.extensions,
            EXT_texture_webp: { source: imageIndex },
        }
        delete texture.source
    })
    return true
}

// Основная функция: читает GLB, паддит и перекодирует текстуры, пишет результат.
// Разрешение изображений не меняется. Возвращает статистику для лога импорта.
//   quality  — качество WebP для цветовых карт (по умолчанию 95);
//   lossless — только lossless-кодирование (A/B и диагностика).
export const padGltfTextures = async (srcPath, destPath, { quality = 95, lossless = false } = {}) => {
    const source = readFileSync(srcPath)
    const { json, bin } = parseGlb(source)
    const stats = {
        images: (json.images || []).length,
        padded: 0,
        encoded: 0,
        converted: 0,
        bytesBefore: 0,
        bytesAfter: 0,
        skipped: [],
    }

    if (stats.images === 0 || !json.buffers?.length) {
        writeFileSync(destPath, source)
        return stats
    }

    const { usage, slots, unsupported } = collectUsage(json)
    unsupported.forEach((name) => stats.skipped.push(name))

    // bufferView -> изображения, которые на него ссылаются. Общий view для
    // нескольких картинок — редкость; такие не трогаем, чтобы не сломать ссылки.
    const viewImages = new Map()
    ;(json.images || []).forEach((image, index) => {
        if (image.bufferView === undefined) return
        if (!viewImages.has(image.bufferView)) viewImages.set(image.bufferView, [])
        viewImages.get(image.bufferView).push(index)
    })
    const accessorViews = new Set(
        (json.accessors || []).map((a) => a.bufferView).filter((v) => v !== undefined)
    )

    // 1. Готовим паддинг + перекодирование по каждой картинке, не трогая BIN.
    const replacements = new Map()
    for (let index = 0; index < (json.images || []).length; index++) {
        const image = json.images[index]
        if (image.bufferView === undefined) continue // внешний uri — не трогаем
        const viewIndex = image.bufferView
        const view = json.bufferViews[viewIndex]
        const entries = usage.get(index)
        if (!entries || entries.length === 0) {
            stats.skipped.push(`img${index}: нет геометрии`)
            continue
        }
        if (viewImages.get(viewIndex).length > 1) {
            stats.skipped.push(`img${index}: общий bufferView`)
            continue
        }

        const start = view.byteOffset || 0
        const bytes = bin.subarray(start, start + view.byteLength)

        let metadata
        try {
            metadata = await sharp(bytes).metadata()
        } catch (err) {
            stats.skipped.push(`img${index}: ${err.message}`)
            continue
        }
        if (!metadata.width || !metadata.height) {
            stats.skipped.push(`img${index}: нет размеров`)
            continue
        }

        const { mask, covered, tiled } = rasterizeMask(
            json, bin, entries, metadata.width, metadata.height
        )
        if (covered === 0) {
            stats.skipped.push(`img${index}: UV не найдены`)
            continue
        }

        // Полностью занятое изображение (без полей) не паддим, но всё равно
        // перекодируем — экономия формата не зависит от паддинга.
        const pad = covered < mask.length
        try {
            const result = await reencodeImage(bytes, {
                mask,
                tiled,
                width: metadata.width,
                height: metadata.height,
                dataMap: isDataImage(slots.get(index)),
                quality,
                lossless,
                pad,
            })
            replacements.set(viewIndex, result)
            stats.encoded += 1
            if (pad) stats.padded += 1
            stats.bytesBefore += bytes.length
            stats.bytesAfter += result.bytes.length
            if (result.format === 'webp' && convertImageToWebp(json, index)) {
                stats.converted += 1
            }
        } catch (err) {
            stats.skipped.push(`img${index}: ${err.message}`)
        }
    }

    // Конвертированные изображения требуют регистрации расширения.
    if (stats.converted > 0) {
        const used = new Set(json.extensionsUsed || [])
        used.add('EXT_texture_webp')
        json.extensionsUsed = [...used]
    }

    // 2. Собираем новый BIN: не-картиночные view и «пропущенные» картинки
    // копируются как есть, для перекодированных место освобождается (данные
    // добавятся в шаге 3) — так файл не пухнет от старых байтов.
    const chunks = []
    let cursor = 0
    const append = (slice) => {
        const pad = (4 - (cursor % 4)) % 4
        if (pad > 0) {
            chunks.push(Buffer.alloc(pad))
            cursor += pad
        }
        const offset = cursor
        chunks.push(slice)
        cursor += slice.length
        return offset
    }

    for (let index = 0; index < (json.bufferViews || []).length; index++) {
        const view = json.bufferViews[index]
        const isImage = viewImages.has(index)
        const willReplace = replacements.has(index) && !accessorViews.has(index)
        if (isImage && willReplace) continue
        const start = view.byteOffset || 0
        view.byteOffset = append(bin.subarray(start, start + view.byteLength))
    }

    // 3. Добавляем перекодированные картинки. Если view делится с геометрией —
    // картинке выделяем новый bufferView, исходный оставляем геометрии.
    for (const [viewIndex, replacement] of replacements) {
        const offset = append(replacement.bytes)
        if (accessorViews.has(viewIndex)) {
            json.bufferViews.push({
                buffer: json.bufferViews[viewIndex].buffer ?? 0,
                byteOffset: offset,
                byteLength: replacement.bytes.length,
            })
            json.images[viewImages.get(viewIndex)[0]].bufferView = json.bufferViews.length - 1
        } else {
            const view = json.bufferViews[viewIndex]
            view.byteOffset = offset
            view.byteLength = replacement.bytes.length
        }
    }

    const newBin = Buffer.concat(chunks)
    if (json.buffers[0]) json.buffers[0].byteLength = newBin.length
    writeFileSync(destPath, buildGlb(json, newBin))
    return stats
}
