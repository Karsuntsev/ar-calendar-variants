// Глобальная защита от «страничных» жестов браузера: щипок (pinch) и двойной
// тап масштабируют саму страницу поверх AR и конфликтуют с жестами
// приложения — зумом модели в режиме осмотра и входом двойным тапом.
//
// CSS-часть живёт в index.html: `touch-action: pan-x pan-y` у всех элементов
// запрещает щипок и «умный зум» двойным тапом (по спецификации Pointer Events
// зум проверяется по цепочке предков до document), оставляя прокрутку панелей;
// `touch-action: none` на канвасе убирает и панорамирование, и зум AR-области.
// Но этого мало:
//
//   - Safari на iOS ведёт щипок отдельными событиями `gesturestart` /
//     `gesturechange` / `gestureend`; их надо гасить явно, иначе страница
//     зумится, даже если touch-action не разрешает жест. Жест может начаться
//     с любого элемента (панель, док, шапка), поэтому слушаем документ, а не
//     только канвас, и в фазе перехвата — раньше всех остальных обработчиков;
//   - в старых WebView `touch-action` может не поддерживаться вовсе; для них
//     оставлена страховка: два пальца на экране — это жест страницы, гасим
//     его на touchmove. Одним пальцем панели по-прежнему листаются.
//
// На устройствах без сенсорного ввода (десктоп) защиту не включаем: там
// страничный зум не мешает и остаётся доступным для отладки.
export const installPageGestureGuards = () => {
    const touchCapable = navigator.maxTouchPoints > 0 || 'ontouchstart' in window
    if (!touchCapable) return

    const prevent = (event: Event) => {
        // cancelable проверяем: на неотменяемых событиях preventDefault
        // не сработает и лишь пометит консоль предупреждением
        if (event.cancelable) event.preventDefault()
    }

    // Safari: щипок поверх страницы. Перехват на документе — жест может
    // начаться с любого элемента, а не только с AR-канваса
    document.addEventListener('gesturestart', prevent, { passive: false, capture: true })
    document.addEventListener('gesturechange', prevent, { passive: false, capture: true })
    document.addEventListener('gestureend', prevent, { passive: false, capture: true })

    // Страховка для старых WebView без touch-action (iOS до 13, Chrome до 36):
    // двухпальцевый жест — это щипок страницы. Слушатель не passive, иначе
    // preventDefault нельзя. Только для них: в современных браузерах жест и
    // так запрещён CSS, а лишний touchmove-слушатель на документе заставляет
    // браузер ждать main thread и мешает плавности прокрутки панелей
    const hasTouchAction = 'touchAction' in document.documentElement.style
    if (!hasTouchAction) {
        document.addEventListener(
            'touchmove',
            (event) => {
                if (event.touches.length > 1 && event.cancelable) event.preventDefault()
            },
            { passive: false, capture: true }
        )
    }
}
