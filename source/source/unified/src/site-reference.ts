// Эталон масштаба режима «Примерка»: фигурка человека 1,75 м у здания.
//
// Задача — дать глазу опору: виртуальная фигурка стоит на земле рядом с
// подошвой здания и масштабируется тем же множителем «единиц мира на метр»,
// что и здание. Сравнивая её с собой, прохожими и реальными предметами в
// кадре камеры, пользователь видит, совпадает ли масштаб здания с миром.
//
// Фигурка — плоский билборд, который поворачивается к камере только вокруг
// вертикали (не наклоняется): рисунок человека на канвасе, у ног — мягкая
// тень. Живёт в сцене, а не в anchorGroup: масштаб и положение считаются в
// мировых единицах, поэтому наклон осей маркера её не касается.
//
// DOM здесь нет — только three.js и canvas-текстура.

import * as THREE from 'three'

// Высота эталона, метры
const FIGURE_HEIGHT = 1.75

// Отступ от угла подошвы здания, метры (в тех же «модельных» метрах,
// умножается на worldPerMeter вместе с положением)
const CORNER_MARGIN = 1.2

// Полупрозрачность фигурки: видно и её, и то, что за ней
const FIGURE_OPACITY = 0.92

// Ширина канваса даёт ширину плоскости: 176/480 от 1,75 м ≈ 0,64 м
const CANVAS_WIDTH = 176
const CANVAS_HEIGHT = 480

const UP = new THREE.Vector3(0, 1, 0)

// Скруглённый прямоугольник без ctx.roundRect: он есть не во всех
// WebView, а фигурка должна рисоваться одинаково везде
const roundRectPath = (
    ctx: CanvasRenderingContext2D,
    x: number, y: number, w: number, h: number, r: number
) => {
    const radius = Math.min(r, w / 2, h / 2)
    ctx.beginPath()
    ctx.moveTo(x + radius, y)
    ctx.lineTo(x + w - radius, y)
    ctx.arcTo(x + w, y, x + w, y + radius, radius)
    ctx.lineTo(x + w, y + h - radius)
    ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius)
    ctx.lineTo(x + radius, y + h)
    ctx.arcTo(x, y + h, x, y + h - radius, radius)
    ctx.lineTo(x, y + radius)
    ctx.arcTo(x, y, x + radius, y, radius)
    ctx.closePath()
}

