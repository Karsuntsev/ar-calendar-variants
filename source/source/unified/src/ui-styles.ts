// Общая инъекция стилей UI-модулей: подключает токены темы (ui-theme.ts) и
// один раз добавляет <style> модуля в <head>. Ключ — имя модуля: повторные
// вызовы (панель создаётся заново) ничего не делают.
//
// Раньше каждый модуль нёс свою копию этого кода (флаг + injectTheme +
// <style>); копии были дословно одинаковыми, теперь живут здесь.

import { injectTheme } from './ui-theme.js'

const injected = new Set<string>()

export const injectStyles = (key: string, css: string) => {
    injectTheme()
    if (injected.has(key)) return
    const style = document.createElement('style')
    style.textContent = css
    document.head.appendChild(style)
    injected.add(key)
}
