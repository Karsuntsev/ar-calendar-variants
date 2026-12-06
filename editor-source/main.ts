import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { applyAnchorTransform } from './apply-anchor-transform.js'
import { deriveMarkerCropFrame, type MarkerTargetMetadata } from './marker-plan-frame.js'
import type { CalendarPlacement, CalendarSettings } from '../calendar-settings.js'
import type { ModelAnchor, ModelOption } from './types.js'
import './editor.css'

interface MonthCard {
    month: number
    title: string
    building: string
    demo: boolean
}

const form = document.querySelector<HTMLFormElement>('#settings')!
const materials = document.querySelector<HTMLFormElement>('#materials')!
const status = document.querySelector<HTMLElement>('#status')!
const save = document.querySelector<HTMLButtonElement>('#save')!
const modelCanvas = document.querySelector<HTMLCanvasElement>('#scene')!
const paperImage = document.querySelector<HTMLImageElement>('#paper')!
const monthSelector = document.querySelector<HTMLSelectElement>('#month')!
const viewerInput = document.querySelector<HTMLInputElement>('#viewer-url')!
const printLink = document.querySelector<HTMLAnchorElement>('#print-link')!
const viewerLink = document.querySelector<HTMLAnchorElement>('#viewer-link')!
const editionTitle = document.querySelector<HTMLElement>('#edition')!
const monthState = document.querySelector<HTMLElement>('#month-state')!
const fields = (name: string) => form.elements.namedItem(name) as HTMLInputElement
const site = new URL('../', location.href)
let dirty = false
let busy = false
let monthKey = ''

const message = (text: string, error = false) => {
    status.textContent = text
    status.toggleAttribute('data-error', error)
}

async function requestJson<T>(url: URL | string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, { cache: 'no-store', ...init })
    const result = await response.json().catch(() => null)
    if (!response.ok || !result) throw new Error(result?.error || 'Проверьте доступ и материалы редактора.')
    return result
}

const editUrl = (route: string) => './' + route + '?month=' + monthKey

function showLinks() {
    const stamp = new URLSearchParams({ month: monthKey })
    const entered = viewerInput.value.trim()
    viewerInput.setCustomValidity('')
    if (entered) {
        try {
            const publicBase = new URL(entered)
            if (publicBase.protocol !== 'https:' || publicBase.username || publicBase.password) throw new Error()
            stamp.set('ar', publicBase.href)
            sessionStorage.setItem('calendar-editor-viewer', entered)
        } catch { viewerInput.setCustomValidity('Введите публичный HTTPS-адрес AR-приложения.') }
    } else sessionStorage.removeItem('calendar-editor-viewer')
    printLink.href = new URL('print/?' + stamp, site).href
    viewerLink.href = new URL('?month=' + monthKey, site).href
}

viewerInput.addEventListener('input', showLinks)
printLink.addEventListener('click', event => { if (!viewerInput.reportValidity()) event.preventDefault() })
window.addEventListener('beforeunload', event => {
    if (dirty || busy) event.preventDefault()
})

function assignPlacement(anchor: ModelAnchor) {
    const numbers = {
        x: anchor.offset?.[0] ?? 0, y: anchor.offset?.[1] ?? 0, lift: anchor.lift ?? 0,
        scaleFactor: anchor.scaleFactor ?? 1, tiltX: anchor.tiltX ?? 90,
        rotationY: anchor.rotationY ?? 0, rollZ: anchor.rollZ ?? 0,
    }
    for (const [field, value] of Object.entries(numbers)) fields(field).value = String(value)
}

function readPlacement(modelId: string): CalendarPlacement {
    const numeric = (name: string) => Number(fields(name).value)
    return { modelId, tiltX: numeric('tiltX'), rotationY: numeric('rotationY'), rollZ: numeric('rollZ'),
        lift: numeric('lift'), offset: [numeric('x'), numeric('y')], scaleFactor: numeric('scaleFactor') }
}

const uploadButton = materials.querySelector<HTMLButtonElement>('button')!
uploadButton.disabled = true
materials.addEventListener('submit', async event => {
    event.preventDefault()
    if (busy) return
    if (dirty && !window.confirm('Сбросить несохранённые изменения и импортировать материалы?')) return
    const entries = new FormData(materials)
    const upload = new FormData()
    for (const key of ['image', 'model']) {
        const file = entries.get(key)
        if (file instanceof File && file.size > 0) upload.append(key, file)
    }
    if (![...upload.keys()].length) { message('Выберите рисунок, модель или оба файла.'); return }
    busy = true
    uploadButton.disabled = true
    save.disabled = true
    monthSelector.disabled = true
    message('Импортирую материалы выбранного месяца…')
    try {
        await requestJson(editUrl('import'), { method: 'POST', body: upload })
        dirty = false
        busy = false
        location.reload()
    } catch (error) {
        message((error as Error).message, true)
        busy = false
        uploadButton.disabled = false
        save.disabled = false
        monthSelector.disabled = false
    }
})

