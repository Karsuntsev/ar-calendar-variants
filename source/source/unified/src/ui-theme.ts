// Тема интерфейса по атласу иконок (private/design/Atlas.jpg).
// Задаёт общие токены: шрифт, акцент #BD1A22, цвета четырёх состояний
// (обычное / активное / нажатие / недоступно) и размеры (иконка 22 px,
// кнопка 48 px). Модули подключают тему и используют её через var(--ui-*),
// поэтому цвет и шрифт меняются в одном месте.
//
// Инжектится один раз: injectTheme() безопасно вызывать из любого модуля.

// Акцент атласа. В рантайме доступен и как CSS-переменная --ui-accent.
export const ACCENT = '#bd1a22'

// Токен шрифта --ui-font живёт в src/fonts.css: он нужен ещё до загрузки JS
// (стартовый экран), а сами файлы шрифта лежат в src/fonts/ и хранятся в
// репозитории.
const STYLES = `
:root {
    /* Цвета атласа: белый / чёрный / #BD1A22 */
    --ui-accent: #bd1a22;          /* активное состояние */
    --ui-accent-strong: #9c141b;   /* нажатие «заливных» кнопок */
    --ui-ink: #141414;             /* обычные иконки и текст на бумаге */
    --ui-ink-soft: rgba(20, 20, 20, 0.6);
    --ui-muted: #c8c8c8;           /* недоступное состояние */
    --ui-chip: #f2f2f2;            /* серая подложка состояния «нажатие» */
    --ui-paper: rgba(255, 255, 255, 0.94); /* бумажная панель поверх камеры */
    --ui-paper-solid: #ffffff;
    --ui-hairline: rgba(20, 20, 20, 0.12);
    --ui-shadow: 0 8px 28px rgba(0, 0, 0, 0.28);
    --ui-shadow-soft: 0 4px 16px rgba(0, 0, 0, 0.2);

    /* Размеры атласа */
    --ui-icon: 22px;
    --ui-btn: 48px;
    --ui-radius: 16px;
}

/* --- Бумажная панель поверх камеры --- */
.ui-panel {
    background: var(--ui-paper);
    -webkit-backdrop-filter: blur(10px);
    backdrop-filter: blur(10px);
    color: var(--ui-ink);
    font-family: var(--ui-font);
    border-radius: var(--ui-radius);
    box-shadow: var(--ui-shadow);
    -webkit-tap-highlight-color: transparent;
}
.ui-panel,
.ui-panel * {
    box-sizing: border-box;
}

/* --- Иконочная кнопка (размер атласа, 4 состояния) --- */
.ui-icon-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: var(--ui-btn);
    height: var(--ui-btn);
    padding: 0;
    border: 0;
    border-radius: 12px;
    background: transparent;
    color: var(--ui-ink);
    cursor: pointer;
    transition: background 0.2s, color 0.2s;
}
.ui-icon-btn svg {
    width: var(--ui-icon);
    height: var(--ui-icon);
    display: block;
}
/* активное — акцент */
.ui-icon-btn--active {
    color: var(--ui-accent);
}
/* нажатие — акцент на сером чипе */
.ui-icon-btn:active {
    background: var(--ui-chip);
    color: var(--ui-accent);
}
/* недоступно */
.ui-icon-btn:disabled,
.ui-icon-btn--disabled {
    color: var(--ui-muted);
    cursor: default;
}

/* --- Кнопка с подписью (размер атласа) --- */
.ui-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    min-height: var(--ui-btn);
    padding: 0 18px;
    border: 0;
    border-radius: 12px;
    background: transparent;
    color: var(--ui-ink);
    font-family: var(--ui-font);
    font-size: 14px;
    font-weight: 500;
    letter-spacing: 0.5px;
    text-transform: uppercase;
    cursor: pointer;
    transition: background 0.2s, color 0.2s, transform 0.1s;
    -webkit-tap-highlight-color: transparent;
}
.ui-btn svg {
    width: var(--ui-icon);
    height: var(--ui-icon);
    display: block;
}
/* активное — акцент */
.ui-btn--active {
    color: var(--ui-accent);
}
/* нажатие — акцент на сером чипе */
.ui-btn:active {
    background: var(--ui-chip);
    color: var(--ui-accent);
}
/* заливная кнопка (главное действие) */
.ui-btn--solid {
    background: var(--ui-accent);
    color: #fff;
}
.ui-btn--solid:active {
    background: var(--ui-accent-strong);
    color: #fff;
    transform: scale(0.97);
}
/* недоступно */
.ui-btn:disabled,
.ui-btn--disabled {
    color: var(--ui-muted);
    cursor: default;
    pointer-events: none;
}
`

let stylesInjected = false

// Подключает токены темы к документу. Повторные вызовы ничего не делают.
export const injectTheme = () => {
    if (stylesInjected) return
    if (!document.getElementById('ui-theme')) {
        const style = document.createElement('style')
        style.id = 'ui-theme'
        style.textContent = STYLES
        document.head.appendChild(style)
    }
    stylesInjected = true
}
