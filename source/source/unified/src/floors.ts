// Режим «Этажи»: основная модель — оболочка здания, к ней по требованию
// подгружаются планировки этажей и слои разделов (каркас, сантехника, зоны…).
// Источник — пакет из tools/ifc-to-glb/ar_sections.py: все GLB в одной системе
// координат, поэтому кладутся прямо в корень модели и наследуют её привязку.
//
// Выбран этаж: оболочка обрезается плоскостью по уровню пола (видно здание
// ниже), сверху — планировка этажа (срез на высоте cut), слои — по верх среза.
// «Разнести»: все планировки стопкой с увеличенным шагом, оболочка скрыта.
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import type { FloorsConfig, FloorsController, FloorsState } from './types.js'

// Имя корня подгруженной планировки/слоя: режим осмотра не считает их частями модели
export const FLOORS_NODE = 'floors-layer'
// Разнос этажей: шаг стопки = средняя высота этажа × (1 + EXPLODE_EXTRA)
const EXPLODE_EXTRA = 0.9

export function createFloors(
    root: THREE.Object3D,
    config: FloorsConfig,
    prepare: (scene: THREE.Object3D) => void,
    // Узлы здания, которые режутся по этажу; по умолчанию — всё, что было в корне
    getBuilding?: () => THREE.Object3D[],
): FloorsController {
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
    const initial = [...root.children]
    const building = () => getBuilding ? getBuilding() : initial
    const groups = new Map<string, Promise<THREE.Object3D>>()
    const loaded = new Map<string, THREE.Object3D>()
    const state: FloorsState = { floor: null, layers: [], exploded: false }
    // Плоскости отсечения в мировых координатах; пересчитываются каждый кадр
    // из локальных (ось Y модели вверх), т.к. модель двигается вместе с маркером
    // Слои при выбранном этаже — только в его пределах: от пола до высоты среза
    const buildingPlane = new THREE.Plane(), layerTop = new THREE.Plane(), layerBottom = new THREE.Plane()
    let buildingCut: number | null = null, layerRange: [number, number] | null = null
    let disposed = false

    const floorsSorted = [...config.floors].sort((a, b) => a.y - b.y)
    // Стопка готовых уровней: нижний уже в корне как основная модель, остальные — сразу
    const stack = config.mode === 'stack'
    const stackBase = stack ? floorsSorted[0]?.id : undefined
    // Высота нижнего уровня в осях модели (корень уже отмасштабирован привязкой — делим обратно)
    const stackHeight = stack ? Math.max(0.01, new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3()).y / (root.scale.y || 1)) : 0
    const steps = floorsSorted.slice(1).map((f, i) => f.y - floorsSorted[i].y).filter(d => d > 0.5)
    const storeyHeight = steps.length ? steps.reduce((a, b) => a + b, 0) / steps.length : 4

    const load = (key: string, url: string) => {
        let promise = groups.get(key)
        if (!promise) {
            promise = loader.loadAsync(url).then(gltf => {
                const scene = gltf.scene
                prepare(scene)
                // Срезанные объёмы (помещения, стены) без крышки: видны изнутри только с обеих сторон
                scene.traverse(child => {
                    const mesh = child as THREE.Mesh
                    if (!mesh.isMesh) return
                    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m.side = THREE.DoubleSide
                })
                scene.name = FLOORS_NODE
                scene.visible = false
                if (!disposed) root.add(scene)
                loaded.set(key, scene)
                return scene
            }).catch((error: unknown) => { groups.delete(key); throw error })
            groups.set(key, promise)
        }
        return promise
    }

    const setClipping = (nodes: THREE.Object3D[], planes: THREE.Plane[] | null) => {
        for (const node of nodes) node.traverse(child => {
            const mesh = child as THREE.Mesh
            if (!mesh.isMesh) return
            for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
                if ((material.clippingPlanes?.length || 0) !== (planes?.length || 0)) material.needsUpdate = true
                material.clippingPlanes = planes
            }
        })
    }

    const applyStack = async () => {
        const rest = floorsSorted.filter(f => f.id !== stackBase)
        await Promise.all(rest.map(f => load(f.id, f.url)))
        if (disposed) return
        const limit = state.floor ? floorsSorted.findIndex(f => f.id === state.floor) : floorsSorted.length - 1
        floorsSorted.forEach((f, index) => {
            const nodes = f.id === stackBase ? building() : [loaded.get(f.id)].filter(Boolean) as THREE.Object3D[]
            for (const node of nodes) {
                node.visible = state.exploded || index <= limit
                node.position.y = state.exploded ? index * stackHeight * EXPLODE_EXTRA : 0
            }
        })
    }

    const apply = async () => {
        if (stack) return applyStack()
        const floor = state.floor ? config.floors.find(f => f.id === state.floor) : undefined
        const wanted: Promise<THREE.Object3D>[] = []
        if (state.exploded) for (const f of config.floors) wanted.push(load(f.id, f.url))
        else if (floor) wanted.push(load(floor.id, floor.url))
        if (!state.exploded) for (const id of state.layers) {
            const layer = config.layers.find(l => l.id === id)
            if (layer) wanted.push(load(layer.id, layer.url))
        }
        await Promise.all(wanted)
        if (disposed) return

        for (const node of building()) node.visible = !state.exploded
        buildingCut = floor && !state.exploded ? floor.y : null
        setClipping(building(), buildingCut === null ? null : [buildingPlane])

        floorsSorted.forEach((f, index) => {
            const scene = loaded.get(f.id)
            if (!scene) return
            scene.visible = state.exploded || f.id === floor?.id
            scene.position.y = state.exploded ? index * storeyHeight * EXPLODE_EXTRA : 0
        })
        layerRange = floor && !state.exploded ? [floor.y - 0.05, floor.y + config.cut] : null
        for (const layer of config.layers) {
            const scene = loaded.get(layer.id)
            if (!scene) continue
            scene.visible = !state.exploded && state.layers.includes(layer.id)
            setClipping([scene], layerRange === null ? null : [layerTop, layerBottom])
        }
    }

    const DOWN = new THREE.Vector3(0, -1, 0), UP = new THREE.Vector3(0, 1, 0)
    // Видимая сторона — где n·p + c ≥ 0: вниз-нормаль оставляет p.y ≤ y, вверх — p.y ≥ y
    const localPlane = (plane: THREE.Plane, normal: THREE.Vector3, y: number) => {
        plane.set(normal, normal.y < 0 ? y : -y).applyMatrix4(root.matrixWorld)
    }

    // Стопка видна целиком с первого кадра: «Всё здание» — все уровни
    if (stack) void apply().catch(() => {})

    return {
        config,
        getState: () => ({ ...state, layers: [...state.layers] }),
        async setFloor(id) {
            state.floor = id
            state.exploded = false
            await apply()
        },
        async toggleLayer(id) {
            state.layers = state.layers.includes(id) ? state.layers.filter(l => l !== id) : [...state.layers, id]
            await apply()
        },
        async setExploded(on) {
            state.exploded = on
            if (on) state.floor = null
            await apply()
        },
        update() {
            // Плоскость — по актуальной позе модели этого кадра, без отставания
            if (buildingCut === null && layerRange === null) return
            root.updateWorldMatrix(true, false)
            if (buildingCut !== null) localPlane(buildingPlane, DOWN, buildingCut)
            if (layerRange !== null) {
                localPlane(layerBottom, UP, layerRange[0])
                localPlane(layerTop, DOWN, layerRange[1])
            }
        },
        dispose() {
            if (disposed) return
            disposed = true
            setClipping(building(), null)
            for (const node of building()) { node.visible = true; if (stack) node.position.y = 0 }
            for (const scene of loaded.values()) {
                scene.removeFromParent()
                scene.traverse(child => {
                    const mesh = child as THREE.Mesh
                    if (!mesh.isMesh) return
                    mesh.geometry.dispose()
                    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m.dispose()
                })
            }
            loaded.clear()
            groups.clear()
        },
    }
}
