#!/usr/bin/env node
// Публикация собранного dist/ в каталог раздачи на этой же машине.
//
// Зачем: на постоянном сервере приложение раздаётся из отдельного каталога
// (его отдаёт nginx или serve-lan.mjs), а не прямо из рабочего dist/. Импорт
// (в т.ч. из портала) переписывает dist/ на месте, поэтому после него нужно
// перенести снимок в каталог раздачи. Это делает данная команда — руками,
// чтобы публикация оставалась осознанным шагом администратора.
//
// Зеркалирование: каталог раздачи приводится к точной копии dist/ — лишние
// файлы удаляются (иначе удалённые объекты останутся на сервере). Своих
// зависимостей нет: только node:fs (rsync не обязателен, но если он есть —
// используется как быстрый путь).
//
// Примеры:
//   npm run publish                          # dist/ → private/serve/ (по умолчанию)
//   npm run publish -- --dest /srv/ar        # явный каталог раздачи
//   npm run publish -- --dry-run             # показать, что изменится
//   AR_PUBLISH_DIR=/srv/ar npm run publish   # каталог через переменную окружения
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from './lib/import-shared.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_SOURCE = join(ROOT, 'dist')
// Каталог раздачи по умолчанию — в private/ (в git не хранится, можно очистить).
// На сервере его обычно переопределяют флагом --dest или AR_PUBLISH_DIR.
const DEFAULT_DEST = join(ROOT, 'private', 'serve')
// Маркер, что каталог — наш каталог раздачи. Без него непустой каталог не
// трогаем (защита от опечатки в --dest): можно случайно указать домашний.
const MARKER = '.ar-publish.json'
// В сборку dist/ может попасть репозиторий деплоя (scripts/deploy-build.mjs
// создаёт dist/.git) — на сервере он не нужен.
const EXCLUDED = new Set(['.git'])

const args = parseArgs(process.argv.slice(2))

if (args.help) {
    console.log(`Публикация dist/ в каталог раздачи.

  npm run publish [-- --dest <каталог>] [--source <каталог>] [--dry-run] [--force]

  --dest <каталог>    куда публиковать (по умолчанию private/serve, AR_PUBLISH_DIR)
  --source <каталог>  что публиковать (по умолчанию dist/)
  --dry-run           показать план, ничего не менять
  --force             писать в непустой каталог без маркера публикации

Каталог раздачи приводится к точной копии source: лишние файлы удаляются.
Каждый раз в него пишется маркер ${MARKER} — по нему следующий запуск
понимает, что каталог уже наш.`)
    process.exit(0)
}

const source = resolve(typeof args.source === 'string' ? args.source : DEFAULT_SOURCE)
const destFlag = typeof args.dest === 'string' ? args.dest : process.env.AR_PUBLISH_DIR
const dest = resolve(destFlag || DEFAULT_DEST)
const dryRun = Boolean(args['dry-run'])
const force = Boolean(args.force)

function fail(message) {
    console.error(`Ошибка: ${message}`)
    process.exit(1)
}

// Проверяем, что source — действительно собранное приложение, а не пустышка.
function checkSource(dir) {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
        fail(`каталог сборки не найден: ${dir}. Сначала выполни npm run build`)
    }
    if (!existsSync(join(dir, 'index.html'))) fail(`в ${dir} нет index.html — собери заново: npm run build`)
    const assets = join(dir, 'assets')
    const hasBundle = existsSync(assets) && readdirSync(assets).some((file) => file.endsWith('.js'))
    if (!hasBundle) fail(`в ${dir}/assets нет JS-бандла — собери заново: npm run build`)
}

// Список файлов каталога относительно корня (без исключённых имён в корне).
function listFiles(dir, base = dir, out = []) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (dir === base && EXCLUDED.has(entry.name)) continue
        const full = join(dir, entry.name)
        if (entry.isDirectory()) listFiles(full, base, out)
        else if (entry.isFile()) out.push(relative(base, full))
    }
    return out
}

// Одинаковый файл (размер и mtime) — копирование не нужно.
function isSameFile(from, to) {
    if (!existsSync(to)) return false
    const a = statSync(from), b = statSync(to)
    return a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 1
}

