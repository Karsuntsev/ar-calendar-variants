// Линии пометок карандаша (Line2 — толщина в пикселях экрана). Общие для
// телефона (pin-sketch.ts) и общего экрана (cast-screen.ts).

import * as THREE from 'three'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'

// Имя группы пометок внутри корня модели: по нему её пропускают выделение
// и список «объектов» модели (pin-mode.ts, cast-screen.ts)
export const SKETCH_GROUP_NAME = 'pin-sketch'

export const createStrokeLine = (color: string, width: number, resolution: THREE.Vector2) => {
    const material = new LineMaterial({
        color: new THREE.Color(color).getHex(),
        linewidth: width,
        worldUnits: false,
    })
    material.resolution.copy(resolution)
    const line = new Line2(new LineGeometry(), material)
    line.frustumCulled = false
    line.renderOrder = 10
    return line
}

// Точки — плоский массив x,y,z в координатах корня модели
export const setStrokePoints = (line: Line2, flat: number[]) => {
    const positions = flat.length === 3 ? [...flat, ...flat] : flat
    if (positions.length < 6) return
    line.geometry.dispose()
    const geometry = new LineGeometry()
    geometry.setPositions(positions)
    line.geometry = geometry
    line.computeLineDistances()
}

export const disposeStrokeLine = (line: Line2) => {
    line.removeFromParent()
    line.geometry.dispose()
    ;(line.material as LineMaterial).dispose()
}
