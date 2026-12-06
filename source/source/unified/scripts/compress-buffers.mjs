// Optional transport compression, without quantizing attributes or simplifying.
// Reopen the result and require identical attribute/image bytes and triangle
// indices up to the cyclic rotations allowed by the meshopt triangle codec.
import fs from 'node:fs'
import crypto from 'node:crypto'
import {NodeIO} from '@gltf-transform/core'
import {ALL_EXTENSIONS,EXTMeshoptCompression} from '@gltf-transform/extensions'
import {MeshoptEncoder,MeshoptDecoder} from 'meshoptimizer'

const [source,target]=process.argv.slice(2)
if(!source||!target||source===target)throw Error('node scripts/compress-buffers.mjs input.glb output.glb — use separate files')
await Promise.all([MeshoptEncoder.ready,MeshoptDecoder.ready])
const io=new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({'meshopt.encoder':MeshoptEncoder,'meshopt.decoder':MeshoptDecoder})
const doc=await io.read(source)
const hash=b=>crypto.createHash('sha256').update(b).digest('hex')
const attributes=d=>d.getRoot().listMeshes().map(m=>m.listPrimitives().map(p=>({
    mode:p.getMode(),
    data:p.listSemantics().sort().map(key=>{const a=p.getAttribute(key),v=a.getArray();return {key,count:a.getCount(),normalized:a.getNormalized(),hash:hash(Buffer.from(v.buffer,v.byteOffset,v.byteLength))}}),
    indices:Array.from(p.getIndices()?.getArray()||[]),
})))
const before=attributes(doc)
const textures=doc.getRoot().listTextures().map(t=>hash(t.getImage()))
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({method:EXTMeshoptCompression.EncoderMethod.QUANTIZE})
await io.write(target,doc)
const decoded=await io.read(target)
const after=attributes(decoded)
if(before.length!==after.length)throw Error('Mesh count changed')
let triangles=0
before.forEach((mesh,mi)=>mesh.forEach((p,pi)=>{
    const other=after[mi][pi]
    if(p.mode!==other.mode||JSON.stringify(p.data)!==JSON.stringify(other.data)||p.indices.length!==other.indices.length)throw Error('Attribute bytes changed during compression')
    if(p.mode!==4)throw Error('Validator currently expects triangle primitives')
    for(let i=0;i<p.indices.length;i+=3){
        const a=p.indices.slice(i,i+3),b=other.indices.slice(i,i+3)
        if(![0,1,2].some(k=>a.every((v,j)=>v===b[(j+k)%3])))throw Error('Triangle topology or winding changed')
        triangles++
    }
}))
if(JSON.stringify(textures)!==JSON.stringify(decoded.getRoot().listTextures().map(t=>hash(t.getImage()))))throw Error('Texture bytes changed')
console.log(JSON.stringify({ok:true,before:fs.statSync(source).size,after:fs.statSync(target).size,attributeBytesIdentical:true,textureBytesIdentical:true,triangles,triangleWindingPreserved:true}))
