// Настройка three-сцены 8th Wall: рендерер (тонмаппинг, тени), окружение
// (HDRI или процедурное небо — см. environment.ts), свет и панель «Солнце»,
// общий индикатор загрузки, подсказка сканирования, UI-каркас и
// режим осмотра. Вынесено из ar-scene.ts.
//
// Модуль не создаёт handler'ы маркеров и не знает о калибровке: стыки —
// колбэками от композиции (onUiAction, onSunClose, onPinRequest).

import * as THREE from 'three'
import { createSunRig, DEFAULT_SUN_MINUTES } from './sun.js'
import { DAY_NIGHT_ENABLED } from './feature-flags.js'
import { createSunMenu } from './sun-menu.js'
import { createInfoMenu } from './info-menu.js'
import { createModelLoader } from './model-loader.js'
import { createScanHint } from './scan-hint.js'
import { createAppUi } from './app-ui.js'
import { createPinMode } from './pin-mode.js'
import { createEnvironmentManager } from './environment.js'
import { readPreferences } from './app-preferences.js'
import type { RenderQuality } from './app-preferences.js'

// Кап разрешения канваса, как в движке 8th Wall: выше 1920 px по большей
// стороне рендерить на телефоне бессмысленно (нагрев/FPS).
const MAX_CANVAS_SIZE = 1920

