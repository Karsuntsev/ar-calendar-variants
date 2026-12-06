// Жизненный цикл AR-сессии: пауза, когда страница уходит на второй план
// (свёрнутое приложение, переключение вкладки, системный лист «Поделиться»),
// и возврат камеры при возвращении. Сторож кадров страхует потерю потока.
//
// Зачем: когда страница уходит в фон, мобильный браузер останавливает
// камеру — её треки становятся неживыми. Своё восстановление камеры движок
// 8th Wall включает только на iOS/Safari; на Android петля рендера
// продолжает работать без камеры. Фон при этом не очищается (пока фон рисует
// видеопоток, движок держит `autoClearColor = false`), поэтому модель
// оставляет «шлейф» на застывшем кадре — тот самый баг после «Поделиться».
//
// Решение — штатная пауза сессии, как PauseOnHidden/PauseOnBlur в XRExtras:
//
//     страница ушла в фон / открылся лист «Поделиться» →
//         XR8.pause(): движок гасит треки камеры и останавливает рендер;
//     страница вернулась / лист закрылся →
//         XR8.resume(): движок заново открывает камеру и запускает рендер
//         только после её первого кадра — «шлейфа» не остаётся.
//
// Паузу могут удерживать несколько причин сразу (открыт лист «Поделиться» и
// тут же свернули приложение): пока есть хоть одна, сессия остаётся на
// паузе. Сторож кадров раз в секунду проверяет, что у <video> движка идёт
// время, и если поток молчит — поднимает сессию заново тем же pause → resume
// (камера могла замолчать без событий видимости).

// Период сторожа, мс
const WATCHDOG_INTERVAL = 800

// Сколько поток может молчать, прежде чем считаем его мёртвым, мс: у живого
// трека время видео обновляется заметно чаще
const FEED_STALL_TIMEOUT = 3000

// Сколько ждём возобновление, прежде чем считать его зависшим, мс: при
// ошибке открытия камеры движок может остаться в паузе навсегда, тогда нужна
// новая попытка
const RESUME_STALL_TIMEOUT = 8000

// Пауза между перезапусками сессии, мс: если поток не дают (камеру занял
// другой процесс), не дёргаем getUserMedia на каждой проверке
const RESTART_COOLDOWN = 6000

// Встроенные причины удержания паузы: страница в фоне и системный лист
// «Поделиться» (им пользуется screenshot.ts). Внешние модули снимают
// удержание тем же значением, что и ставили.
export const HOLD_BACKGROUND = 'фон'
export const HOLD_SHARE = 'поделиться'

// Причины, по которым AR сейчас должен быть на паузе
const holds = new Set()

let installed = false
let lastVideoTime = -1
let lastFrameAt = 0
let lastRestartAt = 0
let resumeStartedAt = 0
let resuming = false

// Страница сейчас скрыта? С фолбэком на префиксные свойства (старые WebView)
const isPageHidden = () =>
    document.hidden === true ||
    document.webkitHidden === true ||
    document.mozHidden === true ||
    document.msHidden === true

// Движок готов (WASM загружен): до этого пауза и возобновление бессмысленны
const engineReady = () =>
    typeof window.XR8 !== 'undefined' &&
    typeof XR8.isInitialized === 'function' &&
    XR8.isInitialized()

// <video> камеры движка. Движок создаёт его один раз при первом запуске
// камеры и переиспользует при возобновлениях (новый поток назначается тому же
// элементу), так что актуален последний <video> в документе.
const cameraVideo = (): HTMLVideoElement | null => {
    const videos = document.querySelectorAll('video')
    return videos.length > 0 ? videos[videos.length - 1] : null
}

// В потоке видео есть живой трек? Если браузер забрал камеру, треки
// переходят в состояние 'ended', и поток уже не оживёт сам.
const hasLiveVideoTrack = (video: HTMLVideoElement) => {
    const stream = video.srcObject as MediaStream | null
    if (!stream || typeof stream.getVideoTracks !== 'function') return true
    const tracks = stream.getVideoTracks()
    return tracks.length === 0 || tracks.some((track) => track.readyState === 'live')
}

// Пауза AR: движок гасит треки камеры и останавливает петлю рендера.
// Повторный вызов и вызов на уже стоящей сессии — no-op (удержание всё
// равно запоминается). Пауза нужна и когда сессия уже стоит, но «в полёте»
// возобновление: XR8.pause() сбрасывает его флаг, иначе следующий
// XR8.resume() движок молча проигнорирует.
export const pauseAr = (reason = HOLD_BACKGROUND) => {
    holds.add(reason)
    if (!engineReady()) return
    if (XR8.isPaused() && !resuming) return
    XR8.pause()
    resuming = false
    console.log(`[AR] Пауза AR: ${reason}`)
}

