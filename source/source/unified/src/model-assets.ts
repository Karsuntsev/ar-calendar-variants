import {assemblyPartKey, assemblySelection} from './assembly-selection.js'
import {readAssemblySelection} from './app-preferences.js'
import {createMeshFacades} from './facade-meshes.js'
import {createFloors} from './floors.js'
// Всё про GLB-модели: привязка к чертежу-маркеру (anchor), загрузка
// (GLTFLoader + meshopt), габариты, качество материалов и анимации.
// Вынесено из ar-scene.ts — модуль не знает ни о маркерах, ни об UI:
// на вход ModelOption, на выход готовая ModelEntry (см. types.ts).
//
// Кэш загруженных моделей живёт у handler'а маркера (modelsCache /
// pendingLoads): библиотека была бы общей на все маркеры и изменила бы
// сетевые запросы и порядок появления моделей.

import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import type { ModelAnchor, ModelEntry, ModelLight, ModelOption } from './types.js'

// Слоты текстур материала, которым ставим максимальную анизотропию: без неё
// текстуры фасадов вдали и под углом мылятся и дают муар по границам
// UV-островов.
const MATERIAL_MAPS = [
    'map',
    'normalMap',
    'roughnessMap',
    'metalnessMap',
    'aoMap',
    'emissiveMap',
    'alphaMap',
]

// Максимальная анизотропная фильтрация всех карт материала. Фон атласов
// залит паддингом при импорте (scripts/lib/pad-textures.mjs), поэтому
// анизотропия не вытягивает чёрные «поля» между UV-островами.
// maxAnisotropy — предел GPU (renderer.capabilities.getMaxAnisotropy()).
const applyMaterialQuality = (material: THREE.Material, maxAnisotropy: number) => {
    MATERIAL_MAPS.forEach((slot) => {
        const texture = (material as unknown as Record<string, THREE.Texture | null>)[slot]
        if (!texture) return
        texture.anisotropy = maxAnisotropy
        texture.needsUpdate = true
    })
}

