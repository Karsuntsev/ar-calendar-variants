// Тесты валидаторов и утилит импорта (scripts/lib/import-shared.mjs) — того
// слоя, который читает контент из inbox/ и отдаёт его конфигам. Ошибка здесь
// тихо ломает здание на телефоне после `npm run import`, поэтому проверяем и
// корректные значения, и все ветки ошибок/предупреждений.

import { Buffer } from 'node:buffer'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
    isMeshoptPacked,
    naturalCompare,
    parseArgs,
    readAnchorFile,
    readBuildingInfo,
    readConfig,
    readFacadesFile,
    readGlbJson,
    sanitizeAnchor,
    sanitizeFacades,
    validateMarkerName,
    warnFacadesNodes,
    writeAnchorFile,
    writeConfig,
} from '../../scripts/lib/import-shared.mjs'

// Минимальный GLB с одним JSON-чанком — этого хватает readGlbJson.
const buildGlb = (json: unknown) => {
    const jsonRaw = Buffer.from(JSON.stringify(json), 'utf8')
    const pad = (4 - (jsonRaw.length % 4)) % 4
    const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(pad, 0x20)])
    const total = 12 + 8 + jsonChunk.length
    const out = Buffer.alloc(total)
    out.writeUInt32LE(0x46546c67, 0) // 'glTF'
    out.writeUInt32LE(2, 4)
    out.writeUInt32LE(total, 8)
    out.writeUInt32LE(jsonChunk.length, 12)
    out.writeUInt32LE(0x4e4f534a, 16) // 'JSON'
    jsonChunk.copy(out, 20)
    return out
}

let dir: string
let file: (name: string) => string
let writeJson: (name: string, value: unknown) => string

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'import-shared-'))
    file = (name: string) => join(dir, name)
    writeJson = (name: string, value: unknown) => {
        const path = file(name)
        writeFileSync(path, JSON.stringify(value))
        return path
    }
})

afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
})

describe('validateMarkerName', () => {
    it('принимает буквы (в том числе кириллицу), цифры, "_" и "-"', () => {
        expect(validateMarkerName('Kontur_9213ea02039f')).toBe(true)
        expect(validateMarkerName('ЖК-Ереванская_01')).toBe(true)
    })

    it('отвергает пробелы, слэши, точки и пустое имя', () => {
        expect(validateMarkerName('ЖК Ереванская')).toBe(false)
        expect(validateMarkerName('a/b')).toBe(false)
        expect(validateMarkerName('model.glb')).toBe(false)
        expect(validateMarkerName('')).toBe(false)
    })
})

describe('naturalCompare', () => {
    it('сравнивает числа внутри имён числово, а не лексикографически', () => {
        expect(['10_x', '2_y', '1_z'].sort(naturalCompare)).toEqual(['1_z', '2_y', '10_x'])
    })
})

describe('parseArgs', () => {
    it('читает пару --ключ значение и одиночный флаг', () => {
        expect(parseArgs(['--dir', 'inbox', '--force'])).toEqual({ dir: 'inbox', force: true })
    })

    it('одиночный флаг в конце строки становится true', () => {
        expect(parseArgs(['--no-pad'])).toEqual({ 'no-pad': true })
    })
})

describe('readGlbJson / isMeshoptPacked', () => {
    it('читает JSON-чанк GLB', () => {
        const path = file('model.glb')
        writeFileSync(path, buildGlb({ asset: { version: '2.0' } }))
        expect(readGlbJson(path)).toMatchObject({ asset: { version: '2.0' } })
    })

    it('возвращает null для не-GLB и битого файла', () => {
        const text = file('notes.txt')
        writeFileSync(text, 'not a glb')
        expect(readGlbJson(text)).toBeNull()

        const broken = file('broken.glb')
        writeFileSync(broken, Buffer.from('glTF'))
        expect(readGlbJson(broken)).toBeNull()
    })

    it('распознаёт meshopt по extensionsRequired и по bufferView', () => {
        const required = file('required.glb')
        writeFileSync(required, buildGlb({ extensionsRequired: ['EXT_meshopt_compression'] }))
        expect(isMeshoptPacked(required)).toBe(true)

        const fallback = file('fallback.glb')
        writeFileSync(fallback, buildGlb({
            bufferViews: [{ extensions: { EXT_meshopt_compression: { buffer: 0 } } }],
        }))
        expect(isMeshoptPacked(fallback)).toBe(true)

        const plain = file('plain.glb')
        writeFileSync(plain, buildGlb({ asset: { version: '2.0' } }))
        expect(isMeshoptPacked(plain)).toBe(false)
    })
})

