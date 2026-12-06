import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const derive = promisify(scrypt)
const scryptOptions = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const invalidWindow = 60 * 1000
const maxFailures = 6
const availableChecks = 2
const identityKey = randomBytes(32)
const state = new Map()
const local = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const userPattern = /^[a-z0-9._-]{3,48}$/i
const hash = data => createHash('sha256').update(data).digest('hex')

function authFile(root) {
    return join(root, '.calendar-private', 'editor-auth.json')
}

export async function writeEditorCredentials(root, username, password) {
    if (!userPattern.test(username)) throw new Error('Логин: от 3 до 48 символов, латиница, цифры, точка, дефис или подчёркивание.')
    if (typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password) > 256 ||
        /[\x00-\x1f\x7f]/.test(password)) {
        throw new Error('Пароль должен содержать минимум 12 символов и занимать до 256 байт, без управляющих символов.')
    }

    const salt = randomBytes(24)
    const digest = await derive(password, salt, 32, scryptOptions)
    const target = authFile(root)
    const pending = `${target}.${randomUUID()}.tmp`
    await mkdir(join(root, '.calendar-private'), { recursive: true, mode: 0o700 })
    try {
        await writeFile(pending, JSON.stringify({
            version: 1, username, salt: salt.toString('hex'), digest: digest.toString('hex'),
        }) + '\n', { flag: 'wx', mode: 0o600 })
        await rename(pending, target)
    } finally {
        await rm(pending, { force: true })
    }
}

function challenge(response, status, message, headers = {}) {
    response.writeHead(status, {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        ...headers,
    }).end(message)
    return false
}

const askForLogin = response => challenge(response, 401, 'Введите логин и пароль редактора.', {
    'WWW-Authenticate': 'Basic realm="Calendar Editor", charset="UTF-8"',
})

const limited = response => challenge(response, 429, 'Слишком много попыток. Повторите через минуту.', {
    'Retry-After': '60',
})

export async function authorizeEditor(request, response, root) {
    // The server also verifies its listening address and an exact loopback Host.
    if (!local.has(request.socket.remoteAddress)) return challenge(response, 404, 'Редактор доступен только на этом компьютере.')

    let record
    let fingerprint
    try {
        const text = await readFile(authFile(root), 'utf8')
        record = JSON.parse(text)
        if (record.version !== 1 || typeof record.username !== 'string' || !userPattern.test(record.username) ||
            typeof record.salt !== 'string' || !/^[0-9a-f]{48}$/.test(record.salt) ||
            typeof record.digest !== 'string' || !/^[0-9a-f]{64}$/.test(record.digest)) {
            throw new Error('Invalid credentials record')
        }
        fingerprint = hash(text)
    } catch {
        return challenge(response, 503, 'Задайте локальный логин и пароль командой setup-editor-password.cmd.')
    }

    const header = request.headers.authorization
    if (typeof header !== 'string') return askForLogin(response)

    const now = Date.now()
    let limits = state.get(root)
    if (!limits || limits.fingerprint !== fingerprint) {
        limits = { fingerprint, failures: 0, reset: now + invalidWindow, pending: 0, accepted: null, acceptedUntil: 0 }
        state.set(root, limits)
    }
    if (now >= limits.reset) {
        limits.failures = 0
        limits.reset = now + invalidWindow
    }
    const proof = createHmac('sha256', identityKey).update(header).digest()
    if (limits.accepted && now < limits.acceptedUntil && timingSafeEqual(proof, limits.accepted)) return true
    if (limits.failures >= maxFailures || limits.pending >= availableChecks) return limited(response)

    const encoded = header.length <= 640 && /^Basic ([a-z0-9+/]+={0,2})$/i.exec(header)?.[1]
    const credentials = encoded ? Buffer.from(encoded, 'base64').toString('utf8') : ''
    const separator = credentials.indexOf(':')
    if (separator <= 0) {
        limits.failures++
        return askForLogin(response)
    }

    limits.pending++
    try {
        const username = credentials.slice(0, separator)
        const password = credentials.slice(separator + 1)
        const calculated = await derive(password, Buffer.from(record.salt, 'hex'), 32, scryptOptions)
        const validUser = timingSafeEqual(Buffer.from(hash(username), 'hex'), Buffer.from(hash(record.username), 'hex'))
        const validPassword = timingSafeEqual(calculated, Buffer.from(record.digest, 'hex'))
        if (validUser && validPassword) {
            limits.failures = 0
            limits.accepted = proof
            limits.acceptedUntil = now + invalidWindow
            return true
        }
        limits.failures++
        return askForLogin(response)
    } catch {
        return challenge(response, 500, 'Не удалось проверить доступ к редактору.')
    } finally {
        limits.pending--
    }
}