// Применяет к модели привязку к чертежу-маркеру: измеряет габариты, задаёт
// масштаб, наклон Y-up -> Z-up маркера и положение (центр подошвы + offset).
//
// Оси и единицы настройки модели относительно маркера:
//   scale     — 1 единица модели = scale локальных единиц маркера;
//   offset    — сдвиг центра подошвы в плоскости маркера (лок. единицы);
//   rotationY — доворот вокруг вертикали модели, градусы;
//   tiltX, rollZ — наклон и поворот в осях маркера, градусы;
//   lift — сдвиг по нормали маркера, scaleFactor — множитель масштаба.
// Без scale — длинная сторона подошвы занимает 0.6 высоты кропа маркера.
//
// Модель может быть уже вложена в anchorGroup/appearGroup, поэтому габариты
// меряются в локальных координатах: на время измерения отцепляем от родителя,
// иначе в Box3 попали бы transform маркера и анимации появления.
export const applyAnchorTransform = (modelRoot: THREE.Object3D, anchor: ModelAnchor = {}, pivot?: [number, number, number]) => {
    const parent = modelRoot.parent
    if (parent) parent.remove(modelRoot)

    const yawRad = THREE.MathUtils.degToRad(typeof anchor.rotationY === 'number' && Number.isFinite(anchor.rotationY) ? anchor.rotationY : 0)
    const qYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad)

    // Назад к «сырой» модели (без прежнего масштаба/сдвига), но с доворотом.
    modelRoot.scale.setScalar(1)
    modelRoot.position.set(0, 0, 0)
    modelRoot.quaternion.copy(qYaw)
    modelRoot.updateMatrixWorld(true)

    const box = new THREE.Box3().setFromObject(modelRoot)
    const size = box.getSize(new THREE.Vector3())
    const center = pivot ? new THREE.Vector3(...pivot).applyQuaternion(qYaw) : box.getCenter(new THREE.Vector3())

    // Масштаб: явный anchor.scale либо авто-вписывание в долю высоты кропа
    // стороне подошвы (чертёж-маркер кадрирует подошву, а не высоту).
    const scale = anchor.scale
    const baseScale = scale && Number.isFinite(scale) && scale > 0 ? scale : 0.6 / (Math.max(size.x, size.z) || 1)
    const factor = anchor.scaleFactor
    const k = baseScale * (typeof factor === 'number' && Number.isFinite(factor) && factor > 0 ? factor : 1)
    modelRoot.scale.setScalar(k)

    // Локальная система маркера — Z-up (плоскость чертежа XY, нормаль Z), а
    // GLB-модель — Y-up. Наклон Rx(+90°) переводит вертикаль модели +Y в
    // нормаль маркера +Z; сначала применяем доворот: R = Rx(90°) · Ry(yaw).
    // (x, y, z) -> (x, -z, y): anchor X = model x, anchor Y = -model z,
    // anchor Z = model y.
    const tilt = THREE.MathUtils.degToRad(typeof anchor.tiltX === 'number' && Number.isFinite(anchor.tiltX) ? anchor.tiltX : 90)
    const roll = THREE.MathUtils.degToRad(typeof anchor.rollZ === 'number' && Number.isFinite(anchor.rollZ) ? anchor.rollZ : 0)
    const qTilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), tilt)
    const qFacing = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), roll).multiply(qTilt)
    modelRoot.quaternion.copy(qFacing).multiply(qYaw)

    // Центрируем подошву и ставим её на плоскость маркера, затем добавляем
    // anchor.offset (в осях маркера).
    const offset = anchor.offset
    const offX = offset && Number.isFinite(offset[0]) ? offset[0] : 0
    const offY = offset && Number.isFinite(offset[1]) ? offset[1] : 0
    const lift = typeof anchor.lift === 'number' && Number.isFinite(anchor.lift) ? anchor.lift : 0
    if (!pivot) center.y -= size.y / 2
    modelRoot.position.copy(center.applyQuaternion(qFacing).multiplyScalar(-k))
        .add(new THREE.Vector3(offX, offY, lift))

    if (parent) parent.add(modelRoot)
}

// Множитель яркости света моделей поверх физически корректного
// масштабирования (applyLightScale): ручка подстройки «на глаз» по телефону,
// без переимпорта моделей (1 — как задумано в Blender).
export const MODEL_LIGHT_BRIGHTNESS = 1

// Собирает источники света модели (KHR_lights_punctual): GLTFLoader создаёт
// PointLight/SpotLight/DirectionalLight уже с интенсивностью из файла, а нам
// нужны «сырые» значения — по ним пересчитывается масштаб (см. applyLightScale).
// Directional-свету масштаб не важен: у него нет ни decay, ни distance.
export const collectModelLights = (modelRoot: THREE.Object3D): ModelLight[] => {
    const lights: ModelLight[] = []
    modelRoot.traverse((node) => {
        const light = node as THREE.Light
        if (!light.isLight) return
        if (light instanceof THREE.DirectionalLight) {
            lights.push({
                light,
                baseIntensity: light.intensity,
                baseDistance: 0,
                decay: 0,
            })
        } else if (light instanceof THREE.PointLight || light instanceof THREE.SpotLight) {
            lights.push({
                light,
                baseIntensity: light.intensity,
                baseDistance: light.distance,
                decay: light.decay,
            })
        }
    })
    return lights
}

