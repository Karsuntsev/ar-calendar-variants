#!/usr/bin/env node
// Деплой собранного dist/ в build-репозиторий для GitHub Pages.
//
// Каждый деплой — один orphan-коммит (без родителя) и push --force: история
// удалённого репозитория всегда состоит из одного снимка и не растёт, поэтому
// старые билды не занимают место. Старые объекты GitHub со временем вычистит
// сам (см. docs/deploy.md).
//
// Примеры:
//   npm run deploy                        # снимок dist/ и force-push
//   npm run deploy -- --dry-run           # всё, кроме push и локальной очистки
//   npm run deploy -- --remote <url>      # другой build-репозиторий
//   DIST_REMOTE=<url> npm run deploy      # то же через переменную окружения
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from './lib/import-shared.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'dist')
const BRANCH = 'main'
// HTTPS: не требует SSH-ключей (Git Credential Manager, gh auth или PAT).
const DEFAULT_REMOTE = 'https://github.com/NXII-Y/AR-Buildings-build.git'
const FALLBACK_IDENTITY = {
    'user.name': 'AR Buildings Build',
    'user.email': 'build@local',
}

const PUSH_HELP = `Не удалось запушить в build-репозиторий. Проверь:
  - права: писать может только владелец или участник репозитория;
  - HTTPS: авторизуйся через Git Credential Manager (Windows предложит сам),
    gh auth login или personal access token;
  - SSH: ключ добавлен в GitHub (проверка: ssh -T git@github.com), тогда запусти
    с --remote git@github.com:NXII-Y/AR-Buildings-build.git;
  - другой репозиторий: --remote <url> или переменная DIST_REMOTE.`

const args = parseArgs(process.argv.slice(2))
const dryRun = Boolean(args['dry-run'])

if (args.remote === true) {
    console.error('Ошибка: --remote требует URL: npm run deploy -- --remote <url>')
    process.exit(1)
}

// Приоритет: --remote > DIST_REMOTE > значение по умолчанию.
const REMOTE = args.remote || process.env.DIST_REMOTE || DEFAULT_REMOTE

function git(cmdArgs, options = {}) {
    const result = spawnSync('git', ['-C', DIST, ...cmdArgs], {
        encoding: 'utf8',
        ...options,
    })
    if (result.error?.code === 'ENOENT') {
        throw new Error('git не найден в PATH — установи Git и повтори')
    }
    if (result.error) throw result.error
    if (result.status !== 0) {
        const stderr = (result.stderr || '').trim()
        throw new Error(`git ${cmdArgs.join(' ')}: код ${result.status}${stderr ? `\n${stderr}` : ''}`)
    }
    return (result.stdout || '').trim()
}

function tryGit(cmdArgs) {
    try {
        return git(cmdArgs)
    } catch {
        return ''
    }
}

function checkBuild() {
    if (!existsSync(DIST)) {
        throw new Error('dist/ не найдена — сначала выполни npm run build')
    }
    const missing = ['index.html', 'external/xr/xr.js'].filter(
        (rel) => !existsSync(join(DIST, rel))
    )
    const assets = join(DIST, 'assets')
    const hasBundle = existsSync(assets) && readdirSync(assets).some((file) => file.endsWith('.js'))
    if (!hasBundle) missing.push('assets/*.js')
    if (missing.length) {
        throw new Error(`dist/ неполная (нет: ${missing.join(', ')}) — собери заново: npm run build`)
    }
}

function ensureRepo() {
    if (!existsSync(join(DIST, '.git'))) {
        console.log('[git] в dist/ нет репозитория — инициализирую')
        git(['init'])
        // Явная main: флаг git init -b есть не во всех версиях git.
        git(['symbolic-ref', 'HEAD', `refs/heads/${BRANCH}`])
    }
    const origin = tryGit(['remote', 'get-url', 'origin'])
    if (!origin) {
        git(['remote', 'add', 'origin', REMOTE])
        console.log(`[git] origin → ${REMOTE}`)
        return
    }
    if (args.remote && origin !== args.remote) {
        console.warn(`[git] origin уже был ${origin} — меняю на ${args.remote}`)
        git(['remote', 'set-url', 'origin', args.remote])
        return
    }
    console.log(`[git] использую origin: ${origin}`)
}

function ensureIdentity() {
    for (const [key, fallback] of Object.entries(FALLBACK_IDENTITY)) {
        if (tryGit(['config', '--get', key])) continue
        git(['config', key, fallback])
        console.log(`[git] ${key} не настроен — ставлю локально: ${fallback}`)
    }
}

function snapshot() {
    // autocrlf=false: на Windows глобальные настройки CRLF не должны менять
    // байты снимка, который раздаёт GitHub Pages.
    git(['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', 'add', '-A'])
    const tree = git(['write-tree'])
    const commit = git(['commit-tree', tree, '-m', `build: ${new Date().toISOString()}`])
    git(['update-ref', `refs/heads/${BRANCH}`, commit])
    return commit
}

function cleanup() {
    try {
        // Старый origin/main всё ещё держит прошлый билд — переводим его на
        // текущий снимок, иначе gc не сможет удалить старые объекты.
        const tracking = `refs/remotes/origin/${BRANCH}`
        if (tryGit(['rev-parse', '--verify', tracking])) {
            git(['update-ref', tracking, `refs/heads/${BRANCH}`])
        }
        git(['reflog', 'expire', '--expire=now', '--all'])
        git(['gc', '--prune=now', '--quiet'])
        console.log('[git] локальная история очищена: остался один снимок')
    } catch (err) {
        // На Windows gc может не пройти из-за локов (антивирус, vite preview) —
        // это не повод ронять деплой.
        console.warn(`[git] локальная очистка не удалась (не критично): ${err.message}`)
    }
}

function push() {
    console.log(`[git] push --force origin ${BRANCH}...`)
    const result = spawnSync('git', ['-C', DIST, 'push', '--force', 'origin', BRANCH], {
        stdio: 'inherit',
    })
    if (result.error?.code === 'ENOENT') {
        throw new Error('git не найден в PATH — установи Git и повтори')
    }
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(PUSH_HELP)
}

function dirSize(dir) {
    let total = 0
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.git') continue
        const full = join(dir, entry.name)
        if (entry.isDirectory()) total += dirSize(full)
        else if (entry.isFile()) total += statSync(full).size
    }
    return total
}

function main() {
    checkBuild()
    ensureRepo()
    ensureIdentity()

    const commit = snapshot()
    const size = dirSize(DIST)
    console.log(`[git] снимок ${commit.slice(0, 7)}: ${(size / 1024 / 1024).toFixed(1)} МБ`)

    if (dryRun) {
        console.log(
            `[dry-run] push пропущен: ${tryGit(['remote', 'get-url', 'origin'])} → ${BRANCH}`
        )
        return
    }

    // Сначала push: если не хватает прав или ключа, локальная история
    // останется нетронутой и деплой можно просто повторить.
    push()
    cleanup()
    console.log(
        `\nГотово! В ${BRANCH} теперь один коммит ${commit.slice(0, 7)}; ` +
        'GitHub Pages обновится через минуту-другую.'
    )
}

try {
    main()
} catch (err) {
    console.error(`\nОшибка: ${err.message}`)
    process.exit(1)
}
