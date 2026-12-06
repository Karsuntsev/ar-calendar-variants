import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
    injectPortalBase,
    normalizePortalBase,
    portalLoginLocation,
    portalSessionCookie,
} from '../../scripts/lib/portal-base.mjs'

const base = '/mosprosmotr/loading/'

describe('normalizePortalBase', () => {
    it('по умолчанию оставляет корень', () => {
        expect(normalizePortalBase()).toBe('/')
        expect(normalizePortalBase('')).toBe('/')
        expect(normalizePortalBase('///')).toBe('/')
    })

    it('добавляет крайние слэши и схлопывает повторные', () => {
        for (const value of ['mosprosmotr/loading', '/mosprosmotr/loading', ' /mosprosmotr//loading/ ']) {
            expect(normalizePortalBase(value)).toBe(base)
        }
    })

    it('отклоняет URL, выход из пути и значения, опасные для cookie', () => {
        for (const value of [true, 'https://example.org/', '/x?y', '/x#y', '/x;Path=/', '/x\\y', '/x\ny', '/x/../y', '/%2e%2e/', '/%2f/', '/%0a/', '/%']) {
            expect(() => normalizePortalBase(value)).toThrow('--base:')
        }
    })
})

describe('внешние адреса портала', () => {
    it('редирект на вход учитывает base', () => {
        expect(portalLoginLocation()).toBe('/login')
        expect(portalLoginLocation(base)).toBe(`${base}login`)
    })

    it('установка и удаление cookie используют одинаковый Path', () => {
        expect(portalSessionCookie('token')).toBe('portal_session=token; Path=/; HttpOnly; SameSite=Lax')
        expect(portalSessionCookie('token', base)).toBe(`portal_session=token; Path=${base}; HttpOnly; SameSite=Lax`)
        expect(portalSessionCookie(null, base)).toBe(`portal_session=; Path=${base}; HttpOnly; SameSite=Lax; Max-Age=0`)
    })

    it('вставляет base в начало head обеих страниц до ресурсов', () => {
        for (const page of ['index', 'login']) {
            const html = readFileSync(new URL(`../../portal/${page}.html`, import.meta.url), 'utf8')
            for (const path of ['/', base]) {
                const rendered = injectPortalBase(html, path)
                expect(rendered).toContain(`<head>\n    <base href="${path}">`)
                expect(rendered.indexOf('<base ')).toBeLessThan(rendered.indexOf('<link '))
                expect(rendered).toContain('href="portal.css"')
            }
        }
    })

    it('экранирует атрибут HTML', () => {
        expect(injectPortalBase('<HEAD><title>Test</title></HEAD>', '/a"<&>/')).toContain('<base href="/a&quot;&lt;&amp;&gt;/">')
    })

    it('редактор оставляет бандлы в editor/, а API и контент — у корня портала', () => {
        for (const path of ['/', base]) {
            const editorBase = `${path}editor/`
            const html = injectPortalBase('<head><script src="./assets/editor.js"></script></head>', editorBase)
            expect(html).toContain(`<base href="${editorBase}">`)
            const url = `https://example.org${editorBase}`
            expect(new URL('./assets/editor.js', url).pathname).toBe(`${editorBase}assets/editor.js`)
            expect(new URL('../api/buildings/test/align', url).pathname).toBe(`${path}api/buildings/test/align`)
            expect(new URL('../content/models/test.glb', url).pathname).toBe(`${path}content/models/test.glb`)
        }
    })
})
