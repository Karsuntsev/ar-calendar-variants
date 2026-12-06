// Состояние маркера и работа с его моделями: anchor group, площадка тени,
// меню «Фасады», кэш загруженных моделей маркера, активация выбранной модели
// и анимация появления. Вынесено из ar-scene.ts.
//
// Модуль не знает о свете, калибровке и режиме осмотра — стыки подключает
// композиция колбэками (onActivated / onMenuSelect / onModelShown). Кэш
// моделей — на маркер (modelsCache/pendingLoads): общая библиотека изменила
// бы количество сетевых запросов и порядок появления моделей.

import * as THREE from 'three'
import { createGroundShadow } from './ground-shadow.js'
import { createModelMenu } from './model-menu.js'
import { applyLightScale, loadModelEntry } from './model-assets.js'
import { readSelectedModel, saveAssemblySelection } from './app-preferences.js'
import type { MarkerHandler, ModelEntry, ModelOption } from './types.js'

// Длительность анимации появления модели (масштаб 0 -> 1), секунды
const APPEAR_DURATION = 0.6

// Количество кадров, которые ждём после добавления модели на сцену перед
// стартом анимации появления. Первый кадр с новой моделью «замерзает» на
// сотни миллисекунд (компиляция шейдеров, загрузка текстур на GPU) — если
// начислять время на такие кадры, анимация успевает закончиться до того,
// как пользователь её увидит. На остывших кадрах она идёт плавно с начала.
const APPEAR_WARMUP_FRAMES = 3

// Минимальный контракт индикатора загрузки (см. model-loader.ts): маркеру
// достаточно показать/скрыть индикатор и отдать прогресс.
export interface ModelLoaderLike {
    show(): void
    hide(): void
    setProgress(fraction: number | null): void
}

