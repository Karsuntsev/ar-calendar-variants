// Подпуть портала за nginx (--base /mosprosmotr/loading/): чистые функции без
// побочных эффектов — общие для serve-portal.mjs и юнит-тестов.
import { clearSessionCookie, sessionCookie } from './portal-auth.mjs'

// Внешний путь браузера; nginx срезает его до маршрутизации Node.
export function normalizePortalBase(value = '/') {
    if (typeof value !== 'string') throw new Error('--base: укажите путь, например /mosprosmotr/loading/')
    const path = value.trim()
    if (/[\\?#;\s\u0000-\u001f\u007f]/.test(path) || path.includes('://')) {
        throw new Error('--base: нужен путь без URL, query, fragment и управляющих символов')
    }
    const parts = path.split('/').filter(Boolean)
    for (const part of parts) {
        let decoded
        try { decoded = decodeURIComponent(part) } catch { throw new Error('--base: неверное кодирование пути') }
        if (decoded === '.' || decoded === '..' || /[\\/;?#\s\u0000-\u001f\u007f]/.test(decoded)) {
            throw new Error('--base: недопустимый сегмент пути')
        }
    }
    return parts.length ? `/${parts.join('/')}/` : '/'
}

export const portalLoginLocation = (base = '/') => `${normalizePortalBase(base)}login`

export function portalSessionCookie(token, base = '/') {
    const cookie = token === null ? clearSessionCookie() : sessionCookie(token)
    return cookie.replace('Path=/;', `Path=${normalizePortalBase(base)};`)
}

export function injectPortalBase(html, base = '/') {
    const href = normalizePortalBase(base).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    return html.replace(/<head\b[^>]*>/i, (head) => `${head}\n    <base href="${href}">`)
}
