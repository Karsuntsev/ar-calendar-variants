import type { ModelAnchor } from './types.js'
import { readPaperArtwork, type PaperArtwork } from '../../../shared/calendar-paper-image.js'

export interface CalendarLayout {
    title?: string
    accent?: string
    background?: string
    frame?: boolean
    imageWidth?: number
    titleSize?: number
}

export interface CalendarPlacement extends ModelAnchor {
    modelId: string
}

export interface CalendarSettings {
    activeMarker?: string
    year: number
    month: number
    demoDay: number | null
    subjectLabel?: string
    demoModel?: boolean
    layout: CalendarLayout
    placement?: CalendarPlacement
    animation?: { intro: boolean }
    paperArtwork?: PaperArtwork
}

export const defaultCalendarSettings: CalendarSettings = { year: 2027, month: 1, demoDay: null, layout: {} }

const objectValue = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null

const inRange = (value: unknown, min: number, max: number): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max

const optionalNumber = (value: unknown, min: number, max: number): value is number | undefined =>
    value === undefined || inRange(value, min, max)

const optionalColor = (value: unknown): value is string | undefined =>
    value === undefined || (typeof value === 'string' && /^#[\da-f]{6}$/i.test(value))

const readLayout = (value: unknown): CalendarLayout => {
    if (value === undefined) return {}
    const layout = objectValue(value)
    if (!layout) throw new Error('Настройки макета должны быть объектом.')
    const { title, accent, background, frame, imageWidth, titleSize } = layout
    if ((title !== undefined && (typeof title !== 'string' || title.length > 60)) ||
        !optionalColor(accent) || !optionalColor(background) ||
        (frame !== undefined && typeof frame !== 'boolean') ||
        !optionalNumber(imageWidth, 0.50, 0.76) || !optionalNumber(titleSize, 46, 104)) {
        throw new Error('Проверьте заголовок, цвета, рамку и размеры макета.')
    }
    return { title, accent, background, frame, imageWidth, titleSize }
}

const readPlacement = (value: unknown): CalendarPlacement | undefined => {
    if (value === undefined) return undefined
    const placement = objectValue(value)
    if (!placement) throw new Error('Настройки привязки должны быть объектом.')
    const { modelId, tiltX, rollZ, rotationY, lift, offset, scaleFactor } = placement
    if (typeof modelId !== 'string' || !modelId || modelId.length > 240 ||
        !optionalNumber(tiltX, -180, 180) || !optionalNumber(rollZ, -180, 180) ||
        !optionalNumber(rotationY, -180, 180) || !optionalNumber(lift, -1, 1) ||
        !optionalNumber(scaleFactor, 0.10, 3) ||
        (offset !== undefined && (!Array.isArray(offset) || offset.length !== 2 ||
            !offset.every(axis => inRange(axis, -1, 1))))) {
        throw new Error('Проверьте диапазоны положения, поворота и масштаба модели.')
    }
    return { modelId, tiltX, rollZ, rotationY, lift, offset: offset as ModelAnchor['offset'], scaleFactor }
}

export const readCalendarSettings = (value: unknown): CalendarSettings => {
    const source = objectValue(value)
    if (!source) throw new Error('Ожидается объект JSON в config/calendar.json.')
    const year = source.year ?? defaultCalendarSettings.year
    const month = source.month ?? defaultCalendarSettings.month
    const demoDay = source.demoDay === undefined ? defaultCalendarSettings.demoDay : source.demoDay
    const activeMarker = source.activeMarker
    const subjectLabel = source.subjectLabel
    const animation = objectValue(source.animation)
    if (!inRange(year, 1900, 9999) || !Number.isInteger(year) || !inRange(month, 1, 12) || !Number.isInteger(month) ||
        (demoDay !== null && (!inRange(demoDay, 1, new Date(year, month, 0).getDate()) || !Number.isInteger(demoDay))) ||
        (activeMarker !== undefined && (typeof activeMarker !== 'string' || !/^[\p{L}\p{N}_-]+$/u.test(activeMarker))) ||
        (subjectLabel !== undefined && (typeof subjectLabel !== 'string' || subjectLabel.length > 160)) ||
        (source.animation !== undefined && typeof animation?.intro !== 'boolean')) {
        throw new Error('Проверьте год, месяц, демонстрационную дату, маркер и подпись.')
    }
    return { year, month, demoDay, activeMarker, subjectLabel, layout: readLayout(source.layout),
        placement: readPlacement(source.placement), animation: animation ? { intro: animation.intro === true } : undefined,
        paperArtwork: readPaperArtwork(source.paperArtwork) }
}
