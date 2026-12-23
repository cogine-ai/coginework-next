import { tr } from '../i18n/files.ts'
import { isPage, maxPageBytes } from '../../src/protocol/page.ts'
import { Interactive } from './Interactive.tsx'
import { useEdits } from './useEdits.tsx'
import { useMaterial } from './useMaterial.tsx'
import { PreviewContent } from './PreviewContent.tsx'
import { SendFile } from '../sharing/SendFile.tsx'
import { TableAnalysis } from '../TableAnalysis.tsx'
import { useDocumentSave, type DocumentSource } from '../useDocumentSave.ts'
import type { PdfSource } from '../PdfDocument.tsx'
import { useState, lazy, Suspense } from 'react'
import { ChartColumn, Download, FileStack, Pencil, FileDiff, ScanText, FolderOpen } from 'lucide-react'
import { Comparison } from './Comparison.tsx'
import type { Artifact, Resource } from '../../src/protocol/views.ts'
import { needsBundle, projectName } from '../../src/protocol/project.ts'
import { useDesk } from '../context.ts'
import { client, message } from '../state/session.ts'
import { IconButton, Spinner, sizeText, shortTime } from '../ui.tsx'
import { LocatedText } from '../MaterialFind.tsx'
import { coordinates, type ReadPoint } from '../../src/protocol/material.ts'
import { OrderEdit, RevisionNote, type OrderCell } from '../OrderEdit.tsx'
import { SaveCopy } from '../SaveCopy.tsx'
import { CanvasEditor } from '../CanvasEditor.tsx'

const PdfPreview = lazy(() => import('../PdfDocument.tsx').then((m) => ({ default: m.PdfPreview })))
const CutEditor = lazy(() => import('../CutEditor.tsx'))

