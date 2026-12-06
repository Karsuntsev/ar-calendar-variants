// Земля под моделью: плоскость-ловушка солнечной тени.
// Без неё направленный свет отбрасывает тень только на саму модель, и здание
// выглядит парящим над чертежом.
//
// Живёт в anchorGroup маркера: оси Z-up (плоскость чертежа XY, нормаль Z),
// поэтому PlaneGeometry с нормалью +Z ложится ровно на маркер. В режиме
// «Привязка к плану» pin-mode двигает сам anchorGroup — земля едет следом.
//
// Тень принимает THREE.ShadowMaterial: он рисует только затенённые участки,
// остальная плоскость прозрачна, и картинка AR-камеры под ней не темнеет.
// Днём shadow.intensity не трогается (иначе у модели светлеет самозатенение),
// ночью sun.ts гасит его вместе с солнцем — за горизонтом тени нет. Площадка
// небольшая и считается по подошве, а не по высоте, поэтому тень не уходит
// далеко: к краю площадки она затухает по радиусу.
//
// DOM здесь нет — только three.js, поэтому модуль не зависит от UI.

import * as THREE from 'three'

// Непрозрачность затенённых участков; подобрана на глаз, чтобы тень читалась,
// но не превращалась в чёрное пятно поверх запечённой карты фасада
const SHADOW_OPACITY = 0.35

// Запас площадки — доля от большей стороны подошвы. Считаем по подошве, а не
// по высоте: высокое здание по высоте раздувало бы площадку в десятки единиц,
// и тени уходили через всю комнату. Итог: полусторона = (0.5 + 1.5) подошвы,
// тень видна примерно до двух подошв от центра и тает, не обрезаясь.
const SHADOW_REACH_FACTOR = 0.05

// Фейд к краю площадки — доля радиуса (в UV квадрата 0..0.5): до 0.6 радиуса
// тень полная, к самому краю тает. Обрезки краем не видно, а длинная вечерняя
// тень плавно растворяется вдали, не уходя через всю сцену.
const FADE_FROM_UV = 0.3
const FADE_TO_UV = 0.5

// Штатный ShadowMaterial не умеет затухать по маске (у него нет alphaMap),
// поэтому подмешиваем множитель прямо в его шейдер. Строки для замены взяты
// из three/src/renderers/shaders/ShaderLib/shadow.glsl.js; версия three
// зафиксирована в package.json — при её обновлении проверить замену.
const applyEdgeFade = (material: THREE.ShadowMaterial) => {
    material.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec2 vFadeUv;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvFadeUv = uv;')
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nvarying vec2 vFadeUv;')
            .replace(
                'gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) );',
                'float fade = 1.0 - smoothstep(' + FADE_FROM_UV.toFixed(2) + ', ' +
                    FADE_TO_UV.toFixed(2) + ', distance(vFadeUv, vec2(0.5)));\n\t' +
                    'gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) * fade );'
            )
    }
}

// Создаёт землю. Размер и положение задаются через fit() по габаритам модели.
export const createGroundShadow = () => {
    const group = new THREE.Group()
    group.visible = false

    // Плоскость-ловушка тени: принимает тень от направленного света
    const geometry = new THREE.PlaneGeometry(1, 1)
    const material = new THREE.ShadowMaterial({ opacity: SHADOW_OPACITY })
    material.depthWrite = false
    applyEdgeFade(material)
    const plane = new THREE.Mesh(geometry, material)
    plane.receiveShadow = true
    group.add(plane)

    // Радиус площадки от центра маркера — сколько должна накрыть теневая
    // камера (см. setShadowExtent в sun.ts). Заполняется в fit().
    let radius = 0

    // Множитель непрозрачности 0..1: солнце бледнит наземную тень к сумеркам
    // (см. getGroundShadowScale в sun.ts). Кэшируем, чтобы не трогать материал
    // каждый кадр.
    let opacityScale = 1

    const setOpacityScale = (scale: number) => {
        const next = THREE.MathUtils.clamp(Number(scale) || 0, 0, 1)
        if (next === opacityScale) return
        opacityScale = next
        material.opacity = SHADOW_OPACITY * next
    }

    // bbox — габариты модели в локальных осях маркера (XY — подошва, height —
    // высота): { centerX, centerY, width, depth, height }. Плоскость квадратная
    // и чуть приподнята над маркером, чтобы не спорить с ним по глубине.
    // В «Примерке» та же плоскость обслуживает здание в сотни метров: подъём
    // растёт вместе с подошвой (иначе на далёкой дистанции точности буфера
    // глубины не хватало бы и площадка мигала с землёй модели), но остаётся
    // незаметным для глаза.
    const fit = ({
        centerX = 0,
        centerY = 0,
        width = 1,
        depth = 1,
        height = 0,
    }: {
        centerX?: number
        centerY?: number
        width?: number
        depth?: number
        height?: number
    } = {}) => {
        const footprint = Math.max(width, depth)
        const halfSide = footprint / 2 + footprint * SHADOW_REACH_FACTOR
        const size = halfSide * 2
        // Подъём площадки растёт с подошвой: в «Примерке» здание в десятки-
        // сотни метров, и глазом запас не виден, а без него на далёкой
        // дистанции точности буфера глубины не хватало бы и площадка мигала
        // с собственной землёй модели
        const elevation = THREE.MathUtils.clamp(footprint * 0.002, 0.002, 0.5)
        plane.scale.set(size, size, 1)
        plane.position.set(centerX, centerY, elevation)
        // Теневая камера должна накрыть и площадку, и саму модель: при низком
        // солнце верх здания проецируется на камеру почти на всю высоту, и без
        // запаса по height часть тени пропала бы. Смещение центра габаритов от
        // маркера (калибровка) тоже сюда.
        radius = Math.max(halfSide, height + footprint) + Math.hypot(centerX, centerY)
    }

    const setVisible = (visible: boolean) => {
        group.visible = visible
    }

    return {
        object3D: group,
        get radius() {
            return radius
        },
        fit,
        setVisible,
        setOpacityScale,
        destroy() {
            geometry.dispose()
            material.dispose()
        },
    }
}
