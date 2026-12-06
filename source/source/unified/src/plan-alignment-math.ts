// Подгонка в плоскости генплана: только равномерный масштаб, поворот и сдвиг.
// Сырые координаты GLB (Y-up) проецируются как (x, -z). Положительный
// anchor.rotationY тогда равен обычному CCW-повороту в плоскости маркера XY.

export interface PlanPoint { x: number; y: number }
export type PointPair = readonly [PlanPoint, PlanPoint]
export interface Similarity2D {
    scale: number
    rotationDegrees: number
    translation: PlanPoint
}
export interface PlanAnchor {
    scale: number
    offset: [number, number]
    rotationY: number
}

const MIN_DISTANCE = 1e-9
const roundoffLimit = (points: PointPair) => Math.max(
    MIN_DISTANCE,
    Number.EPSILON * 64 * Math.max(
        1, ...points.flatMap(({ x, y }) => [Math.abs(x), Math.abs(y)])
    )
)

const requirePoint = (point: PlanPoint) => {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
        throw new Error('Координаты точек должны быть конечными числами.')
    }
}

const requireSimilarity = (fit: Similarity2D) => {
    if (!Number.isFinite(fit.scale) || fit.scale <= 0 || !Number.isFinite(fit.rotationDegrees)) {
        throw new Error('Масштаб должен быть положительным, а поворот — конечным числом.')
    }
    requirePoint(fit.translation)
}

export const rotatePlanPoint = (point: PlanPoint, degrees: number): PlanPoint => {
    requirePoint(point)
    if (!Number.isFinite(degrees)) throw new Error('Поворот должен быть конечным числом.')
    const angle = (degrees % 360) * Math.PI / 180
    const c = Math.cos(angle), s = Math.sin(angle)
    const result = { x: c * point.x - s * point.y, y: s * point.x + c * point.y }
    requirePoint(result)
    return result
}

/** Равномерное преобразование без отражения, точно совмещающее две пары точек. */
export const solveTwoPointSimilarity = (source: PointPair, target: PointPair): Similarity2D => {
    source.forEach(requirePoint)
    target.forEach(requirePoint)
    const sx = source[1].x - source[0].x, sy = source[1].y - source[0].y
    const tx = target[1].x - target[0].x, ty = target[1].y - target[0].y
    const sourceLength = Math.hypot(sx, sy), targetLength = Math.hypot(tx, ty)
    if (!Number.isFinite(sourceLength) || !Number.isFinite(targetLength)) {
        throw new Error('Расстояние между точками слишком велико.')
    }
    if (sourceLength <= roundoffLimit(source) || targetLength <= roundoffLimit(target)) {
        throw new Error('Выберите две разные, удалённые друг от друга точки.')
    }
    // Нормализация векторов предотвращает переполнение произведений в atan2.
    const ux = sx / sourceLength, uy = sy / sourceLength
    const vx = tx / targetLength, vy = ty / targetLength
    const rotationDegrees = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy) * 180 / Math.PI
    const scale = targetLength / sourceLength
    const first = rotatePlanPoint(source[0], rotationDegrees)
    const fit = {
        scale,
        rotationDegrees,
        translation: { x: target[0].x - scale * first.x, y: target[0].y - scale * first.y },
    }
    requireSimilarity(fit)
    return fit
}

export const transformPlanPoint = (point: PlanPoint, fit: Similarity2D): PlanPoint => {
    requireSimilarity(fit)
    const rotated = rotatePlanPoint(point, fit.rotationDegrees)
    const result = {
        x: fit.scale * rotated.x + fit.translation.x,
        y: fit.scale * rotated.y + fit.translation.y,
    }
    requirePoint(result)
    return result
}

export const inverseTransformPlanPoint = (point: PlanPoint, fit: Similarity2D): PlanPoint => {
    requirePoint(point)
    requireSimilarity(fit)
    return rotatePlanPoint({
        x: (point.x - fit.translation.x) / fit.scale,
        y: (point.y - fit.translation.y) / fit.scale,
    }, -fit.rotationDegrees)
}

/** Центр AABB после поворота, до масштаба. Для точного совпадения с
 * Box3.setFromObject(modelRoot) передайте проекции углов boundingBox каждого
 * Mesh, преобразованные его matrixWorld в систему сырого корня GLB.
 * Общие углы одного AABB всего здания могут давать другой центр после поворота.
 */
export const rotatedFootprintCenter = (footprint: readonly PlanPoint[], degrees: number): PlanPoint => {
    if (!footprint.length) throw new Error('Не удалось определить габариты модели.')
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const point of footprint) {
        const rotated = rotatePlanPoint(point, degrees)
        minX = Math.min(minX, rotated.x); maxX = Math.max(maxX, rotated.x)
        minY = Math.min(minY, rotated.y); maxY = Math.max(maxY, rotated.y)
    }
    return { x: minX / 2 + maxX / 2, y: minY / 2 + maxY / 2 }
}

/** Existing anchor.offset обозначает центр повёрнутых габаритов, а не сырой
 * GLB-origin. Поэтому offset = translation + scale * rotatedFootprintCenter.
 */
export const anchorFromSimilarity = (fit: Similarity2D, center: PlanPoint): PlanAnchor => {
    requireSimilarity(fit)
    requirePoint(center)
    const offset: [number, number] = [
        fit.translation.x + fit.scale * center.x,
        fit.translation.y + fit.scale * center.y,
    ]
    requirePoint({ x: offset[0], y: offset[1] })
    return { scale: fit.scale, rotationY: fit.rotationDegrees, offset }
}

export const similarityFromAnchor = (anchor: PlanAnchor, center: PlanPoint): Similarity2D => {
    requirePoint(center)
    const fit = {
        scale: anchor.scale,
        rotationDegrees: anchor.rotationY,
        translation: {
            x: anchor.offset[0] - anchor.scale * center.x,
            y: anchor.offset[1] - anchor.scale * center.y,
        },
    }
    requireSimilarity(fit)
    return fit
}

/** Решение сразу в формате config/models.json anchor. */
export const solveTwoPointAnchor = (
    source: PointPair, target: PointPair, footprint: readonly PlanPoint[]
): PlanAnchor => {
    const fit = solveTwoPointSimilarity(source, target)
    return anchorFromSimilarity(fit, rotatedFootprintCenter(footprint, fit.rotationDegrees))
}
