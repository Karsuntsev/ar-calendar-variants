import { describe, expect, it } from 'vitest'
import { BoxGeometry, Group, Mesh, Vector3 } from 'three'
import { deriveMarkerCropFrame, markerPixelToPlanPoint } from '../../src/marker-plan-frame'
import { deriveCalendarPaperFrame } from '../../src/calendar-artwork'
import { readCalendarSettings } from '../../src/calendar-settings'
import { applyAnchorTransform } from '../../src/model-assets'

describe('совмещение анимации с напечатанным кропом', () => {
    it('ставит четыре угла текстуры в точки напечатанного маркера', () => {
        const crop = { left: 0, top: 147, width: 3503, height: 4671,
            originalWidth: 3503, originalHeight: 4965, isRotated: true }
        const metadata = { type: 'PLANAR', properties: crop }
        const frame = deriveMarkerCropFrame(metadata)
        const corners = [[0, 0], [1, 0], [0, 1], [1, 1]]
        for (const [u, v] of corners) {
            const artworkX = (u - 0.5) * frame.width
            const artworkY = (0.5 - v) * frame.height
            const marker = markerPixelToPlanPoint(metadata, {
                x: crop.left + u * crop.width,
                y: crop.top + v * crop.height,
            })
            expect(-artworkY).toBeCloseTo(marker.x)
            expect(artworkX).toBeCloseTo(marker.y)
        }
        expect(frame.rotationRadians).toBeCloseTo(Math.PI / 2)
    })

    it('держит напечатанный кроп на прежнем месте внутри полной страницы', () => {
        const crop = { left: 11, top: 0, width: 810, height: 1080,
            originalWidth: 831, originalHeight: 1080, isRotated: true }
        const metadata = { type: 'PLANAR', properties: crop }
        const marker = { x: 50, y: 205, width: 640, height: 480 }
        const paper = { width: 1000, height: 1414, marker }
        const frame = deriveCalendarPaperFrame(paper, deriveMarkerCropFrame(metadata).height)
        const cropToPaper = (u: number, v: number) => ({
            x: marker.x + v * marker.width,
            y: marker.y + (1 - u) * marker.height,
        })
        for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1], [.5, .5]]) {
            const point = cropToPaper(u, v)
            const printed = {
                x: frame.x + (point.x / paper.width - .5) * frame.width,
                y: frame.y + (.5 - point.y / paper.height) * frame.height,
            }
            const tracked = markerPixelToPlanPoint(metadata, {
                x: crop.left + u * crop.width, y: crop.top + v * crop.height,
            })
            expect(printed.x).toBeCloseTo(tracked.x)
            expect(printed.y).toBeCloseTo(tracked.y)
        }
    })
})

describe('замена контента календаря', () => {
    it('читает ключ импортированного маркера и отключает демонстрационную дату', () => {
        expect(readCalendarSettings({
            activeMarker: 'Памятник-1', year: 2028, demoDay: null, subjectLabel: 'Новый памятник',
        })).toMatchObject({
            activeMarker: 'Памятник-1', year: 2028, demoDay: null, subjectLabel: 'Новый памятник',
        })
    })

    it('вписывает модель при импорте и сохраняет заданный масштаб', () => {
        const model = new Mesh(new BoxGeometry(4, 2, 1))
        applyAnchorTransform(model)
        expect(model.scale.x * 4).toBeCloseTo(0.6)
        applyAnchorTransform(model, { scale: 0.25 })
        expect(model.scale.x).toBeCloseTo(0.25)
    })

    it('сохраняет центр подошвы и перекладывает углы в систему маркера', () => {
        const model = new Mesh(new BoxGeometry(4, 2, 1).translate(2, 6, 3))
        const group = new Group().add(model)
        group.scale.setScalar(11)
        const anchor = { scale: 0.25, scaleFactor: 0.8, offset: [0.1, -0.2] as [number, number],
            lift: 0.3, rotationY: 40, tiltX: 0, rollZ: 90 }
        for (let attempt = 0; attempt < 2; attempt++) {
            applyAnchorTransform(model, anchor)
            model.updateMatrix()
            const base = new Vector3(2, 5, 3).applyMatrix4(model.matrix)
            expect(base.x).toBeCloseTo(0.1)
            expect(base.y).toBeCloseTo(-0.2)
            expect(base.z).toBeCloseTo(0.3)
            const up = new Vector3(0, 1, 0).applyQuaternion(model.quaternion)
            expect(up.x).toBeCloseTo(-1)
            expect(up.z).toBeCloseTo(0)
            expect(model.scale.x).toBeCloseTo(0.2)
            expect(model.parent).toBe(group)
        }
    })
})
