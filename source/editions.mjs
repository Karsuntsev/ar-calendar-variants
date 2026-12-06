import { existsSync } from 'node:fs'
import { join } from 'node:path'

const names = ['unified']

export function selectedEditions(root, requested) {
    if (requested && !names.includes(requested)) throw new Error('Choose unified.')
    const present = names.filter(name => existsSync(join(root, 'source', name, 'index.html')))
    if (!present.length || (requested && !present.includes(requested))) {
        throw new Error('No matching edition source is available.')
    }
    return requested ? [requested] : present
}
