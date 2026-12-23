import { tr } from './i18n/editors.ts'
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ScanText, FilePenLine, Save, ZoomIn, ZoomOut } from 'lucide-react'
import { displayValue, sameValues, type PdfField, type PdfPage } from '../src/protocol/pdf.ts'
import type { Artifact, Resource } from '../src/protocol/views.ts'
import { RemoteError } from '../src/protocol/client.ts'
import { client, message } from './state/session.ts'
import { useDesk } from './context.ts'
import { Dialog, IconButton, Spinner } from './ui.tsx'
import { useDocumentSave, type DocumentSource } from './useDocumentSave.ts'
import './styles/pdf.css'

type Edits = Map<string, string[]>
export type PdfSource = Omit<DocumentSource, 'readOnly'> & { page: PdfPage; focus?: string }

function usePages(file: Resource, initial?: PdfPage) {
  const [page, show] = useState(initial)
  const [number, go] = useState(initial?.page ?? 1)
  const [error, warn] = useState('')
  const [retry, again] = useState(0)
  const pages = useRef(new Map<number, PdfPage>())
  useEffect(() => {
    const cached = pages.current.get(number) ?? (initial?.page === number ? initial : undefined)
    warn('')
    if (cached) {
      show(cached)
      return
    }
    const ac = new AbortController()
    void client
      .pdfPage(file.id, number, ac.signal)
      .then((p) => {
        if (ac.signal.aborted) return
        const map = pages.current
        if (map.size >= 3) map.delete(map.keys().next().value!)
        map.set(number, p)
        show(p)
      })
      .catch((e) => {
        if (!ac.signal.aborted) warn(message(e))
      })
    return () => ac.abort()
  }, [file.id, number, initial, retry])
  const visible = number === page?.page
  const pager = page && (
    <div className="pdf-pages">
      <IconButton label={tr('上一页')} disabled={number === 1} onClick={() => go(number - 1)}>
        <ChevronLeft />
      </IconButton>
      <span aria-live="polite">
        {number} / {page.total}
      </span>
      <IconButton label={tr('下一页')} disabled={number === page.total} onClick={() => go(number + 1)}>
        <ChevronRight />
      </IconButton>
    </div>
  )
  const placeholder = error ? (
    <div className="error">
      {error}
      <button className="quiet" onClick={() => again((n) => n + 1)}>
        {tr('重新读取')}
      </button>
    </div>
  ) : (
    <div className="center">
      <Spinner />
    </div>
  )
  return { data: visible ? page : undefined, pager, placeholder, go }
}

function Sheet({
  page,
  edits,
  focus,
  choose,
}: {
  page: PdfPage
  edits?: Edits
  focus?: string
  choose?: (id: string) => void
}) {
  return (
    <div className="pdf-sheet">
      <img
        width={page.width}
        height={page.height}
        src={page.image}
        alt={tr('第 {0} 页原件', page.page)}
      />
      {page.fields.map((f) => {
        const values = edits?.get(f.key) ?? f.values
        const [x, y, w, h] = f.box
        const style = { left: x + '%', top: y + '%', width: w + '%', height: h + '%' }
        const mark = f.type === 'checkbox' || f.type === 'radio'
        const checked =
          f.type === 'checkbox' ? values[0] !== 'Off' : f.options?.[0]?.value === values[0]
        const label = displayValue(f, values)
        const text = mark ? (checked ? (f.type === 'checkbox' ? '✓' : '●') : '') : label
        const className = [
          'pdf-overlay',
          mark ? 'mark' : '',
          f.locked ? 'locked' : '',
          focus === f.key ? 'focused' : '',
          edits?.has(f.key) ? 'modified' : '',
        ].join(' ')
        const title = f.label + ' · ' + (label || tr('空白'))
        if (!choose || f.locked)
          return (
            <span key={f.key} className={className} style={style} title={title}>
              {text}
            </span>
          )
        return (
          <button
            key={f.key}
            className={className}
            style={style}
            aria-label={tr('填写 {0}', f.label)}
            title={title}
            onClick={() => choose(f.key)}
          >
            {text}
          </button>
        )
      })}
    </div>
  )
}

