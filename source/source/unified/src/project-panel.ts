import {injectStyles} from './ui-styles.js'
import {icon} from './icons.js'
import {readPreferences,savePreferences,DEFAULT_PREFERENCES} from './app-preferences.js'
import type {AppPreferences,RenderQuality} from './app-preferences.js'
import type {Buildings,ModelRegistry} from './types.js'
import type { CastStatus } from './cast-protocol.js'

const CSS=`
.project-sheet {position:fixed;inset:0;z-index:180;pointer-events:none;font-family:var(--ui-font)}
.project-sheet[hidden]{display:none}
.project-sheet__backdrop{position:absolute;inset:0;border:0;background:transparent;padding:0;pointer-events:auto}
.project-sheet__paper{position:absolute;right:0;top:0;bottom:0;width:min(420px,94vw);background:#fff;color:#141414;pointer-events:auto;display:flex;flex-direction:column;box-shadow:-1px 0 0 #ddd;transform:translateX(100%);transition:transform .32s cubic-bezier(.4,0,.2,1);box-sizing:border-box}
.project-sheet.is-open .project-sheet__paper{transform:none}
.project-sheet__header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:calc(18px + env(safe-area-inset-top,0px)) 24px 16px;border-bottom:1px solid #e6e4e6;flex:0 0 auto}
.project-sheet__header h2{font-size:18px;font-weight:500;margin:0}
.project-sheet__close{width:40px;height:40px;border:0;padding:8px;background:transparent;color:inherit;cursor:pointer;display:grid;place-items:center}
.project-sheet__body{padding:24px 24px calc(28px + env(safe-area-inset-bottom,0px));overflow-y:auto;overscroll-behavior:contain;touch-action:pan-y;flex:1;min-height:0;scrollbar-width:thin;font-size:14px;line-height:1.55}
.project-sheet h3{font-size:22px;line-height:1.25;font-weight:500;margin:22px 0 8px;overflow-wrap:anywhere}
.project-sheet p{margin:10px 0;white-space:pre-line}
.project-sheet__muted{color:#777;font-size:12px}
.project-sheet__render{display:block;width:100%;max-height:260px;object-fit:contain;margin:20px 0;background:#f8f8f8}
.project-sheet__facts{margin:20px 0}
.project-sheet__facts div{padding:12px 0;border-top:1px solid #e6e4e6}
.project-sheet__facts dt{font-size:12px;color:#777;margin-bottom:3px}
.project-sheet__facts dd{margin:0;font-size:15px}
.project-sheet label{display:block;color:#777;font-size:12px}
.project-sheet select{display:block;width:100%;min-height:44px;border:1px solid #dedcdf;border-radius:3px;padding:9px 10px;margin:7px 0 16px;background:#fff;color:#141414;font:inherit;box-sizing:border-box}
.project-sheet__action{display:flex;align-items:center;justify-content:space-between;width:100%;box-sizing:border-box;min-height:44px;margin:12px 0;padding:11px 12px;color:#141414;background:#f5f4f5;border:0;border-radius:3px;font:inherit;text-decoration:none;cursor:pointer;text-align:left}
.project-sheet__row{padding:18px 0;border-top:1px solid #e6e4e6}
.project-sheet__row label{display:flex;align-items:center;gap:12px;color:#141414;font-size:14px;cursor:pointer}
.project-sheet input[type=checkbox]{width:18px;height:18px;accent-color:#141414}
.project-sheet :focus-visible{outline:2px solid #777;outline-offset:3px}
.project-sheet__status{font-size:12px;color:#777;min-height:19px}
.project-sheet__cast-code{width:100%;min-height:44px;border:1px solid #dedcdf;border-radius:3px;padding:9px 10px;margin:7px 0;background:#fff;color:#141414;font:inherit;font-size:20px;letter-spacing:4px}
.project-sheet__cast-address{overflow-wrap:anywhere;font-size:12px}
.project-sheet__cast-controls{display:flex;gap:8px}
.project-sheet__cast-controls .project-sheet__action{justify-content:center}
.project-sheet__cast-controls button:disabled{opacity:.45;cursor:default}
@media(prefers-reduced-motion:reduce){.project-sheet__paper{transition:none}}
`

interface CastPanelActions {
    getStatus: () => CastStatus
    connect: (code: string) => Promise<void>
    disconnect: () => Promise<void>
}

// Инструменты калибровки привязки по генплану (только dev-сервер): открытие
// редактора для выбранного объекта и возврат привязки из сборки.
interface AnchorTools {
    calibrate: (projectId: string) => void
    reset: (projectId: string) => Promise<{ ok: boolean; error?: string }>
}

