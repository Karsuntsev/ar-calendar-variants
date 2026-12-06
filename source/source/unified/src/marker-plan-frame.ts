// The application uses raw reality.imagefound poses, not Studio's recentered
// image-target events. Raw units are the processed crop's height, and its
// origin is the crop center. image-target-cli rotates the saved original image
// clockwise before cropping when isRotated=true; the raw target axes undo that
// preprocessing. Keep this conversion separate from the AR tracking pose.

export interface MarkerTargetMetadata {
    name?: string
    type?: string
    properties?: {
        left: number
        top: number
        width: number
        height: number
        originalWidth: number
        originalHeight: number
        isRotated?: boolean
    }
    resources?: {
        originalImage?: string
        croppedImage?: string
        thumbnailImage?: string
        luminanceImage?: string
    }
}

interface PlanPoint { x: number; y: number }

// originalWidth/Height and pixel coordinates refer to resources.originalImage
// as saved by the CLI, including its preprocessing rotation, not the input file.
const validatedProperties = (metadata: MarkerTargetMetadata | null | undefined) => {
    const properties = metadata?.properties
    if (!properties || typeof properties !== 'object') {
        throw new Error('Нет метаданных размеров генплана-маркера.')
    }
    if (metadata?.type && metadata.type !== 'PLANAR' && metadata.type !== 'FLAT') {
        throw new Error('Выравнивание поддерживает только плоский генплан-маркер.')
    }
    for (const key of ['left', 'top', 'width', 'height', 'originalWidth', 'originalHeight'] as const) {
        if (typeof properties[key] !== 'number' || !Number.isFinite(properties[key])) {
            throw new Error('Некорректные размеры генплана-маркера.')
        }
    }
    const { left, top, width, height, originalWidth, originalHeight, isRotated } = properties
    if (width <= 0 || height <= 0 || originalWidth <= 0 || originalHeight <= 0 ||
        (isRotated !== undefined && typeof isRotated !== 'boolean')) {
        throw new Error('Некорректные размеры генплана-маркера.')
    }
    // Permit only floating-point noise at a crop boundary, never a real
    // out-of-image crop. CLI metadata normally uses integer pixel coordinates.
    const tolerance = Math.max(1, originalWidth, originalHeight) * 1e-9
    if (left < -tolerance || top < -tolerance ||
        left + width > originalWidth + tolerance ||
        top + height > originalHeight + tolerance) {
        throw new Error('Область распознавания выходит за пределы генплана.')
    }
    if (!Number.isFinite(originalWidth / height) || !Number.isFinite(originalHeight / height)) {
        throw new Error('Некорректный масштаб генплана-маркера.')
    }
    return properties
}

const validatedPoint = (point: PlanPoint) => {
    if (!point || typeof point.x !== 'number' || typeof point.y !== 'number' ||
        !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
        throw new Error('Некорректная точка генплана.')
    }
    return point
}

export const deriveMarkerPlanFrame = (metadata: MarkerTargetMetadata | null | undefined) => {
    const { left, top, width, height, originalWidth, originalHeight, isRotated } = validatedProperties(metadata)
    const x = (originalWidth / 2 - (left + width / 2)) / height
    const y = (top + height / 2 - originalHeight / 2) / height
    return {
        // PlaneGeometry dimensions BEFORE rotation; center is AFTER rotation.
        width: originalWidth / height,
        height: originalHeight / height,
        center: isRotated ? { x: -y, y: x } : { x, y },
        rotationRadians: isRotated ? Math.PI / 2 : 0,
        originalWidth,
        originalHeight,
    }
}

// A texture cut to the tracked crop needs no offset from the raw target origin.
export const deriveMarkerCropFrame = (metadata: MarkerTargetMetadata) => {
    const { width, height, isRotated } = validatedProperties(metadata)
    return {
        width: width / height,
        height: 1,
        rotationRadians: isRotated ? Math.PI / 2 : 0,
    }
}

// Full saved-image pixels -> the existing anchorGroup's local XY coordinates.
// Coordinates outside the raster are intentionally allowed (no clamping), so
// camera navigation and the inverse remain a consistent affine conversion.
export const markerPixelToPlanPoint = (
    metadata: MarkerTargetMetadata | null | undefined,
    point: PlanPoint,
): PlanPoint => {
    const { left, top, width, height, isRotated } = validatedProperties(metadata)
    const { x: u, y: v } = validatedPoint(point)
    const x = (u - (left + width / 2)) / height
    const y = (top + height / 2 - v) / height
    return isRotated ? { x: -y, y: x } : { x, y }
}

export const planPointToMarkerPixel = (
    metadata: MarkerTargetMetadata | null | undefined,
    point: PlanPoint,
): PlanPoint => {
    const { left, top, width, height, isRotated } = validatedProperties(metadata)
    const local = validatedPoint(point)
    const x = isRotated ? local.y : local.x
    const y = isRotated ? -local.x : local.y
    return { x: x * height + left + width / 2, y: top + height / 2 - y * height }
}
