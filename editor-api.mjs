import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { readCalendarSettings } from './calendar-settings.ts'
import { EditorError, jsonText, openMonth, publishChanges, readMonthIndex, withWriteLock } from './calendar-month.mjs'

const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

export function isLocalEditorRequest(request, host, port) {
    const acceptedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`])
    return host === '127.0.0.1' && loopback.has(request.socket.remoteAddress) && acceptedHosts.has(request.headers.host)
}

export const isSameOrigin = (request, scheme) => request.headers.origin === `${scheme}://${request.headers.host}`

export function reply(response, status, value, headers = {}) {
    response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', ...headers,
    }).end(JSON.stringify(value))
}

export function editorError(response, error, fallback) {
    if (error instanceof EditorError) reply(response, error.status, { error: error.message })
    else {
        console.error(error)
        reply(response, 500, { error: fallback })
    }
}

const revisionOf = contents => createHash('sha256').update(JSON.stringify(contents)).digest('hex')

async function monthData(path) {
    const [calendarText, buildingsText, modelsText] = await Promise.all([
        readFile(path.calendarPath, 'utf8'), readFile(path.buildingsPath, 'utf8'), readFile(path.modelsPath, 'utf8'),
    ])
    const settings = JSON.parse(calendarText)
    const buildings = JSON.parse(buildingsText)
    const registry = JSON.parse(modelsText)
    const options = registry[settings.activeMarker]
    const model = options?.find(item => item.isDefault) ?? options?.[0]
    return { settings, buildings, model, revision: revisionOf([calendarText, buildingsText, modelsText]) }
}

async function readBody(request) {
    const parts = []
    let length = 0
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        length += chunk.length
        if (length > 16000) throw new EditorError(413, 'Превышен размер настроек календаря.')
        parts.push(chunk)
    }
    try { return JSON.parse(Buffer.concat(parts).toString('utf8')) }
    catch { throw new EditorError(400, 'Не удалось прочитать параметры.') }
}

export async function serveEditorMonths(request, response, site, edition) {
    if (request.method !== 'GET') return reply(response, 405, { error: 'Метод недоступен.' }, { Allow: 'GET' })
    try {
        const index = await readMonthIndex(site)
        reply(response, 200, { edition, months: index.months })
    } catch (error) { editorError(response, error, 'Не удалось прочитать список месяцев.') }
}

export async function serveEditorSettings(request, response, root, site, scheme, key) {
    try {
        if (request.method === 'GET') {
            const path = await openMonth(site, key)
            const current = await monthData(path)
            const building = current.buildings[current.settings.activeMarker] ?? {}
            return reply(response, 200, { ...current, buildings: undefined, building, month: path.month })
        }
        if (request.method !== 'PUT') return reply(response, 405, { error: 'Метод недоступен.' }, { Allow: 'GET, PUT' })
        if (!isSameOrigin(request, scheme) || request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
            return reply(response, 403, { error: 'Откройте настройки в локальном редакторе.' })
        }
        const body = await readBody(request)
        const revision = await withWriteLock(root, async () => {
            const path = await openMonth(site, key)
            const current = await monthData(path)
            if (body?.revision !== current.revision || !current.model || body.placement?.modelId !== current.model.id) {
                throw new EditorError(409, 'Настройки или модель изменились. Обновите редактор.')
            }
            if (typeof body.building !== 'string' || !body.building.trim() || body.building.length > 160 ||
                typeof body.architect !== 'string' || body.architect.length > 160) {
                throw new EditorError(400, 'Проверьте название здания и имя архитектора.')
            }
            const building = body.building.trim()
            const architect = body.architect.trim()
            const settings = { ...current.settings, placement: body.placement, subjectLabel: building }
            try { settings.placement = readCalendarSettings(settings).placement }
            catch (error) { throw new EditorError(400, error.message) }
            const buildings = current.buildings
            buildings[settings.activeMarker] = { ...buildings[settings.activeMarker], name: building, architect }
            path.month.building = building
            await publishChanges([
                [path.buildingsPath, jsonText(buildings)], [path.calendarPath, jsonText(settings)],
                [path.indexPath, jsonText(path.index)],
            ])
            return (await monthData(path)).revision
        })
        reply(response, 200, { revision })
    } catch (error) { editorError(response, error, 'Не удалось обработать параметры календаря.') }
}
