import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const dist = new URL('../dist/', import.meta.url)
const read = file => readFileSync(new URL(file, dist))
const json = file => JSON.parse(read(file).toString('utf8'))
const registry = json('config/models.json')
const calendar = json('config/calendar.json')
const key = calendar.activeMarker || Object.keys(registry)[0]
const target = json(`image-targets/${encodeURIComponent(key)}.json`)
const models = registry[key]
const pngSignature = '89504e470d0a1a0a'

assert.ok(Array.isArray(models) && models.length, 'Нет модели для активного маркера.')
assert.equal(target.name, key)
assert.equal(read(target.imagePath).subarray(0, 8).toString('hex'), pngSignature)
const crop = read(`image-targets/${encodeURIComponent(target.resources.croppedImage)}`)
assert.equal(crop.subarray(0, 8).toString('hex'), pngSignature)
assert.equal(crop.readUInt32BE(16), target.properties.width)
assert.equal(crop.readUInt32BE(20), target.properties.height)
for (const model of models) assert.equal(read(model.url).subarray(0, 4).toString(), 'glTF')

for (const file of ['xr.js', 'xr-slam.js', 'resources/media-worker.js', 'LICENSE']) {
    assert.ok(read(`external/xr/${file}`).length)
}
assert.match(read('index.html').toString('utf8'), /external\/xr\/xr\.js/)
assert.ok(readdirSync(new URL('assets/', dist)).some(file => file.endsWith('.js')))
console.log('Готовая сборка содержит движок, приложение, конфигурацию, маркер, рисунок и модель.')