export function Document({
  point,
  file,
  artifact,
  version,
  openOffice,
  openPdf,
}: {
  point?: ReadPoint
  openPdf: (source: PdfSource) => void
  openOffice: (source: DocumentSource) => void
  file: Resource
  artifact?: Artifact
  version?: number
}) {
  const { canEdit, toast, item, tool, owner, act } = useDesk()
  const office = useDocumentSave()
  const [cell, adjust] = useState<OrderCell>()
  const [publishing, publish] = useState(false)
  const [analyzing, setAnalysis] = useState(false)
  const [error, setError] = useState('')
  const [changes, compare] = useState(false)

  const [busy, setBusy] = useState(false)
  const editableTask = !!item && canEdit && !item.task.archived && !item.task.legacy
  const {
    edit,
    comparing,
    confirming,
    change,
    poster,
    saveVersion,
    annotating,
    setAnchor,
    noteButton,
    saveButtons,
    banner,
    noteForm,
  } = useEdits(artifact, version, editableTask, busy, setBusy, setError)
  const {
    pdf,
    video,
    img,
    preview,
    offset,
    cut,
    canvas: initial,
    hit,
    inspect,
    tabs,
    ocrRequested,
    readImage,
    search,
    controls,
    paging,
  } = useMaterial(file, artifact?.kind, point, edit === undefined && !changes, setError, setAnchor)
  const canvas = poster ?? initial
  const current = !!artifact && artifact.version === version && editableTask
  const selected = artifact?.editions.find((e) => e.version === version)
  const packaged = artifact && needsBundle(artifact, selected)
  const filename = artifact ? projectName(artifact, selected) : file.name
  const canAdjust = current && !annotating && artifact?.kind === 'workbook'
  const text = preview?.kind === 'text' ? preview.text : ''
  const previous = artifact?.editions.find((e) => e.version === (version ?? 1) - 1)
  const canWrite = !!(
    current &&
    (artifact?.kind === 'text' || artifact?.kind === 'markdown') &&
    preview?.kind === 'text' &&
    preview.text.length === preview.count &&
    !offset
  )
  const layout = /\.(docx|xlsx|pptx)$/i.test(file.name)
  const exportable =
    editableTask &&
    artifact &&
    version &&
    /\.(md|txt)$/i.test(file.name) &&
    ['markdown', 'text'].includes(artifact.kind) &&
    edit === undefined
  async function generate(format: 'docx' | 'pptx') {
    if (!artifact || !version) return
    setBusy(true)
    setError('')
    try {
      await office({
        kind: 'office.export',
        taskId: artifact.taskId,
        artifactId: artifact.id,
        version,
        format,
      })
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const compared = comparing ? artifact?.editions.at(-1) : changes ? previous : undefined
  return (
    <div className="document">
      <div className="doc-tools">
        <span title={file.path ?? filename} className="ellipsis">
          {artifact?.kind === 'cut' ? file.name.replace(/\.cwcut\.json$/, '') : filename}
        </span>
        {artifact && (
          <select
            aria-label={tr('选择成果版本')}
            value={version}
            disabled={edit !== undefined}
            onChange={(e) =>
              tool({ type: 'artifact', id: artifact.id, version: Number(e.target.value) })
            }
          >
            {[...artifact.editions].reverse().map((e) => (
              <option key={e.version} value={e.version}>
                {tr('第 {0} 版', e.version)}
              </option>
            ))}
          </select>
        )}
        {owner &&
          artifact &&
          version &&
          !item?.task.archived &&
          !item?.task.legacy &&
          edit === undefined && (
            <IconButton label={tr('保存到工作目录')} onClick={() => publish(true)}>
              <FolderOpen />
            </IconButton>
          )}
        {search}
        {edit === undefined && (
          <>
            {' '}
            <SendFile
              file={file}
              version={version}
              projectId={packaged ? artifact?.id : undefined}
              name={filename}
            />
            {publishing && artifact && version && (
              <SaveCopy artifact={artifact} version={version} close={() => publish(false)} />
            )}
            <a
              className="icon-btn"
              title={packaged ? tr('下载工程包') : tr('下载原件')}
              aria-label={packaged ? tr('下载工程包') : tr('下载原件')}
              href={
                packaged && artifact && version
                  ? client.bundle(artifact.id, version)
                  : client.asset(file.id)
              }
              download={filename}
            >
              <Download />
            </a>
          </>
        )}
      </div>
      <div className="doc-detail">
        <span>
          {cut
            ? tr('{0} 段素材', cut.clips.length)
            : canvas
              ? tr('{0} 个图层', canvas.layers.length)
              : packaged
                ? tr('含素材')
                : sizeText(file.size)}{' '}
          · {selected ? shortTime(selected.created) : file.hash.slice(0, 10)}
        </span>
        <span className="push" />
        {canEdit &&
          !item?.task.archived &&
          !item?.task.legacy &&
          preview?.kind === 'table' &&
          !offset &&
          preview.rows.length > 1 &&
          !preview.clipped?.some((cell) => coordinates(cell)?.row === 0) &&
          !['workbook', 'analysis'].includes(artifact?.kind ?? '') && (
            <>
              <button className="quiet" onClick={() => setAnalysis(true)}>
                <ChartColumn />
                {tr('分组统计')}
              </button>
              {analyzing && (
                <TableAnalysis
                  file={file}
                  header={preview.rows[0]!}
                  sheet={preview.sheet}
                  close={() => setAnalysis(false)}
                />
              )}
            </>
          )}
        {img && !preview && (
          <button className="quiet" disabled={ocrRequested && !error} onClick={() => readImage(true)}>
            {ocrRequested && !error ? <Spinner /> : <ScanText />}
            {tr('提取文字')}
          </button>
        )}
        {noteButton}
        {edit !== undefined ? (
          saveButtons
        ) : (
          <>
            {!cut && previous && text && preview?.kind === 'text' && preview.count === text.length && (
              <IconButton
                label={tr('与上版比较')}
                className={changes ? 'selected' : ''}
                onClick={() => compare(!changes)}
              >
                <FileDiff />
              </IconButton>
            )}
            {canWrite && !annotating && !canvas && !changes && (
              <button className="quiet" onClick={() => change(text)}>
                <Pencil />
                {tr('编辑')}
              </button>
            )}
          </>
        )}
      </div>
      {banner}
      {artifact?.derivedFrom && !pdf && edit === undefined && (
        <div className="office-actions">
          {' '}
          {artifact?.derivedFrom && (
            <button
              className="ellipsis"
              title={tr('查看来源')}
              onClick={() => {
                const source = artifact.derivedFrom!
                if (source.artifactId)
                  tool({ type: 'artifact', id: source.artifactId, version: source.version })
                else tool({ type: 'resource', resource: source.resource })
              }}
            >
              {tr(
                '来自 {0}{1}',
                artifact.derivedFrom.resource.name,
                artifact.derivedFrom.version ? tr(' · 第 {0} 版', artifact.derivedFrom.version) : '',
              )}
            </button>
          )}
        </div>
      )}
      {exportable && (
        <div className="office-actions">
          <button className="quiet" disabled={busy} onClick={() => void generate('docx')}>
            {busy ? <Spinner /> : <FileStack />}
            {tr('生成 Word')}
          </button>
          <button className="quiet" disabled={busy} onClick={() => void generate('pptx')}>
            {tr('制作演示')}
          </button>
        </div>
      )}
      {layout && item && (
        <div className="office-actions">
          <button
            className="quiet"
            onClick={() =>
              openOffice({
                file,
                taskId: item.task.id,
                readOnly: !editableTask,
                base:
                  current && artifact?.kind === 'office' && version
                    ? { artifactId: artifact.id, version }
                    : undefined,
              })
            }
          >
            <FileStack />
            {editableTask ? tr('排版编辑') : tr('原版阅读')}
          </button>
          {artifact?.kind !== 'office' && editableTask && <small>{tr('保存为独立副本')}</small>}
        </div>
      )}
      {controls}
      {cell && artifact && version && (
        <OrderEdit cell={cell} artifact={artifact} version={version} close={() => adjust(undefined)} />
      )}
      {error && <div className="error">{error}</div>}
      <div
        className="doc-scroll"
        onMouseUp={() => {
          const str = window.getSelection()?.toString().trim()
          if (str) setAnchor(str.slice(0, 160))
        }}
      >
        {pdf ? (
          <Suspense fallback={<Spinner />}>
            <PdfPreview
              hit={hit}
              file={file}
              source={artifact?.derivedFrom}
              open={
                item && editableTask
                  ? (page, focus) =>
                      openPdf({
                        file,
                        taskId: item.task.id,
                        page,
                        focus,
                        base:
                          current && artifact?.kind === 'file' && version
                            ? { artifactId: artifact.id, version }
                            : undefined,
                      })
                  : undefined
              }
            />
          </Suspense>
        ) : video ? (
          <video
            className="movie"
            controls
            playsInline
            preload="metadata"
            src={client.asset(file.id, true)}
          />
        ) : cut && artifact && version ? (
          <Suspense fallback={<Spinner />}>
            <CutEditor project={cut} artifact={artifact} version={version} />
          </Suspense>
        ) : img ? (
          <>
            <img src={client.asset(file.id, true)} alt={file.name} className="full-image" />
            {preview?.kind === 'text' && (
              <section className="extracted">
                <div className="line">
                  <h3>{tr('本机识别结果')}</h3>
                  <span className="push" />
                  <button
                    className="quiet"
                    onClick={() =>
                      void navigator.clipboard
                        ?.writeText(preview.text)
                        .then(() => toast(tr('已复制')))
                        .catch(() => toast(tr('请手动选择需要的文字')))
                    }
                  >
                    {tr('复制文字')}
                  </button>
                </div>
                <small>{tr('重要数字请对照原图。')}</small>
                <p className="plain">
                  <LocatedText text={preview.text} offset={preview.offset} hit={hit} />
                </p>
              </section>
            )}
          </>
        ) : compared ? (
          <Comparison
            key={compared.resource.id}
            before={compared}
            after={edit ?? text}
            label={comparing ? tr('我的草稿') : tr('第 {0} 版', version)}
          />
        ) : canvas ? (
          <CanvasEditor
            data={canvas}
            busy={busy}
            lock={setBusy}
            change={
              !confirming && !busy && !annotating && (current || (edit !== undefined && editableTask))
                ? (next) => change(JSON.stringify(next), next)
                : undefined
            }
          />
        ) : edit !== undefined ? (
          <textarea
            aria-label={tr('编辑正文')}
            className="text-editor"
            autoFocus
            value={edit}
            readOnly={busy || confirming}
            onChange={(e) => change(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                e.preventDefault()
                void saveVersion()
              }
            }}
          />
        ) : !hit &&
          artifact &&
          selected &&
          isPage(file.name) &&
          file.size <= maxPageBytes &&
          preview?.kind === 'text' &&
          preview.text.length === preview.count ? (
          <Interactive
            key={artifact.id + ':' + selected.version}
            artifactId={artifact.id}
            version={selected.version}
            html={preview.text}
            trial={selected.trial}
          />
        ) : preview ? (
          <>
            {selected?.adjustment && <RevisionNote adjustment={selected.adjustment} />}
            {canAdjust && (
              <p className="order-hint">
                <Pencil />
                {tr('点击原金额或退款，可修改并复算')}
              </p>
            )}
            <PreviewContent
              hit={hit}
              inspect={inspect}
              file={file}
              data={preview}
              anchor={(text) =>
                setAnchor(
                  preview.kind === 'table' && preview.sheet && tabs.length > 1
                    ? preview.sheet + ' · ' + text
                    : text,
                )
              }
              report={artifact?.kind === 'workbook'}
              analysis={artifact?.kind === 'analysis'}
              adjust={canAdjust ? adjust : undefined}
            />
          </>
        ) : !error ? (
          <Spinner />
        ) : null}
        {paging}
        {artifact?.notes
          .filter(
            (n) =>
              n.version === version || (current && (!n.resolved || n.resolved.version === version)),
          )
          .sort((x, y) => Number(!!x.resolved) - Number(!!y.resolved) || y.version - x.version)
          .map((n) => (
            <div key={n.id} className="note">
              <small>
                {tr(
                  '第 {0} 版 · {1} · {2}{3}',
                  n.version,
                  n.anchor || tr('整份文件'),
                  shortTime(n.created),
                  n.version !== version && !n.resolved ? tr(' · 请核对新版位置') : '',
                )}
              </small>
              <p className="plain">{n.text}</p>
              {n.response && (
                <p className="plain">
                  {tr(
                    '助手 · 第 {0} 版 · {1}{2}',
                    n.response.version,
                    { addressed: tr('已修改，待确认'), question: tr('待决定'), conflict: tr('有冲突') }[
                      n.response.state
                    ],
                    n.response.reason,
                  )}
                </p>
              )}
              {n.resolved && <small>{tr('已在第 {0} 版确认', n.resolved.version)}</small>}
              {current && (
                <button
                  className="quiet"
                  onClick={() =>
                    act({
                      kind: 'artifact.resolve',
                      taskId: artifact.taskId,
                      artifactId: artifact.id,
                      version: artifact.version,
                      noteId: n.id,
                      resolved: !n.resolved,
                    })
                  }
                >
                  {n.resolved ? tr('重新打开') : tr('确认解决')}
                </button>
              )}
            </div>
          ))}
      </div>
      {noteForm}
    </div>
  )
}
