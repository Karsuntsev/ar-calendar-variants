import { asRecord, isContentPath } from './calendar-month.js'

export interface PaperRect { x: number; y: number; width: number; height: number }
export interface PaperLayout { width: number; height: number; marker: PaperRect }
export interface PaperArtwork extends PaperLayout {
    src: string
}

const TEXTURE_MAX_EDGE = 2048
const TEXTURE_MAX_WIDTH = 1400

const isPositiveDimension = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 8192
const isFiniteNumber = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value)

export function readPaperRect(value: unknown, page: { width: number; height: number }): PaperRect | undefined {
    const { x, y, width, height } = asRecord(value) ?? {}
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height) ||
        x < 0 || y < 0 || width < 1 || height < 1 ||
        x + width > page.width + 0.0001 || y + height > page.height + 0.0001) return
    return { x, y, width, height }
}

export function readPaperArtwork(value: unknown): PaperArtwork | undefined {
    if (value === undefined) return undefined
    const { src, width, height, marker } = asRecord(value) ?? {}
    if (!isContentPath(src) || !/\.(jpe?g|png|webp)$/i.test(src) ||
        !isPositiveDimension(width) || !isPositiveDimension(height)) {
        throw new Error('Проверьте файл и размеры печатной страницы для AR.')
    }
    const bounds = readPaperRect(marker, { width, height })
    if (!bounds) throw new Error('Область распознавания выходит за пределы печатной страницы для AR.')
    return { src, width, height, marker: bounds }
}

export function requirePaperMarkerAspect(paper: PaperLayout, markerLocalWidth: number, markerLocalHeight: number) {
    const deviation = (paper.marker.width / paper.marker.height) / (markerLocalWidth / markerLocalHeight) - 1
    if (!(Math.abs(deviation) <= 0.01)) {
        throw new Error('Размеры области распознавания на странице и изображения маркера не совпадают.')
    }
}

export function deriveCalendarPaperFrame(paper: PaperLayout, markerLocalWidth: number) {
    // Page coordinates start in the upper-left. The tracked page's coordinate
    // origin is the center of the processed marker and positive Y points up.
    const unitsPerPixel = markerLocalWidth / paper.marker.width
    return {
        width: paper.width * unitsPerPixel,
        height: paper.height * unitsPerPixel,
        x: (paper.width / 2 - (paper.marker.x + paper.marker.width / 2)) * unitsPerPixel,
        y: ((paper.marker.y + paper.marker.height / 2) - paper.height / 2) * unitsPerPixel,
    }
}

export async function decodePaperImage(src: URL, dimensions: { width: number; height: number }) {
    const image = new Image()
    image.src = src.href
    await image.decode()
    if (image.naturalWidth !== dimensions.width || image.naturalHeight !== dimensions.height) {
        throw new Error('Размер файла страницы не совпадает с настройками календаря.')
    }
    return image
}

export async function drawAuthoredPaper(canvas: HTMLCanvasElement, base: URL, paper: PaperArtwork) {
    const image = await decodePaperImage(new URL(paper.src, base), paper)
    const resolution = Math.min(1, TEXTURE_MAX_WIDTH / paper.width, TEXTURE_MAX_EDGE / paper.height)
    canvas.width = Math.max(1, Math.round(paper.width * resolution))
    canvas.height = Math.max(1, Math.round(paper.height * resolution))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Не удалось создать текстуру страницы.')
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return paper
}