// Пересчёт яркости источников модели по масштабу мира. Свет в GLB задан в
// канделах под модель 1:1, а приложение сжимает модель масштабом k
// (anchor.scale ≈ 0.008): расстояния до стен падают в k раз, и освещённость
// E = I/dᵈᵉᶜᵃʸ без правки выросла бы в k⁻ᵈᵉᶜᵃʸ раз (для decay = 2 при
// k = 0.008 — в 15 625 раз, стены выбивало бы в белый). Поэтому
// I_eff = I_base · k^decay (у точечных k²), а дистанция отсечения — линейно.
// k = 0 (первый кадр анимации появления, модель ещё схлопнута в точку) даёт
// I_eff = 0: свет ждёт, пока модель начнёт «расти». Directional (decay = 0)
// от масштаба не зависит — k⁰ = 1. Защита от NaN/отрицательных — k = 1.
//
// Лампы моделей — ночные: третьим множителем идёт доля «ночь» из светового
// рига (nightFactor, 0..1; см. getNightFactor в sun.ts) — днём источники
// погашены, к закату разгораются вместе с окружением и наземной тенью.
export const applyLightScale = (
    lights: ModelLight[],
    worldScale: number,
    nightFactor: number = 1
) => {
    const k = Number.isFinite(worldScale) && worldScale >= 0 ? worldScale : 1
    const night = Number.isFinite(nightFactor)
        ? THREE.MathUtils.clamp(nightFactor, 0, 1)
        : 1
    lights.forEach((entry) => {
        entry.light.intensity = entry.baseIntensity * Math.pow(k, entry.decay) *
            MODEL_LIGHT_BRIGHTNESS * night
        if (entry.baseDistance > 0 && !(entry.light instanceof THREE.DirectionalLight)) {
            entry.light.distance = entry.baseDistance * k
        }
    })
}

