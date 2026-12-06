// Орбитальная камера режима осмотра модели (см. pin-mode.ts).
//
// Камера 8th Wall (XR8.Threejs.xrScene().camera) в AR-сессии каждый кадр
// получает позу от трекинга телефона: модуль движка threejsrenderer пишет
// position/quaternion и projectionMatrix из позы устройства и интринзиков
// камеры. Пока режим осмотра включён, наш пайплайн-модуль подключается позже
// (см. порядок модулей в main.ts) и перезаписывает позу своей — сферическими
// координатами вокруг точки интереса: модели или выделенного объекта.
//
// Углы: azimuth — вокруг вертикали (0 = +Z мира, растёт к +X), polar — от +Y
// (0 — камера сверху, π/2 — на уровне точки). Полярный угол ограничен, чтобы
// камера не уходила под «пол» и не переворачивалась; азимут — без ограничений.
//
// Дистанция полного кадра считается по фактическому фрустуму камеры
// (fitDistance; для входа в режим — fitBox, см. ниже): FOV берём из
// projectionMatrix, потому что движок задаёт матрицу из интринзиков
// телефона, а camera.fov при этом не обновляется.
//
// DOM здесь нет — только three.js, поэтому модуль не зависит от интерфейса.

import * as THREE from 'three'

// Пределы вертикального угла: не даём камере уйти под пол и перевернуться
export const MIN_POLAR = 0.12
export const MAX_POLAR = 1.46

const clampPolar = (value: number) => THREE.MathUtils.clamp(value, MIN_POLAR, MAX_POLAR)

// Мировой «верх»: та же ось, что у camera.up в apply()
const UP = new THREE.Vector3(0, 1, 0)

// Создаёт орбитальную камеру. camera — камера сцены 8th Wall: её поза
// перезаписывается методом apply() каждый кадр, пока режим включён.
export const createOrbitCamera = ({ camera }: { camera: THREE.PerspectiveCamera }) => {
    // Точка интереса: вокруг неё вращаем и на неё смотрит камера
    const pivot = new THREE.Vector3()

    let azimuth = 0
    let polar = Math.PI / 3
    let distance = 10
    let minDistance = 0.5
    let maxDistance = 100

    // Временные векторы, чтобы не мусорить в кадре
    const position = new THREE.Vector3()
    const offset = new THREE.Vector3()
    const dir = new THREE.Vector3()
    const right = new THREE.Vector3()
    const camUp = new THREE.Vector3()
    const corner = new THREE.Vector3()

    // Тангенсы половинных углов кадра (вертикаль/горизонталь)
    const readHalfFov = () => {
        const m = camera.projectionMatrix.elements
        const tanY = m[5] ? Math.abs(1 / m[5]) : Math.tan(Math.PI / 6)
        const tanX = m[0] ? Math.abs(1 / m[0]) : tanY * (camera.aspect || 1)
        return { tanX, tanY }
    }

    const clampDistance = (value: number) => THREE.MathUtils.clamp(value, minDistance, maxDistance)

    // Записывает позу камеры по текущим сферическим координатам
    const apply = () => {
        const sinPolar = Math.sin(polar)
        position.set(
            pivot.x + distance * sinPolar * Math.sin(azimuth),
            pivot.y + distance * Math.cos(polar),
            pivot.z + distance * sinPolar * Math.cos(azimuth),
        )
        camera.position.copy(position)
        camera.up.set(0, 1, 0)
        camera.lookAt(pivot)
        camera.updateMatrixWorld()
    }

    return {
        // Точка интереса — можно менять напрямую (например, при выделении
        // объекта достаточно записать в неё новый центр габаритов)
        pivot,

        getAzimuth: () => azimuth,
        getPolar: () => polar,
        getDistance: () => distance,

        setAngles: (nextAzimuth: number, nextPolar: number) => {
            azimuth = Number.isFinite(nextAzimuth) ? nextAzimuth : azimuth
            polar = clampPolar(Number.isFinite(nextPolar) ? nextPolar : polar)
        },

        setDistance: (value: number) => {
            distance = clampDistance(Number.isFinite(value) ? value : distance)
        },

        setLimits: (min: number, max: number) => {
            minDistance = Math.max(0.05, Number(min) || 0)
            maxDistance = Math.max(minDistance, Number(max) || minDistance)
            distance = clampDistance(distance)
        },

        // Вращение пальцем: полный экран по ширине ≈ 180° по горизонтали,
        // по высоте — та же чувствительность, чтобы жест читался одинаково
        rotate: (dx: number, dy: number, width: number, height: number) => {
            azimuth -= dx * (Math.PI / Math.max(1, width))
            polar = clampPolar(polar - dy * (Math.PI / Math.max(1, height)))
        },

        // Выводит координаты из текущей позы камеры: с них начинается
        // плавный вход в режим — камера не прыгает, а «доезжает» до ракурса
        fromCamera: () => {
            camera.updateMatrixWorld()
            camera.getWorldPosition(position)
            offset.copy(position).sub(pivot)
            const length = offset.length()
            if (length < 1e-4) return
            distance = length
            azimuth = Math.atan2(offset.x, offset.z)
            polar = clampPolar(Math.acos(THREE.MathUtils.clamp(offset.y / length, -1, 1)))
        },

        // Дистанция, с которой шар радиуса radius целиком попадает в кадр.
        // По меньшей из половинных сторон кадра: у телефона в портрете
        // горизонталь уже вертикали, и по ней модель вылезала бы за края.
        fitDistance: (radius: number) => {
            const { tanX, tanY } = readHalfFov()
            const halfMin = Math.min(Math.atan(tanX), Math.atan(tanY))
            const sin = Math.max(Math.sin(halfMin), 1e-3)
            return Math.max(0.5, (Math.max(0.1, radius) / sin))
        },

        // Дистанция, с которой выровненная по осям коробка углов модели
        // (min/max в мировых осях) целиком попадает в кадр при ракурсе
        // angles (по умолчанию — текущем). Точнее fitDistance по описанной
        // сфере: сфера берёт запас на диагональ, и для вытянутого вверх
        // здания камера вставала заметно дальше нужного. Для каждой вершины
        // depth = distance − p·z (p — вершина от центра, z — от центра к
        // камере), условие кадра |x| ≤ depth·tanX, |y| ≤ depth·tanY даёт
        // distance ≥ |x|/tanX + p·z; максимум по восьми углам — ответ.
        fitBox: (box: THREE.Box3, angles: { azimuth?: number; polar?: number } = {}) => {
            const { tanX, tanY } = readHalfFov()
            const az = Number.isFinite(angles.azimuth) ? angles.azimuth! : azimuth
            const pol = clampPolar(Number.isFinite(angles.polar) ? angles.polar! : polar)
            const sinPolar = Math.sin(pol)
            dir.set(
                sinPolar * Math.sin(az),
                Math.cos(pol),
                sinPolar * Math.cos(az),
            )
            right.crossVectors(UP, dir).normalize()
            camUp.crossVectors(dir, right)

            box.getCenter(offset)
            let fit = 0.5
            for (let i = 0; i < 8; i++) {
                corner.set(
                    (i & 1) ? box.max.x : box.min.x,
                    (i & 2) ? box.max.y : box.min.y,
                    (i & 4) ? box.max.z : box.min.z,
                ).sub(offset)
                const along = corner.dot(dir)
                fit = Math.max(
                    fit,
                    Math.abs(corner.dot(right)) / Math.max(tanX, 1e-3) + along,
                    Math.abs(corner.dot(camUp)) / Math.max(tanY, 1e-3) + along,
                )
            }
            return fit
        },

        apply,
    }
}
