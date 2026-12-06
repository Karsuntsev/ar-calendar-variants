// Тесты публикации вложений здания (scripts/lib/building-assets.mjs). Пути
// приходят из info.json, который заполняет портал в локальной сети, поэтому
// главное здесь — не выпустить файл за пределы папки объекта и честно
// отвергнуть неподдерживаемый формат.

import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyBuildingAssets } from '../../scripts/lib/building-assets.mjs'

let root: string
let buildingDir: string
let publicDir: string
let removed: string[]

const paths = () => ({ publicDir })

const del = (relPath: string) => {
    removed.push(relPath)
    rmSync(join(publicDir, relPath), { force: true, recursive: true })
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'building-assets-'))
    buildingDir = join(root, 'inbox', 'Object')
    publicDir = join(root, 'public')
    mkdirSync(join(buildingDir, 'assets'), { recursive: true })
    mkdirSync(publicDir, { recursive: true })
    removed = []
})

afterEach(() => {
    rmSync(root, { recursive: true, force: true })
})

const asset = (rel: string, text = 'data') => {
    const path = join(buildingDir, rel)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text)
}

describe('copyBuildingAssets', () => {
    it('копирует объявленные вложения под каноническими именами и переписывает пути', () => {
        asset('assets/render.png')
        asset('assets/presentation.pdf')
        asset('assets/plan.jpg')
        const result = copyBuildingAssets(
            { image: 'assets/render.png', document: 'assets/presentation.pdf', markerImage: 'assets/plan.jpg' },
            buildingDir,
            'Object',
            paths(),
            del,
        )
        expect(result).toEqual({
            image: 'project-assets/Object/render.png',
            document: 'project-assets/Object/presentation.pdf',
            markerImage: 'project-assets/Object/marker.jpg',
        })
        expect(existsSync(join(publicDir, 'project-assets/Object/render.png'))).toBe(true)
        expect(existsSync(join(publicDir, 'project-assets/Object/presentation.pdf'))).toBe(true)
        expect(existsSync(join(publicDir, 'project-assets/Object/marker.jpg'))).toBe(true)
        expect(removed).toEqual([])
    })

    it('без данных возвращает null и очищает старую папку', () => {
        mkdirSync(join(publicDir, 'project-assets/Object'), { recursive: true })
        writeFileSync(join(publicDir, 'project-assets/Object/render.png'), 'old')
        expect(copyBuildingAssets(null, buildingDir, 'Object', paths(), del)).toBeNull()
        expect(removed).toEqual(['project-assets/Object/render.png'])
    })

    it('удаляет файлы, которых больше нет среди вложений', () => {
        asset('assets/render.png')
        mkdirSync(join(publicDir, 'project-assets/Object'), { recursive: true })
        writeFileSync(join(publicDir, 'project-assets/Object/старое.png'), 'old')
        copyBuildingAssets({ image: 'assets/render.png' }, buildingDir, 'Object', paths(), del)
        expect(removed).toEqual(['project-assets/Object/старое.png'])
        expect(existsSync(join(publicDir, 'project-assets/Object/render.png'))).toBe(true)
    })

    it('пропускает image, уже указывающий на info/<объект>/', () => {
        const result = copyBuildingAssets(
            { image: 'info/Object/cover.jpg' },
            buildingDir,
            'Object',
            paths(),
            del,
        )
        expect(result).toEqual({ image: 'info/Object/cover.jpg' })
        expect(existsSync(join(publicDir, 'project-assets/Object'))).toBe(false)
    })

    it('отвергает пути с выходом из папки, абсолютные и по протоколу', () => {
        for (const image of ['../outside.png', '/etc/passwd', 'C:\\secret.png', 'file:///etc/passwd', 'assets//x.png']) {
            expect(() => copyBuildingAssets({ image }, buildingDir, 'Object', paths(), del))
                .toThrow(/относительным путём/)
        }
    })

    it('отвергает файл за пределами папки объекта (через символическую ссылку)', () => {
        const outside = join(root, 'outside.png')
        writeFileSync(outside, 'secret')
        try {
            symlinkSync(outside, join(buildingDir, 'assets', 'link.png'))
        } catch {
            // платформа без симлинков — суть проверки покрывают пути выше
            return
        }
        expect(() => copyBuildingAssets({ image: 'assets/link.png' }, buildingDir, 'Object', paths(), del))
            .toThrow(/вне папки объекта/)
    })

    it('отвергает неподдерживаемый формат вложения', () => {
        asset('assets/render.svg')
        expect(() => copyBuildingAssets({ image: 'assets/render.svg' }, buildingDir, 'Object', paths(), del))
            .toThrow(/неподдерживаемый формат/)
    })
})
