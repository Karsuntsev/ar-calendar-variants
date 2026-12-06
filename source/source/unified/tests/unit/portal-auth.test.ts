// Тесты кода доступа и сессий портала (scripts/lib/portal-auth.mjs). Портал
// открыт в локальной сети, и вход по коду — «забор» от случайных заходов:
// проверяем нормализацию, сравнение кода, блокировку после серии неудач и
// вытеснение старых сессий.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
    clearSessionCookie,
    createAuth,
    normalizeCode,
    normalizeUserName,
    sessionCookie,
} from '../../scripts/lib/portal-auth.mjs'

let dir: string

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'portal-auth-'))
})

afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
})

const accessFile = () => join(dir, 'portal-access.json')
const request = (token?: string) => ({ headers: token ? { cookie: `portal_session=${token}` } : {} })

describe('normalizeCode', () => {
    it('поднимает регистр и выкидывает разделители и пробелы', () => {
        expect(normalizeCode(' gqdb-xdmq ')).toBe('GQDBXDMQ')
        expect(normalizeCode(null)).toBe('')
    })
})

describe('normalizeUserName', () => {
    it('убирает управляющие символы, схлопывает пробелы и режет длину', () => {
        expect(normalizeUserName('  Иван\u0000\t Иванов  ')).toBe('Иван Иванов')
        expect(normalizeUserName('я'.repeat(100))).toHaveLength(60)
    })
})

describe('cookies', () => {
    it('сессионная кука закрыта от JS и уходит только на свой сайт', () => {
        expect(sessionCookie('tok')).toContain('portal_session=tok; Path=/; HttpOnly; SameSite=Lax')
    })

    it('сброс куки истекает сразу', () => {
        expect(clearSessionCookie()).toContain('Max-Age=0')
    })
})

describe('createAuth', () => {
    it('генерирует код и сохраняет его при первом запуске', () => {
        const auth = createAuth({ accessFile: accessFile() })
        expect(auth.enabled).toBe(true)
        expect(auth.notice).toMatch(/Код доступа/)
        const saved = JSON.parse(readFileSync(accessFile(), 'utf8'))
        expect(normalizeCode(saved.code)).toHaveLength(8)
    })

    it('переиспользует сохранённый код и сообщает его в консоль', () => {
        writeFileSync(accessFile(), JSON.stringify({ code: 'GQDB-XDMQ' }))
        const auth = createAuth({ accessFile: accessFile() })
        expect(auth.notice).toContain('GQDB-XDMQ')
    })

    it('--new-code перезаписывает файл новым кодом', () => {
        writeFileSync(accessFile(), JSON.stringify({ code: 'GQDB-XDMQ' }))
        const auth = createAuth({ accessFile: accessFile(), rotateCode: true })
        expect(auth.notice).toMatch(/сменён/)
        const saved = normalizeCode(JSON.parse(readFileSync(accessFile(), 'utf8')).code)
        expect(saved).not.toBe('GQDBXDMQ')
        expect(saved).toHaveLength(8)
    })

    it('битый файл кода перезаписывается рабочим кодом', () => {
        writeFileSync(accessFile(), '{not json')
        const auth = createAuth({ accessFile: accessFile() })
        expect(auth.notice).toMatch(/Код доступа/)
        expect(normalizeCode(JSON.parse(readFileSync(accessFile(), 'utf8')).code)).toHaveLength(8)
    })

    it('верный код открывает сессию, и она переживает запрос', () => {
        writeFileSync(accessFile(), JSON.stringify({ code: 'GQDB-XDMQ' }))
        const auth = createAuth({ accessFile: accessFile() })
        const login = auth.login('Иван', 'gqdb xdmq', '10.0.0.1')
        expect(login.ok).toBe(true)
        expect(auth.sessionOf(request(login.token))).toMatchObject({ name: 'Иван' })
    })

    it('неверный код не открывает сессию', () => {
        writeFileSync(accessFile(), JSON.stringify({ code: 'GQDB-XDMQ' }))
        const auth = createAuth({ accessFile: accessFile() })
        const login = auth.login('Иван', 'WRONG', '10.0.0.2')
        expect(login).toMatchObject({ ok: false, status: 401 })
        expect(auth.sessionOf(request('нет-такого-токена'))).toBeNull()
    })

    it('выход убивает сессию', () => {
        writeFileSync(accessFile(), JSON.stringify({ code: 'GQDB-XDMQ' }))
        const auth = createAuth({ accessFile: accessFile() })
        const login = auth.login('Иван', 'GQDBXDMQ', '10.0.0.3')
        auth.logout(login.token)
        expect(auth.sessionOf(request(login.token))).toBeNull()
    })

    it('пять неверных попыток блокируют вход с адреса даже с верным кодом', () => {
        writeFileSync(accessFile(), JSON.stringify({ code: 'GQDB-XDMQ' }))
        const auth = createAuth({ accessFile: accessFile() })
        for (let attempt = 0; attempt < 4; attempt += 1) {
            expect(auth.login('x', 'WRONG', '10.0.0.9').status).toBe(401)
        }
        const blocked = auth.login('x', 'WRONG', '10.0.0.9')
        expect(blocked).toMatchObject({ ok: false, status: 429 })
        expect(auth.login('Иван', 'GQDBXDMQ', '10.0.0.9').status).toBe(429)

        // Блокировка считается по адресу: другой компьютер не задет.
        expect(auth.login('Пётр', 'GQDBXDMQ', '10.0.0.10').ok).toBe(true)
    })

    it('без входа всё открыто и сессии не нужны', () => {
        const auth = createAuth({ accessFile: accessFile(), enabled: false })
        expect(auth.enabled).toBe(false)
        expect(auth.notice).toMatch(/--no-auth/)
        expect(auth.sessionOf(request())).toEqual({ token: null, name: null })
    })

    it('число сессий ограничено — самая старая вытесняется', () => {
        writeFileSync(accessFile(), JSON.stringify({ code: 'GQDB-XDMQ' }))
        const auth = createAuth({ accessFile: accessFile() })
        const first = auth.login('первый', 'GQDBXDMQ', '10.0.0.1')
        for (let index = 0; index < 200; index += 1) {
            auth.login(`пользователь ${index}`, 'GQDBXDMQ', `10.1.0.${index}`)
        }
        expect(auth.sessionOf(request(first.token))).toBeNull()
    })
})
