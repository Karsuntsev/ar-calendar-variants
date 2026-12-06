// Переключатель этажей в осмотре (режим «Этажи», floors.ts): плашка у правого края —
// свёрнута, чтобы не мешать модели; раскрывается в карточку «как кнопки лифта»:
// номер этажа крупно, активный — акцентом. Ниже — «Всё здание / Разнести» и разделы.
import type { FloorsController } from './types.js'
import { injectStyles } from './ui-styles.js'

const STYLES = `
.pin-floors{position:fixed;right:calc(10px + env(safe-area-inset-right,0px));top:calc(72px + env(safe-area-inset-top,0px));
 z-index:105;width:max-content;max-width:min(260px,calc(100vw - 20px));border-radius:16px;background:var(--ui-paper);
 color:var(--ui-ink);box-shadow:var(--ui-shadow-soft);font-size:13px;overflow:hidden;
 -webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);transition:opacity .2s ease}
.pin-floors[hidden]{display:none}
.pin-floors--busy{opacity:.6;pointer-events:none}
.pin-floors__toggle{display:flex;align-items:center;gap:8px;width:100%;border:0;background:transparent;color:inherit;
 font:inherit;font-weight:600;padding:9px 12px;touch-action:manipulation;cursor:pointer}
.pin-floors__toggle svg{width:18px;height:18px;flex:none}
.pin-floors__chevron{margin-left:auto;transition:transform .2s ease;opacity:.6}
.pin-floors--open .pin-floors__chevron{transform:rotate(180deg)}
.pin-floors__body{display:none;padding:0 8px 8px;max-height:calc(100vh - 230px);overflow:auto}
.pin-floors--open .pin-floors__body{display:block}
.pin-floors__levels{display:flex;flex-direction:column;gap:3px}
.pin-floors__level{display:flex;align-items:center;gap:10px;border:0;border-radius:11px;background:transparent;color:inherit;
 font:inherit;padding:5px 10px 5px 5px;text-align:left;touch-action:manipulation;cursor:pointer}
.pin-floors__badge{display:grid;place-items:center;min-width:32px;height:32px;border-radius:9px;font-weight:700;font-size:14px;
 background:rgba(20,20,20,.07)}
.pin-floors__level[aria-pressed="true"]{background:rgba(189,26,34,.1);color:#BD1A22}
.pin-floors__level[aria-pressed="true"] .pin-floors__badge{background:#BD1A22;color:#fff}
.pin-floors__modes{display:grid;grid-template-columns:1fr 1fr;gap:3px;margin-top:6px;padding:3px;border-radius:11px;background:rgba(20,20,20,.06)}
.pin-floors__mode{border:0;border-radius:9px;background:transparent;color:inherit;font:inherit;font-size:12px;padding:7px 6px;
 touch-action:manipulation;cursor:pointer}
.pin-floors__mode[aria-pressed="true"]{background:var(--ui-paper-solid);box-shadow:0 1px 3px rgba(0,0,0,.15);font-weight:600}
.pin-floors__caption{margin:10px 4px 4px;font-size:11px;opacity:.6}
.pin-floors__layer{display:flex;align-items:center;gap:9px;width:100%;border:0;border-radius:9px;background:transparent;
 color:inherit;font:inherit;padding:7px 8px;text-align:left;touch-action:manipulation;cursor:pointer}
.pin-floors__check{display:grid;place-items:center;width:18px;height:18px;border-radius:5px;border:1.5px solid rgba(20,20,20,.35);
 font-size:12px;line-height:1;flex:none}
.pin-floors__layer[aria-pressed="true"] .pin-floors__check{background:#BD1A22;border-color:#BD1A22;color:#fff}
.pin-floors__legend{display:grid;grid-template-columns:auto 1fr;gap:3px 7px;padding:2px 8px 6px 35px;font-size:11px}
.pin-floors__dot{width:10px;height:10px;border-radius:3px;margin-top:2px}
`
const STACK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3 3 7.5 12 12l9-4.5L12 3Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/></svg>'

// «−1 этаж» → «−1», «2 этаж» → «2», «Тех. этаж» → «Т»
const badgeOf = (label: string) => label.match(/^[−-]?\d+/)?.[0].replace('-', '−') || label.trim().charAt(0).toUpperCase()

