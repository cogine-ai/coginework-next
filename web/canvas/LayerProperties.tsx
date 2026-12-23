import { tr } from '../i18n/editors.ts'
import { useState } from 'react'
import { Type, Bold, ImagePlus, Replace, ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import type { Layer } from '../../src/protocol/design.ts'
import { IconButton } from '../ui.tsx'

function Numeric({
  label,
  value,
  set,
  min = -4000,
  max = 8000,
}: {
  label: string
  value: number
  set: (n: number) => void
  min?: number
  max?: number
}) {
  const [draft, write] = useState<string>()
  return (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        value={draft ?? value}
        step={1}
        onChange={(e) => {
          write(e.target.value)
          if (e.target.value !== '' && e.target.validity.valid) set(e.target.valueAsNumber)
        }}
        onBlur={() => write(undefined)}
      />
    </label>
  )
}
export function LayerProperties({
  layer,
  update,
  move,
  remove,
  image,
  first,
  last,
  addAllowed,
  addText,
  background,
  paint,
}: {
  layer: Layer
  update: (fields: Partial<Layer>) => void
  move: (step: number) => void
  remove: () => void
  image: (replace: boolean) => void
  first: boolean
  last: boolean
  addAllowed: boolean
  addText?: () => void
  background: string
  paint: (color: string) => void
}) {
  return (
    <>
      <div className="line layer-toolbar">
        <IconButton label={tr('添加文字')} onClick={addText} disabled={!addText}>
          <Type />
        </IconButton>
        <IconButton label={tr('添加图片')} onClick={() => image(false)} disabled={!addAllowed}>
          <ImagePlus />
        </IconButton>
        {layer.type === 'image' && (
          <button className="quiet" onClick={() => image(true)}>
            <Replace />
            {tr('替换图片')}
          </button>
        )}
        {layer.type === 'text' && (
          <IconButton
            label={tr('文字加粗')}
            aria-pressed={layer.bold}
            onClick={() => update({ bold: !layer.bold })}
          >
            <Bold />
          </IconButton>
        )}
        <span className="push" />
        <IconButton label={tr('上移一层')} onClick={() => move(1)} disabled={last}>
          <ArrowUp />
        </IconButton>
        <IconButton label={tr('下移一层')} onClick={() => move(-1)} disabled={first}>
          <ArrowDown />
        </IconButton>
        <IconButton label={tr('删除图层')} onClick={remove} disabled={first && last}>
          <Trash2 />
        </IconButton>
      </div>
      {layer.type === 'text' && (
        <label className="field">
          {tr('图层文字')}
          <input
            value={layer.text}
            maxLength={200}
            onChange={(e) => update({ text: e.target.value })}
          />
        </label>
      )}
      <div className="line canvas-fields">
        <Numeric label={tr('横坐标')} value={layer.x} set={(x) => update({ x })} />
        <Numeric label={tr('纵坐标')} value={layer.y} set={(y) => update({ y })} />
        {layer.type === 'text' && (
          <Numeric
            label={tr('字号')}
            min={6}
            max={500}
            value={layer.size}
            set={(size) => update({ size })}
          />
        )}
        {layer.type !== 'image' && (
          <label>
            {tr('颜色')}
            <input
              type="color"
              value={layer.color}
              onChange={(e) => update({ color: e.target.value })}
            />
          </label>
        )}
        <label>
          {tr('背景色')}
          <input type="color" value={background} onChange={(e) => paint(e.target.value)} />
        </label>
      </div>
      <div className="line canvas-fields">
        {(layer.type === 'image' || layer.type === 'rect') && (
          <>
            <Numeric
              label={tr('宽度')}
              min={1}
              value={layer.width}
              set={(width) => update({ width })}
            />
            <Numeric
              label={tr('高度')}
              min={1}
              value={layer.height}
              set={(height) => update({ height })}
            />
          </>
        )}
        {(layer.type === 'circle' || layer.type === 'rect') && (
          <Numeric
            label={layer.type === 'rect' ? tr('圆角') : tr('半径')}
            min={0}
            value={layer.radius}
            set={(radius) => update({ radius })}
          />
        )}
        {layer.type === 'image' && (
          <label>
            {tr('适配方式')}
            <select
              value={layer.fit}
              onChange={(e) => update({ fit: e.target.value === 'contain' ? 'contain' : 'cover' })}
            >
              <option value="cover">{tr('裁剪填满')}</option>
              <option value="contain">{tr('完整显示')}</option>
            </select>
          </label>
        )}
      </div>
    </>
  )
}
