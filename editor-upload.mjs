import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { EditorError, monthPattern } from './calendar-month.mjs'
import { isSameOrigin, reply } from './editor-api.mjs'
import { publishMonthUpload } from './import-month.mjs'
const MiB = 1024 * 1024
const maxImage = 20 * MiB
const maxModel = 120 * MiB
const maxUpload = maxImage + maxModel + 256 * 1024
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')
const jpegDimensions = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])
const editing = new Set()
const UploadError = EditorError

async function multipart(request, contentType) {
    const parts = []
    let bytes = 0
    // Keep the socket intact so an oversized chunked request can receive 413.
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length
        if (bytes > maxUpload) throw new UploadError(413, 'Превышен общий размер загрузки.')
        parts.push(chunk)
    }

    try {
        return await new Request('http://127.0.0.1/edit/import', {
            method: 'POST',
            headers: { 'Content-Type': contentType },
            body: Buffer.concat(parts, bytes),
        }).formData()
    } catch {
        throw new UploadError(400, 'Не удалось прочитать загруженные файлы.')
    }
}

function imageSize(bytes) {
    if (bytes.length >= 24 && bytes.subarray(0, 8).equals(pngSignature) && bytes.toString('ascii', 12, 16) === 'IHDR') {
        return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), type: 'png' }
    }
    if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return
    let index = 2
    while (index + 3 < bytes.length && bytes[index++] === 0xff) {
        while (bytes[index] === 0xff) index++
        const segment = bytes[index++]
        if (segment === 0xda || segment === 0xd9 || index + 2 > bytes.length) break
        if (segment === 0x01 || (segment >= 0xd0 && segment <= 0xd7)) continue
        const size = bytes.readUInt16BE(index)
        if (size < 2 || index + size > bytes.length) break
        if (jpegDimensions.has(segment) && size >= 8) {
            return { width: bytes.readUInt16BE(index + 5), height: bytes.readUInt16BE(index + 3), type: 'jpg' }
        }
        index += size
    }
}

function validateImage(file, bytes) {
    const size = imageSize(bytes)
    const matchesType = !file.type || file.type === 'application/octet-stream' ||
        (size?.type === 'png' && file.type === 'image/png') ||
        (size?.type === 'jpg' && file.type === 'image/jpeg')
    if (!matchesType || !size || size.width < 1 || size.height < 1 ||
        size.width > 16000 || size.height > 16000 || size.width * size.height > 48_000_000) {
        throw new UploadError(422, 'Выберите изображение PNG или JPEG размером до 48 мегапикселей.')
    }
    return size.type
}

function validateModel(file, bytes) {
    const contentTypes = ['', 'application/octet-stream', 'model/gltf-binary']
    if (!contentTypes.includes(file.type) || bytes.length < 24 || bytes.toString('ascii', 0, 4) !== 'glTF' ||
        bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length ||
        bytes.toString('ascii', 16, 20) !== 'JSON') {
        throw new UploadError(422, 'Выберите корректный файл GLB версии 2.')
    }
    const jsonLength = bytes.readUInt32LE(12)
    try {
        if (jsonLength < 2 || jsonLength > 16 * MiB || jsonLength + 20 > bytes.length) throw new Error()
        const gltf = JSON.parse(bytes.toString('utf8', 20, jsonLength + 20))
        const isLocalResource = resource => resource.uri === undefined ||
            (typeof resource.uri === 'string' && resource.uri.startsWith('data:'))
        if (gltf.asset?.version !== '2.0' || !gltf.scenes?.length || !gltf.meshes?.length ||
            ![...(gltf.buffers ?? []), ...(gltf.images ?? [])].every(isLocalResource)) throw new Error()
    } catch {
        throw new UploadError(422, 'GLB должен содержать геометрию и текстуры внутри файла.')
    }
}

function selectFiles(form) {
    const files = {}
    for (const [field, value] of form) {
        if (!['image', 'model'].includes(field) || typeof value === 'string' || Object.hasOwn(files, field)) {
            throw new UploadError(400, 'Выберите один рисунок и одну модель. Можно заменить только один из них.')
        }
        if (!value.name && !value.size) continue
        if (!value.size) throw new UploadError(422, 'Нельзя импортировать пустой файл.')
        const limit = field === 'image' ? maxImage : maxModel
        if (value.size > limit) {
            throw new UploadError(413, field === 'image' ? 'Изображение больше 20 МиБ.' : 'Модель больше 120 МиБ.')
        }
        files[field] = value
    }
    if (!files.image && !files.model) throw new UploadError(400, 'Выберите рисунок PNG/JPG или модель GLB.')
    return files
}

export async function serveEditorUpload(request, response, root, site, scheme, key) {
    if (!isSameOrigin(request, scheme)) {
        request.resume()
        reply(response, 403, { error: 'Импорт доступен в локальном редакторе.' })
        return
    }
    if (request.method !== 'POST') {
        reply(response, 405, { error: 'Для импорта отправьте файлы.' }, { Allow: 'POST' })
        return
    }
    if (!monthPattern.test(key ?? '')) {
        request.resume()
        reply(response, 400, { error: 'Выберите месяц в списке.' })
        return
    }
    const contentType = request.headers['content-type'] ?? ''
    const encoding = request.headers['content-encoding']
    if (!/^multipart\/form-data\s*;/i.test(contentType) || (encoding && encoding !== 'identity')) {
        request.resume()
        reply(response, 415, { error: 'Загрузите файлы из формы редактора.' })
        return
    }
    if (Number(request.headers['content-length']) > maxUpload) {
        reply(response, 413, { error: 'Превышен общий размер загрузки.' }, { Connection: 'close' })
        return
    }
    if (editing.has(root)) {
        request.resume()
        reply(response, 409, { error: 'Уже идёт импорт. Дождитесь его завершения.' })
        return
    }

    editing.add(root)
    const privateFiles = join(root, '.calendar-private')
    let staging
    try {
        const { image, model } = selectFiles(await multipart(request, contentType))
        await mkdir(privateFiles, { recursive: true, mode: 0o700 })
        staging = await mkdtemp(join(privateFiles, 'upload-'))
        const files = {}
        if (image) {
            const bytes = Buffer.from(await image.arrayBuffer())
            const ext = validateImage(image, bytes)
            const filepath = join(staging, `image.${ext}`)
            await writeFile(filepath, bytes, { flag: 'wx', mode: 0o600 })
            files.image = filepath
        }
        if (model) {
            const bytes = Buffer.from(await model.arrayBuffer())
            validateModel(model, bytes)
            const filepath = join(staging, 'model.glb')
            await writeFile(filepath, bytes, { flag: 'wx', mode: 0o600 })
            files.model = filepath
        }
        reply(response, 200, await publishMonthUpload(root, site, key, files, staging))
    } catch (error) {
        const status = error instanceof UploadError ? error.status : 500
        if (status === 500) console.error(error)
        const message = status === 500 ? 'Не удалось завершить импорт.' : error.message
        if (!response.destroyed) reply(response, status, { error: message },
            status === 413 ? { Connection: 'close' } : {})
    } finally {
        editing.delete(root)
        // All temporary files are in a directory allocated for this request.
        if (staging && dirname(staging) === privateFiles) {
            await rm(staging, { recursive: true, force: true }).catch(() => {})
        }
    }
}
