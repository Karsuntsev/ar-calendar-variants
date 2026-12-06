// Тесты чистой геометрии привязки модели к генплану
// (src/plan-alignment-math.ts): сравнение двух пар точек, прямой и обратный
// пересчёт координат, связь «похожесть ↔ anchor». Ошибка здесь = модель «уехала»
// на объекте, поэтому проверяем и точность, и вырожденные случаи.

import { describe, expect, it } from 'vitest'
import {
    anchorFromSimilarity,
    inverseTransformPlanPoint,
    rotatePlanPoint,
    rotatedFootprintCenter,
    similarityFromAnchor,
    solveTwoPointAnchor,
    solveTwoPointSimilarity,
    transformPlanPoint,
    type PlanPoint,
    type Similarity2D,
} from '../../src/plan-alignment-math'

const point = (x: number, y: number): PlanPoint => ({ x, y })

const expectPointClose = (actual: PlanPoint, expected: PlanPoint, digits = 10) => {
    expect(actual.x).toBeCloseTo(expected.x, digits)
    expect(actual.y).toBeCloseTo(expected.y, digits)
}

describe('rotatePlanPoint', () => {
    it('поворачивает точку на 90° против часовой стрелки', () => {
        expectPointClose(rotatePlanPoint(point(1, 0), 90), point(0, 1))
        expectPointClose(rotatePlanPoint(point(0, 1), 90), point(-1, 0))
    })

    it('обратный поворот возвращает исходную точку', () => {
        const source = point(3.5, -1.25)
        expectPointClose(rotatePlanPoint(rotatePlanPoint(source, 37), -37), source)
    })

    it('нормализует углы за пределами 0..360 и отрицательные', () => {
        const source = point(2, 5)
        expectPointClose(rotatePlanPoint(source, 450), rotatePlanPoint(source, 90))
        expectPointClose(rotatePlanPoint(source, -90), rotatePlanPoint(source, 270))
    })

    it('отвергает нечисловые координаты и угол', () => {
        expect(() => rotatePlanPoint(point(Number.NaN, 0), 0)).toThrow(/конечными/)
        expect(() => rotatePlanPoint(point(0, Infinity), 0)).toThrow(/конечными/)
        expect(() => rotatePlanPoint(point(1, 1), Number.POSITIVE_INFINITY)).toThrow(/Поворот/)
    })
})

describe('solveTwoPointSimilarity', () => {
    it('совпадающие пары дают единичное преобразование', () => {
        const pair = [point(3, 4), point(6, 8)] as const
        const fit = solveTwoPointSimilarity(pair, pair)
        expect(fit.scale).toBeCloseTo(1, 12)
        expect(fit.rotationDegrees).toBeCloseTo(0, 12)
        expectPointClose(fit.translation, point(0, 0))
    })

    it('выделяет чистый сдвиг', () => {
        const fit = solveTwoPointSimilarity(
            [point(0, 0), point(1, 0)],
            [point(5, 7), point(6, 7)],
        )
        expect(fit.scale).toBeCloseTo(1, 12)
        expect(fit.rotationDegrees).toBeCloseTo(0, 12)
        expectPointClose(fit.translation, point(5, 7))
    })

    it('выделяет масштаб и поворот 90°', () => {
        const fit = solveTwoPointSimilarity(
            [point(0, 0), point(2, 0)],
            [point(0, 0), point(0, 6)],
        )
        expect(fit.scale).toBeCloseTo(3, 12)
        expect(fit.rotationDegrees).toBeCloseTo(90, 10)
        expectPointClose(fit.translation, point(0, 0))
    })

    it('точно совмещает обе исходные точки с целевыми', () => {
        const source = [point(-1.5, 2.25), point(4.75, -3.5)] as const
        const target = [point(120.5, -80.25), point(131.125, 10.5)] as const
        const fit = solveTwoPointSimilarity(source, target)
        for (let index = 0; index < 2; index += 1) {
            expectPointClose(transformPlanPoint(source[index], fit), target[index], 8)
        }
    })

    it('не отражает зеркальную пару, а поворачивает её (round-trip всё равно точен)', () => {
        // Зеркальную цель равномерным преобразованием без отражения совместить
        // нельзя — проверяем, что результат всё равно переводит обе точки.
        const source = [point(0, 0), point(1, 0)] as const
        const target = [point(0, 0), point(0, -1)] as const
        const fit = solveTwoPointSimilarity(source, target)
        expect(fit.rotationDegrees).toBeCloseTo(-90, 10)
        expectPointClose(transformPlanPoint(source[1], fit), target[1], 10)
    })

    it('отвергает совпадающие и нечисловые точки', () => {
        expect(() => solveTwoPointSimilarity(
            [point(1, 1), point(1, 1)],
            [point(0, 0), point(1, 1)],
        )).toThrow(/разные/)
        expect(() => solveTwoPointSimilarity(
            [point(0, 0), point(1, 1)],
            [point(2, 2), point(2, 2)],
        )).toThrow(/разные/)
        expect(() => solveTwoPointSimilarity(
            [point(Number.NaN, 0), point(1, 1)],
            [point(0, 0), point(1, 1)],
        )).toThrow(/конечными/)
    })
})