export function PdfPreview({
  hit,
  file,
  source,
  open,
}: {
  file: Resource
  hit?: import('../src/protocol/material.ts').MaterialHit
  source?: Artifact['derivedFrom']
  open?: (page: PdfPage, focus?: string) => void
}) {
  const { tool } = useDesk()
  const { data, pager, placeholder, go } = usePages(file)
  useEffect(() => {
    if (hit?.page) go(hit.page)
  }, [hit, go])
  const [plain, toggle] = useState(false)
  const [large, zoom] = useState(false)
  const editable =
    open && data && !data.readOnly && data.fields.some((f) => !f.locked) ? open : undefined
  return (
    <section className="pdf-view" aria-label={tr('PDF 预览')}>
      <div className="pdf-tools">
        {pager}
        {!plain && (
          <IconButton label={large ? tr('适应宽度') : tr('放大原页')} onClick={() => zoom(!large)}>
            {large ? <ZoomOut /> : <ZoomIn />}
          </IconButton>
        )}
        <IconButton
          className={plain ? 'selected' : ''}
          label={plain ? tr('显示原页') : tr('显示文字')}
          aria-pressed={plain}
          onClick={() => toggle(!plain)}
        >
          <ScanText />
        </IconButton>
        {editable && data && (
          <button className="primary" onClick={() => editable(data)}>
            <FilePenLine />
            {tr('填写表单')}
          </button>
        )}
      </div>
      {!data ? (
        placeholder
      ) : (
        <>
          {plain ? (
            <div className="pdf-copy">
              <p className="plain">{data.text || tr('本页没有可提取的正文。')}</p>
              {data.fields.map((f) => (
                <p key={f.key}>
                  <strong>{f.label}</strong>　{displayValue(f) || tr('空白')}
                </p>
              ))}
            </div>
          ) : (
            <div className={large ? 'pdf-page large' : 'pdf-page'} key={data.page}>
              <Sheet page={data} choose={editable ? (id) => editable(data, id) : undefined} />
            </div>
          )}
          {data.readOnly && <small>{data.readOnly}</small>}
          {source && (
            <button
              className="pdf-origin ellipsis"
              title={tr('查看来源')}
              onClick={() =>
                tool(
                  source.artifactId
                    ? { type: 'artifact', id: source.artifactId, version: source.version }
                    : { type: 'resource', resource: source.resource },
                )
              }
            >
              {tr('来自 {0}', source.resource.name)}
            </button>
          )}
        </>
      )}
    </section>
  )
}

