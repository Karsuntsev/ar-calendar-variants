// Image-target session: confirmed marker poses, model visibility and inspection.
import * as THREE from 'three'
import { createMarkerPoseFilter } from './marker-pose-filter.js'
import type { XrImageTargetEvent } from './xr8.js'
import type { BuildingInfo, Buildings, MarkerHandler, MarkerPose, MarkerPosePayload } from './types.js'

export const createMarkerSession = ({
    buildings = {},
    hooks,
    now = () => performance.now(),
}: {
    buildings?: Buildings
    now?: () => number
    hooks: {
        hideScanHint(): void
        setBuilding(name: string, info: BuildingInfo | undefined, markerKey: string): void
        setEnvironment(name: string): void
        setSunAnchor(group: THREE.Object3D): void
        presentMenu(menu: NonNullable<MarkerHandler['menu']>): void
        hideMenu(): void
    }
}) => {
    const handlers = new Map<string, MarkerHandler>()

    // mode === 'site' — режим «Примерка» (site-mode.ts): сцена занята зданием
    // на площадке, события маркеров не должны её трогать (иначе найденный
    // мимоходом чужой чертёж подменил бы активное здание). Позу маркеров всё
    // равно запоминаем: по ней модель вернётся на план после выхода.
    let mode: 'normal' | 'site' = 'normal'
    const suspended = () => mode === 'site'

    // Фильтр позы на маркер (marker-pose-filter.ts): подтверждение маркера
    // и сглаживание; pendingFound — найден, но поза ещё не подтверждена.
    const filters = new Map<string, ReturnType<typeof createMarkerPoseFilter>>()
    const pendingFound = new Set<string>()
    const activating = new Set<MarkerHandler>()
    let trackingLimited = false
    let trackingLimitedAt = 0

    // activeHandler — чей маркер виден сейчас, pinnedHandler — чья модель
    // откреплена от маркера, returningHandler — чья модель сейчас плавно
    // возвращается на маркер: для обоих поза маркера только запоминается,
    // чтобы не перебивать анимацию режима осмотра.
    let activeHandler: MarkerHandler | null = null
    let pinnedHandler: MarkerHandler | null = null
    let returningHandler: MarkerHandler | null = null

    const storeDisplayedPose = (handler: MarkerHandler, pose: MarkerPose) => {
        if (!handler.markerPose) {
            handler.markerPose = {
                position: new THREE.Vector3(),
                quaternion: new THREE.Quaternion(),
                scale: new THREE.Vector3(),
            }
        }
        handler.markerPose.position.copy(pose.position)
        handler.markerPose.quaternion.copy(pose.quaternion)
        handler.markerPose.scale.copy(pose.scale)
    }
    const storeMarkerPose = (handler: MarkerHandler, payload: MarkerPosePayload) => {
        const filter = filters.get(handler.name)!
        const accepted = filter.push(payload, now())
        const pose = filter.pose()
        if (pose) storeDisplayedPose(handler, pose)
        return accepted
    }
    const applyMarkerPose = (handler: MarkerHandler | null) => {
        if (!handler?.markerPose || handler === pinnedHandler || handler === returningHandler) return
        handler.anchorGroup.position.copy(handler.markerPose.position)
        handler.anchorGroup.quaternion.copy(handler.markerPose.quaternion)
        handler.anchorGroup.scale.copy(handler.markerPose.scale)
    }

    // Keep the original found-event effects, but only after pose confirmation.
    const showFound = (handler: MarkerHandler) => {
        if (pinnedHandler || suspended()) return
        pendingFound.delete(handler.name)
        hooks.hideScanHint()
        const info = buildings[handler.name]
        hooks.setBuilding(info?.name || handler.name, info, handler.name)
        hooks.setEnvironment(handler.name)
        activeHandler = handler
        applyMarkerPose(handler)
        handler.anchorGroup.visible = filters.get(handler.name)!.visible(now())
        hooks.setSunAnchor(handler.anchorGroup)
        handlers.forEach(other => {
            if (other !== handler) other.anchorGroup.visible = false
        })
        if (handler.menu) hooks.presentMenu(handler.menu)
        else hooks.hideMenu()
        if (!handler.currentModelId && handler.defaultModel && !activating.has(handler) && !handler.pendingLoads.has(handler.defaultModel.id)) {
            activating.add(handler)
            void handler.activate(handler.defaultModel).then(
                () => activating.delete(handler), () => activating.delete(handler))
        }
        console.log(`[AR] Маркер подтверждён: ${handler.name}`)
    }
    const processFound = (event: XrImageTargetEvent) => {
        const { name, position, rotation, scale } = event.detail || event
        const handler = handlers.get(name)
        if (!handler) return
        const accepted = storeMarkerPose(handler, { position, rotation, scale })
        // «Примерка» или осмотр: только запоминаем позу для возврата, сцену и UI не трогаем
        if (suspended() || pinnedHandler) return
        pendingFound.add(name)
        if (accepted) showFound(handler)
    }
    const processUpdated = (event: XrImageTargetEvent) => {
        const { name, position, rotation, scale } = event.detail || event
        const handler = handlers.get(name)
        if (!handler) return
        const accepted = storeMarkerPose(handler, { position, rotation, scale })
        if (accepted && pendingFound.has(name) && !pinnedHandler && !suspended()) showFound(handler)
        // Continuous motion is applied once per rendered frame, not per event.
    }
    const processLost = (event: XrImageTargetEvent) => {
        const { name } = event.detail || event
        filters.get(name)?.lost()
        pendingFound.delete(name)
        // Keep menus/inspection available. A reliable lock survives on SLAM.
    }

    return {
        register(handler: MarkerHandler) {
            handlers.set(handler.name, handler)
            const filter = createMarkerPoseFilter()
            filter.trackingLimited(trackingLimited, trackingLimitedAt)
            filters.set(handler.name, filter)
        },
        has: (name: string) => handlers.has(name),
        get handlers(): ReadonlyMap<string, MarkerHandler> { return handlers },
        getActive: () => activeHandler,
        getPinned: () => pinnedHandler,
        getReturning: () => returningHandler,
        isHolding: () => Boolean(!suspended() && !pinnedHandler && !returningHandler &&
            activeHandler?.currentModelId && filters.get(activeHandler.name)?.holding(now())),
        isTrackingLimited: () => trackingLimited,
        setTrackingLimited(limited: boolean) {
            const timestamp = now()
            if (limited !== trackingLimited) trackingLimitedAt = timestamp
            trackingLimited = limited
            filters.forEach(filter => filter.trackingLimited(limited, timestamp))
        },

        // Режим «Примерка» включён/выключен (см. site-mode.ts): пока включён,
        // события маркеров только копят позу и не трогают сцену
        setSuspended(value: boolean) {
            mode = value ? 'site' : 'normal'
        },

        // Начать возврат на план: pinned -> returning. Возвращает handler,
        // если он был (или null — возвращать нечего).
        beginReturn: () => {
            if (!pinnedHandler) return null
            const handler = pinnedHandler
            pinnedHandler = null
            returningHandler = handler
            return handler
        },
        endReturn(handler: MarkerHandler) {
            if (returningHandler === handler) returningHandler = null
            applyMarkerPose(handler)
            if (handler !== pinnedHandler) {
                handler.anchorGroup.visible = handler === activeHandler && filters.get(handler.name)!.visible(now())
            }
        },
        // Открепить модель за режимом осмотра (возврат отменяется)
        pin(handler: MarkerHandler) {
            returningHandler = null
            pinnedHandler = handler
            handler.anchorGroup.visible = true
            pendingFound.clear()
        },
        // Отпустить конкретную модель (выход из «Примерки»): снять
        // открепление/возврат и вернуть её на последнюю позу маркера.
        // Не трогает другие handler'ы: переключение объекта в «Примерке»
        // отпускает прежний объект, пока новый уже откреплён.
        release(handler: MarkerHandler) {
            if (pinnedHandler === handler) pinnedHandler = null
            if (returningHandler === handler) returningHandler = null
            applyMarkerPose(handler)
        },
        // Отменить незавершённый возврат (без применения позы)
        clearReturning() { returningHandler = null },
        // Каждый кадр: сглаженная поза из фильтра и видимость по свежести маркера.
        // В «Примерке» видимостью управляет site-mode.ts — здесь её не трогаем.
        update(delta: number) {
            const timestamp = now()
            handlers.forEach(handler => {
                const filter = filters.get(handler.name)!
                const pose = filter.update(delta, timestamp)
                if (pose) storeDisplayedPose(handler, pose)
                applyMarkerPose(handler)
                if (!suspended() && !pinnedHandler && handler !== returningHandler) {
                    handler.anchorGroup.visible = handler === activeHandler && filter.visible(timestamp)
                }
            })
        },
        processFound,
        processUpdated,
        processLost,
    }
}