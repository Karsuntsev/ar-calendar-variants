import { randomUUID } from 'node:crypto'
import { readFile, open, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export class EditorError extends Error {
    constructor(status, message) {
        super(message)
        this.status = status
    }
}

export const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
export const jsonText = value => `${JSON.stringify(value, null, 2)}\n`
export const markerPattern = /^[\p{L}\p{N}_-]{1,120}$/u
export const monthPattern = /^(0[1-9]|1[0-2])$/

export async function readEdition(root) {
    const edition = await readJson(join(root, 'edition.json'))
    if (!['basic', 'animated', 'daily-build'].includes(edition.id) ||
        typeof edition.title !== 'string' || !edition.title.trim() ||
        !Number.isInteger(edition.port) || edition.port < 1024 || edition.port > 65535) {
        throw new Error('Проверьте название и порт в edition.json.')
    }
    return edition
}

export async function readMonthIndex(site) {
    const index = await readJson(join(site, 'config', 'months.json'))
    if (index.schema !== 1 || !index.months || typeof index.months !== 'object' || Array.isArray(index.months)) {
        throw new Error('Материалы календаря отсутствуют или имеют неизвестный формат.')
    }
    const keys = Object.keys(index.months)
    for (const key of keys) {
        const month = index.months[key]
        if (!monthPattern.test(key) || !month || month.month !== Number(key) ||
            typeof month.title !== 'string' || typeof month.building !== 'string' || typeof month.demo !== 'boolean' ||
            ['calendar', 'models', 'buildings'].some(kind => month[kind] !== `content/${key}/${kind}.json`)) {
            throw new Error(`Проверьте запись месяца ${key} в config/months.json.`)
        }
    }
    if (!keys.length) throw new Error('В календаре пока нет месяцев.')
    return index
}

export async function openMonth(site, key) {
    if (!monthPattern.test(key ?? '')) throw new EditorError(400, 'Выберите месяц в списке.')
    const index = await readMonthIndex(site)
    const month = index.months[key]
    if (!Object.hasOwn(index.months, key)) throw new EditorError(404, 'Этот месяц отсутствует в данной редакции.')
    return {
        index, month, key, site, directory: join(site, 'content', key), indexPath: join(site, 'config', 'months.json'),
        calendarPath: join(site, month.calendar), modelsPath: join(site, month.models), buildingsPath: join(site, month.buildings),
    }
}

export async function withWriteLock(root, work) {
    const lockPath = join(root, '.calendar-write.lock')
    let lock
    try { lock = await open(lockPath, 'wx', 0o600) }
    catch (error) {
        if (error.code !== 'EEXIST') throw error
        throw new EditorError(409, 'Дождитесь окончания сохранения, импорта или экспорта.')
    }
    try { return await work() }
    finally {
        await lock.close()
        await rm(lockPath, { force: true })
    }
}

export async function atomicWrite(file, content) {
    const staging = `${file}.${randomUUID()}.tmp`
    try {
        await writeFile(staging, content, { flag: 'wx' })
        await rename(staging, file)
    } finally { await rm(staging, { force: true }) }
}

export async function publishChanges(changes) {
    const previous = await Promise.all(changes.map(async ([path]) => [path, await readFile(path)]))
    let written = 0
    try {
        for (const [file, contents] of changes) {
            await atomicWrite(file, contents)
            written++
        }
    } catch (error) {
        await Promise.allSettled(previous.slice(0, written).map(([file, contents]) => atomicWrite(file, contents)))
        throw error
    }
}