describe('readConfig / writeConfig', () => {
    it('отсутствующий конфиг — пустой объект, запись читается обратно', () => {
        expect(readConfig(file('missing.json'))).toEqual({})
        const path = file('config.json')
        writeConfig(path, { Marker: [{ id: 'Marker__a' }] })
        expect(readConfig(path)).toEqual({ Marker: [{ id: 'Marker__a' }] })
    })

    it('битый JSON — понятная ошибка', () => {
        const path = file('bad.json')
        writeFileSync(path, '{ "a": 1, } // комментарий')
        expect(() => readConfig(path)).toThrow(/разобрать/)
    })
})

describe('sanitizeAnchor', () => {
    it('нормализует точность значений', () => {
        const anchor = sanitizeAnchor({ scale: 0.005123456789, offset: [1.23456789, -2.987654321], rotationY: 12.34567 })
        expect(anchor).toEqual({ scale: 0.00512346, offset: [1.2346, -2.9877], rotationY: 12.3 })
    })

    it('отвергает неположительный масштаб, плоский offset и нечисловой поворот', () => {
        expect(() => sanitizeAnchor({ scale: 0, offset: [0, 0], rotationY: 0 })).toThrow(/scale/)
        expect(() => sanitizeAnchor({ scale: 1, offset: [1], rotationY: 0 })).toThrow(/offset/)
        expect(() => sanitizeAnchor({ scale: 1, offset: [0, 0], rotationY: 'нет' })).toThrow(/rotationY/)
        expect(() => sanitizeAnchor(null)).toThrow(/объектом/)
    })
})

describe('readAnchorFile / writeAnchorFile', () => {
    it('несуществующий файл — пустой объект; запись читается обратно', () => {
        const path = file('anchor.json')
        expect(readAnchorFile(path)).toEqual({})
        writeAnchorFile(path, { model: { scale: 1, offset: [0, 0], rotationY: 0 } })
        expect(readAnchorFile(path)).toEqual({ model: { scale: 1, offset: [0, 0], rotationY: 0 } })
    })

    it('массив или битый JSON — ошибка', () => {
        expect(() => readAnchorFile(writeJson('array.json', []))).toThrow(/объект/)
        const broken = file('broken.json')
        writeFileSync(broken, '{')
        expect(() => readAnchorFile(broken)).toThrow(/строгий JSON/)
    })
})

describe('readFacadesFile / sanitizeFacades', () => {
    const valid = {
        defaultId: 'main',
        variants: [
            { id: 'main', label: 'Основной', nodes: ['Main'] },
            { id: 'v2', nodes: ['MainV2'] },
        ],
        hiddenNodes: ['Light'],
    }

    it('читает файл и принимает корректную структуру', () => {
        const path = writeJson('facades.json', { model: valid })
        expect(readFacadesFile(path)).toHaveProperty('model')
        expect(sanitizeFacades(valid, 'facades')).toEqual({
            ...valid,
            variants: [
                { id: 'main', label: 'Основной', nodes: ['Main'] },
                { id: 'v2', label: 'v2', nodes: ['MainV2'] },
            ],
        })
    })

    it('label по умолчанию равен id, дубли имён узлов убираются', () => {
        const result = sanitizeFacades({
            variants: [
                { id: 'a', nodes: ['N', 'N'] },
                { id: 'b', nodes: ['M'] },
            ],
        }, 'facades')
        expect(result.variants[0]).toEqual({ id: 'a', label: 'a', nodes: ['N'] })
    })

    it('отвергает меньше двух вариантов и повтор id', () => {
        expect(() => sanitizeFacades({ variants: [{ id: 'a', nodes: ['N'] }] }, 'f')).toThrow(/двух и более/)
        expect(() => sanitizeFacades({
            variants: [{ id: 'a', nodes: ['N'] }, { id: 'a', nodes: ['M'] }],
        }, 'f')).toThrow(/повтор id/)
    })

    it('отвергает узел в двух вариантах и пустые nodes', () => {
        expect(() => sanitizeFacades({
            variants: [{ id: 'a', nodes: ['N'] }, { id: 'b', nodes: ['N'] }],
        }, 'f')).toThrow(/указан в вариантах/)
        expect(() => sanitizeFacades({
            variants: [{ id: 'a', nodes: [] }, { id: 'b', nodes: ['M'] }],
        }, 'f')).toThrow(/непустой массив/)
    })

    it('проверяет defaultId и запрещает узел и как фасад, и как скрытый', () => {
        expect(() => sanitizeFacades({
            defaultId: 'нет',
            variants: [{ id: 'a', nodes: ['N'] }, { id: 'b', nodes: ['M'] }],
        }, 'f')).toThrow(/defaultId/)
        expect(() => sanitizeFacades({
            variants: [{ id: 'a', nodes: ['N'] }, { id: 'b', nodes: ['M'] }],
            hiddenNodes: ['N'],
        }, 'f')).toThrow(/скрытым/)
    })
})

