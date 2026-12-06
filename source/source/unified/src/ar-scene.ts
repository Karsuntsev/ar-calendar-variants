import * as THREE from 'three'
import { loadModelEntry } from './model-assets.js'
import { createMarkerHandler } from './marker-handler.js'
import { createMarkerSession } from './marker-session.js'
import { createMenuCoordinator } from './menu-coordinator.js'
import { DEFAULT_SUN_MINUTES } from './sun.js'
import { setupXrScene } from './scene-setup.js'
import { createProjectPanel } from './project-panel.js'
import { saveSelectedModel } from './app-preferences.js'
import { updateModelAnchor, applyRawModelTransform, restoreModelAnchor } from './model-anchor-update.js'
import { createPlanAlignmentEditor } from './plan-alignment-editor.js'
import { createSiteMode } from './site-mode.js'
import { SITE_MODE_ENABLED } from './feature-flags.js'
import { createCastController } from './cast-controller.js'
import { createCalendarArtwork } from './calendar-artwork.js'
import { setCalendarArState } from './calendar-ui.js'
import type { CalendarSettings } from './calendar-settings.js'
import type { CastSceneFrame } from './cast-protocol.js'
import type { MarkerTargetMetadata } from './marker-plan-frame.js'
import type { XrImageTargetEvent, XrTrackingStatusEvent, XrPipelineModule } from './xr8.js'
import type { SceneServices } from './scene-setup.js'
import type {
    BuildingInfo,
    Buildings,
    EnvironmentConfig,
    MarkerHandler,
    ModelAnchor,
    ModelOption,
    ModelRegistry,
} from './types.js'

// Пайплайн-модуль: настраивает сцену, свет и обрабатывает ВСЕ image targets
// из рантайм-реестра (public/config/models.json).
//
// Параметры:
//   registry  — объект вида { [имя маркера]: [массив вариантов моделей] }
//               (структура описана в public/config/models.json).
//               Ключи должны совпадать с полем "name" в JSON метаданных маркера.
//   buildings — названия зданий для шапки: { [имя маркера]: { name, version? } }
//               (структура описана в public/config/buildings.json). Маркер без
//               записи показывается в шапке под техническим именем.
//   environments — карты окружения (HDRI) по зданиям (config/environments.json):
//               default для всех + buildings по маркерам; пусто — процедурное
//               небо. См. src/environment.ts.
//   onReady   — необязательный колбэк: вызывается в onStart, когда пайплайн
//               запущен и UI создан (main.ts прячет им стартовый экран).
//
// Для каждого маркера создаётся свой handler: anchor group, кэш моделей,
// меню выбора. Свет и индикатор загрузки — общие для всех маркеров.
// Плоскости отсечения камеры режима «Примерка»: обычные 0.01/1000 м на
// дистанциях 100–200 м дают огромный шаг глубины (24 бита: z²/(near·2²⁴) —
// на 200 м около 0.24 м), и площадка тени мигает с землёй модели. В «Примерке»
// near приподнят, far увеличен под здание в сотни метров; при выходе —
// штатные значения приложения.
const SITE_NEAR_CLIP = 0.25
const SITE_FAR_CLIP = 2000
const CALENDAR_POSE_TIMEOUT_MS = 850

