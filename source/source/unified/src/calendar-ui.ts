import './calendar.css'
import type { CalendarSettings } from './calendar-settings.js'

const messages = {
    scan: 'Наведите камеру на рисунок в шапке',
    animation: 'Задержите камеру на рисунке',
    loading: 'Загружается 3D-модель',
    unavailable: 'Не удалось загрузить модель. Наведите камеру на рисунок ещё раз.',
    model: 'Два касания открывают осмотр',
    inspection: 'Ведите пальцем, чтобы вращать. Щипок приближает.',
}
type ArState = keyof typeof messages
let currentArState: ArState | null = null
let demoModel = false

export function setCalendarArState(state: ArState) {
    if (state === currentArState) return
    currentArState = state
    const hud = document.querySelector<HTMLElement>('#calendar-hud')
    const message = document.querySelector<HTMLElement>('#calendar-guide')
    const actions = document.querySelector<HTMLElement>('.calendar-hud__actions')
    const inspect = document.querySelector<HTMLButtonElement>('#calendar-inspect')
    if (!hud || !message || !actions || !inspect) return
    hud.dataset.arState = state
    const note = demoModel && state === 'model' ? 'Эскизная модель' : ''
    message.textContent = [messages[state], note].filter(Boolean).join(' · ')
    inspect.textContent = state === 'inspection' ? 'Вернуться к календарю' : 'Осмотреть в 3D'
    actions.hidden = state !== 'model' && state !== 'inspection'
}

export function showCalendarArHud() {
    const hud = document.querySelector<HTMLElement>('#calendar-hud')
    if (hud) hud.hidden = false
    setCalendarArState('scan')
}

export function installCalendarUi({ year, month, demoDay, subjectLabel, demoModel: isDemo }: CalendarSettings) {
    demoModel = isDemo === true
    const firstDate = new Date(year, month - 1, 1)
    const end = new Date(year, month, 1)
    const finalDay = new Date(year, month, 0).getDate()
    const monthName = new Intl.DateTimeFormat('ru-RU', { month: 'long' }).format(firstDate)
    const monthTitle = monthName.charAt(0).toLocaleUpperCase('ru-RU') + monthName.slice(1)
    const formatDay = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' })
    const dateLabel = (day: number) => formatDay.format(new Date(year, month - 1, day))
    document.title = `${monthTitle} ${year} · Архитектурный календарь`

    const dialog = document.querySelector<HTMLDialogElement>('#calendar-dates')
    const title = dialog?.querySelector<HTMLElement>('#calendar-dates-title')
    const grid = dialog?.querySelector<HTMLElement>('#calendar-day-grid')
    const context = dialog?.querySelector<HTMLElement>('#calendar-date-context')
    const note = dialog?.querySelector<HTMLElement>('#calendar-day-note')
    if (!dialog || !title || !grid || !context || !note) return
    title.textContent = `${monthTitle} ${year}`

    const renderDates = () => {
        const now = new Date()
        const isLiveMonth = now >= firstDate && now < end
        const demo = !isLiveMonth && demoDay !== null && demoDay <= finalDay ? demoDay : null
        const currentDay = isLiveMonth ? now.getDate() : demo
        const hasEnded = currentDay === null && now >= end
        context.textContent = isLiveMonth
            ? `Сегодня ${dateLabel(now.getDate())}. Нажмите на дату, чтобы открыть карточку.`
            : demo !== null ? `Режим демонстрации. Показано ${dateLabel(demo)}.`
            : hasEnded ? 'Этот месяц уже закончился.' : 'Даты этого месяца ещё не открылись.'
        note.hidden = true
        note.textContent = ''

        const days = document.createDocumentFragment()
        const firstWeekday = (firstDate.getDay() + 6) % 7
        for (let index = 0; index < firstWeekday; index++) {
            const empty = document.createElement('span')
            empty.setAttribute('aria-hidden', 'true')
            days.append(empty)
        }

        for (let day = 1; day <= finalDay; day++) {
            const button = document.createElement('button')
            button.type = 'button'
            button.textContent = String(day)
            const state = day === currentDay ? 'current'
                : hasEnded || (currentDay !== null && day < currentDay) ? 'past' : 'future'
            button.dataset.dayState = state
            const label = { past: 'Дата прошла', future: 'Дата ещё не открылась',
                current: isLiveMonth ? 'Сегодня' : 'Демонстрационная дата' }[state]
            const date = dateLabel(day)
            button.setAttribute('aria-label', `${date}. ${label}`)
            button.disabled = day !== currentDay
            if (day === currentDay) {
                button.setAttribute('aria-current', isLiveMonth ? 'date' : 'true')
                button.addEventListener('click', () => {
                    note.hidden = false
                    note.textContent = subjectLabel ? `${date}. ${subjectLabel}` : `${date}. Карточка открыта.`
                })
            }
            days.append(button)
        }
        grid.replaceChildren(days)
    }

    renderDates()
    document.querySelectorAll<HTMLButtonElement>('[data-open-calendar]').forEach(button => {
        button.addEventListener('click', () => {
            renderDates()
            dialog.showModal()
        })
    })
    dialog.addEventListener('click', event => {
        const bounds = dialog.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX > bounds.right ||
            event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close()
    })
}