// Настраивает сцену и создаёт общие сервисы UI/света. Вызывается из onStart,
// когда XR8.Threejs.xrScene() уже отдал scene/camera/renderer.
//
// Колбэки-стыки:
//   onUiAction(id)   — нажатие кнопок дока/шапки (композиция в ar-scene.ts);
//   onSunClose()     — крестик панели «Солнце» (закрытие — в ar-scene.ts);
//   onInfoClose()    — крестик панели «Информация» (закрытие — в ar-scene.ts);
//   onPinRequest()   — двойной тап по экрану вне режима осмотра.
export const setupXrScene = ({
    scene,
    camera,
    renderer,
    enableShadows = true,
    onUiAction,
    onSunClose,
    onInfoClose,
    onPinRequest,
}: {
    scene: THREE.Scene
    camera: THREE.PerspectiveCamera
    renderer: THREE.WebGLRenderer
    enableShadows?: boolean
    onUiAction?: (id: string) => void
    onSunClose?: () => void
    onInfoClose?: () => void
    onPinRequest?: () => void
}) => {
    // AgX — view transform Blender 4.x: убирает пересветы и приближает
    // картинку к EEVEE. AR-фон (камера) рисует движок отдельно и не тонируется.
    renderer.toneMapping = THREE.AgXToneMapping
    renderer.toneMappingExposure = 1

    renderer.shadowMap.enabled = enableShadows
    // Плоскости отсечения материалов — режим «Этажи» (floors.ts)
    renderer.localClippingEnabled = true
    // PCF (не PCFSoftShadowMap: в three 0.185 он deprecated и молча
    // работает как PCF с радиусом 1). Радиус фильтра солнце задаёт каждый
    // кадр по высоте — длинные тени размываются, см. applySoftness в sun.ts
    renderer.shadowMap.type = THREE.PCFShadowMap

    // Карты окружения (HDRI): отражения на металле/стекле. Файлы — из
    // config/environments.json (inbox -> public/environments/), фолбэк —
    // процедурное небо. scene.background не ставим — фоном остаётся
    // картинка AR-камеры; яркость и день/ночь ведёт environment.ts.
    // Мир 8th Wall — обычный three.js (Y-up): верх канваса (небо) уже
    // совпадает с мировым «верх». Поворот (scene.environmentRotation)
    // здесь намеренно не задаётся: любое вращение карты наклонит полюс
    // неба в горизонталь, и в отражениях небо уедет «вбок».
    const environment = createEnvironmentManager({ renderer, scene })

    // Свет и время суток: направленный свет + ambient, солнце привязано
    // к текущему маркеру и ходит по дуге (прототип), см. sun.ts
    const sunRig = createSunRig({ scene })

    // Панель «Солнце» по концепции: слайдер времени двигает солнце,
    // крестик закрывает панель (возвращая меню «Фасады»)
    const sunMenu = createSunMenu({
        onChange: ({ minutes }) => sunRig.setTime(minutes),
        onClose: () => {
            if (onSunClose) onSunClose()
        },
    })
    // Без дня/ночи (feature-flags.ts) солнце всегда в 14:00, сохранённое
    // в меню время не применяем
    sunRig.setTime(DAY_NIGHT_ENABLED ? sunMenu.getTime() : DEFAULT_SUN_MINUTES)

    // Панель «Информация о проекте» по концепции: картинка здания и сведения
    // из config/buildings.json (собран из inbox/<здание>/info.json). Данные
    // подставляет композиция (setBuilding + смена модели); крестик закрывает
    // панель, возвращая меню «Фасады»
    const infoMenu = createInfoMenu({
        onClose: () => {
            if (onInfoClose) onInfoClose()
        },
    })

    // Создаём общий индикатор загрузки моделей.
    // Модели при старте не грузятся — они активируются лениво,
    // при обнаружении маркера (см. reality.imagefound)
    const loader = createModelLoader()

    // Подсказка пользователю, на что навести камеру; скрывается
    // при первом обнаружении маркера (reality.imagefound)
    const scanHint = createScanHint()
    scanHint.show()

    // Шапка проекта и нижняя панель из четырёх кнопок (onUiAction)
    const appUi = createAppUi({ onAction: onUiAction })
    appUi.show()

    // Осмотр модели: выравнивание по осям мира, орбитальная камера,
    // зум и выделение объектов (см. pin-mode.ts); фон AR скрывается чёрным
    // сценным квадом (см. pin-veil.ts). Двойной тап по экрану вне режима
    // осмотра включает просмотр, если модель
    // уже стоит на маркере (иначе не мешаем сканированию)
    const pinMode = createPinMode({
        camera,
        scene,
        onPinRequest,
        // Фон осмотра — светло-серый (pin-veil.ts). HDRI фоном работала
        // неверно; вернуть — передать getBackground: () => environment.getBackground()
    })

    // pixelRatio движок в нашей сборке не выставляет (проверено на
    // телефоне: канвас оставался 1.0x при DPR ~2.75), поэтому задаём
    // явно — devicePixelRatio с капом MAX_CANVAS_SIZE по большей стороне.
    let renderQuality:RenderQuality = readPreferences().quality
    const resize = () => {
        const width = window.innerWidth
        const height = window.innerHeight
        const dpr = window.devicePixelRatio || 1
        const maxSize=renderQuality==='economy'?1280:renderQuality==='high'?2560:MAX_CANVAS_SIZE
        const ratio = Math.min(dpr, maxSize / Math.max(width, height))
        renderer.setPixelRatio(ratio)
        renderer.setSize(width, height)
        camera.aspect = width / height
        camera.updateProjectionMatrix()
    }

    // Движок 8th Wall (threejsrenderer, onCanvasSizeChange) на каждое изменение
    // канваса сам зовёт renderer.setSize(canvasWidth, canvasHeight), передавая
    // размеры БУФЕРА как логические. При нашем pixelRatio > 1 three.js домножает
    // их ещё раз: канвас становится в ratio раз больше экрана, и виден лишь его
    // левый верхний угол («картинка в четверть экрана, очень крупная»). Цепочку
    // запускает любое изменение окна — в том числе клавиатура при вводе кода
    // «Общего экрана». Буфер и CSS уже выставлены resize(); дублирующий вызов
    // движка (совпал с текущими размерами буфера) пропускаем.
    const nativeSetSize = renderer.setSize.bind(renderer)
    renderer.setSize = ((width: number, height: number, updateStyle?: boolean) => {
        const canvas = renderer.domElement
        if (width === canvas.width && height === canvas.height) return
        nativeSetSize(width, height, updateStyle)
    }) as typeof renderer.setSize

    return {
        resize,
        setRenderQuality: (quality:RenderQuality) => {renderQuality=quality;resize()},
        loader,
        scanHint,
        appUi,
        sunRig,
        sunMenu,
        infoMenu,
        pinMode,
        environment,
    }
}

export type SceneServices = ReturnType<typeof setupXrScene>