// Возобновление AR: движок заново открывает камеру и запускает рендер после
// её первого кадра. reason снимает соответствующее удержание; без reason —
// возобновляем, только если ничего не удерживает. Скрытой странице поток не
// дадут — дождёмся события «страница видима».
export const resumeAr = (reason?: string) => {
    if (reason) holds.delete(reason)
    if (!engineReady() || isPageHidden() || holds.size > 0) return
    if (!XR8.isPaused()) {
        resuming = false
        return
    }
    if (resuming) {
        if (Date.now() - resumeStartedAt < RESUME_STALL_TIMEOUT) return
        // Прошлое возобновление зависло (движок ждёт кадр, которого нет):
        // XR8.pause() сбрасывает его внутренний флаг «resume в полёте»,
        // иначе следующий XR8.resume() движок проигнорирует
        XR8.pause()
        resuming = false
    }
    resuming = true
    resumeStartedAt = Date.now()
    // Окно на разгон нового потока: первые кадры приходят не сразу
    lastFrameAt = Date.now()
    XR8.resume()
    console.log(`[AR] Возобновляю AR${reason ? `: ${reason}` : ''}`)
}

// Перезапуск сессии: пауза и сразу возобновление — движок заново открывает
// камеру. Пауза нужна и чтобы погасить предыдущий (возможно, зависший)
// цикл, и чтобы движок отпустил камеру перед новым getUserMedia.
const restartArSession = (reason: string) => {
    const now = Date.now()
    if (now - lastRestartAt < RESTART_COOLDOWN) return
    lastRestartAt = now
    console.warn(`[AR] Перезапускаю камеру: ${reason}`)
    if (!XR8.isPaused() || resuming) XR8.pause()
    resuming = false
    resumeAr()
}

// Сторож кадров. Поток мёртв, если страница видима, AR не на паузе, а время
// видео не двигается: у живого MediaStream `currentTime` растёт — на этом же
// признаке (повтор кадра) стоит движок.
const checkCameraFeed = () => {
    if (!engineReady()) return

    // Событие «страница вернулась» могло потеряться (WebView, bfcache):
    // снимаем устаревшее удержание, если страница на самом деле видима
    if (!isPageHidden() && holds.has(HOLD_BACKGROUND)) holds.delete(HOLD_BACKGROUND)
    if (isPageHidden()) return

    // Была командная пауза (например, открыт лист «Поделиться») — не трогаем
    if (holds.size > 0) return

    const now = Date.now()
    if (XR8.isPaused()) {
        if (resuming) {
            // Возобновление зависло — пробуем ещё раз
            if (now - resumeStartedAt >= RESUME_STALL_TIMEOUT) {
                restartArSession('возобновление зависло')
            }
        } else {
            // Возобновление не начиналось — событие возврата потерялось
            resumeAr()
        }
        return
    }
    resuming = false

    const video = cameraVideo()
    if (!video || !video.srcObject) return

    // Браузер забрал камеру: треки завершены, кадров больше не будет
    if (!hasLiveVideoTrack(video)) {
        restartArSession('треки камеры завершены')
        return
    }

    // Элемент на автопаузе (бывает в Safari): движок сам возобновляет видео
    // по событию видимости, поможем ему. Если play() не сработает, время
    // видео не пойдёт, счётчик остановки досчитает до перезапуска.
    if (video.paused) video.play().catch(() => {})

    // Кадры идут: видео играет, данные есть, время растёт
    if (video.readyState >= 2 && !video.paused && video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime
        lastFrameAt = now
        return
    }

    // Поток молчит дольше отведённого окна — считаем его остановившимся
    if (now - lastFrameAt >= FEED_STALL_TIMEOUT) {
        restartArSession('поток кадров остановился')
    }
}

// Слушатели страницы и сторож. Вызывается один раз, когда пайплайн AR уже
// запущен (onReady в main.ts): до этого пауза движку недоступна.
export const installArLifecycle = () => {
    if (installed) return
    installed = true

    // Имя события видимости: в старых WebKit оно с префиксом
    const visibilityEvent = 'onvisibilitychange' in document
        ? 'visibilitychange'
        : 'webkitvisibilitychange'

    document.addEventListener(visibilityEvent, () => {
        if (isPageHidden()) pauseAr(HOLD_BACKGROUND)
        else resumeAr(HOLD_BACKGROUND)
    })
    // Некоторые WebView и bfcache не присылают visibilitychange —
    // подстраховываемся pagehide/pageshow (то же удержание, что и у фона)
    window.addEventListener('pagehide', () => pauseAr(HOLD_BACKGROUND))
    window.addEventListener('pageshow', () => resumeAr(HOLD_BACKGROUND))

    // Страница могла быть скрыта ещё до установки: события уже прошли, а AR
    // тем временем стартовала (фоновая вкладка) — фиксируем удержание сами
    if (isPageHidden()) pauseAr(HOLD_BACKGROUND)

    lastFrameAt = Date.now()
    window.setInterval(checkCameraFeed, WATCHDOG_INTERVAL)
}
