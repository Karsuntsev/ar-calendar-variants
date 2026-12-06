import { describe, expect, it, vi } from 'vitest'
import { fetchCalendarContent, readMonthQuery } from '../shared/calendar-month'
import { deriveCalendarPaperFrame, readPaperArtwork, requirePaperMarkerAspect } from '../shared/calendar-paper-image'

const base = new URL('https://example.test/preview/calendar/animated/')
const entry = (month: number) => ({
    month,
    title: 'Календарь',
    building: 'Памятник',
    demo: true,
    calendar: `content/${month}/calendar.json`,
    models: `content/${month}/models.json`,
    buildings: `content/${month}/buildings.json`,
})

describe('маршрутизация месяцев', () => {
    it('берёт январь по умолчанию и сохраняет месяцы в QR-формате', () => {
        expect(readMonthQuery('')).toBe('01')
        expect(readMonthQuery('?demoDay=last&month=12')).toBe('12')
        for (const month of ['', '0', '1', '00', '13', '../01']) {
            expect(() => readMonthQuery('?month=' + month)).toThrow('неверный месяц')
        }
    })

    it('берёт календарь, здания и модели выбранного месяца внутри папки варианта', async () => {
        const fetcher = vi.fn(async () => Response.json({
            schema: 1, months: { '01': entry(1), '12': entry(12) },
        }))
        await expect(fetchCalendarContent(base, '?month=12', fetcher)).resolves.toEqual(entry(12))
        expect(fetcher).toHaveBeenCalledWith(
            new URL('https://example.test/preview/calendar/animated/config/months.json'),
            { cache: 'no-cache' },
        )
    })

    it('использует прежние настройки только для января при отсутствии манифеста', async () => {
        const fetcher = async () => new Response(null, { status: 404 })
        await expect(fetchCalendarContent(base, '', fetcher)).resolves.toMatchObject({ calendar: 'config/calendar.json' })
        await expect(fetchCalendarContent(base, '?month=02', fetcher)).rejects.toThrow('Не удалось прочитать список')
    })

    it('отклоняет чужой месяц, неверный номер и выход за папку варианта', async () => {
        const months = {
            '01': { ...entry(1), calendar: '../content/calendar.json' },
            '02': entry(3),
        }
        const fetcher = async () => Response.json({ schema: 1, months })
        await expect(fetchCalendarContent(base, '?month=01', fetcher)).rejects.toThrow('не хватает данных')
        await expect(fetchCalendarContent(base, '?month=02', fetcher)).rejects.toThrow('месяц отсутствует')
        await expect(fetchCalendarContent(base, '?month=12', fetcher)).rejects.toThrow('месяц отсутствует')
    })
})

describe('плоскость авторской страницы', () => {
    const artwork = {
        src: 'content/01/paper-ar.jpg', width: 2105, height: 2977,
        marker: { x: 215, y: 688, width: 1675, height: 1256 },
    }

    it('совмещает четыре угла напечатанного кропа с повёрнутой областью трекера', () => {
        const paper = readPaperArtwork(artwork)!
        const markerLocalWidth = 1
        const markerLocalHeight = 1256 / 1675
        expect(() => requirePaperMarkerAspect(paper, markerLocalWidth, markerLocalHeight)).not.toThrow()
        const frame = deriveCalendarPaperFrame(paper, markerLocalWidth)
        const { x, y, width, height } = artwork.marker
        for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
            const mappedX = frame.x + ((x + u * width) / paper.width - .5) * frame.width
            const mappedY = frame.y + (.5 - (y + v * height) / paper.height) * frame.height
            expect(mappedX).toBeCloseTo((u - .5) * markerLocalWidth)
            expect(mappedY).toBeCloseTo((.5 - v) * markerLocalHeight)
        }
    })

    it('отклоняет растянутый кроп, область за листом и внешний файл', () => {
        const paper = readPaperArtwork(artwork)!
        expect(() => requirePaperMarkerAspect(paper, 1, 1)).toThrow('не совпадают')
        expect(() => readPaperArtwork({ ...artwork, marker: { ...artwork.marker, y: 2200 } })).toThrow('за пределы')
        expect(() => readPaperArtwork({ ...artwork, src: 'https://example.test/art.jpg' })).toThrow('Проверьте файл')
    })
})