export const createProjectPanel=({buildings,registry,onPreferenceChange,onClose,cast,anchorTools}:{buildings:Buildings;registry:ModelRegistry;onPreferenceChange:(value:AppPreferences)=>void;onClose:()=>void;cast?:CastPanelActions;anchorTools?:AnchorTools})=>{
    injectStyles('project-panel',CSS)
    let mode:'info'|'settings'|null=null
    const requested=new URLSearchParams(location.search).get('object')
    let selected:string|null=requested&&Object.hasOwn(registry,requested)?requested:null
    let preferences=readPreferences()
    let focusBefore:HTMLElement|null=null
    let closeTimer:ReturnType<typeof setTimeout>|null=null
    let castCode = ''
    let castBusy = false
    let castElements: { status: HTMLParagraphElement; address: HTMLAnchorElement; code: HTMLInputElement; connect: HTMLButtonElement; disconnect: HTMLButtonElement } | null = null
    const root=document.createElement('div');root.className='project-sheet';root.hidden=true
    const backdrop=document.createElement('button');backdrop.type='button';backdrop.className='project-sheet__backdrop';backdrop.tabIndex=-1;backdrop.setAttribute('aria-label','Закрыть панель')
    const paper=document.createElement('section');paper.className='project-sheet__paper';paper.id='project-sheet';paper.setAttribute('role','dialog');paper.setAttribute('aria-modal','true');paper.setAttribute('aria-labelledby','project-sheet-title')
    const header=document.createElement('div');header.className='project-sheet__header'
    const heading=document.createElement('h2');heading.id='project-sheet-title'
    const closeButton=document.createElement('button');closeButton.type='button';closeButton.className='project-sheet__close';closeButton.setAttribute('aria-label','Закрыть');closeButton.innerHTML=icon('close',{size:22})
    header.append(heading,closeButton)
    const body=document.createElement('div');body.className='project-sheet__body'
    paper.append(header,body);root.append(backdrop,paper);document.body.append(root)
    const text=(tag:string,value:string,className='')=>{const el=document.createElement(tag);el.textContent=value;el.className=className;return el}
    const asset=(value:string|undefined)=>{
        if(!value||value.startsWith('/')||/^[a-z]+:/i.test(value))return null
        try{const base=new URL(import.meta.env.BASE_URL,location.href),url=new URL(value,base);return url.origin===base.origin&&url.pathname.startsWith(base.pathname)?url.href:null}catch{return null}
    }
    const action=(label:string,href:string)=>{const a=document.createElement('a');a.className='project-sheet__action';a.textContent=label+' ↗';a.href=href;a.target='_blank';a.rel='noopener noreferrer';body.append(a);return a}
    const projectSelect=()=>{
        const label=text('label','Объект');label.setAttribute('for','project-sheet-project')
        const select=document.createElement('select');select.id='project-sheet-project'
        const empty=new Option('Выберите объект', '');select.add(empty)
        Object.keys(registry).sort((a,b)=>(buildings[a]?.name||a).localeCompare(buildings[b]?.name||b,'ru')).forEach(key=>select.add(new Option(buildings[key]?.name||key,key)))
        select.value=selected||''
        select.addEventListener('change',()=>{selected=select.value||null;render();body.querySelector<HTMLSelectElement>('#project-sheet-project')?.focus()})
        body.append(label,select)
    }
    const renderInfo=()=>{
        projectSelect()
        if(!selected){body.append(text('p','Наведите камеру на генплан или выберите объект, чтобы посмотреть сведения.','project-sheet__muted'));return}
        const info=buildings[selected]
        body.append(text('h3',info?.name||selected))
        if(info?.address)body.append(text('p',info.address,'project-sheet__muted'))
        const image=asset(info?.image)
        if(image){const img=document.createElement('img');img.className='project-sheet__render';img.src=image;img.alt='Рендер — '+(info?.name||selected);img.loading='lazy';img.addEventListener('error',()=>{img.replaceWith(text('p','Рендер не удалось загрузить.','project-sheet__muted'))},{once:true});body.append(img)}
        if(info?.description)body.append(text('p',info.description))
        if(info?.facts?.length){const facts=document.createElement('dl');facts.className='project-sheet__facts';info.facts.forEach(fact=>{const row=document.createElement('div');row.append(text('dt',fact.label),text('dd',fact.value));facts.append(row)});body.append(facts)}
        const pdf=asset(info?.document);if(pdf)action('Открыть презентацию PDF',pdf)
        const marker=asset(info?.markerImage);if(marker)action('Открыть генплан-маркер',marker)
        if(!image&&!pdf&&!info?.description&&!info?.facts?.length)body.append(text('p','Подробные материалы этого объекта пока не добавлены.','project-sheet__muted'))
        if(info?.version)body.append(text('p',info.version,'project-sheet__muted'))
    }
    const update=()=>{
        const stored=savePreferences(preferences)
        onPreferenceChange({...preferences})
        const status=body.querySelector('.project-sheet__status')
        if(status)status.textContent=stored?'Сохранено на этом устройстве.':'Применено. Браузер не разрешил сохранить настройки.'
    }
    const refreshCast = () => {
        if (mode !== 'settings' || !castElements) return
        const state = cast?.getStatus()
        const elements = castElements
        elements.status.textContent = state?.message || 'Общий экран доступен в локальной сети'
        elements.address.hidden = !state?.screenUrl
        if (state?.screenUrl) { elements.address.href = state.screenUrl; elements.address.textContent = state.screenUrl }
        elements.code.disabled = castBusy || !state?.available || !!state.connected
        elements.connect.disabled = castBusy || !state?.available || !!state.connected || !/^\d{6}$/.test(elements.code.value)
        elements.connect.hidden = !!state?.connected
        elements.disconnect.hidden = !state?.connected
        elements.disconnect.disabled = castBusy
    }
    const renderCast = () => {
        const section = document.createElement('section')
        section.className = 'project-sheet__row'
        section.setAttribute('aria-label', 'Общий экран')
        section.append(text('h3', 'Общий экран'), text('p', 'Откройте адрес на телевизоре, ПК или проекторе в той же локальной сети. Введите здесь код с экрана.', 'project-sheet__muted'))
        const address = text('a', '', 'project-sheet__action project-sheet__cast-address') as HTMLAnchorElement
        address.target = '_blank'; address.rel = 'noopener noreferrer'; address.hidden = true
        const label = text('label', 'Код с общего экрана') as HTMLLabelElement
        const code = document.createElement('input')
        code.id = 'project-sheet-cast-code'; code.className = 'project-sheet__cast-code'
        code.type = 'text'; code.inputMode = 'numeric'; code.maxLength = 6; code.pattern = '[0-9]{6}'
        code.autocomplete = 'off'; code.spellcheck = false; code.placeholder = '000000'; code.value = castCode
        label.htmlFor = code.id
        code.addEventListener('input', () => { code.value = code.value.replace(/\D/g, '').slice(0, 6); castCode = code.value; refreshCast() })
        const controls = document.createElement('div'); controls.className = 'project-sheet__cast-controls'
        const connect = text('button', 'Подключить', 'project-sheet__action') as HTMLButtonElement
        const disconnect = text('button', 'Отключить', 'project-sheet__action') as HTMLButtonElement
        connect.type = 'button'; disconnect.type = 'button'
        connect.addEventListener('click', async () => {
            if (!cast || castBusy) return
            castBusy = true; refreshCast()
            try { await cast.connect(code.value) } catch { /* Status belongs to the controller. */ }
            finally { castBusy = false; refreshCast() }
        })
        disconnect.addEventListener('click', async () => {
            if (!cast || castBusy) return
            castBusy = true; refreshCast()
            try { await cast.disconnect() } catch { /* Local disconnect stays usable offline. */ }
            finally { castBusy = false; refreshCast() }
        })
        code.addEventListener('keydown', event => { if (event.key === 'Enter' && !connect.disabled) { event.preventDefault(); connect.click() } })
        const status = text('p', '', 'project-sheet__muted') as HTMLParagraphElement
        status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite')
        controls.append(connect, disconnect); section.append(address, label, code, controls, status); body.append(section)
        castElements = { status, address, code, connect, disconnect }
        refreshCast()
    }
    const renderSettings=()=>{
        body.append(text('p','Настройки применяются сразу и сохраняются на этом устройстве.','project-sheet__muted'))
        const qualityLabel=text('label','Качество изображения');qualityLabel.setAttribute('for','project-sheet-quality')
        const quality=document.createElement('select');quality.id='project-sheet-quality'
        for(const [key,label] of [['economy','Экономное'],['standard','Стандартное'],['high','Высокое']])quality.add(new Option(label,key))
        quality.value=preferences.quality
        quality.addEventListener('change',()=>{preferences.quality=quality.value as RenderQuality;update()})
        body.append(qualityLabel,quality,text('p','Влияет на разрешение кадра. Геометрия и текстуры модели сохраняются.','project-sheet__muted'))
        const row=document.createElement('div');row.className='project-sheet__row'
        const hint=document.createElement('input');hint.type='checkbox';hint.checked=preferences.scanHint;hint.id='project-sheet-hint'
        const label=document.createElement('label');label.htmlFor=hint.id;label.append(hint,document.createTextNode('Подсказка наведения на генплан'));row.append(label);body.append(row)
        hint.addEventListener('change',()=>{preferences.scanHint=hint.checked;update()})
        const status=text('p','','project-sheet__status');status.setAttribute('role','status');body.append(status)
        // Калибровка привязки по генплану — только на dev-сервере (anchorTools).
        // Локальные привязки браузера не используются: правки редактора пишутся
        // в проект, сброс возвращает значения из сборки. Проверка
        // import.meta.env.DEV статическая: в собранном бандле блока нет.
        if(import.meta.env.DEV&&anchorTools){
            const section=document.createElement('section');section.className='project-sheet__row'
            section.append(text('p','Привязка · '+(selected?(buildings[selected]?.name||selected):'объект не выбран'),'project-sheet__muted'))
            if(selected){
                const projectId=selected
                const calibrate=text('button','Подогнать модель к генплану','project-sheet__action') as HTMLButtonElement
                calibrate.type='button';calibrate.addEventListener('click',()=>anchorTools.calibrate(projectId))
                section.append(calibrate)
                section.append(text('p','Откроется вид сверху: подгоните модель к генплану движением, поворотом, масштабом или по двум точкам. Изменения сохраняются в inbox и public через dev-сервер.','project-sheet__muted'))
                const resetAnchor=text('button','Вернуть привязку из сборки','project-sheet__action') as HTMLButtonElement
                resetAnchor.type='button'
                resetAnchor.addEventListener('click',async()=>{
                    resetAnchor.disabled=true;status.textContent=''
                    try{
                        const result=await anchorTools.reset(projectId)
                        if(!result.ok){if(result.error)status.textContent=result.error;resetAnchor.disabled=false}
                    }catch{status.textContent='Не удалось вернуть привязку из сборки.';resetAnchor.disabled=false}
                })
                section.append(resetAnchor)
                section.append(text('p','Значения выравнивания заменятся на сохранённые в последней сборке (dist/config/models.json). Страница перезагрузится.','project-sheet__muted'))
            }else section.append(text('p','Для калибровки сначала выберите объект через кнопку информации или наведите камеру на его генплан.','project-sheet__muted'))
            body.append(section)
        }
        const reset=text('button','Сбросить настройки отображения','project-sheet__action') as HTMLButtonElement;reset.type='button';reset.addEventListener('click',()=>{preferences={...DEFAULT_PREFERENCES};render();update()});body.append(reset)
        renderCast()
    }
    const render=()=>{castElements=null;body.replaceChildren();heading.textContent=mode==='settings'?'Настройки':'Информация об объекте';mode==='settings'?renderSettings():renderInfo()}
    const close=()=>{
        if(!mode)return
        mode=null;paper.inert=true;root.classList.remove('is-open');onClose();focusBefore?.focus()
        closeTimer=setTimeout(()=>{if(!mode)root.hidden=true},340)
    }
    const open=(next:'info'|'settings')=>{
        if(mode===next){close();return}
        if(closeTimer)clearTimeout(closeTimer)
        focusBefore=document.activeElement as HTMLElement
        mode=next;render();root.hidden=false;paper.inert=false
        requestAnimationFrame(()=>{if(mode===next){root.classList.add('is-open');closeButton.focus()}})
    }
    closeButton.addEventListener('click',close);backdrop.addEventListener('click',close)
    const keydown=(event:KeyboardEvent)=>{
        if(!mode)return
        if(event.key==='Escape'){event.preventDefault();close();return}
        if(event.key!=='Tab')return
        const targets=Array.from(paper.querySelectorAll<HTMLElement>('button:not(:disabled),select,a[href],input:not(:disabled)'))
        const first=targets[0],last=targets[targets.length-1]
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus()}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus()}
    }
    root.addEventListener('keydown',keydown)
    return {open,close,refreshCast,getMode:()=>mode,getPreferences:()=>({...preferences}),setProject:(key:string)=>{selected=key;if(mode==='info')render()},destroy:()=>{if(closeTimer)clearTimeout(closeTimer);root.remove()}}
}