function copyWithMtime(from, to) {
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(from, to)
    const stat = statSync(from)
    utimesSync(to, stat.atime, stat.mtime)
}

// Быстрый путь: rsync уже умеет и копировать, и удалять лишнее.
function tryRsync(from, to) {
    const probe = spawnSync('rsync', ['--version'], { stdio: 'ignore' })
    if (probe.error || probe.status !== 0) return false
    const result = spawnSync(
        'rsync',
        // Маркер каталога раздачи не трогаем: без него параллельный запуск публикации
        // (импорт и сборка подряд) откажется работать с «непомеченным» каталогом.
        ['-a', '--delete', '--exclude', '.git', '--exclude', MARKER, `${from}/`, `${to}/`],
        { stdio: 'inherit' }
    )
    if (result.error || result.status !== 0) fail('rsync завершился с ошибкой')
    return true
}

// Медленный, но переносимый путь (Windows без rsync): копируем изменившиеся
// файлы и удаляем то, чего нет в источнике.
function mirror(from, to) {
    for (const rel of listFiles(from)) {
        const src = join(from, rel), dst = join(to, rel)
        if (isSameFile(src, dst)) continue
        copyWithMtime(src, dst)
    }
}

function prune(to, keep) {
    if (!existsSync(to)) return 0
    let removed = 0
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name)
            const rel = relative(to, full)
            if (rel === MARKER) continue
            if (entry.isDirectory()) {
                walk(full)
                if (readdirSync(full).length === 0) { rmSync(full, { recursive: true, force: true }); removed++ }
            } else if (!keep.has(rel)) {
                rmSync(full, { force: true })
                removed++
            }
        }
    }
    walk(to)
    return removed
}

function plan(from, to) {
    const files = listFiles(from)
    const add = files.filter((rel) => !isSameFile(join(from, rel), join(to, rel)))
    const keep = new Set(files)
    let remove = 0
    if (existsSync(to)) {
        const walk = (dir) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const full = join(dir, entry.name), rel = relative(to, full)
                if (rel === MARKER) continue
                if (entry.isDirectory()) walk(full)
                else if (!keep.has(rel)) remove++
            }
        }
        walk(to)
    }
    return { total: files.length, changed: add.length, removed: remove }
}

function main() {
    checkSource(source)
    if (source === dest) fail('source и --dest — один и тот же каталог')
    if (dest.startsWith(source + '/') || dest.startsWith(source + '\\')) {
        fail(`каталог раздачи не должен лежать внутри сборки: ${dest}`)
    }

    const destExists = existsSync(dest)
    const skipped = existsSync(source + '/.git')
    if (destExists && !dryRun) {
        const hasMarker = existsSync(join(dest, MARKER))
        const isEmpty = readdirSync(dest).length === 0
        if (!hasMarker && !isEmpty && !force) {
            fail(
                `${dest} не пуст и не помечен как каталог раздачи. ` +
                'Если это верный каталог — повтори с --force (лишние файлы будут удалены).'
            )
        }
    }

    console.log(`Источник:  ${source}`)
    console.log(`Раздача:   ${dest}${destExists ? '' : ' (создам)'}`)
    if (skipped) console.log('Пропускаю: dist/.git (репозиторий деплоя на сервере не нужен)')

    if (dryRun) {
        const { total, changed, removed } = plan(source, dest)
        console.log(`\n[dry-run] файлов в сборке: ${total}; изменится: ${changed}; удалится: ${removed}`)
        console.log('[dry-run] ничего не записано')
        return
    }

    mkdirSync(dest, { recursive: true })

    if (!tryRsync(source, dest)) {
        mirror(source, dest)
        prune(dest, new Set(listFiles(source)))
    }

    writeFileSync(join(dest, MARKER), `${JSON.stringify({ publishedAt: new Date().toISOString() }, null, 2)}\n`)

    const { total } = plan(source, dest)
    console.log(`\nГотово! В ${dest} — ${total} файлов из dist/.`)
    console.log('Не забудь обновить страницу на телефоне: конфиг читается при загрузке.')
}

try {
    main()
} catch (err) {
    fail(err.message)
}