describe('warnFacadesNodes', () => {
    it('предупреждает о ненайденном и повторяющемся узле', () => {
        const model = file('m.glb')
        writeFileSync(model, buildGlb({ nodes: [{ name: 'Main' }, { name: 'Dup' }, { name: 'Dup' }] }))
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        warnFacadesNodes(model, { variants: [{ id: 'a', nodes: ['Main'] }, { id: 'b', nodes: ['Missing'] }] }, 'm')
        const messages = warn.mock.calls.map((call) => String(call[0]))
        expect(messages.some((text) => text.includes('Missing') && text.includes('не найден'))).toBe(true)

        warn.mockClear()
        warnFacadesNodes(model, { variants: [{ id: 'a', nodes: ['Dup'] }, { id: 'b', nodes: ['Main'] }] }, 'm')
        expect(warn.mock.calls.map((call) => String(call[0])).some((text) => text.includes('2 раза'))).toBe(true)
    })

    it('на нечитаемом GLB предупреждает, но не падает', () => {
        const broken = file('broken.glb')
        writeFileSync(broken, 'nope')
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        expect(() => warnFacadesNodes(broken, { variants: [{ id: 'a', nodes: ['N'] }, { id: 'b', nodes: ['M'] }] }, 'b')).not.toThrow()
        expect(warn).toHaveBeenCalled()
    })
})

describe('readBuildingInfo', () => {
    it('отсутствующий файл — null', () => {
        expect(readBuildingInfo(file('none.json'))).toBeNull()
    })

    it('читает строковые поля, вложения и показатели, отбрасывая пустые', () => {
        const path = writeJson('info.json', {
            name: 'ЖК Ереванская',
            version: 'AGR v.12',
            address: '  ',
            description: 'Три корпуса',
            image: 'assets/render.png',
            document: 'assets/presentation.pdf',
            markerImage: 'assets/plan.png',
            facts: [{ label: 'Этажность', value: '17' }],
        })
        expect(readBuildingInfo(path)).toEqual({
            name: 'ЖК Ереванская',
            version: 'AGR v.12',
            description: 'Три корпуса',
            image: 'assets/render.png',
            document: 'assets/presentation.pdf',
            markerImage: 'assets/plan.png',
            facts: [{ label: 'Этажность', value: '17' }],
        })
    })

    it('требует непустое имя и объект на верхнем уровне', () => {
        expect(() => readBuildingInfo(writeJson('no-name.json', { version: 'x' }))).toThrow(/name/)
        expect(() => readBuildingInfo(writeJson('array.json', []))).toThrow(/объект/)
    })

    it('отвергает выход за пределы папки в поле image', () => {
        expect(() => readBuildingInfo(writeJson('escape.json', { name: 'X', image: '../secret.png' }))).toThrow(/только имя файла/)
    })

    it('проверяет формат показателей', () => {
        expect(() => readBuildingInfo(writeJson('facts.json', {
            name: 'X',
            facts: [{ label: 'без значения' }],
        }))).toThrow(/показатель/)
    })

    it('переносит варианты фасадов и предупреждает о неизвестных полях', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const path = writeJson('variants.json', {
            name: 'X',
            лишнее: 1,
            variants: {
                '02_Крыло B': { description: 'Вариант', name: 'Игнор' },
            },
        })
        const info = readBuildingInfo(path)
        expect(info?.variants).toEqual({ '02_Крыло B': { description: 'Вариант' } })
        const messages = warn.mock.calls.map((call) => String(call[0]))
        expect(messages.some((text) => text.includes('лишнее'))).toBe(true)
        expect(messages.some((text) => text.includes('"name"'))).toBe(true)
    })

    it('пропускает варианты с нестроковым полем', () => {
        const path = writeJson('bad-variant.json', {
            name: 'X',
            variants: { model: { version: 42 } },
        })
        expect(() => readBuildingInfo(path)).toThrow(/строкой/)
    })
})