// Силуэт человека: голова, корпус, руки, ноги и мягкая тень у ног.
// Координаты заданы в метрах от земли (шаг 0,01 м), конвертируются в px.
const createFigureTexture = () => {    const canvas = document.createElement('canvas')
    canvas.width = CANVAS_WIDTH
    canvas.height = CANVAS_HEIGHT
    const ctx = canvas.getContext('2d')

    if (ctx) {
        const pxm = canvas.height / FIGURE_HEIGHT
        const cx = canvas.width / 2
        const px = (meters: number) => canvas.height - meters * pxm

        const fill = 'rgba(255, 255, 255, 0.92)'
        const stroke = 'rgba(20, 20, 20, 0.55)'
        const strokeWidth = 5

        ctx.lineWidth = strokeWidth
        ctx.strokeStyle = stroke
        ctx.fillStyle = fill

        // Мягкая тень под ногами — фигурка «стоит» на земле
        ctx.beginPath()
        ctx.ellipse(cx, canvas.height - 4, 0.28 * pxm, 0.045 * pxm, 0, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(0, 0, 0, 0.22)'
        ctx.fill()
        ctx.fillStyle = fill

        const shape = (draw: () => void) => {
            draw()
            ctx.fill()
            ctx.stroke()
        }

        // Ноги
        const legHalf = 0.075
        shape(() => roundRectPath(ctx, cx - 0.105 * pxm - legHalf * pxm, px(0.98),
            legHalf * 2 * pxm, (0.98 - 0.04) * pxm, 0.05 * pxm))
        shape(() => roundRectPath(ctx, cx + 0.105 * pxm - legHalf * pxm, px(0.98),
            legHalf * 2 * pxm, (0.98 - 0.04) * pxm, 0.05 * pxm))
        // Руки
        const armHalf = 0.055
        shape(() => roundRectPath(ctx, cx - 0.245 * pxm - armHalf * pxm, px(1.42),
            armHalf * 2 * pxm, (1.42 - 0.72) * pxm, 0.055 * pxm))
        shape(() => roundRectPath(ctx, cx + 0.245 * pxm - armHalf * pxm, px(1.42),
            armHalf * 2 * pxm, (1.42 - 0.72) * pxm, 0.055 * pxm))
        // Корпус
        shape(() => roundRectPath(ctx, cx - 0.2 * pxm, px(1.47),
            0.4 * pxm, (1.47 - 0.9) * pxm, 0.07 * pxm))
        // Голова и шея
        shape(() => roundRectPath(ctx, cx - 0.045 * pxm, px(1.5),
            0.09 * pxm, 0.09 * pxm, 0.02 * pxm))
        shape(() => {
            ctx.beginPath()
            ctx.ellipse(cx, px(1.63), 0.115 * pxm, 0.13 * pxm, 0, 0, Math.PI * 2)
        })
    }

    const texture = new THREE.CanvasTexture(canvas)
    // Канвас нарисован в sRGB — иначе фигурка будет темнее задуманной
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = 4
    return texture
}

export const createSiteReference = ({ scene }: { scene: THREE.Scene }) => {
    const texture = createFigureTexture()
    const material = new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        alphaTest: 0.05,
        // Тонемаппинг приглушал бы белый силуэт на ярком фоне; эталон
        // должен читаться одинаково при любом освещении сцены
        toneMapped: false,
        side: THREE.DoubleSide,
        depthWrite: true,
    })
    const geometry = new THREE.PlaneGeometry(
        CANVAS_WIDTH / CANVAS_HEIGHT * FIGURE_HEIGHT, FIGURE_HEIGHT)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'site-reference-figure'
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.renderOrder = 1
    scene.add(mesh)

    // Место установки: центр подошвы здания, угол поворота и масштаб
    let point = new THREE.Vector3()
    let yaw = 0
    let worldPerMeter = 1
    let width = 1
    let depth = 1
    let hasPlacement = false

    const cornerOffset = new THREE.Vector3()
    const cornerPoint = new THREE.Vector3()
    const toCorner = new THREE.Vector3()

    // Ближний к камере угол подошвы: у него фигурку видно, не перекрывая дом
    const update = (camera: THREE.Camera) => {
        if (!mesh.visible) return
        if (!hasPlacement) {
            mesh.visible = false
            return
        }
        let best: THREE.Vector3 | null = null
        let bestDistance = Infinity
        const cos = Math.cos(yaw)
        const sin = Math.sin(yaw)
        for (const sx of [-1, 1]) {
            for (const sz of [-1, 1]) {
                const lx = sx * width / 2
                const lz = sz * depth / 2
                cornerOffset.set(lx * cos + lz * sin, 0, -lx * sin + lz * cos)
                cornerPoint.copy(point).addScaledVector(cornerOffset, worldPerMeter)
                const distance = cornerPoint.distanceToSquared(camera.position)
                if (distance < bestDistance) {
                    bestDistance = distance
                    best = (best ?? new THREE.Vector3()).copy(cornerPoint)
                }
            }
        }
        if (!best) return
        // Отступить от угла наружу, чтобы фигурка не «вросла» в стену
        toCorner.copy(best).sub(point)
        toCorner.y = 0
        if (toCorner.lengthSq() > 1e-6) {
            best.addScaledVector(toCorner.normalize(), CORNER_MARGIN * worldPerMeter)
        }
        best.y = point.y + FIGURE_HEIGHT / 2 * worldPerMeter
        mesh.position.copy(best)

        // Билборд по вертикали: плоскость смотрит на камеру, но не наклоняется
        const dx = camera.position.x - best.x
        const dz = camera.position.z - best.z
        mesh.quaternion.setFromAxisAngle(UP, Math.atan2(dx, dz))
    }

    return {
        object3D: mesh,

        place(next: {
            point: THREE.Vector3
            yaw: number
            worldPerMeter: number
            width: number
            depth: number
        }) {
            point.copy(next.point)
            yaw = Number.isFinite(next.yaw) ? next.yaw : 0
            worldPerMeter = Number.isFinite(next.worldPerMeter) && next.worldPerMeter > 0
                ? next.worldPerMeter
                : 1
            width = Math.max(0.1, Number(next.width) || 1)
            depth = Math.max(0.1, Number(next.depth) || 1)
            hasPlacement = true
            mesh.scale.setScalar(worldPerMeter)
            mesh.visible = true
        },

        setVisible(visible: boolean) {
            mesh.visible = !!visible && hasPlacement
        },

        update,

        destroy() {
            scene.remove(mesh)
            geometry.dispose()
            material.dispose()
            texture.dispose()
        },
    }
}