// Загрузка GLB-модели, нормализация и подготовка к сцене. Возвращает
// Promise с записью { option, modelRoot, mixer, animations, bbox, lights }.
//
// options:
//   maxAnisotropy — предел анизотропии GPU для карт материалов;
//   onProgress    — прогресс сети 0..1 (или null, если размер неизвестен).
async function loadAssemblyEntry(model: ModelOption, maxAnisotropy: number,
    onProgress?: (fraction: number | null) => void): Promise<ModelEntry> {
    const config = model.assembly!
    const root = new THREE.Group()
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
    const remembered = assemblySelection(config, readAssemblySelection(model.id))
    const selection = assemblySelection(config, undefined)
    const cache = new Map<string, Promise<{root: THREE.Object3D; mixer: THREE.AnimationMixer | null; lights: ModelLight[]}>>()
    const active = new Map<string, {root: THREE.Object3D; mixer: THREE.AnimationMixer | null; lights: ModelLight[]}>()
    const requested = new Map<string, string>()
    const entry: ModelEntry = {option:model,modelRoot:root,mixer:null,animations:[],bbox:{centerX:0,centerY:0,width:0,depth:0,height:0},lights:[]}
    let disposed = false
    const disposeLoaded = (value: {root: THREE.Object3D; mixer: THREE.AnimationMixer | null}) => {
        value.mixer?.stopAllAction()
        value.mixer?.uncacheRoot(value.root)
        const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>(), textures = new Set<THREE.Texture>()
        value.root.traverse(node => {
            if (!(node instanceof THREE.Mesh)) return
            geometries.add(node.geometry)
            for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
                materials.add(material)
                for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value)
            }
        })
        textures.forEach(texture => texture.dispose());materials.forEach(material => material.dispose());geometries.forEach(geometry => geometry.dispose())
    }
    const load = (key: string, url: string) => {
        const cacheKey = JSON.stringify([key,url])
        let promise = cache.get(cacheKey)
        if (!promise) {
            promise = loader.loadAsync(url).then(gltf => {
                gltf.scene.traverse(node => {
                    if (!(node instanceof THREE.Mesh)) return
                    node.castShadow = true
                    node.receiveShadow = true
                    const materials = Array.isArray(node.material) ? node.material : [node.material]
                    materials.forEach(material => applyMaterialQuality(material,maxAnisotropy))
                })
                const mixer = gltf.animations.length ? new THREE.AnimationMixer(gltf.scene) : null
                if (mixer) mixer.clipAction(gltf.animations[0]).play()
                return {root:gltf.scene,mixer,lights:collectModelLights(gltf.scene)}
            }).catch((error: unknown) => {cache.delete(cacheKey);throw error})
            cache.set(cacheKey,promise)
        }
        return promise
    }
    const measure = () => {
        const parent = root.parent
        if (parent) parent.remove(root)
        root.updateMatrixWorld(true)
        const box = new THREE.Box3().setFromObject(root)
        Object.assign(entry.bbox,{centerX:(box.min.x+box.max.x)/2,centerY:(box.min.y+box.max.y)/2,centerZ:(box.min.z+box.max.z)/2,
            width:box.max.x-box.min.x,depth:box.max.y-box.min.y,height:box.max.z-box.min.z})
        entry.lights.splice(0,entry.lights.length,...[...active.values()].flatMap(value => value.lights))
        if (parent) parent.add(root)
    }
    const parts = config.layers.flatMap(layer => layer.parts.map(part => ({key:assemblyPartKey(layer.id,part.id),part})))
    let complete = 0
    onProgress?.(0)
    try {
    await Promise.all(parts.map(async ({key,part}) => {
        const variant = part.variants.find(variant => variant.id === selection[key])!
        const instance = await load(key,variant.url)
        instance.root.userData.assemblyLayer = JSON.parse(key)[0]
        active.set(key,instance)
        root.add(instance.root)
        onProgress?.(++complete / parts.length)
    }))
    root.clear()
    for (const {key} of parts) root.add(active.get(key)!.root)
    applyAnchorTransform(root,model.anchor,config.pivot)
    measure()
    entry.assembly = {
        getSelection: () => ({...selection}),
        async select(key, id) {
            const descriptor = parts.find(part => part.key === key)
            const variant = descriptor?.part.variants.find(variant => variant.id === id)
            if (!variant) return
            requested.set(key,id)
            const instance = await load(key,variant.url)
            instance.root.userData.assemblyLayer = JSON.parse(key)[0]
            if (disposed || requested.get(key) !== id || selection[key] === id) return
            const previous = active.get(key)
            const index = previous ? root.children.indexOf(previous.root) : root.children.length
            if (previous) root.remove(previous.root)
            root.add(instance.root)
            root.children.splice(root.children.indexOf(instance.root),1)
            root.children.splice(index,0,instance.root)
            active.set(key,instance)
            selection[key] = id
            measure()
        },
        update: delta => {for (const value of active.values()) value.mixer?.update(delta)},
        dispose() {
            if (disposed) return
            disposed = true
            root.removeFromParent()
            for (const promise of cache.values()) void promise.then(disposeLoaded).catch(() => {})
            cache.clear();active.clear()
        },
    }
    await Promise.all(Object.entries(remembered).map(([key,id]) => entry.assembly!.select(key,id)))
    // Этажи сборки: режется по этажу только слой «Здания», участок остаётся как есть
    if (model.floors) entry.floors = createFloors(root, model.floors, scene => {
        scene.traverse(node => {
            if (!(node instanceof THREE.Mesh)) return
            node.castShadow = true
            node.receiveShadow = true
            for (const material of Array.isArray(node.material) ? node.material : [node.material]) applyMaterialQuality(material,maxAnisotropy)
        })
    }, () => root.children.filter(child => child.userData.assemblyLayer === 'buildings'))
    return entry
    } catch (error: unknown) {
        disposed = true
        for (const promise of cache.values()) void promise.then(disposeLoaded).catch(() => {})
        throw error
    }
}