function setupModelView(image: HTMLImageElement, metadata: MarkerTargetMetadata, model: ModelOption) {
    const view = document.querySelector<HTMLElement>('#model-view')!
    const frame = deriveMarkerCropFrame(metadata)
    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#dce1db')
    const renderer = new THREE.WebGLRenderer({ canvas: modelCanvas, antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    const camera = new THREE.PerspectiveCamera(32, 1, 0.01, 30)
    const paperTexture = new THREE.Texture(image)
    paperTexture.colorSpace = THREE.SRGBColorSpace
    paperTexture.needsUpdate = true
    const marker = new THREE.Mesh(new THREE.PlaneGeometry(frame.width, frame.height),
        new THREE.MeshBasicMaterial({ map: paperTexture, toneMapped: false }))
    marker.rotation.z = frame.rotationRadians
    marker.position.z = -0.003
    scene.add(marker, new THREE.HemisphereLight('#fff8eb', '#8e9ca4', 2.2))
    const light = new THREE.DirectionalLight('#fff4e5', 2.4)
    light.position.set(-2, 3, 5)
    scene.add(light)
    const render = () => {
        const { width, height } = view.getBoundingClientRect()
        if (width <= 0 || height <= 0) return
        camera.aspect = width / height
        camera.position.set(0, 0, Math.max(2.15, 2.15 / camera.aspect))
        camera.updateProjectionMatrix()
        renderer.setSize(width, height, false)
        renderer.render(scene, camera)
    }
    const observer = new ResizeObserver(render)
    observer.observe(view)
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
    let activeModel: THREE.Group | undefined
    let latestAnchor = model.anchor
    const loaded = loader.loadAsync(new URL(model.url, site).href).then(gltf => {
        activeModel = gltf.scene
        scene.add(activeModel)
        applyAnchorTransform(activeModel, latestAnchor, model.assembly?.pivot)
        render()
    })
    return { loaded, update(anchor: ModelAnchor) {
        latestAnchor = anchor
        if (activeModel) applyAnchorTransform(activeModel, anchor, model.assembly?.pivot)
        render()
    } }
}

async function main() {
    const { months, edition } = await requestJson<{ months: Record<string, MonthCard>, edition: { title: string } }>('./months')
    const requested = new URL(location.href).searchParams.get('month') ?? '01'
    monthKey = Object.hasOwn(months, requested) ? requested : Object.keys(months).sort()[0]
    editionTitle.textContent = edition.title
    for (const [key, month] of Object.entries(months).sort()) {
        monthSelector.add(new Option(month.title + ' · ' + month.building, key))
    }
    monthSelector.value = monthKey
    monthSelector.disabled = false
    monthSelector.addEventListener('change', () => { location.search = '?month=' + monthSelector.value })
    const month = months[monthKey]
    viewerInput.value = sessionStorage.getItem('calendar-editor-viewer') ?? ''
    showLinks()
    monthState.textContent = month.demo ? 'Загружен демонстрационный 3D-макет.' : 'Загружена рабочая 3D-модель.'
    paperImage.src = new URL('content/' + monthKey + '/paper-print.jpg', site).href
    const context = await requestJson<{
        settings: CalendarSettings, revision: string, model?: ModelOption, building: { name?: string, architect?: string }
    }>(editUrl('settings'))
    let revision = context.revision
    const { settings, model } = context
    const marker = settings.activeMarker
    uploadButton.disabled = false
    if (!model || !marker) throw new Error('Импортируйте рисунок и модель в локальный календарь.')
    const metadata = await requestJson<MarkerTargetMetadata>(new URL('image-targets/' + encodeURIComponent(marker) + '.json', site))
    if (!metadata.resources?.croppedImage) throw new Error('Изображение маркера отсутствует.')
    const image = new Image()
    image.src = new URL('image-targets/' + encodeURIComponent(metadata.resources.croppedImage), site).href
    await image.decode()

    const initialPose = settings.placement?.modelId === model.id ? { ...model.anchor, ...settings.placement } : model.anchor ?? {}
    assignPlacement(initialPose)
    fields('building').value = context.building.name ?? month.building
    fields('architect').value = context.building.architect ?? ''
    form.querySelectorAll('fieldset').forEach(section => { section.disabled = false })
    let modelView: ReturnType<typeof setupModelView> | undefined
    let previewError = ''
    try { modelView = setupModelView(image, metadata, model) }
    catch { previewError = 'Предпросмотр модели требует WebGL.' }
    modelView?.loaded.catch(() => {
        previewError = 'Не удалось загрузить модель в предпросмотр.'
        message(previewError, true)
    })

    const render = () => modelView?.update({ ...model.anchor, ...readPlacement(model.id) })
    form.addEventListener('input', () => {
        dirty = true
        if (!form.checkValidity()) return
        render()
        message(previewError || 'Есть несохранённые изменения.', Boolean(previewError))
    })
    document.querySelector('#reset-model')?.addEventListener('click', () => {
        assignPlacement(model.anchor ?? {})
        dirty = true
        render()
        message('Параметры модели возвращены к настройкам импорта.')
    })
    document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach(button => {
        button.addEventListener('click', () => {
            document.querySelectorAll('[data-view]').forEach(tab => tab.setAttribute('aria-pressed', String(tab === button)))
            for (const id of ['model', 'paper']) document.querySelector<HTMLElement>('#' + id + '-view')!.hidden = id !== button.dataset.view
            render()
        })
    })
    form.addEventListener('submit', async event => {
        event.preventDefault()
        if (busy || !form.reportValidity()) return
        save.disabled = true
        busy = true
        try {
            const result = await requestJson<{ revision: string }>(editUrl('settings'), {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ revision, placement: readPlacement(model.id),
                    building: fields('building').value.trim(), architect: fields('architect').value.trim() }),
            })
            revision = result.revision
            monthSelector.selectedOptions[0].text = month.title + ' · ' + fields('building').value.trim()
            dirty = false
            message('Настройки месяца сохранены. Обновите открытую страницу AR.')
        } catch (error) { message((error as Error).message, true) }
        finally { save.disabled = false; busy = false }
    })
    render()
    save.disabled = false
    message(previewError || 'Материалы месяца загружены.', Boolean(previewError))
}

main().catch(error => message(error instanceof Error ? error.message : String(error), true))
