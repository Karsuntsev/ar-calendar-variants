import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { selectedEditions } from './editions.mjs'

const root = dirname(fileURLToPath(import.meta.url))
const requested = process.argv[2]
const names = selectedEditions(root, requested)
const content = await realpath(process.argv[3] ? resolve(process.argv[3]) : join(root, '..', 'site', 'ar'))
const contentFiles = ['config', 'content', 'image-targets', 'models', 'print']
if (content) await readFile(join(content, 'config', 'months.json'))
const output = join(root, 'dist')
await mkdir(output, { recursive: true })
if (relative(root, await realpath(output)) !== 'dist') throw new Error('Build output must be inside runtime/dist.')
if (content && (content === output || content.startsWith(output + sep))) {
    throw new Error('Use an existing site outside runtime/dist as the content source.')
}

for (const name of names) {
    const source = join(root, 'source', name)
    const site = join(output, name)
    await mkdir(site, { recursive: true })
    if (await realpath(site) !== resolve(site)) throw new Error('Build output must be inside runtime/dist.')

    const publicFiles = join(source, 'public')
    const paper = join(publicFiles, 'calendar-paper.js')
    const paperHash = createHash('sha256').update(await readFile(paper)).digest('hex').slice(0, 12)
    const paperModule = `calendar-paper-${paperHash}.js`
    await build({
        configFile: false,
        root: source,
        base: './',
        publicDir: false,
        define: { 'import.meta.env.VITE_CALENDAR_PAPER_MODULE': JSON.stringify(paperModule) },
        build: { outDir: site, emptyOutDir: true },
    })
    await Promise.all([
        cp(publicFiles, site, { recursive: true }),
        cp(join(root, 'static'), site, { recursive: true }),
        cp(paper, join(site, paperModule)),
        writeFile(join(site, '.nojekyll'), ''),
    ])
    if (content) {
        for (const directory of contentFiles) {
            await cp(join(content, directory), join(site, directory), { recursive: true })
        }
    }
    console.log(`Built ${name} into dist/${name}`)
}
