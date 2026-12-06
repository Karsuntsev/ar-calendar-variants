// Правки по элементам модели (выделение в осмотре, src/element-select.ts):
// файл <объект>.json на объект вне каталога сборки — публикация пересоздаёт
// сборку, правки должны пережить её. Статус правки ставит Контур, когда по
// правке заведена задача (kontur/source/Remarks38.cs).
//
// Два хранилища с одним интерфейсом:
//   • createRemarksStore(dir) — файлы на диске;
//   • createRemarksUpstream(url) — то же через внутренний HTTP: на сервере
//     сервис приложения (ar-buildings) не может писать на диск, правки хранит
//     сервис портала (ar-portal, serveRemarks ниже) на 127.0.0.1.
import { accessSync, constants, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { join } from 'node:path'

const MAX_REMARKS = 2000
const REMARK_TEXT = 2000
const MAX_BODY = 16 * 1024
const UPSTREAM_TIMEOUT_MS = 5000
export const REMARK_STATUSES = ['new', 'todo', 'wip', 'review', 'retake', 'done']

const fail = (status, message) => Object.assign(new Error(message), { status })
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
const onlyKeys = (value, keys) => plain(value) && Object.keys(value).every(key => keys.includes(key))
const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : ''

export const isWritableDir = dir => {
    try { mkdirSync(dir, { recursive: true }); accessSync(dir, constants.W_OK); return true } catch { return false }
}

export const createRemarksStore = dir => {
    const fileOf = object => {
        if (typeof object !== 'string' || !/^[\p{L}\p{N}_.-]{1,80}$/u.test(object)) throw fail(400, 'Invalid object')
        return join(dir, `${object}.json`)
    }
    const read = file => {
        try { const list = JSON.parse(readFileSync(file, 'utf8')); return Array.isArray(list) ? list : [] } catch { return [] }
    }
    const write = (file, list) => {
        mkdirSync(dir, { recursive: true })
        writeFileSync(`${file}.tmp`, JSON.stringify(list, null, 1))
        renameSync(`${file}.tmp`, file)
    }
    return {
        async list(object) { return read(fileOf(object)) },
        async add(body) {
            const file = fileOf(body?.object)
            const element = plain(body.element) ? body.element : {}
            const remark = {
                id: crypto.randomUUID(),
                at: new Date().toISOString(),
                author: text(body.author, 60) || 'Без имени',
                text: text(body.text, REMARK_TEXT),
                status: 'new',
                element: {
                    g: text(element.g, 40), i: Number.isInteger(element.i) ? element.i : -1,
                    c: text(element.c, 60), n: text(element.n, 200), s: text(element.s, 120),
                },
            }
            if (!remark.text) throw fail(400, 'Empty remark')
            const list = read(file)
            if (list.length >= MAX_REMARKS) throw fail(429, 'Too many remarks')
            list.push(remark)
            write(file, list)
            return remark
        },
        async setStatus(body) {
            if (!onlyKeys(body, ['object', 'id', 'status', 'by']) || typeof body.id !== 'string' || !REMARK_STATUSES.includes(body.status)) throw fail(400, 'Invalid status')
            const file = fileOf(body.object)
            const list = read(file)
            const remark = list.find(item => item.id === body.id)
            if (!remark) throw fail(404, 'Remark not found')
            remark.status = body.status
            remark.statusAt = new Date().toISOString()
            const by = text(body.by, 60)
            if (by) remark.statusBy = by
            write(file, list)
            return remark
        },
    }
}

// Клиент внутреннего сервиса правок. Сбой связи — 503 с понятным текстом.
export const createRemarksUpstream = base => {
    const call = (method, path, body) => new Promise((resolve, reject) => {
        const payload = body === undefined ? null : JSON.stringify(body)
        const req = http.request(new URL(path, base), {
            method,
            timeout: UPSTREAM_TIMEOUT_MS,
            headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
        }, res => {
            const chunks = []
            res.on('data', chunk => chunks.push(chunk))
            res.on('end', () => {
                let data = {}
                try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* пустой ответ */ }
                if (res.statusCode >= 200 && res.statusCode < 300) resolve(data)
                else reject(fail(res.statusCode || 502, data.error || 'Remarks service error'))
            })
            res.on('error', () => reject(fail(503, 'Сервис правок недоступен')))
        })
        req.on('timeout', () => req.destroy(fail(503, 'Сервис правок не ответил')))
        req.on('error', error => reject(error.status ? error : fail(503, 'Сервис правок недоступен')))
        req.end(payload)
    })
    return {
        async list(object) { return (await call('GET', `remarks?object=${encodeURIComponent(String(object ?? ''))}`)).remarks || [] },
        async add(body) { return (await call('POST', 'remarks', body)).remark },
        async setStatus(body) { return (await call('POST', 'remarks/status', body)).remark },
    }
}

// Внутренний HTTP-сервис правок (только 127.0.0.1): GET/POST /remarks, POST /remarks/status
export const serveRemarks = ({ store, host = '127.0.0.1', port }) => {
    const send = (res, status, value) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify(value))
    }
    const readBody = req => new Promise((resolve, reject) => {
        const chunks = []
        let size = 0
        req.on('data', chunk => {
            size += chunk.length
            if (size > MAX_BODY) { reject(fail(413, 'Too large')); req.destroy() } else chunks.push(chunk)
        })
        req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch { reject(fail(400, 'Invalid JSON')) } })
        req.on('error', reject)
    })
    const server = http.createServer(async (req, res) => {
        try {
            const url = new URL(req.url || '/', 'http://localhost')
            if (url.pathname === '/remarks' && req.method === 'GET') return send(res, 200, { remarks: await store.list(url.searchParams.get('object')) })
            if (url.pathname === '/remarks' && req.method === 'POST') return send(res, 200, { ok: true, remark: await store.add(await readBody(req)) })
            if (url.pathname === '/remarks/status' && req.method === 'POST') return send(res, 200, { ok: true, remark: await store.setStatus(await readBody(req)) })
            send(res, 404, { error: 'Not found' })
        } catch (error) {
            if (!res.headersSent) send(res, error.status || 500, { error: error.status ? error.message : 'Remarks error' })
        }
    })
    server.on('error', error => console.error(`Сервис правок (${host}:${port}) не запустился: ${error.message}`))
    server.listen(port, host)
    return server
}
