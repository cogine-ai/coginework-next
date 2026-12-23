import { tr } from './i18n/editors.ts'
import { useEffect, useRef, useState } from 'react'
import { Download, Type, Circle, RectangleHorizontal, Image as Photo, Undo2, Redo2 } from 'lucide-react'
import { type Canvas, type Layer, photos, aspect, maxPhotos } from '../src/protocol/design.ts'
import { mediaAsset } from '../src/protocol/project.ts'
import { client, message } from './state/session.ts'
import { IconButton, Spinner } from './ui.tsx'
import { LayerProperties } from './canvas/LayerProperties.tsx'
import { exportPoster } from './canvas/export.ts'

function shape(l: Layer) {
  switch (l.type) {
    case 'circle':
      return <circle cx={l.x} cy={l.y} r={l.radius} fill={l.color} />
    case 'rect':
      return <rect x={l.x} y={l.y} width={l.width} height={l.height} rx={l.radius} fill={l.color} />
    case 'text':
      return (
        <text
          x={l.x}
          y={l.y}
          fill={l.color}
          fontSize={l.size}
          fontWeight={l.bold ? 700 : 400}
          fontFamily="system-ui, sans-serif"
        >
          {l.text}
        </text>
      )
    case 'image':
      return (
        <image
          x={l.x}
          y={l.y}
          width={l.width}
          height={l.height}
          href={client.asset(l.source.id, true)}
          preserveAspectRatio={aspect(l)}
        />
      )
  }
}
const icons = { circle: Circle, rect: RectangleHorizontal, text: Type, image: Photo }
type Drag = { initial: Layer; clientX: number; clientY: number; pointerId: number; moved: boolean }
export function CanvasEditor({
  data,
  change,
  busy,
  lock,
}: {
  data: Canvas
  change?: (data: Canvas) => void
  busy: boolean
  lock: (busy: boolean) => void
}) {
  const [id, select] = useState(data.layers.find((l) => l.type === 'text')?.id ?? data.layers[0]!.id)
  const layer = data.layers.find((l) => l.id === id) ?? data.layers[0]!
  const index = data.layers.indexOf(layer)
  const pictures = photos(data)
  const surface = useRef<SVGSVGElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const replacing = useRef<string | undefined>(undefined)
  const drag = useRef<Drag | undefined>(undefined)
  const mounted = useRef(true)
  const [undo, history] = useState<Canvas[]>([])
  const [redo, future] = useState<Canvas[]>([])
  const [error, warn] = useState('')
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  function modify(layers: Layer[], remember = true, background = data.background) {
    if (!change) return
    if (remember) {
      history((old) => [...old.slice(-24), data])
      future([])
    }
    change({
      ...data,
      layers,
      background,
      format: layers.some((l) => l.type === 'image') ? 'cw.canvas.2' : 'cw.canvas.1',
    })
  }
  function update(fields: Partial<Layer>, base: Layer = layer, remember = true) {
    modify(
      data.layers.map((l) => (l.id === base.id ? ({ ...l, ...fields } as Layer) : l)),
      remember,
    )
  }
  function addText() {
    let n = 1
    while (data.layers.some((l) => l.id === 'text-' + n)) n++
    const id = 'text-' + n
    select(id)
    const color = data.layers.find((l) => l.type === 'text')?.color ?? '#ffffff'
    modify([
      ...data.layers,
      {
        id,
        type: 'text',
        text: tr('新文字'),
        bold: false,
        color,
        x: Math.round(data.width * 0.07),
        y: Math.round(data.height * 0.52),
        size: Math.round(Math.max(14, data.width / 22)),
      },
    ])
  }
  function move(step: number) {
    const layers = data.layers.slice()
    layers.splice(index, 1)
    layers.splice(index + step, 0, layer)
    modify(layers)
  }
  function remove() {
    const layers = data.layers.filter((l) => l.id !== layer.id)
    if (layers.length) {
      select(layers[Math.min(index, layers.length - 1)]!.id)
      modify(layers)
    }
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return
    lock(true)
    warn('')
    try {
      await fn()
    } catch (e) {
      warn(message(e))
    } finally {
      lock(false)
    }
  }
  async function addImage(raw: File) {
    if (raw.size > 29 * 1024 * 1024 || !/\.(png|jpg|jpeg|webp)$/i.test(raw.name))
      throw new Error(tr('请选择 29 MB 以内的 PNG、JPEG 或 WebP 图片'))
    const check = new Image()
    const url = URL.createObjectURL(raw)
    try {
      check.src = url
      await check.decode()
      if (
        check.naturalWidth * check.naturalHeight > 16_000_000 ||
        Math.max(check.naturalWidth, check.naturalHeight) > 16384
      )
        throw new Error(tr('单张图片不超过 1600 万像素，请缩小后重试'))
    } finally {
      URL.revokeObjectURL(url)
    }
    if (!mounted.current) return
    const source = mediaAsset(await client.upload(raw.name, raw))
    if (!mounted.current) return
    if (replacing.current) {
      const target = data.layers.find((l) => l.id === replacing.current)
      if (target?.type === 'image') update({ source }, target)
      return
    }
    const used = new Set(data.layers.map((l) => l.id))
    let n = pictures.length + 1
    while (used.has('photo-' + n)) n++
    const id = 'photo-' + n
    const next: Layer = {
      type: 'image',
      id,
      x: 0,
      y: 0,
      width: data.width,
      height: Math.round(data.height * 0.52),
      source,
      fit: 'cover',
    }
    const firstText = data.layers.findIndex((l) => l.type === 'text')
    const layers = data.layers.slice()
    layers.splice(firstText < 0 ? layers.length : firstText, 0, next)
    select(id)
    modify(layers)
  }

  return (
    <section className="canvas-edit">
      <svg
        ref={surface}
        className="canvas"
        viewBox={`0 0 ${data.width} ${data.height}`}
        aria-label={tr('海报画布')}
        onPointerMove={(e) => {
          const d = drag.current
          const scale = surface.current?.getScreenCTM()?.a
          if (!d || d.pointerId !== e.pointerId || !scale || busy || !change) return
          const x = Math.round(d.initial.x + (e.clientX - d.clientX) / scale)
          const y = Math.round(d.initial.y + (e.clientY - d.clientY) / scale)
          if (!d.moved && x === d.initial.x && y === d.initial.y) return
          update(
            {
              x: Math.min(data.width, Math.max(-data.width / 2, x)),
              y: Math.min(data.height, Math.max(-data.height / 2, y)),
            },
            d.initial,
            !d.moved,
          )
          d.moved = true
        }}
        onLostPointerCapture={(e) => {
          if (e.pointerId === drag.current?.pointerId) drag.current = undefined
        }}
      >
        <rect width={data.width} height={data.height} fill={data.background} />
        {data.layers.map((l) => (
          <g
            key={l.id}
            className={change ? 'draggable' : ''}
            onPointerDown={(e) => {
              if (!change || busy || !e.isPrimary || e.button !== 0) return
              select(l.id)
              surface.current?.setPointerCapture(e.pointerId)
              drag.current = {
                initial: l,
                clientX: e.clientX,
                clientY: e.clientY,
                pointerId: e.pointerId,
                moved: false,
              }
            }}
          >
            {shape(l)}
          </g>
        ))}
      </svg>
      <div className="line poster-export">
        {change && (
          <>
            <IconButton
              label={tr('撤销图层修改')}
              disabled={busy || !undo.length}
              onClick={() => {
                if (!undo.length) return
                change(undo.at(-1)!)
                history(undo.slice(0, -1))
                future([...redo, data])
              }}
            >
              <Undo2 />
            </IconButton>
            <IconButton
              label={tr('重做图层修改')}
              disabled={busy || !redo.length}
              onClick={() => {
                if (!redo.length) return
                change(redo.at(-1)!)
                future(redo.slice(0, -1))
                history([...undo, data])
              }}
            >
              <Redo2 />
            </IconButton>
          </>
        )}
        <span className="muted">
          {data.width} × {data.height}
        </span>
        <span className="push" />
        {busy && <Spinner />}
        {(['png', 'svg'] as const).map((format) => (
          <button
            className="secondary"
            key={format}
            disabled={busy}
            onClick={() => void run(() => exportPoster(data, format))}
          >
            <Download />
            {tr('导出 {0}', format.toUpperCase())}
          </button>
        ))}
      </div>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {change && (
        <fieldset className="layer-editor" disabled={busy}>
          <input
            ref={file}
            hidden
            type="file"
            aria-label={tr('选择海报图片')}
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => {
              const picture = e.target.files?.[0]
              e.target.value = ''
              if (picture) void run(() => addImage(picture))
            }}
          />
          <div className="layer-list">
            {data.layers.map((l) => {
              const Icon = icons[l.type]
              const label =
                l.type === 'text'
                  ? l.text || tr('空白文字')
                  : l.type === 'image'
                    ? tr('图片 {0} · {1}', pictures.indexOf(l) + 1, l.source.name)
                    : ((
                        {
                          disc: tr('圆形 1'),
                          fold: tr('圆形 2'),
                          edge: tr('饰条'),
                          dot: tr('圆点'),
                          mark: tr('饰条'),
                        } as Record<string, string>
                      )[l.id] ?? l.id)
              return (
                <button
                  key={l.id}
                  aria-pressed={layer.id === l.id}
                  className="quiet"
                  onClick={() => select(l.id)}
                >
                  <Icon />
                  <span className="ellipsis">{label}</span>
                </button>
              )
            })}
          </div>
          <LayerProperties
            key={layer.id}
            layer={layer}
            update={update}
            addText={data.layers.length < 80 ? addText : undefined}
            move={move}
            remove={remove}
            first={index === 0}
            last={index === data.layers.length - 1}
            addAllowed={pictures.length < maxPhotos && data.layers.length < 80}
            background={data.background}
            paint={(color) => modify(data.layers, true, color)}
            image={(replace) => {
              replacing.current = replace ? layer.id : undefined
              file.current?.click()
            }}
          />
        </fieldset>
      )}
    </section>
  )
}
