import { tr } from './i18n/files.ts'
import { useSelection } from './state/selection.ts'
import GitReview from './GitReview.tsx'
import { useEffect, useState } from 'react'
import { Check, ChevronRight, FolderOpen, FolderPlus, GitBranch } from 'lucide-react'
import type { Resource, Root } from '../src/protocol/views.ts'
import { client, message } from './state/session.ts'
import { IconButton, Dialog, FileIcon, Spinner } from './ui.tsx'
import { useDesk } from './context.ts'
export function AddRoot({
  selected,
  scope,
  disabled = false,
}: {
  selected: (row: Root) => void
  scope?: string
  disabled?: boolean
}) {
  const { session } = useDesk()
  const [path, setPath] = useState('')
  const [problem, setProblem] = useState('')
  const selection = useSelection(disabled ? false : scope)
  function add() {
    if (disabled || selection.busy) return
    void selection.choose(
      async (signal) => {
        const chosen = window.cogine ? await window.cogine.folder() : path.trim()
        if (!chosen || signal.aborted) return
        return client.addRoot(chosen, signal)
      },
      (row) => {
        if (!row) return
        selected(row)
        setPath('')
        session.refresh()
      },
      setProblem,
    )
  }
  return (
    <>
      {' '}
      <form
        className="line"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void add()
        }}
      >
        {!window.cogine && (
          <input
            aria-label={tr('本机绝对路径')}
            value={path}
            disabled={disabled}
            onChange={(e) => {
              selection.cancel()
              setProblem('')
              setPath(e.target.value)
            }}
            placeholder={tr('本机目录的绝对路径')}
          />
        )}
        <button className="secondary" disabled={disabled || selection.busy}>
          {selection.busy ? <Spinner /> : <FolderPlus />}
          {window.cogine ? tr('选择文件夹') : tr('添加')}
        </button>
      </form>
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
    </>
  )
}
export function Directories({
  close,
  roots: initial,
  change: onDraft,
  select,
  sourceOnly = false,
}: {
  sourceOnly?: boolean
  close: () => void
  roots: string[]
  change: (ids: string[]) => void
  select: (r: Resource) => void
}) {
  const { home, item, send } = useDesk()
  const [original] = useState(() => (sourceOnly ? undefined : item?.task))
  const [roots, change] = useState(original?.roots ?? initial)
  const [problem, setProblem] = useState('')
  const [review, inspect] = useState<Root>()
  const [folder, setFolder] = useState<{ root: Root; path: string }>()
  const { busy: loading, choose: load } = useSelection(folder)
  const { busy: saving, choose } = useSelection(folder)
  const locked =
    !sourceOnly && (!!item?.task.active || !!item?.turns.some((t) => t.status === 'queued'))
  function accept(file?: { rootId: string; path: string }) {
    if (saving) return
    void choose(
      async (signal) => {
        const material = file ? await client.capture(file.rootId, file.path, signal) : undefined
        if (!signal.aborted && original && JSON.stringify(original.roots) !== JSON.stringify(roots)) {
          await send({
            kind: 'task.roots',
            taskId: original.id,
            roots,
            revision: original.rootsRevision ?? 0,
          })
        }
        return material
      },
      (material) => {
        if (!original && !sourceOnly) onDraft(roots)
        if (material) select(material)
        close()
      },
      setProblem,
    )
  }
  const [files, setFiles] = useState<Awaited<ReturnType<typeof client.directory>>>()
  useEffect(() => {
    if (!folder) return
    const ac = new AbortController()
    setProblem('')
    setFiles(undefined)
    void client
      .directory(folder.root.id, folder.path, '', ac.signal)
      .then((result) => {
        if (!ac.signal.aborted) setFiles(result)
      })
      .catch((e) => {
        if (!ac.signal.aborted) setProblem(message(e))
      })
    return () => ac.abort()
  }, [folder])
  if (review && !sourceOnly)
    return <GitReview root={review} select={select} close={close} back={() => inspect(undefined)} />
  return (
    <Dialog title={folder ? tr('从目录添加文件') : tr('选择工作目录')} close={close}>
      {folder ? (
        <>
          <div className="breadcrumb">
            <button onClick={() => setFolder(undefined)}>{tr('目录')}</button>
            <span>/</span>
            <button onClick={() => setFolder({ ...folder, path: '' })}>{folder.root.name}</button>
            {folder.path && (
              <>
                <span>/</span>
                <button
                  onClick={() =>
                    setFolder({ ...folder, path: folder.path.split('/').slice(0, -1).join('/') })
                  }
                >
                  {folder.path}
                </button>
              </>
            )}
          </div>
          <div className="list-body">
            {files?.files.map((file) => (
              <button
                className="pick-row"
                key={file.path}
                disabled={saving}
                onClick={() => {
                  if (file.folder) return setFolder({ ...folder, path: file.path })
                  accept(file)
                }}
              >
                {file.folder ? <FolderOpen /> : <FileIcon file={file} />}
                <span>{file.name}</span>
              </button>
            ))}
            {saving && (
              <span role="status" className="doing">
                <Spinner />
                {tr('正在读取文件…')}
              </span>
            )}
            {files && !files.files.length && <p className="muted">{tr('这个目录暂无可选文件。')}</p>}
            {files?.next && (
              <button
                className="pick-row"
                disabled={saving || loading}
                onClick={() =>
                  void load(
                    (signal) => client.directory(folder.root.id, folder.path, '', signal, files.next),
                    (result) => setFiles({ ...result, files: [...files.files, ...result.files] }),
                    setProblem,
                  )
                }
              >
                {loading ? <Spinner /> : <ChevronRight />}
                {tr('继续加载 · 已显示 {0} / ', files.files.length)}
                {files.total}
              </button>
            )}
            {files?.more && !files.next && (
              <p className="muted">{tr('主机仅返回了前 {0} 项。', files.files.length)}</p>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="muted">
            {sourceOnly
              ? tr('选择一份文件。计划执行时，只会读取该路径的最新内容。')
              : locked
                ? tr('运行或排队期间可以添加文件，待工作结束后可更改目录。')
                : tr('勾选的目录可供助手读取。也可以点右侧箭头，只添加某个文件。')}
          </p>
          {home.roots.map((r) => (
            <div key={r.id} className="directory-row">
              <button
                className="pick-row"
                disabled={locked || saving}
                aria-pressed={roots.includes(r.id)}
                onClick={() =>
                  sourceOnly
                    ? setFolder({ root: r, path: '' })
                    : change(roots.includes(r.id) ? roots.filter((x) => x !== r.id) : [...roots, r.id])
                }
              >
                <FolderOpen />
                <span>
                  {r.name}
                  <small>{r.path}</small>
                </span>
                {roots.includes(r.id) && <Check className="accent" />}
              </button>
              {!sourceOnly && (
                <IconButton label={tr('查看 Git 改动 {0}', r.name)} onClick={() => inspect(r)}>
                  <GitBranch />
                </IconButton>
              )}
              <IconButton
                label={tr('浏览 {0}', r.name)}
                onClick={() => setFolder({ root: r, path: '' })}
              >
                <ChevronRight />
              </IconButton>
            </div>
          ))}
          <AddRoot
            disabled={saving}
            scope={locked ? 'locked' : roots.join(',')}
            selected={(r) => {
              if (sourceOnly) setFolder({ root: r, path: '' })
              else if (!locked && !roots.includes(r.id)) change([...roots, r.id])
            }}
          />
          <div className="actions">
            <button className="primary" disabled={saving} onClick={() => accept()}>
              {tr('完成')}
            </button>
          </div>
        </>
      )}
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
    </Dialog>
  )
}