export function createFloorsPanel({ getFloors, isAvailable, canInteract, beforeChange, onError }: {
    getFloors: () => FloorsController | null
    isAvailable: () => boolean
    canInteract: () => boolean
    beforeChange: () => void
    onError: (message: string) => void
}) {
    injectStyles('floors-panel', STYLES)
    const panel = document.createElement('div')
    panel.className = 'pin-floors'
    panel.hidden = true
    panel.setAttribute('role', 'group')
    panel.setAttribute('aria-label', 'Этажи и разделы')
    document.body.appendChild(panel)
    let open = false
    let busy = false

    const button = (className: string, pressed: boolean, html: string, action: () => Promise<void> | void) => {
        const el = document.createElement('button')
        el.type = 'button'
        el.className = className
        el.setAttribute('aria-pressed', String(pressed))
        el.innerHTML = html
        el.disabled = !canInteract()
        el.addEventListener('click', async () => {
            if (busy || !canInteract()) return
            busy = true
            panel.classList.add('pin-floors--busy')
            try { beforeChange(); await action() } catch { onError('Не удалось загрузить этаж. Повторите.') }
            finally { busy = false; panel.classList.remove('pin-floors--busy'); sync() }
        })
        return el
    }
    const escape = (text: string) => text.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!)

    const sync = () => {
        const floors = getFloors()
        panel.hidden = !floors || !isAvailable()
        if (panel.hidden || !floors) { open = false; return }
        const state = floors.getState()
        const current = state.exploded ? 'Разнесено' : floors.config.floors.find(f => f.id === state.floor)?.label || 'Этажи'
        panel.classList.toggle('pin-floors--open', open)
        panel.replaceChildren()

        const toggle = document.createElement('button')
        toggle.type = 'button'
        toggle.className = 'pin-floors__toggle'
        toggle.setAttribute('aria-expanded', String(open))
        toggle.innerHTML = `${STACK_ICON}<span>${escape(current)}${state.layers.length ? ` · +${state.layers.length}` : ''}</span><span class="pin-floors__chevron">▾</span>`
        toggle.addEventListener('click', () => { open = !open; sync() })
        panel.appendChild(toggle)

        const body = document.createElement('div')
        body.className = 'pin-floors__body'
        const levels = document.createElement('div')
        levels.className = 'pin-floors__levels'
        for (const floor of [...floors.config.floors].sort((a, b) => b.y - a.y)) {
            levels.appendChild(button('pin-floors__level', state.floor === floor.id && !state.exploded,
                `<span class="pin-floors__badge">${escape(badgeOf(floor.label))}</span><span>${escape(floor.label)}</span>`,
                () => floors.setFloor(state.floor === floor.id ? null : floor.id)))
        }
        body.appendChild(levels)

        const modes = document.createElement('div')
        modes.className = 'pin-floors__modes'
        modes.append(
            button('pin-floors__mode', !state.floor && !state.exploded, 'Всё здание', () => floors.setFloor(null)),
            button('pin-floors__mode', state.exploded, 'Разнести', () => floors.setExploded(!state.exploded)),
        )
        body.appendChild(modes)

        if (floors.config.layers.length) {
            const caption = document.createElement('div')
            caption.className = 'pin-floors__caption'
            caption.textContent = 'Разделы'
            body.appendChild(caption)
            for (const layer of floors.config.layers) {
                const on = state.layers.includes(layer.id)
                body.appendChild(button('pin-floors__layer', on,
                    `<span class="pin-floors__check">${on ? '✓' : ''}</span><span>${escape(layer.label)}</span>`,
                    () => floors.toggleLayer(layer.id)))
                if (!on || !layer.legend || state.exploded) continue
                const legend = document.createElement('div')
                legend.className = 'pin-floors__legend'
                for (const [name, [r, g, b]] of Object.entries(layer.legend)) {
                    const dot = document.createElement('span')
                    dot.className = 'pin-floors__dot'
                    dot.style.background = `rgb(${r},${g},${b})`
                    const text = document.createElement('span')
                    text.textContent = name
                    legend.append(dot, text)
                }
                body.appendChild(legend)
            }
        }
        panel.appendChild(body)
    }

    return { sync, close: () => { open = false; sync() } }
}