export const initScenePipelineModule = ({
    registry = {},
    buildings = {},
    environments = {},
    onReady,
    calendarTarget,
    calendar,
}: {
    registry?: ModelRegistry
    buildings?: Buildings
    environments?: EnvironmentConfig
    onReady?: () => void
    calendarTarget?: MarkerTargetMetadata
    calendar?: CalendarSettings
} = {}): XrPipelineModule => {
    let scene!: THREE.Scene
    let camera!: THREE.PerspectiveCamera
    let renderer!: THREE.WebGLRenderer
    let clock: THREE.Clock | null = null
    let artwork: ReturnType<typeof createCalendarArtwork> | null = null
    let markerSeenAt: number | null = null
    const calendarMarker = calendarTarget?.name
    const replayButton = calendarTarget ? document.getElementById('calendar-replay-animation') : null
    const replayArtwork = () => artwork?.replay()
    const isCalendarMarkerFresh = () => markerSeenAt !== null &&
        performance.now() - markerSeenAt < CALENDAR_POSE_TIMEOUT_MS

    // Сервисы сцены и UI (renderer, свет, панели, режим осмотра) — создаются
    // в onStart из scene-setup.ts; до этого null
    let services: SceneServices | null = null

    // Единственное меню на экране: «Фасады» + панель «Солнце»
    // (см. menu-coordinator.ts); создаётся в initXrScene вместе с сервисами
    let menu: ReturnType<typeof createMenuCoordinator> | null = null

    // Имя здания, найденного последним — для подписи проекта
    let currentBuildingName: string | null = null
    let projectPanel:ReturnType<typeof createProjectPanel>|null=null
    let castController: ReturnType<typeof createCastController> | null = null

    // Режим «Примерка»: здание ставится в реальном мире в масштабе 1:1 без
    // чертежа (site-mode.ts). Пока режим включён, позы маркеров не приме-
    // няются (модель откреплена от трекинга, как в режиме осмотра).
    let siteMode: ReturnType<typeof createSiteMode> | null = null
    let siteLoading = false
    // Подсказка про сворачивание панели показывается один раз за сессию
    let siteCollapseHintShown = false

    // Калибровка привязки по генплану — только на dev-сервере: правки
    // сохраняются через POST __calibrate в inbox/ и public/ (vite.config.js).
    // В сборке редактора нет; локальные привязки браузера не используются.
    const canCalibrate = import.meta.env.DEV
    let alignmentEditor:ReturnType<typeof createPlanAlignmentEditor>|null=null
    let alignmentLoading=false
    let alignmentTarget:MarkerHandler|null=null

    // Данные найденного здания из config/buildings.json (info.json в inbox) —
    // для панели «Информация о проекте». Обновляются при imagefound и смене
    // фасада (см. refreshInfoMenu).
    let currentBuildingInfo: BuildingInfo | null = null

    // Состояние маркеров и события image target (см. marker-session.ts).
    // Стыки — колбэками: подсказка, шапка, солнце, меню. Сервисы создаются
    // позже, поэтому колбэки обращаются к ним в момент события (не при
    // создании сессии).
    const session = createMarkerSession({
        buildings,
        hooks: {
            hideScanHint: () => services?.scanHint.hide(),
            setBuilding: (name, info, markerKey) => {
                currentBuildingName = name
                currentBuildingInfo = info || null
                services?.appUi.setBuilding({ name, version: info?.version })
                projectPanel?.setProject(markerKey)
                // Панель «Информация»: данные найденного здания. Здесь активным
                // ещё числится прежний маркер, поэтому handler ищем по ключу
                // маркера — если модель этого маркера уже была загружена, её
                // данные (variants) видны сразу; иначе панель обновится при
                // активации модели (onModelShown в createHandler)
                refreshInfoMenu(markerKey)
            },
            setSunAnchor: (group) => services?.sunRig.setAnchor(group),
            // Карты окружения: у найденного маркера — свои (перекрывают
            // дефолт для всей сцены), см. src/environment.ts
            setEnvironment: (name) => services?.environment.setBuilding(name),
            presentMenu: (m) => menu?.present(m),
            hideMenu: () => menu?.hide(),
        },
    })

    // Панель «Информация о проекте»: данные здания + активный фасад.
    // Перекрытия фасада — блок variants в buildings.json (ключ — id модели).
    // markerName — имя найденного маркера; без него берётся текущий активный.
    // Вызывается при обнаружении маркера, активации модели и открытии панели:
    // если панель открыта, обновление видно сразу.
    const refreshInfoMenu = (markerName?: string) => {
        if (!services) return
        const active = session.getActive()
        const projectId = markerName || [...session.handlers].find(([, value]) => value === active)?.[0] || services.infoMenu.getSelectedProjectId()
        const handler = projectId ? session.handlers.get(projectId) || null : null
        const model = handler?.currentModel || null
        services.infoMenu.setContent(projectId ? buildings[projectId] || null : currentBuildingInfo, {
            projectId,
            modelId: model?.id ?? null,
            facadeLabel: model?.label ?? null,
            fallbackName: projectId || currentBuildingName || '',
        })
    }

    // Подсветка кнопок нижней панели. Единая точка вместо setActive()
    // в каждом обработчике.
    const syncDockActive = () => {
        services?.appUi.setActive(siteMode?.isActive()
            ? 'site'
            : menu?.isSunOpen() ? 'sun' : null)
        // Кнопки информации и настроек активны, пока открыта их панель
        services?.appUi.setHeaderActive(projectPanel?.getMode() === 'settings' ? 'settings' : menu?.isInfoOpen() ? 'info' : null)
        const panelOpen = Boolean(projectPanel?.getMode() || menu?.isInfoOpen() || menu?.isSunOpen() || alignmentEditor?.isOpen() || siteMode?.isActive())
        if (panelOpen || session.getActive() || !projectPanel?.getPreferences().scanHint) services?.scanHint.hide()
        else services?.scanHint.show()
    }

    // Вернуть модель на план: режим осмотра выключается, а anchorGroup
    // плавно улетает на последнюю позу маркера (её ведёт pin-mode.ts).
    // Пока возврат не закончился, handler держится в returning сессии —
    // applyMarkerPose пропускает эту модель и не перебивает анимацию.
    const unpin = () => {
        const handler = session.beginReturn()
        if (!handler) return
        const pinMode = services?.pinMode
        if (pinMode) {
            pinMode.disable(() => {
                session.endReturn(handler)
                syncDockActive()
                console.log('[AR] Привязка к плану включена')
            })
        } else {
            session.endReturn(handler)
        }
    }

    // Режим осмотра: открепить модель от маркера и трекинга,
    // выровнять по осям мира и дать рассмотреть (жесты — pin-mode.ts) либо
    // плавно вернуть её на план.
    const togglePin = () => {
        const pinMode = services?.pinMode
        if (!pinMode) return

        // В «Примерке» осмотр недоступен: здание уже стоит в реальном мире в
        // масштабе 1:1 — рассматривать его надо обходом, а не орбитой.
        // Здесь молча: двойной тап в примерке — это ещё один тап постановки,
        // подсказкой его перебивать не нужно
        if (siteMode?.isActive()) return

        if (session.getPinned()) {
            unpin()
            syncDockActive()
            return
        }

        const handler = session.getActive()
        if (!handler || !handler.currentModelId ||
            (calendarMarker && (!isCalendarMarkerFresh() || !artwork?.revealModel || handler.appearInProgress))) {
            pinMode.hint('Сначала наведите камеру на генплан')
            return
        }
        // Если шёл плавный возврат на маркер, он отменяется: модель снова
        // закрепляется за режимом осмотра (reapplying позиции маркера не надо)
        session.clearReturning()
        // Модель выравнивается по осям мира; солнце едет за anchorGroup, так
        // что освещение остаётся постоянным относительно модели (см. sun.ts)
        if (!pinMode.enable(handler)) {
            pinMode.hint('Модель ещё загружается — попробуйте через секунду')
            return
        }
        session.pin(handler)
        syncDockActive()
        console.log(`[AR] Привязка к плану выключена: ${handler.name}`)
    }

    // Кнопка «Сброс»: стандартные настройки вида — привязка к плану включена
    // (модель возвращается на маркер) и стандартное время суток (14:00).
    // В «Примерке» — сброс постановки: здание снова перед пользователем.
    const resetView = () => {
        if (siteMode?.isActive()) {
            siteMode.resetPlacement()
            services?.sunMenu.setTime(DEFAULT_SUN_MINUTES)
            console.log('[AR] Примерка: постановка сброшена, время 14:00')
            return
        }
        if (session.getPinned()) unpin()
        services?.sunMenu.setTime(DEFAULT_SUN_MINUTES)
        syncDockActive()
        console.log('[AR] Вид сброшен: привязка к плану включена, время 14:00')
    }

    // Панель «Солнце»: открывается/закрывается кнопкой дока. Пока панель
    // показана, меню «Фасады» прячется (делят одно место) и возвращается
    // при закрытии (см. menu-coordinator.ts).
    const openSunMenu = () => {
        if (!menu) return
        // У «Примерки» своя панель на том же месте: уступаем ей место
        if (siteMode?.isActive()) siteMode.setPanelVisible(false)
        menu.openSun()
        syncDockActive()
    }

    const closeSunMenu = () => {
        if (!menu) return
        menu.closeSun()
        if (siteMode?.isActive()) siteMode.setPanelVisible(true)
        syncDockActive()
    }

    // Панель «Информация о проекте»: открывается/закрывается кнопкой «инфо»
    // в шапке. Взаимоисключена с «Солнцем», меню «Фасады» возвращается при
    // закрытии (см. menu-coordinator.ts)
    const toggleInfoMenu = () => {
        if (!menu) return
        if (menu.isInfoOpen()) {
            menu.closeInfo()
            if (siteMode?.isActive()) siteMode.setPanelVisible(true)
        } else {
            if (siteMode?.isActive()) siteMode.setPanelVisible(false)
            refreshInfoMenu()
            menu.openInfo()
        }
        syncDockActive()
    }

    const resizeScene = () => {
        if (alignmentEditor?.isOpen()) alignmentEditor.resize()
        else services?.resize()
    }

    // Открыть редактор выравнивания по генплану (только dev): объект — из
    // настроек (projectId задан) либо активный/откреплённый маркер. Модель
    // объекта догружается, если ещё не стоит на маркере.
    const openAlignment = async (projectId?: string) => {
        if (!canCalibrate || !services || !alignmentEditor || alignmentLoading || alignmentEditor.isOpen()) return
        // В «Примерке» здание стоит «сырым» — редактор чертёжной привязки
        // здесь неуместен: сначала выйти из режима
        if (siteMode?.isActive()) {
            services.pinMode.hint('Сначала выключите примерку')
            return
        }
        const selected=projectId ?? services.infoMenu.getSelectedProjectId()
        const handler=projectId
            ? session.handlers.get(projectId) || null
            : session.getPinned() || session.getActive() || (selected ? session.handlers.get(selected) : null)
        if (!handler) {services.pinMode.hint('Наведите камеру на генплан или выберите объект в информации');return}
        alignmentLoading=true
        try {
            if (session.getPinned()) unpin()
            if (!handler.currentModelRoot) {
                const model=handler.defaultModel || handler.models.find(value=>value.isDefault) || handler.models[0]
                if (!model) return
                await handler.activate(model)
            }
            if (!handler.currentModel || !handler.currentModelRoot) return
            if (handler.currentModel.assembly) {
                alignmentTarget = null
                const source = handler.currentModel
                const cacheKey = source.id+'__editor-first-part'
                const fallback = handler.modelsCache.get(cacheKey) || await loadModelEntry({...source,assembly:undefined}, {
                    maxAnisotropy:renderer.capabilities.getMaxAnisotropy(),
                })
                handler.modelsCache.set(cacheKey,fallback)
                await alignmentEditor.open({markerName:handler.name,
                    title:(buildings[handler.name]?.name||handler.name)+' · Только default первой части, не вся сборка',
                    model:fallback.option,modelRoot:fallback.modelRoot})
                services.pinMode.hint('Показан default первой части. Привязка сборки задаётся в anchor.assembly; сохранение здесь недоступно.')
                return
            }
            alignmentTarget=handler
            await alignmentEditor.open({markerName:handler.name,title:buildings[handler.name]?.name||handler.name,model:handler.currentModel,modelRoot:handler.currentModelRoot})
        } catch(error) {console.error('[AR] Open alignment',error);services.pinMode.hint('Не удалось открыть выравнивание. Попробуйте ещё раз')}
        finally {alignmentLoading=false}
    }

    // Сохранение привязки из редактора: живое применение к модели и запись в
    // проект — POST __calibrate (vite.config.js, плагин saveCalibration):
    // inbox/<маркер>/anchor.json + public/config/models.json. Локальные копии
    // в браузере не сохраняются.
    const persistAlignment=(anchor:ModelAnchor,context:{markerName:string;modelId:string})=>{
        const handler=alignmentTarget
        const entry=handler?.modelsCache.get(context.modelId)
        if(!handler||handler.name!==context.markerName||!entry||handler.currentModelId!==context.modelId)return {ok:false,error:'Модель изменилась. Закрой инструмент и открой его снова.'}
        const bbox=updateModelAnchor(handler,anchor)
        if(!bbox)return {ok:false,error:'Некорректная привязка модели.'}
        if(session.getActive()===handler)services?.sunRig.setShadowExtent(handler.groundShadow.radius,bbox.height)
        const modelKey=(entry.option.url.split('/').pop()||'').replace(/\.[^.]+$/,'')||'default'
        return fetch(`${import.meta.env.BASE_URL}__calibrate`,{
            method:'POST',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({marker:context.markerName,modelId:context.modelId,modelKey,anchor,expectedRevision:String((entry.option.anchorRevision as string|undefined)||'')}),
            keepalive:true,
        })
            .then(async(res)=>{
                const data=await res.json().catch(()=>({}))
                if(res.ok&&data.ok)return {ok:true,warning:data.warning||'Сохранено в inbox и public'}
                return {ok:false,error:data.error||`dev-сервер ответил ${res.status} — привязка не сохранена.`}
            })
            .catch(()=>({ok:false,error:'Нет связи с dev-сервером — привязка не сохранена.'}))
    }

    // «Вернуть привязку из сборки»: диалог подтверждения и POST
    // __calibrate/reset — значения dist/config/models.json возвращаются в
    // inbox/ и public/. Настройки закрываются, страница перезагружается.
    const resetAlignment = (projectId:string) => {
        if(!canCalibrate) return Promise.resolve({ok:false,error:'Сброс доступен только на dev-сервере.'})
        if(!window.confirm(`Вернуть привязку объекта «${buildings[projectId]?.name||projectId}» как в сборке? Изменения выравнивания в inbox и public будут перезаписаны.`)) return Promise.resolve({ok:false})
        return fetch(`${import.meta.env.BASE_URL}__calibrate/reset`,{
            method:'POST',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({marker:projectId}),
        })
            .then(async(res)=>{
                const data=await res.json().catch(()=>({}))
                if(res.ok&&data.ok){
                    if(data.warning)console.warn('[AR] Сброс привязки:',data.warning)
                    location.reload()
                    return {ok:true}
                }
                return {ok:false,error:data.error||`dev-сервер ответил ${res.status}`}
            })
            .catch(()=>({ok:false,error:'Нет связи с dev-сервером.'}))
    }

    // ── Режим «Примерка» ──────────────────────────────────────────────────
    //
    // Здание ставится в реальном мире в масштабе 1:1 (site-mode.ts). Пока
    // режим активен, модель откреплена от трекинга (session.pin), позы
    // маркеров только запоминаются. Модель на время примерки переводится в
    // «сырой» масштаб 1:1 (applyRawModelTransform) — чертёжная привязка
    // возвращается при выходе (restoreModelAnchor).

    // Ключ последнего применённого размера тени: setShadowExtent пересчитывает
    // проекционную матрицу теневой камеры, в кадре это лишнее
    let siteShadowKey = ''

    const applySiteShadow = (handler: MarkerHandler | null) => {
        if (!siteMode || !handler) return
        const metrics = siteMode.getShadowMetrics()
        if (!metrics) return
        const key = `${handler.name}|${Math.round(metrics.radius * 10)}|${Math.round(metrics.height * 10)}`
        if (key === siteShadowKey) return
        siteShadowKey = key
        services?.sunRig.setShadowExtent(metrics.radius, metrics.height)
    }

    // Отпустить откреплённую модель и вернуть её на последнюю позу маркера.
    // Прямая постановка (без плавной анимации pin-mode): из «Примерки»
    // возврат мгновенный, как у кнопки «Сброс». show — показывать ли модель
    // снова на маркере: при выходе из режима да, при смене объекта нет
    // (иначе на площадке окажутся два здания).
    const releaseHandler = (handler: MarkerHandler, { show = true }: { show?: boolean } = {}) => {
        restoreModelAnchor(handler)
        session.release(handler)
        if (!handler.markerPose) {
            // Маркер ещё не найден: возвращать некуда — приводим anchorGroup
            // к нейтральному виду и прячем модель до сканирования
            handler.anchorGroup.position.set(0, 0, 0)
            handler.anchorGroup.quaternion.identity()
            handler.anchorGroup.scale.setScalar(1)
            handler.anchorGroup.visible = false
        } else {
            handler.anchorGroup.visible = show
        }
    }

    // Солнце и тени — на активный маркер (или в мировые координаты без него)
    const restoreSunAndShadow = () => {
        const active = session.getActive()
        services?.sunRig.setAnchor(active?.anchorGroup ?? null)
        if (active?.currentBbox) {
            services?.sunRig.setShadowExtent(
                active.groundShadow.radius, active.currentBbox.height)
        } else {
            services?.sunRig.setShadowExtent(5, 0)
        }
        siteShadowKey = ''
    }

    // Выйти из режима осмотра, если он включён (mode === 'in'|'active').
    // done вызывается, когда pin-mode закончил возврат модели на маркер.
    const leaveInspection = (done: () => void) => {
        const pinMode = services?.pinMode
        if (pinMode?.isActive()) {
            const handler = session.beginReturn()
            pinMode.disable(() => {
                if (handler) session.endReturn(handler)
                done()
            })
            return
        }
        done()
    }

    // Облако точек SLAM: нужно режиму «Примерка» для hitTest по земле.
    // Включается только на время режима — трекер с фичами работает медленнее.
    const setWorldPoints = (enabled: boolean) => {
        try {
            XR8.XrController.configure({ enableWorldPoints: enabled })
        } catch (error) {
            console.warn('[AR] Не удалось переключить world points:', error)
        }
    }

    // Плоскости отсечения камеры: обычные 0.01/1000 м на дистанциях 100–200 м
    // дают огромный шаг глубины (24 бита: z²/(near·2²⁴) ≈ 0.24 м) — на земле
    // и площадке тени появляются «драки» пикселей. В «Примерке» near поднят,
    // far увеличен под здание в сотни метров; при выходе значения штатные.
    const setSiteClip = (enabled: boolean) => {
        try {
            XR8.XrController.updateCameraProjectionMatrix({
                cam: {
                    nearClipPlane: enabled ? SITE_NEAR_CLIP : 0.01,
                    farClipPlane: enabled ? SITE_FAR_CLIP : 1000,
                },
            })
        } catch (error) {
            console.warn('[AR] Не удалось переключить плоскости отсечения:', error)
        }
    }

    // Выбран объект для примерки (сессия уже знает все handler'ы): догрузить
    // модель, перевести её в «сырой» масштаб и передать режиму.
    // switchTo: true — смена объекта внутри уже включённого режима (место на
    // площадке сохраняется, чтобы объекты можно было сравнивать).
    const enterSiteWith = async (
        handler: MarkerHandler,
        { switchTo = false }: { switchTo?: boolean } = {}
    ) => {
        if (!siteMode) return
        const target = handler.currentModel ||
            handler.defaultModel || handler.models[0]
        if (!target) {
            services?.pinMode.hint('У этого объекта нет моделей')
            return
        }
        if (handler.currentModelId !== target.id || !handler.currentModelRoot) {
            await handler.activate(target)
        }
        if (!handler.currentModelRoot) return
        // Модель на площадке — «сырая»: 1 единица модели = 1 м
        const bbox = applyRawModelTransform(handler, 0)
        if (!bbox) return
        if (switchTo) {
            session.pin(handler)
            siteMode.setObject(handler, bbox, { keepPlacement: true })
            applySiteShadow(handler)
            refreshSiteUi()
            return
        }
        setWorldPoints(true)
        setSiteClip(true)
        // События маркеров на время режима сцену не трогают (режим «Примерка»)
        session.setSuspended(true)
        session.clearReturning()
        // Окружение объекта: свои HDRI перекрывают дефолт (см. environment.ts)
        services?.environment.setBuilding(handler.name)
        session.pin(handler)
        // Меню «Фасады» прячем: выбор варианта переносит панель «Примерки»
        menu?.hide()
        // Другие маркеры на площадке не нужны
        session.handlers.forEach((item) => {
            if (item !== handler && item.anchorGroup.visible) {
                item.anchorGroup.visible = false
            }
        })
        services?.sunRig.setAnchor(siteMode.getSunAnchor())
        siteShadowKey = ''
        siteMode.enable(handler, bbox)
        applySiteShadow(handler)
        refreshSiteUi()
    }

    // Включить/выключить «Примерку» (кнопка дока). Вход асинхронный: нужный
    // объект может ещё не быть загружен.
    const toggleSite = () => {
        if (!siteMode) return
        if (siteMode.isActive()) {
            exitSite()
            return
        }
        if (siteLoading) return

        const selected = services?.infoMenu.getSelectedProjectId() || null
        const handler = (selected && session.handlers.get(selected)) ||
            session.getActive() || session.getPinned() ||
            [...session.handlers.values()].find((item) => item.currentModelId) ||
            [...session.handlers.values()][0] || null
        if (!handler) {
            services?.pinMode.hint('В проекте нет объектов для примерки')
            return
        }

        siteLoading = true
        // Панели закрываем: у примерки своя панель на том же месте
        closeSunMenu()
        menu?.closeInfo()
        projectPanel?.close()
        leaveInspection(() => {
            void enterSiteWith(handler)
                .catch((error) => {
                    console.error('[AR] Примерка: не удалось подготовить модель', error)
                    services?.pinMode.hint('Не удалось подготовить модель для примерки')
                    exitSite({ silent: true })
                })
                .finally(() => {
                    siteLoading = false
                    syncDockActive()
                })
        })
    }

    // Выход из «Примерки»: модель возвращается на маркер (если он был найден)
    // либо просто скрывается до следующего сканирования.
    const exitSite = ({ silent = false }: { silent?: boolean } = {}) => {
        if (!siteMode?.isActive()) return
        const handler = siteMode.getHandler()
        siteMode.disable()
        session.setSuspended(false)
        if (handler) releaseHandler(handler)
        restoreSunAndShadow()
        setWorldPoints(false)
        setSiteClip(false)
        // Окружение — снова по активному маркеру (или дефолт)
        services?.environment.setBuilding(session.getActive()?.name ?? null)
        // Шапка — снова активный маркер (или ничего, если он ещё не найден)
        const active = session.getActive()
        services?.appUi.setBuilding(active
            ? {
                name: buildings[active.name]?.name || active.name,
                version: buildings[active.name]?.version,
            }
            : {})
        if (!silent) {
            services?.pinMode.hint('Примерка выключена. Модель — по генплану')
        }
        syncDockActive()
    }

    // Выбор другого объекта в панели примерки: прежний объект уходит с
    // площадки, новый встаёт на то же место (сравнение вариантов)
    const switchSiteObject = (projectId: string) => {
        const next = session.handlers.get(projectId)
        if (!next || !siteMode?.isActive() || siteLoading) return
        const previous = siteMode.getHandler()
        if (previous === next) return
        siteLoading = true
        void enterSiteWith(next, { switchTo: true })
            .catch((error) => {
                console.error('[AR] Примерка: не удалось открыть объект', error)
                siteMode?.hint('Не удалось открыть объект')
            })
            .finally(() => {
                siteLoading = false
                if (previous) releaseHandler(previous, { show: false })
                refreshSiteUi()
            })
    }

    // Выбран другой вариант модели (фасада) внутри объекта примерки
    const switchSiteModel = (modelId: string) => {
        const handler = siteMode?.getHandler()
        if (!handler || !siteMode?.isActive()) return
        const model = handler.models.find((item) => item.id === modelId)
        if (!model || handler.currentModelId === modelId) return
        void handler.activate(model).then(() => {
            if (!handler.currentModelRoot || siteMode?.getHandler() !== handler) return
            const bbox = applyRawModelTransform(handler, 0)
            if (bbox) siteMode?.refreshModel(bbox)
            applySiteShadow(handler)
            // Выбор фасада запоминается: когда здание вернётся на маркер,
            // откроется тот же вариант
            saveSelectedModel(handler.name, model.id)
        })
    }

    // Список объектов в панели примерки (шапка: выбранный — активный)
    const refreshSiteUi = () => {
        if (!siteMode?.isActive()) return
        const handler = siteMode.getHandler()
        if (!handler) return
        services?.appUi.setBuilding({
            name: buildings[handler.name]?.name || handler.name,
            version: buildings[handler.name]?.version,
        })
    }


    // Нажатия кнопок нижней панели: «Примерка», «Солнце», «Сброс»,
    // «Информация», «Настройки»
    const onUiAction = (id: string) => {
        if (id === 'site') {
            toggleSite()
            return
        }
        if (id === 'settings') {
            if (!projectPanel) return
            if (projectPanel.getMode() !== id) {
                closeSunMenu()
                menu?.suspend()
            }
            projectPanel.open(id)
            services?.appUi.setHeaderActive(projectPanel.getMode())
            return
        }
        projectPanel?.close()
        if (id === 'sun') {
            if (menu?.isSunOpen()) closeSunMenu()
            else openSunMenu()
        } else if (id === 'reset') {
            resetView()
        } else if (id === 'info') {
            toggleInfoMenu()
        }
    }

    // Создание handler для маркера: anchor group + земля/тень + меню.
    // Модель по умолчанию НЕ загружается при старте — она активируется
    // лениво, при обнаружении маркера (reality.imagefound).
    // Стыки (земля/тень и свет, режим осмотра, данные панели «Информация») —
    // колбэками в маркер-хендлер:
    const createHandler = (name: string, models: ModelOption[]): MarkerHandler => {
        models=models.map(model=>({...model,label:models.length===1?(buildings[name]?.name||model.label):model.label}))
        const handler = createMarkerHandler({
            scene,
            name,
            models,
            maxAnisotropy: renderer.capabilities.getMaxAnisotropy(),
            groundShadowEnabled: !calendarTarget,
            loader: services?.loader ?? null,
            // Земля и тень — по габаритам новой модели: размер площадки
            // считает ground-shadow.ts (с запасом на длинную тень), а
            // теневая камера накрывает всю площадку (setShadowExtent)
            onModelActivated: (h, entry) => {
                if (h.groundShadow && entry.bbox) {
                    h.groundShadow.fit(entry.bbox)
                    h.groundShadow.setVisible(true)
                    if (services) {
                        services.sunRig.setShadowExtent(
                            h.groundShadow.radius, entry.bbox.height)
                    }
                }
            },
            onMenuSelect: (h, model) => {
                h.activate(model).then(() => {
                    if(h.currentModelId===model.id&&h.currentModelRoot&&!saveSelectedModel(h.name,model.id))services?.pinMode.hint('Не удалось сохранить выбранный вариант на устройстве. При перезагрузке выберите его снова.')
                })
            },
            onModelShown: (h) => {
                // В режиме осмотра модель уже видна — пересобираем рамку под неё
                // (выделение сбрасываем: прежние объекты из другой модели)
                if (services && session.getPinned() === h) services.pinMode.refresh()
                // Панель «Информация»: у нового фасада могут быть свои данные
                if (h === session.getActive()) refreshInfoMenu()
            },
            allowAppearance: name === calendarMarker
                ? () => isCalendarMarkerFresh() && Boolean(artwork?.revealModel)
                : undefined,
        })
        session.register(handler)
        return handler
    }

    const readCastFrame = (): CastSceneFrame => {
        if (!services) return { v: 1, active: false }
        return { ...services.pinMode.getCastFrame(), sunMinutes: services.sunRig.getTime() }
    }

    const initXrScene = () => {
        // Рендерер, окружение, свет, панели, режим осмотра — scene-setup.ts.
        // Некоторые сервисы нужны стыкам композиции: кнопки дока (onUiAction),
        // крестик панели «Солнце» (onSunClose), двойной тап (onPinRequest)
        services = setupXrScene({
            scene,
            camera,
            renderer,
            enableShadows: !calendarTarget,
            onUiAction,
            onSunClose: () => closeSunMenu(),
            onInfoClose: () => {
                if (!menu) return
                menu.closeInfo()
                syncDockActive()
            },
            onPinRequest: () => {
                const active = session.getActive()
                if (!active || !active.currentModelId) return
                togglePin()
            },
        })

        // Карты окружения из config/environments.json (переданы из main.ts).
        // Дефолтные прогреваются в фоне после старта — см. onReady ниже.
        services.environment.setConfig(environments)

        // «Одно меню на экране»: «Фасады» + панель «Солнце»
        menu = createMenuCoordinator({ sunMenu: services.sunMenu, infoMenu: services.infoMenu })
        // Калибровка привязки по генплану: редактор и кнопки настроек — только
        // на dev-сервере (canCalibrate); в сборке их нет
        if (canCalibrate) {
            alignmentEditor=createPlanAlignmentEditor({
                renderer,
                getEnvironment:()=>scene.environment,
                onOpen:()=>{projectPanel?.close();menu?.suspend();services?.appUi.hide();services?.scanHint.hide()},
                onClose:()=>{alignmentLoading=false;menu?.resume();services?.appUi.show();services?.resize();syncDockActive()},
                onChange:persistAlignment,
                onApply:persistAlignment,
            })
        }
        projectPanel=createProjectPanel({
            buildings,registry,
            cast: castController || undefined,
            anchorTools: canCalibrate ? {
                calibrate: (projectId) => {
                    projectPanel?.close()
                    void openAlignment(projectId)
                },
                reset: (projectId) => resetAlignment(projectId),
            } : undefined,
            onPreferenceChange: (preferences) => {
                services?.setRenderQuality(preferences.quality)
                syncDockActive()
            },
            onClose: () => {menu?.resume();services?.appUi.setHeaderActive(null);syncDockActive()},
        })
        if (!projectPanel.getPreferences().scanHint) services.scanHint.hide()

        services.infoMenu.setProjects(buildings, registry)

        // Режим «Примерка» выключен флагом (feature-flags.ts): кнопки в доке
        // нет, узел не создаётся. Только при включённом флаге движку нужны
        // облако точек (hitTest по земле) и плоскости отсечения под здание в
        // сотни метров.
        if (SITE_MODE_ENABLED) {
            // Режим «Примерка»: здание в реальном мире в масштабе 1:1 (site-mode.ts).
            // Рендерер, тень и свет — общие с остальной сценой; режим двигает
            // anchorGroup выбранного объекта и свой якорь солнца.
            // Выход из режима — только кнопка «Примерка» в доке; крестик панели
            // сворачивает её в плашку (см. onCollapsedChange).
            siteMode = createSiteMode({
                scene,
                camera,
                registry,
                buildings,
                hitTest: (x, y, types) => XR8.XrController.hitTest(x, y, types),
                onObjectRequest: (projectId) => switchSiteObject(projectId),
                onModelRequest: (modelId) => switchSiteModel(modelId),
                onPlacementChange: (handler) => applySiteShadow(handler),
                onCollapsedChange: (collapsed) => {
                    // Первое сворачивание: подсказать, что выход — кнопка в доке,
                    // иначе панель «пропала» и непонятно, как вернуть или выйти
                    if (collapsed && !siteCollapseHintShown) {
                        siteCollapseHintShown = true
                        services?.pinMode.hint('Панель свёрнута — вернуть плашкой «Примерка», выход — кнопкой в доке')
                    }
                },
            })
        }

        // Для каждого маркера из реестра создаём handler
        Object.entries(registry).forEach(([name, models]) => {
            createHandler(name, models || [])
        })
    }

    return {
        name: 'ar-scene',

        onStart: () => {
            ({ scene, camera, renderer } = XR8.Threejs.xrScene())

            clock = new THREE.Clock()
            castController?.destroy()
            if (!calendarTarget) {
                castController = createCastController({
                    getFrame: readCastFrame,
                    getSketch: () => services?.pinMode.getCastSketch() ?? null,
                    onStatusChange: () => projectPanel?.refreshCast(),
                })
            }

            initXrScene()
            if (calendarTarget) {
                artwork?.dispose()
                artwork = createCalendarArtwork(calendarTarget, renderer.capabilities.getMaxAnisotropy(), calendar)
                scene.add(artwork.anchor)
                document.getElementById('calendar-inspect')?.addEventListener('click', togglePin)
                if (replayButton) {
                    replayButton.hidden = !artwork.canReplay
                    replayButton.addEventListener('click', replayArtwork)
                }
            }

            // Синхронизируем систему координат 8th Wall с начальной камерой
            XR8.XrController.updateCameraProjectionMatrix({
                origin: camera.position,
                facing: camera.quaternion,
            })

            services?.resize()
            window.addEventListener('resize', resizeScene)
            window.addEventListener('orientationchange', resizeScene)

            // Пайплайн запущен, UI создан — можно прятать стартовый экран
            // загрузки (см. onReady в main.ts)
            if (onReady) onReady()

            // Фоновая предзагрузка дефолтных HDRI: сеть и разбор идут, пока
            // пользователь сканирует маркер, — первый imagefound не ждёт
            // (см. environment.ts / preloadDefault)
            services?.environment.preloadDefault()
        },

        onUpdate: () => {
            // Обновляем анимации активных моделей всех маркеров
            if (!clock) return
            const delta = clock.getDelta()
            artwork?.advance(delta)
            session.update(delta)
            const handler = calendarMarker ? session.handlers.get(calendarMarker) : null
            if (artwork && handler) {
                const inspecting = session.getPinned() === handler
                const returning = session.getReturning() === handler
                const onPaper = isCalendarMarkerFresh() && handler.anchorGroup.visible
                if (onPaper && handler.markerPose && !inspecting && !returning) {
                    const appear = handler.currentAppearGroup
                    const modelDrawn = Boolean(handler.currentModelRoot?.visible && appear && appear.scale.x > 0)
                    const modelVisible = modelDrawn && appear?.visible === true && appear.scale.x >= .84
                    artwork.update(handler.markerPose, delta, modelVisible, modelDrawn)
                } else {
                    // A long frame can delay pose updates (e.g. GPU shader
                    // compilation for the GLB). Hide immediately but preserve
                    // the reveal; an actual target-loss event resets it.
                    artwork.pause()
                }
                if (!inspecting && !returning) {
                    handler.anchorGroup.visible = onPaper
                    handler.groundShadow.object3D.visible = onPaper && artwork.revealModel &&
                        Boolean(handler.currentModelId) && !handler.appearInProgress
                    if (handler.currentAppearGroup) {
                        handler.currentAppearGroup.visible = onPaper && artwork.revealModel
                    }
                } else if (handler.currentAppearGroup) {
                    handler.currentAppearGroup.visible = true
                }
                setCalendarArState(inspecting ? 'inspection'
                    : !onPaper || returning ? 'scan'
                    : !artwork.revealModel ? 'animation'
                    : handler.currentModelRoot && !handler.appearInProgress ? 'model'
                    : handler.currentModelId || handler.pendingLoads.size ? 'loading' : 'unavailable')
            }
            services?.scanHint.updateHold({
                holding: session.isHolding(),
                limited: session.isTrackingLimited(),
                markerKey: session.getActive()?.name ?? null,
                enabled: !session.getPinned() && !session.getReturning() && !siteMode?.isActive() &&
                    !alignmentEditor?.isOpen() && !projectPanel?.getMode() &&
                    !menu?.isInfoOpen() && !menu?.isSunOpen(),
                now: performance.now(),
            })

            // Свет едет за текущим маркером: маркер живёт и дрейфует в мире
            if (services) {
                services.sunRig.update()

                // Окружение (HDRI): день/ночь и яркость отражений по доле
                // «день» из светового рига (см. environment.ts и sun.ts)
                services.environment.update(services.sunRig.getDayFactor())

                // Наземная тень бледнеет вместе с направленным светом: к
                // сумеркам самозатенение модели уже слилось с темнотой, а
                // площадка иначе оставалась бы максимально тёмной
                const shadowScale = services.sunRig.getGroundShadowScale()
                session.handlers.forEach((handler) => {
                    handler.groundShadow.setOpacityScale(shadowScale)
                })

                // Режим осмотра модели: анимации выравнивания/возврата и поза
                // виртуальной камеры (см. pin-mode.ts). Вызываем после
                // sunRig.update и до анимаций моделей — так земля и свет
                // успевают пересчитаться.
                services.pinMode.update(delta)

                // Режим «Примерка»: кольцо установки, фигурка-эталон и
                // отсчёт расстояния (site-mode.ts). После sunRig.update:
                // постановка могла сменить габариты и уровень земли.
                siteMode?.update(delta)
            }

            // Кадр маркера: анимации модели + появление (marker-handler.ts).
            // Доля «ночь» из sunRig: лампы моделей горят ночью и гаснут днём
            const nightFactor = services ? services.sunRig.getNightFactor() : 0
            session.handlers.forEach((handler) => handler.update(delta, nightFactor))
            // Lazy sampling after camera, visibility and model transforms have settled.
            castController?.update()
        },

        onDetach: () => {
            castController?.destroy()
            artwork?.dispose()
            artwork = null
            document.getElementById('calendar-inspect')?.removeEventListener('click', togglePin)
            replayButton?.removeEventListener('click', replayArtwork)
        },

        // Слушатели событий image target (обработка — marker-session.ts)
        listeners: [
            {
                event: 'reality.trackingstatus',
                process: (event: XrTrackingStatusEvent) => {
                    if (calendarTarget) return
                    const { status } = event.detail || event
                    if (status === 'LIMITED') session.setTrackingLimited(true)
                    else if (status === 'NORMAL') session.setTrackingLimited(false)
                },
            },
            {
                event: 'reality.imagefound',
                process: (event: XrImageTargetEvent) => {
                    if ((event.detail || event).name === calendarMarker) markerSeenAt = performance.now()
                    session.processFound(event)
                },
            },
            {
                event: 'reality.imageupdated',
                process: (event: XrImageTargetEvent) => {
                    if ((event.detail || event).name === calendarMarker && markerSeenAt !== null) {
                        markerSeenAt = performance.now()
                    }
                    session.processUpdated(event)
                },
            },
            {
                event: 'reality.imagelost',
                process: (event: XrImageTargetEvent) => {
                    if ((event.detail || event).name === calendarMarker) {
                        markerSeenAt = null
                        artwork?.reset()
                    }
                    session.processLost(event)
                },
            },
        ],
    }
}
