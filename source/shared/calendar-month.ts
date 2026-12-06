export const DEFAULT_MONTH = '01'

export interface CalendarContent {
    month?: number
    title?: string
    building?: string
    demo?: boolean
    calendar: string
    models: string
    buildings: string
}

const MONTH_PATTERN = /^(0[1-9]|1[0-2])$/
const LEGACY_CONTENT: CalendarContent = {
    calendar: 'config/calendar.json',
    models: 'config/models.json',
    buildings: 'config/buildings.json',
}

export function readMonthQuery(query: string) {
    const month = new URLSearchParams(query).get('month') ?? DEFAULT_MONTH
    if (!MONTH_PATTERN.test(month)) throw new Error('В ссылке указан неверный месяц календаря.')
    return month
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown> : undefined
}

export function isContentPath(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 512 &&
        value.split('/').every(part => /^[\p{L}\p{N}_.-]+$/u.test(part) && part !== '.' && part !== '..')
}

export async function fetchCalendarContent(
    base: URL,
    query: string,
    fetcher: typeof fetch = fetch,
): Promise<CalendarContent> {
    const id = readMonthQuery(query)
    const response = await fetcher(new URL('config/months.json', base), { cache: 'no-cache' })
    if (response.status === 404 && id === DEFAULT_MONTH) return LEGACY_CONTENT
    if (!response.ok) throw new Error('Не удалось прочитать список месяцев календаря.')

    const list = asRecord(await response.json())
    const months = asRecord(list?.months)
    if (list?.schema !== 1 || !months) throw new Error('Список месяцев имеет неверный формат.')
    const entry = Object.hasOwn(months, id) ? asRecord(months[id]) : undefined
    if (!entry || entry.month !== Number(id)) throw new Error('Этот месяц отсутствует в сборке календаря.')

    const { month, title, building, demo, calendar, models, buildings } = entry
    if (typeof month !== 'number' || typeof title !== 'string' || typeof building !== 'string' ||
        typeof demo !== 'boolean' || !isContentPath(calendar) || !isContentPath(models) || !isContentPath(buildings)) {
        throw new Error('В списке месяцев не хватает данных или файлов календаря.')
    }
    return { month, title, building, demo, calendar, models, buildings }
}