describe('transformPlanPoint / inverseTransformPlanPoint', () => {
    const fit: Similarity2D = {
        scale: 2.5,
        rotationDegrees: 33,
        translation: point(-12, 7),
    }

    it('обратный пересчёт отменяет прямой', () => {
        const source = point(1.5, -8.25)
        const there = transformPlanPoint(source, fit)
        expectPointClose(inverseTransformPlanPoint(there, fit), source, 8)
    })

    it('отвергает неположительный масштаб', () => {
        expect(() => transformPlanPoint(point(0, 0), { ...fit, scale: 0 })).toThrow(/Масштаб/)
        expect(() => transformPlanPoint(point(0, 0), { ...fit, scale: -1 })).toThrow(/Масштаб/)
    })
})

describe('rotatedFootprintCenter', () => {
    it('без поворота даёт центр габаритов', () => {
        const footprint = [point(0, 0), point(4, 0), point(0, 2), point(4, 2)]
        expectPointClose(rotatedFootprintCenter(footprint, 0), point(2, 1))
    })

    it('после поворота 90° центр считается по повёрнутым габаритам', () => {
        const footprint = [point(0, 0), point(4, 0), point(0, 2), point(4, 2)]
        expectPointClose(rotatedFootprintCenter(footprint, 90), point(-1, 2))
    })

    it('требует непустой набор точек', () => {
        expect(() => rotatedFootprintCenter([], 0)).toThrow(/габариты/)
    })
})

describe('anchorFromSimilarity / similarityFromAnchor', () => {
    const fit: Similarity2D = { scale: 2, rotationDegrees: 0, translation: point(5, 7) }
    const center = point(1, 1)

    it('offset указывает на центр повёрнутых габаритов', () => {
        const anchor = anchorFromSimilarity(fit, center)
        expect(anchor.scale).toBeCloseTo(2, 12)
        expect(anchor.rotationY).toBeCloseTo(0, 12)
        expect(anchor.offset[0]).toBeCloseTo(7, 12)
        expect(anchor.offset[1]).toBeCloseTo(9, 12)
    })

    it('обратное преобразование возвращает исходную похожесть', () => {
        const anchor = anchorFromSimilarity(fit, center)
        const restored = similarityFromAnchor(anchor, center)
        expect(restored.scale).toBeCloseTo(fit.scale, 12)
        expect(restored.rotationDegrees).toBeCloseTo(fit.rotationDegrees, 12)
        expectPointClose(restored.translation, fit.translation, 8)
    })
})

describe('solveTwoPointAnchor', () => {
    it('полный круг: anchor переводит исходные точки в целевые', () => {
        const source = [point(0, 0), point(1, 0)] as const
        const target = [point(10, 10), point(10, 11)] as const
        const footprint = [point(0, 0), point(1, 0), point(0, 1), point(1, 1)]
        const anchor = solveTwoPointAnchor(source, target, footprint)

        const center = rotatedFootprintCenter(footprint, anchor.rotationY)
        const restored = similarityFromAnchor(anchor, center)
        expectPointClose(transformPlanPoint(source[0], restored), target[0], 8)
        expectPointClose(transformPlanPoint(source[1], restored), target[1], 8)
    })
})