export const loadModelEntry = (
    model: ModelOption,
    {
        maxAnisotropy,
        onProgress,
    }: {
        maxAnisotropy: number
        onProgress?: (fraction: number | null) => void
    }
): Promise<ModelEntry> => {
    if (model.assembly) return loadAssemblyEntry(model, maxAnisotropy, onProgress)
    return new Promise<ModelEntry>((resolve, reject) => {
        const gltfLoader = new GLTFLoader()
        // Геометрия моделей сжата meshopt при импорте, см.
        // scripts/lib/optimize-gltf.mjs; декодер встроен в three и
        // работает офлайн.
        gltfLoader.setMeshoptDecoder(MeshoptDecoder)
        gltfLoader.load(
            model.url,
            (gltf) => {
                const modelRoot = gltf.scene
                const facades = createMeshFacades(modelRoot, model.facades)

                // Привязка к чертежу: anchor записи модели (scale/offset/
                // rotationY) либо автоматический масштаб — см. applyAnchorTransform.
                applyAnchorTransform(modelRoot, model.anchor)

                // Источники света модели: собираем и сразу пересчитываем по
                // масштабу, чтобы первому кадру не досталась яркость модели
                // 1:1 (k⁻² раз — вспышка). Дальше, с анимацией появления и
                // дрейфом, масштаб ведёт marker-handler.update().
                const lights = collectModelLights(modelRoot)
                if (lights.length > 0) {
                    applyLightScale(lights, modelRoot.scale.x)
                    console.log(`[AR] Источников света в модели: ${lights.length}`)
                }

                // Габариты модели в локальных осях маркера (Z-up: XY —
                // подошва) для земли и тени. modelRoot ещё не добавлен в
                // сцену, поэтому в Box3 не попадают transform маркера и
                // анимация появления.
                const box = new THREE.Box3().setFromObject(modelRoot)
                const bbox = {
                    centerX: (box.min.x + box.max.x) / 2,
                    centerY: (box.min.y + box.max.y) / 2,
                    centerZ: (box.min.z + box.max.z) / 2,
                    width: box.max.x - box.min.x,
                    depth: box.max.y - box.min.y,
                    height: box.max.z - box.min.z,
                }

                // Тени + качество текстур (анизотропия)
                modelRoot.traverse((node) => {
                    const mesh = node as THREE.Mesh
                    if (!mesh.isMesh) return
                    mesh.castShadow = true
                    mesh.receiveShadow = true
                    const materials = Array.isArray(mesh.material)
                        ? mesh.material
                        : [mesh.material]
                    materials.forEach((material) => {
                        if (material) applyMaterialQuality(material, maxAnisotropy)
                    })
                })

                // Анимации модели
                let mixer = null
                if (gltf.animations && gltf.animations.length > 0) {
                    mixer = new THREE.AnimationMixer(modelRoot)
                    const action = mixer.clipAction(gltf.animations[0])
                    action.play()
                    console.log(`[AR] Воспроизведение анимации: ${gltf.animations[0].name}`)
                }

                // Режим «Этажи»: планировки и слои подгружаются по требованию
                const floors = model.floors ? createFloors(modelRoot, model.floors, (scene) => {
                    scene.traverse((node) => {
                        const mesh = node as THREE.Mesh
                        if (!mesh.isMesh) return
                        mesh.castShadow = true
                        mesh.receiveShadow = true
                        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
                            if (material) applyMaterialQuality(material, maxAnisotropy)
                        }
                    })
                }) : undefined

                resolve({
                    option: model,
                    facades,
                    floors,
                    modelRoot,
                    mixer,
                    animations: gltf.animations,
                    bbox,
                    lights,
                })
            },
            (event) => {
                // Прогресс сети: total может быть неизвестен (нет
                // Content-Length) — тогда индикатор остаётся бегущим
                if (!onProgress) return
                const fraction = event?.lengthComputable && event.total > 0
                    ? event.loaded / event.total
                    : null
                onProgress(fraction)
            },
            (error) => {
                console.error(`[AR] Ошибка загрузки модели ${model.url}:`, error)
                reject(error)
            }
        )
    })
}