// Создаёт handler маркера: anchor group + земля/тень + меню выбора модели.
// Модель по умолчанию НЕ загружается при старте — она активируется
// лениво, при обнаружении маркера (reality.imagefound).
//
// Колбэки-стыки (все необязательные):
//   onModelActivated(handler, entry) — модель показана: земля/тень по
//     габаритам и теневая камера света (setShadowExtent);
//   onMenuSelect(handler, model) — в меню «Фасады» выбрана модель
//     (активация и повторная привязка панели калибровки — в композиции);
//   onModelShown(handler) — активация завершена (режим осмотра при
//     необходимости пересобирает кадр под новую модель).
export const createMarkerHandler = ({
    scene,
    name,
    models,
    maxAnisotropy,
    groundShadowEnabled = true,
    loader = null,
    onModelActivated,
    onMenuSelect,
    onModelShown,
    allowAppearance,
}: {
    scene: THREE.Scene
    name: string
    models: ModelOption[]
    maxAnisotropy: number
    groundShadowEnabled?: boolean
    loader?: ModelLoaderLike | null
    onModelActivated?: (handler: MarkerHandler, entry: ModelEntry) => void
    onMenuSelect?: (handler: MarkerHandler, model: ModelOption) => void
    onModelShown?: (handler: MarkerHandler) => void
    allowAppearance?: () => boolean
}): MarkerHandler => {
    const anchorGroup = new THREE.Group()
    anchorGroup.visible = false
    scene.add(anchorGroup)

    // Земля и тень под моделью: в плоскости маркера (Z-up), в режиме
    // фиксации едет вместе с anchorGroup, см. ground-shadow.ts
    const groundShadow = createGroundShadow()
    if (groundShadowEnabled) anchorGroup.add(groundShadow.object3D)

    const handler: MarkerHandler = {
        name,
        models,
        defaultModel: null,
        anchorGroup,
        groundShadow,
        markerPose: null,
        modelsCache: new Map(),
        pendingLoads: new Map(),
        menu: null,
        currentModel: null,
        currentModelRoot: null,
        currentFacades: null,
        currentAssembly: null,
        currentFloors: null,
        async selectAssemblyVariant(key, variant) {
            const entry = handler.modelsCache.get(handler.currentModelId || '')
            if (!entry?.assembly) return
            await entry.assembly.select(key,variant)
            saveAssemblySelection(entry.option.id,entry.assembly.getSelection())
            if (handler.currentModelId !== entry.option.id) return
            handler.currentLights = entry.lights
            handler.currentBbox = entry.bbox
            onModelActivated?.(handler,entry)
        },
        currentModelId: null,
        currentBbox: null,
        activeMixer: null,
        currentLights: [],
        currentAppearGroup: null,
        appearTime: 0,
        appearInProgress: false,
        appearWarmupFrames: 0,
        activate,
        update,
    }

    // Временный вектор для getWorldScale в update() — без аллокаций на кадр
    const lightScaleTmp = new THREE.Vector3()

    // Последняя доля «ночь» из update() (0 днём, 1 глубокой ночью): нужна
    // activate(), чтобы лампы новой модели получили текущее время суток
    // сразу, а не горели до первого кадра (см. applyLightScale). До первого
    // update() считаем «день» — лампы погашены.
    let currentNightFactor = 0

    // Загрузка GLB-модели, нормализация и кэширование (в рамках handler).
    // Если модель уже загружена (или грузится) — возвращается существующий
    // результат; сама загрузка — в model-assets.ts.
    const loadModel = (model: ModelOption): Promise<ModelEntry> => {
        if (handler.modelsCache.has(model.id)) {
            return Promise.resolve(handler.modelsCache.get(model.id)!)
        }
        if (handler.pendingLoads.has(model.id)) {
            return handler.pendingLoads.get(model.id)!
        }

        const promise = loadModelEntry(model, {
            maxAnisotropy,
            onProgress: (fraction) => {
                // Прогресс сети: total может быть неизвестен (нет
                // Content-Length) — тогда индикатор остаётся бегущим
                if (loader) loader.setProgress(fraction)
            },
        })
            .then((entry) => {
                handler.modelsCache.set(model.id, entry)
                handler.pendingLoads.delete(model.id)
                return entry
            })
            .catch((error: unknown) => {
                handler.pendingLoads.delete(model.id)
                throw error
            })

        handler.pendingLoads.set(model.id, promise)
        return promise
    }

    // Переключение активной модели маркера: убирает старую из anchorGroup,
    // загружает (из кэша или сети) новую и добавляет в anchorGroup.
    function activate(model: ModelOption | null): Promise<void> {
        if (!model) return Promise.resolve()

        handler.currentModel = model
        handler.currentModelId = model.id
        if (handler.menu) handler.menu.setActive(model.id)

        // Убираем текущую отображаемую модель из anchorGroup
        if (handler.currentAppearGroup && handler.currentAppearGroup.parent === handler.anchorGroup) {
            handler.anchorGroup.remove(handler.currentAppearGroup)
        }
        handler.currentAppearGroup = null
        handler.currentFacades = null
        handler.currentAssembly = null
        handler.currentFloors = null
        handler.currentModelRoot = null
        handler.activeMixer = null
        handler.currentLights = []

        // Если модель уже в кэше — показываем без индикатора.
        // Иначе показываем индикатор загрузки.
        const cached = handler.modelsCache.has(model.id)
        if (!cached && loader) loader.show()

        return loadModel(model)
            .then((entry) => {
                // Если за время загрузки выбрали другую модель — не показываем
                if (handler.currentModelId !== model.id) return

                handler.currentFacades = entry.facades || null
                handler.currentAssembly = entry.assembly || null
                handler.currentFloors = entry.floors || null
                handler.currentModelRoot = entry.modelRoot
                handler.activeMixer = entry.mixer
                // Свет модели — по нему update() пересчитывает интенсивность
                // от мирового масштаба (якорь, появление, калибровка)
                handler.currentLights = entry.lights
                // Лампы — только ночью: сразу гасим/включаем их по текущему
                // времени суток, иначе до первого update() они горели бы в
                // полную силу — днём заметная вспышка (см. applyLightScale)
                if (handler.currentLights.length > 0) {
                    applyLightScale(handler.currentLights, entry.modelRoot.scale.x,
                        currentNightFactor)
                }
                // Габариты в локальных осях маркера — нужны режиму осмотра
                // (выравнивание по осям мира, рамка камеры, выделение частей)
                handler.currentBbox = entry.bbox

                // Земля, тень и свет — стык композиции: по габаритам новой
                // модели (ground-shadow + sunRig.setShadowExtent)
                if (onModelActivated) onModelActivated(handler, entry)

                // Оборачиваем модель в группу появления: её масштаб анимируется
                // от 0 до 1, чтобы здание «вырастало» из маркера. Масштаб маркера
                // от движка живёт на anchorGroup, поэтому конфликта с трекингом нет.
                const appearGroup = new THREE.Group()
                appearGroup.scale.setScalar(0)
                appearGroup.add(entry.modelRoot)
                handler.anchorGroup.add(appearGroup)
                handler.currentAppearGroup = appearGroup
                handler.appearTime = 0
                handler.appearInProgress = true
                handler.appearWarmupFrames = APPEAR_WARMUP_FRAMES
                if (loader) loader.hide()
                // В режиме осмотра модель уже видна — пересобираем рамку под неё
                // (выделение сбрасываем: прежние объекты из другой модели)
                if (onModelShown) onModelShown(handler)
                console.log(`[AR] Активирована модель: ${model.label} (${model.id})`)
            })
            .catch(() => {
                if (loader) loader.hide()
                // Ошибка уже залогирована в loadModel.
                // Сбрасываем состояние, чтобы при следующем обнаружении маркера
                // загрузка повторилась
                handler.currentModelId = null
                handler.currentFacades = null
        handler.currentAssembly = null
        handler.currentFloors = null
        handler.currentModelRoot = null
                handler.currentAppearGroup = null
                handler.currentBbox = null
                handler.currentLights = []
            })
    }

    // Кадр маркера: анимации модели и плавное появление (масштаб 0 -> 1).
    // nightFactor — доля «ночь» из sunRig (0 днём, 1 глубокой ночью): лампы
    // модели гаснут днём и разгораются к закату (см. applyLightScale).
    // Без аргумента — «день», лампы погашены (безопасное умолчание)
    function update(delta: number, nightFactor: number = 0) {
        currentNightFactor = nightFactor
        if (handler.activeMixer) handler.activeMixer.update(delta)
        handler.currentAssembly?.update(delta)
        handler.currentFloors?.update()

        // Анимация появления: плавный рост масштаба модели от 0 до 1
        // (easeOutCubic — быстрое начало, плавное замедление в конце)
        if (handler.appearInProgress && handler.currentAppearGroup && (allowAppearance?.() ?? true)) {
            if (handler.appearWarmupFrames > 0) {
                // Пропускаем первые «тяжёлые» кадры после добавления модели
                // (компиляция шейдеров, текстуры на GPU) — они замораживаются
                // на сотни миллисекунд, и время на них не начисляется, чтобы
                // анимация не закончилась за мгновение
                handler.appearWarmupFrames -= 1
            } else {
                // Delta дополнительно ограничиваем сверху: даже если случится
                // единичный тяжёлый кадр, анимация не «прыгнет» в конец, а
                // останется плавной
                const dt = Math.min(delta, 0.05)
                handler.appearTime += dt
                const t = Math.min(handler.appearTime / APPEAR_DURATION, 1)
                const eased = 1 - Math.pow(1 - t, 3)
                handler.currentAppearGroup.scale.setScalar(eased)
                if (t >= 1) handler.appearInProgress = false
            }
        }

        // Свет модели следует за мировым масштабом: сжатие якорем, калибровка,
        // масштаб маркера и анимация появления (шаг выше) — см. applyLightScale.
        // Физика: E = I/dᵈᵉᶜᵃʸ, при сжатии модели в k раз интенсивность должна
        // умножиться на k^decay, иначе при k ≈ 0.008 свет выбил бы стены в белый.
        // Лампы — ночные: ночью полная яркость, днём погашены (nightFactor).
        // Пересчёт по одной модели в кадр (getWorldScale сам обновляет матрицы).
        if (handler.currentLights.length > 0 && handler.currentModelRoot) {
            handler.currentModelRoot.getWorldScale(lightScaleTmp)
            // Особый случай нулевого масштаба: у схлопнутой в точку модели
            // (первый кадр появления) decompose матрицы возвращает 1, и свет
            // включился бы на полную. Модели не видно — гасим источники.
            const collapsed = handler.currentAppearGroup !== null &&
                handler.currentAppearGroup.scale.x === 0
            applyLightScale(handler.currentLights, collapsed ? 0 : lightScaleTmp.x, nightFactor)
        }
    }

    // Создаём меню выбора модели, если альтернатив больше одной
    if (models.length > 1) {
        handler.menu = createModelMenu(models, (model) => {
            if (onMenuSelect) onMenuSelect(handler, model)
        })
    }

    // Модель по умолчанию активируется лениво — при обнаружении маркера
    const selectedId=readSelectedModel(name)
    handler.defaultModel = models.find(model=>model.id===selectedId) || models.find((m) => m.isDefault) || models[0] || null
    if (!handler.defaultModel) {
        console.warn('[AR] Нет моделей для маркера:', name)
    }

    return handler
}
