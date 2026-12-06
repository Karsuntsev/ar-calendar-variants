import {copyFileSync,existsSync,mkdirSync,realpathSync,readdirSync,statSync} from 'node:fs'
import {extname,isAbsolute,join,relative,sep} from 'node:path'

// Only declared files from this building's inbox folder are published.
// Render/PDF files belong in assets/, so the top-level marker stays unambiguous.
export const copyBuildingAssets = (info, buildingDir, name, paths, del) => {
    const folder=join(paths.publicDir,'project-assets',name)
    const kept=new Set()
    const next=info?{...info}:null
    for(const [key,stem,extensions] of [
        ['image','render',['.png','.jpg','.jpeg','.webp']],
        ['document','presentation',['.pdf']],
        ['markerImage','marker',['.png','.jpg','.jpeg','.webp']],
    ]) {
        if(!next?.[key])continue
        const rel=next[key]
        if(key==='image' && rel.startsWith(`info/${name}/`))continue
        if(isAbsolute(rel)||rel.includes('\\')||rel.split('/').some(p=>p==='..'||!p)||/^[a-z]+:/i.test(rel))throw Error(`info.json: ${key} должен быть относительным путём внутри объекта`)
        const source=realpathSync(join(buildingDir,rel))
        const inside=relative(realpathSync(buildingDir),source)
        if(inside==='..'||inside.startsWith('..'+sep)||isAbsolute(inside)||!statSync(source).isFile())throw Error(`info.json: файл ${key} находится вне папки объекта`)
        const ext=extname(source).toLowerCase()
        if(!extensions.includes(ext))throw Error(`info.json: неподдерживаемый формат ${key}`)
        mkdirSync(folder,{recursive:true})
        const file=stem+ext
        copyFileSync(source,join(folder,file))
        kept.add(file)
        next[key]=`project-assets/${name}/${file}`
    }
    if(existsSync(folder))for(const file of readdirSync(folder))if(!kept.has(file))del(`project-assets/${name}/${file}`)
    return next
}
