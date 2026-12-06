import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { selectedEditions } from './editions.mjs'

const root = dirname(fileURLToPath(import.meta.url))
const names = selectedEditions(root, process.argv[3])
const tool = process.argv[2] === 'test' ? 'vitest/vitest.mjs' : 'typescript/bin/tsc'

function run(args) {
    const result = spawnSync(process.execPath, [join(root, 'node_modules', tool), ...args], { cwd: root, stdio: 'inherit' })
    if (result.error) throw result.error
    if (result.status !== 0) process.exit(result.status ?? 1)
}

if (process.argv[2] === 'test') {
    run(['run', '--dir', 'tests'])
    names.forEach(name => run(['run', '--root', join('source', name)]))
} else {
    names.forEach(name => run(['-p', join('source', name)]))
}
