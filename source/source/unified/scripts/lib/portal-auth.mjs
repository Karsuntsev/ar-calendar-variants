// Код доступа и сессии портала загрузки (scripts/serve-portal.mjs).
//
// Портал открыт в локальной сети, и без входа любой в той же сети мог бы
// загружать объекты, менять данные и нажимать «Удалить объект». Это «забор»
// от случайных заходов, а не защита от целенаправленного доступа: код лежит
// файлом в private/, соединение не шифруется (HTTP). Границы — в docs/portal.md.
//
// Код один общий для всех, 8 символов из алфавита без похожих (0/O, 1/I/L),
// регистр и дефисы не важны. Генерируется при первом запуске, хранится в
// private/portal-access.json и печатается в консоль при каждом старте.
// Сессии — только в памяти процесса: перезапуск портала сбрасывает входы.
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 8
const COOKIE_NAME = 'portal_session'
// Пять неверных кодов подряд — пауза: перебор не имеет смысла (код ~8.5e11
// вариантов), а честный человек не пострадает.
const MAX_FAILURES = 5
const BLOCK_MS = 30_000
const NAME_MAX = 60
// Сессии живут до перезапуска сервера, но их число не должно расти вечно
// (каждый вход — запись в Map): при переполнении вытесняем самую старую.
const SESSION_LIMIT = 200

export function normalizeCode(value) {
    return String(value ?? '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
}

// Имя — просто подпись в журнале: убираем управляющие символы и режем длину.
export function normalizeUserName(value) {
    return String(value ?? '')
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, NAME_MAX)
}

function generateCode() {
    let raw = ''
    for (let index = 0; index < CODE_LENGTH; index += 1) {
        raw += ALPHABET[randomInt(ALPHABET.length)]
    }
    return raw
}

// Показ кода человеку: «GQDB-XDMQ». Внутри код хранится без дефиса
// (normalizeCode), а дефис — только в консоли и в файле для читаемости.
// Свой код (задан вручную в файле доступа) показываем как есть.
const displayCode = (code) => code.length === CODE_LENGTH ? `${code.slice(0, 4)}-${code.slice(4)}` : code
// Код в файле доступа можно задать вручную: от 6 до 32 букв/цифр
const CUSTOM_CODE_MIN = 6
const CUSTOM_CODE_MAX = 32

// Сравнение без утечки по времени: длины уже нормализованы, сравниваем байты.
function equalsCode(a, b) {
    const left = Buffer.from(a, 'utf8')
    const right = Buffer.from(b, 'utf8')
    return left.length === right.length && timingSafeEqual(left, right)
}

function readAccessFile(file) {
    if (!existsSync(file)) return null
    try {
        const data = JSON.parse(readFileSync(file, 'utf8'))
        const code = typeof data?.code === 'string' ? normalizeCode(data.code) : ''
        return code.length >= CUSTOM_CODE_MIN && code.length <= CUSTOM_CODE_MAX ? code : null
    } catch {
        // Битый файл — считаем, что кода нет: сгенерируем новый и перезапишем.
        return null
    }
}

function writeAccessFile(file, code) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify({ code: displayCode(code), createdAt: new Date().toISOString() }, null, 4)}\n`, {
        encoding: 'utf8',
        // На POSIX код не должен светиться группе и остальным; на Windows
        // режим игнорируется (папка и так локальная).
        mode: 0o600,
    })
}

export function sessionCookie(token) {
    return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax`
}

export function clearSessionCookie() {
    return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
}

function tokenOf(req) {
    const header = req.headers.cookie
    if (!header) return null
    for (const part of header.split(';')) {
        const eq = part.indexOf('=')
        if (eq < 0) continue
        if (part.slice(0, eq).trim() !== COOKIE_NAME) continue
        return part.slice(eq + 1).trim() || null
    }
    return null
}

// Фабрика входа: код, сессии в памяти и ограничение попыток.
//   accessFile — путь файла с кодом (private/portal-access.json);
//   enabled    — false при --no-auth (страница и API открыты всем);
//   rotateCode — true при --new-code (сгенерировать код заново);
//   notice     — строка для консоли: какой код действует или что вход выключен.
export function createAuth({ accessFile, enabled = true, rotateCode = false }) {
    const sessions = new Map() // token -> { name, createdAt }
    const failures = new Map() // ip -> { count, blockedUntil }
    let code = null
    let notice = ''

    if (!enabled) {
        notice = 'Вход по коду отключён (--no-auth): портал доступен любому в этой сети.'
    } else {
        code = rotateCode ? null : readAccessFile(accessFile)
        if (code) {
            notice = `Код доступа: ${displayCode(code)} · файл ${accessFile} (--new-code — сменить)`
        } else {
            code = generateCode()
            const prefix = rotateCode ? 'Код доступа сменён' : 'Код доступа'
            try {
                writeAccessFile(accessFile, code)
                notice = `${prefix}: ${displayCode(code)} · сохранён в ${accessFile}`
            } catch (error) {
                notice = `${prefix}: ${displayCode(code)} · файл не сохранён (${error.message}); при перезапуске код будет другим`
            }
        }
    }

    const sessionOf = (req) => {
        if (!enabled) return { token: null, name: null }
        const token = tokenOf(req)
        if (!token) return null
        const session = sessions.get(token)
        if (!session) return null
        return { token, name: session.name }
    }

    const login = (name, rawCode, ip) => {
        const record = failures.get(ip)
        if (record && record.blockedUntil > Date.now()) {
            return {
                ok: false,
                status: 429,
                error: `Слишком много неверных попыток — подождите ${Math.ceil((record.blockedUntil - Date.now()) / 1000)} с`,
            }
        }
        if (!equalsCode(normalizeCode(rawCode), code)) {
            const current = record ?? { count: 0, blockedUntil: 0 }
            current.count += 1
            if (current.count >= MAX_FAILURES) {
                current.count = 0
                current.blockedUntil = Date.now() + BLOCK_MS
                failures.set(ip, current)
                return {
                    ok: false,
                    status: 429,
                    error: `Пять неверных попыток — вход с этого компьютера заблокирован на ${BLOCK_MS / 1000} с`,
                }
            }
            failures.set(ip, current)
            return {
                ok: false,
                status: 401,
                error: `Неверный код доступа (осталось попыток: ${MAX_FAILURES - current.count})`,
            }
        }
        failures.delete(ip)
        const token = randomBytes(32).toString('base64url')
        // Map помнит порядок вставки: первый ключ — самая старая сессия.
        if (sessions.size >= SESSION_LIMIT) {
            const oldest = sessions.keys().next().value
            sessions.delete(oldest)
        }
        sessions.set(token, { name, createdAt: Date.now() })
        return { ok: true, token, name }
    }

    const logout = (token) => {
        if (token) sessions.delete(token)
    }

    return { enabled, notice, sessionOf, login, logout }
}