function Field({
  field: f,
  values,
  change,
}: {
  field: PdfField
  values: string[]
  change: (values: string[]) => void
}) {
  const attr = { 'aria-label': f.label, disabled: f.locked }
  if (f.locked)
    return <span className="pdf-read">{tr('{0} · 只读', displayValue(f, values) || tr('空白'))}</span>
  if (f.type === 'checkbox')
    return (
      <input
        type="checkbox"
        {...attr}
        checked={values[0] !== 'Off'}
        onChange={(e) => change([e.currentTarget.checked ? f.options![1]!.value : 'Off'])}
      />
    )
  if (f.type === 'multiline')
    return (
      <textarea
        {...attr}
        rows={3}
        value={values[0] ?? ''}
        onChange={(e) => change([e.currentTarget.value])}
      />
    )
  if (f.type === 'text')
    return <input {...attr} value={values[0] ?? ''} onChange={(e) => change([e.currentTarget.value])} />
  const multi = f.type === 'multi'
  return (
    <select
      {...attr}
      value={multi ? values : (values[0] ?? '')}
      multiple={multi}
      onChange={(e) => change([...e.currentTarget.selectedOptions].map((o) => o.value))}
    >
      {!multi && !f.options?.some((o) => o.value === values[0]) && (
        <option value={values[0] ?? ''} disabled>
          {values[0] || tr('请选择')}
        </option>
      )}
      {f.options?.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

export function PdfEditor({ source, close }: { source: PdfSource; close: () => void }) {
  const { file, taskId, base } = source
  const { data, pager, placeholder } = usePages(file, source.page)
  const [edits, update] = useState<Edits>(() => new Map())
  const [errors, validate] = useState(() => new Map<string, string>())
  const [active, select] = useState(source.focus)
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const [conflict, copy] = useState(false)
  const [confirm, ask] = useState(false)
  const form = useRef<HTMLDivElement>(null)
  const save = useDocumentSave()
  function focus(id: string) {
    select(id)
    const control = [...(form.current?.querySelectorAll('label') ?? [])].find(
      (el) => el.dataset.id === id,
    )?.control
    control?.focus({ preventScroll: true })
    control?.scrollIntoView({ block: 'nearest' })
  }
  useEffect(() => {
    if (source.focus) {
      const frame = requestAnimationFrame(() => focus(source.focus!))
      return () => cancelAnimationFrame(frame)
    }
  }, [source.focus])
  useEffect(() => {
    if (!edits.size) return
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [edits.size])
  function change(f: PdfField, values: string[]) {
    const next = new Map(edits)
    if (sameValues(f.values, values)) next.delete(f.key)
    else next.set(f.key, values)
    const invalid = new Map(errors)
    if (!values.length) invalid.set(f.key, tr('请至少选择一项'))
    else if (f.type === 'text' || f.type === 'multiline') {
      const limit = Math.min(f.maxLength ?? 4096, 4096)
      if ([...values[0]!].length > limit || values[0]!.length > 4096)
        invalid.set(f.key, tr('最多 {0} 个字符', limit))
      else invalid.delete(f.key)
    } else invalid.delete(f.key)
    update(next)
    validate(invalid)
    if (!conflict) warn('')
  }
  async function submit() {
    if (busy || !edits.size || errors.size || edits.size > 100) return
    wait(true)
    warn('')
    try {
      await save({
        kind: 'pdf.fill',
        source: file.id,
        base: conflict ? undefined : base,
        taskId,
        edits: [...edits].map(([key, values]) => ({ key, values })),
      })
      close()
    } catch (e) {
      if (e instanceof RemoteError && e.code === 'changed_artifact') copy(true)
      warn(message(e))
    } finally {
      wait(false)
    }
  }
  const exit = () => {
    if (!busy) {
      if (edits.size) ask(true)
      else close()
    }
  }
  return (
    <Dialog wide title={tr('填写 PDF 表单')} close={exit}>
      <div className="pdf-editor">
        <div className="pdf-tools">
          <span className="ellipsis">{file.name}</span>
          {pager}
        </div>
        {data ? (
          <div className="pdf-columns" key={data.page}>
            <div className="pdf-thumbnail">
              <Sheet page={data} edits={edits} focus={active} choose={focus} />
            </div>
            <div className="pdf-fields" ref={form}>
              {!data.fields.length && <small>{tr('这一页没有表单字段。')}</small>}
              {data.fields.map((f) => (
                <label
                  key={f.key}
                  data-id={f.key}
                  onFocus={() => select(f.key)}
                  className={f.type === 'checkbox' && !f.locked ? 'pdf-check' : ''}
                >
                  <span>
                    {f.label}
                    {f.required ? ' *' : ''}
                  </span>
                  <Field
                    field={{ ...f, locked: f.locked || !!data.readOnly || busy }}
                    values={edits.get(f.key) ?? f.values}
                    change={(v) => change(f, v)}
                  />
                  {errors.has(f.key) && <small className="error">{errors.get(f.key)}</small>}
                </label>
              ))}
            </div>
          </div>
        ) : (
          placeholder
        )}
        <div className="pdf-save">
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          {confirm ? (
            <div className="pdf-tools">
              <span>{tr('放弃更改？')}</span>
              <button className="quiet" onClick={close}>
                {tr('放弃')}
              </button>
              <button className="primary" onClick={() => ask(false)}>
                {tr('继续填写')}
              </button>
            </div>
          ) : (
            <div className="pdf-tools">
              <span role="status">
                {errors.size
                  ? tr('还有 {0} 项需检查', errors.size)
                  : edits.size > 100
                    ? tr('一次最多改 100 项')
                    : edits.size
                      ? tr('已改 {0} 项', edits.size)
                      : base
                        ? tr('保留历史版本')
                        : tr('保留原件')}
              </span>
              <button
                className="primary"
                disabled={!edits.size || busy || !!errors.size || edits.size > 100}
                onClick={() => void submit()}
              >
                {busy ? <Spinner /> : <Save />}
                {base && !conflict ? tr('保存新版') : tr('另存副本')}
              </button>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  )
}
