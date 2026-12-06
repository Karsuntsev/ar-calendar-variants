import { CAST_API } from './cast-protocol.js'
import type { CastBootstrap, CastControllerSession, CastSceneFrame, CastSketch, CastStatus } from './cast-protocol.js'

const SAMPLE_MS = 1000 / 15
const HEARTBEAT_MS = 8000
// Пометки карандаша — не чаще раза в SKETCH_MS и не больше SKETCH_MAX_BYTES
// (сервер принимает до 512 КБ, см. scripts/lib/cast-server.mjs)
const SKETCH_MS = 250
const SKETCH_MAX_BYTES = 480 * 1024
const LOCAL_MESSAGE = 'Общий экран доступен в локальной сети'

interface Options {
    getFrame: () => CastSceneFrame
    getSketch?: () => CastSketch | null
    onStatusChange?: (status: CastStatus) => void
}

class CastRequestError extends Error {
    constructor(public status: number) { super(`Cast request ${status}`) }
}

/** Sends scene state, never camera video or model data. */
export const createCastController = ({ getFrame, getSketch, onStatusChange }: Options) => {
    let status: CastStatus = {
        available: false,
        connected: false,
        code: null,
        screenUrl: null,
        message: LOCAL_MESSAGE,
    }
    let session: CastControllerSession | null = null
    let generation = 0
    let destroyed = false
    let bootstrapRequest: AbortController | null = null
    let operationRequest: AbortController | null = null
    let stateRequest: AbortController | null = null
    let sampleTimer: ReturnType<typeof setTimeout> | null = null
    let sendTimer: ReturnType<typeof setTimeout> | null = null
    let sendDeadline = Infinity
    let latestPayload = ''
    let lastSentPayload = ''
    let queuedPayload: string | null = null
    let lastSample = -Infinity
    let lastAttempt = -Infinity
    let lastSuccess = 0
    let retryAt = 0
    let failures = 0
    // Пометки карандаша: отдельный запрос, только когда version изменилась
    let sketchRequest: AbortController | null = null
    let sentSketchVersion = -1
    let lastSketchAttempt = -Infinity

    const setStatus = (patch: Partial<CastStatus>) => {
        if (destroyed) return
        const next = { ...status, ...patch }
        if (JSON.stringify(next) === JSON.stringify(status)) return
        status = next
        onStatusChange?.({ ...status })
    }

    const request = async <T = void>(url: string, init: RequestInit, controller: AbortController, timeout: number, json = false): Promise<T> => {
        const timer = setTimeout(() => controller.abort(), timeout)
        try {
            const response = await fetch(url, { ...init, signal: controller.signal, cache: 'no-store' })
            if (!response.ok) throw new CastRequestError(response.status)
            return (json ? await response.json() : undefined) as T
        } finally { clearTimeout(timer) }
    }

    const cancelTransport = () => {
        stateRequest?.abort()
        stateRequest = null
        sketchRequest?.abort()
        sketchRequest = null
        sentSketchVersion = -1
        lastSketchAttempt = -Infinity
        if (sampleTimer) clearTimeout(sampleTimer)
        if (sendTimer) clearTimeout(sendTimer)
        sampleTimer = null
        sendTimer = null
        sendDeadline = Infinity
        queuedPayload = null
        latestPayload = ''
        lastSentPayload = ''
        lastSample = -Infinity
        lastAttempt = -Infinity
        retryAt = 0
        failures = 0
    }

    const scheduleSend = (delay: number) => {
        if (!session || destroyed) return
        const deadline = performance.now() + Math.max(0, delay)
        if (sendTimer && sendDeadline <= deadline) return
        if (sendTimer) clearTimeout(sendTimer)
        sendDeadline = deadline
        sendTimer = setTimeout(() => {
            sendTimer = null
            sendDeadline = Infinity
            void flush()
        }, Math.max(0, deadline - performance.now()))
    }

    const flush = async () => {
        if (!session || stateRequest || destroyed) return
        const now = performance.now()
        if (!queuedPayload && latestPayload && now - lastSuccess >= HEARTBEAT_MS) queuedPayload = latestPayload
        if (!queuedPayload) { scheduleSend(Math.max(0, HEARTBEAT_MS - (now - lastSuccess))); return }
        const wait = Math.max(lastAttempt + SAMPLE_MS, retryAt) - now
        if (wait > 0) { scheduleSend(wait); return }
        const active = session
        const ticket = generation
        const payload = queuedPayload
        queuedPayload = null
        const controller = new AbortController()
        stateRequest = controller
        lastAttempt = now
        try {
            await request(`${CAST_API}rooms/${encodeURIComponent(active.id)}/state`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${active.producerToken}` },
                body: payload,
            }, controller, 4000)
            if (ticket !== generation || destroyed) return
            lastSentPayload = payload
            lastSuccess = performance.now()
            retryAt = 0
            failures = 0
            setStatus({ message: `Подключено к экрану · ${active.code}` })
        } catch (error) {
            if (ticket !== generation || destroyed) return
            if (error instanceof CastRequestError && [401, 403, 404, 410].includes(error.status)) {
                session = null
                cancelTransport()
                setStatus({ connected: false, code: null, message: 'Экран недоступен. Введите код заново.' })
                return
            }
            failures += 1
            retryAt = performance.now() + Math.min(4000, 250 * 2 ** Math.min(failures - 1, 4))
            queuedPayload = latestPayload || payload
            setStatus({ message: 'Связь прервана. Подключаюсь снова…' })
        } finally {
            if (stateRequest === controller) stateRequest = null
            if (ticket === generation && session && !destroyed) {
                if (failures === 0) queuedPayload = latestPayload !== lastSentPayload ? latestPayload : null
                else queuedPayload = latestPayload || queuedPayload
                scheduleSend(queuedPayload ? Math.max(0, retryAt - performance.now()) : HEARTBEAT_MS)
            }
        }
    }

    const sample = () => {
        sampleTimer = null
        if (!session || destroyed) return
        const now = performance.now()
        lastSample = now
        const payload = JSON.stringify(getFrame())
        if (payload !== latestPayload) {
            latestPayload = payload
            queuedPayload = payload
            scheduleSend(0)
        }
    }

    // Отправка пометок: при ошибке сети версия не отмечается отправленной —
    // следующий update() повторит попытку не раньше чем через SKETCH_MS
    const syncSketch = async () => {
        if (!session || !getSketch || sketchRequest || destroyed) return
        const now = performance.now()
        if (now - lastSketchAttempt < SKETCH_MS) return
        const sketch = getSketch()
        if (!sketch || sketch.version === sentSketchVersion) return
        const payload = JSON.stringify(sketch)
        if (payload.length > SKETCH_MAX_BYTES) {
            sentSketchVersion = sketch.version
            setStatus({ message: 'Пометок слишком много для экрана — сотрите часть' })
            return
        }
        const active = session
        const ticket = generation
        const controller = new AbortController()
        sketchRequest = controller
        lastSketchAttempt = now
        try {
            await request(`${CAST_API}rooms/${encodeURIComponent(active.id)}/sketch`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${active.producerToken}` },
                body: payload,
            }, controller, 6000)
            if (ticket === generation && !destroyed) sentSketchVersion = sketch.version
        } catch { /* Повтор на следующем update(); состояние кадра это не задевает. */ }
        finally { if (sketchRequest === controller) sketchRequest = null }
    }

    const bootstrap = async () => {
        const controller = new AbortController()
        bootstrapRequest = controller
        try {
            const data = await request<CastBootstrap>(`${CAST_API}bootstrap`, {}, controller, 4000, true)
            if (destroyed || bootstrapRequest !== controller) return
            if (!data?.enabled || typeof data.screenUrl !== 'string') throw new Error('Casting unavailable')
            const url = new URL(data.screenUrl, location.href)
            if (!data.enabled || !['http:', 'https:'].includes(url.protocol)) throw new Error('Casting unavailable')
            setStatus({ available: true, screenUrl: url.href, message: 'Откройте адрес на общем экране и введите его код.' })
        } catch {
            if (!destroyed && bootstrapRequest === controller) setStatus({ available: false, screenUrl: null, message: LOCAL_MESSAGE })
        } finally { if (bootstrapRequest === controller) bootstrapRequest = null }
    }

    const disconnect = async () => {
        const active = session
        generation += 1
        session = null
        operationRequest?.abort()
        operationRequest = null
        cancelTransport()
        setStatus({ connected: false, code: null, message: status.available ? 'Экран отключён.' : LOCAL_MESSAGE })
        if (!active || destroyed) return
        const controller = new AbortController()
        operationRequest = controller
        try {
            await request(`${CAST_API}rooms/${encodeURIComponent(active.id)}/disconnect`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${active.producerToken}` }, body: '{}',
            }, controller, 4000)
        } catch { /* The local controls are detached immediately even without a response. */ }
        finally { if (operationRequest === controller) operationRequest = null }
    }

    const connect = async (code: string) => {
        if (destroyed) return
        if (!status.available) { setStatus({ message: LOCAL_MESSAGE }); return }
        const clean = code.replace(/\s/g, '')
        if (!/^\d{6}$/.test(clean)) { setStatus({ message: 'Введите шесть цифр с общего экрана.' }); return }
        if (session) await disconnect()
        const ticket = ++generation
        operationRequest?.abort()
        cancelTransport()
        setStatus({ connected: false, code: null, message: 'Подключаюсь к экрану…' })
        const controller = new AbortController()
        operationRequest = controller
        try {
            const joined = await request<CastControllerSession>(`${CAST_API}rooms/join`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: clean }),
            }, controller, 5000, true)
            if (destroyed || ticket !== generation) return
            if (typeof joined?.id !== 'string' || !joined.id || typeof joined.producerToken !== 'string' || !joined.producerToken || joined.code !== clean) throw new Error('Invalid room')
            session = joined
            lastSuccess = performance.now()
            setStatus({ connected: true, code: clean, message: `Подключено к экрану · ${clean}` })
            sample()
        } catch (error) {
            if (destroyed || ticket !== generation) return
            const message = error instanceof CastRequestError && [404, 410].includes(error.status)
                ? 'Код не найден. Проверьте код на экране.'
                : error instanceof CastRequestError && error.status === 409
                    ? 'Этот экран уже подключён к другому телефону.'
                    : 'Не удалось подключиться. Проверьте сеть и код экрана.'
            setStatus({ connected: false, code: null, message })
        } finally { if (operationRequest === controller) operationRequest = null }
    }

    void bootstrap()
    return {
        getStatus: (): CastStatus => ({ ...status }),
        connect,
        disconnect,
        update() {
            if (!session || destroyed) return
            void syncSketch()
            const wait = lastSample + SAMPLE_MS - performance.now()
            if (wait <= 0) { if (sampleTimer) clearTimeout(sampleTimer); sample(); return }
            if (!sampleTimer) sampleTimer = setTimeout(sample, wait)
        },
        destroy() {
            destroyed = true
            generation += 1
            session = null
            bootstrapRequest?.abort()
            operationRequest?.abort()
            cancelTransport()
        },
    }
}
