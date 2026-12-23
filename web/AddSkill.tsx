import { tr } from './i18n/extensions.ts'
import { useState, useMemo } from 'react'
import { FileText, FolderOpen } from 'lucide-react'
import { SkillManifest } from './SkillManifest.tsx'
import {
  documentPath,
  binaryPath,
  collectSkill,
  encodeDocument,
  skillSelection,
  type SkillDocument,
} from '../src/protocol/skill-files.ts'

type SkillProps = {
  back: () => void
  save: (id: string, markdown: string, documents?: SkillDocument[]) => Promise<void>
  busy: boolean
}
async function read(file: File) {
  return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
}
async function inspect(files: File[], folder: boolean) {
  const rows = files.map((file) => ({
    file,
    path: folder ? file.webkitRelativePath.split('/').slice(1).join('/') : 'SKILL.md',
  }))
  const main = rows.filter((r) => r.path === 'SKILL.md')
  if (main.length !== 1) throw Error(tr('请选择直接包含 SKILL.md 的技能目录。'))
  if (main[0]!.file.size > 128000) throw Error(tr('SKILL.md 超过 128 KB，请缩短正文。'))
  const markdown = await read(main[0]!.file)
  const available = rows.filter((r) => documentPath(r.path))
  const byPath = new Map(available.map((r) => [r.path, r.file]))
  if (available.length !== byPath.size) throw Error(tr('目录有重名文件，请核对。'))
  const walk = collectSkill(
    markdown,
    available.map((r) => ({ path: r.path, size: r.file.size })),
  )
  let step = walk.next()
  while (!step.done) {
    const path = step.value
    step = walk.next(encodeDocument(path, new Uint8Array(await byPath.get(path)!.arrayBuffer())))
  }
  const documents = step.value.documents
  return { markdown, documents, skipped: files.length - documents.length - 1 }
}
export function AddSkill({ save, back, busy }: SkillProps) {
  const [id, name] = useState('')
  const [markdown, body] = useState('')
  const [error, warn] = useState('')
  const [loading, loadingFiles] = useState(false)
  const [documents, setDocuments] = useState<SkillDocument[]>([])
  const [disabled, exclude] = useState<string[]>([])
  const [skipped, skip] = useState(0)
  const dependencies = useMemo(
    () =>
      skillSelection(
        markdown,
        documents.filter((d) => !disabled.includes(d.path)),
      ),
    [markdown, documents, disabled],
  )
  const selected = documents.filter((d) => dependencies.paths.includes(d.path))
  async function load(input: HTMLInputElement, folder = false) {
    const files = Array.from(input.files ?? [])
    if (!files.length) return
    input.value = ''
    loadingFiles(true)
    warn('')
    try {
      const value = await inspect(files, folder)
      body(value.markdown)
      setDocuments(value.documents)
      skip(value.skipped)
      exclude([])
      const slug = /^name:\s*([a-zA-Z0-9_-]{1,64})\s*$/m.exec(value.markdown)?.[1]
      const directory = files[0]?.webkitRelativePath.split('/')[0]
      name(slug ?? (directory && /^[a-zA-Z0-9_-]{1,64}$/.test(directory) ? directory : ''))
    } catch (e) {
      warn(
        e instanceof Error && e.constructor === Error
          ? e.message
          : tr('请检查文件是否可读，并使用 UTF-8 编码。'),
      )
    } finally {
      loadingFiles(false)
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!loading && !busy && !error) void save(id, markdown, selected.length ? selected : undefined)
      }}
    >
      <p>{tr('选择文件、导入目录，或直接粘贴技能内容。')}</p>
      <div className="fields">
        <label className="secondary skill-folder">
          <FileText />
          {tr('选择 SKILL.md')}
          <input
            aria-label={tr('技能文件')}
            type="file"
            disabled={busy || loading}
            accept=".md,text/markdown"
            onChange={(e) => void load(e.currentTarget)}
          />
        </label>
        <label className="secondary skill-folder">
          <FolderOpen />
          {tr('选择技能目录')}
          <input
            type="file"
            disabled={busy || loading}
            multiple
            ref={(input) => {
              input?.setAttribute('webkitdirectory', '')
            }}
            onChange={(e) => void load(e.currentTarget, true)}
          />
        </label>
      </div>
      {loading && (
        <p className="muted" role="status">
          {tr('正在读取目录…')}
        </p>
      )}
      <SkillManifest value={dependencies} expanded />
      {documents.length > 0 && (
        <details className="skill-documents" open>
          <summary>{tr('配套文件 · 已选 {0} / {1}', selected.length, documents.length)}</summary>
          <div>
            {documents.map((d) => (
              <div key={d.path} className="line">
                <label className="line wrap">
                  <input
                    type="checkbox"
                    checked={!disabled.includes(d.path)}
                    onChange={(e) =>
                      exclude(
                        e.target.checked
                          ? disabled.filter((path) => path !== d.path)
                          : [...disabled, d.path],
                      )
                    }
                  />
                  {d.path}
                </label>
                <details>
                  <summary>{tr('预览')}</summary>
                  <pre className="plain">
                    {binaryPath(d.path)
                      ? tr('静态资源 · {0} 字节', Math.floor((d.text.length * 3) / 4))
                      : d.text.slice(0, 2000)}
                    {!binaryPath(d.path) && d.text.length > 2000 ? '…' : ''}
                  </pre>
                </details>
              </div>
            ))}
          </div>
        </details>
      )}
      {skipped > 0 && <p className="muted">{tr('已跳过 {0} 个未引用或格式不支持的文件。', skipped)}</p>}
      <label className="field">
        {tr('技能标识')}
        <input
          value={id}
          required
          pattern="[A-Za-z0-9_\-]+"
          maxLength={64}
          placeholder={tr('用英文、数字、下划线或短横线命名')}
          onChange={(e) => name(e.target.value)}
        />
      </label>
      <label className="field">
        {tr('技能内容')}
        <textarea
          required
          rows={documents.length ? 4 : 7}
          value={markdown}
          maxLength={128000}
          placeholder={tr(
            '---\nname: 订单复核\ndescription: 月底对账\n---\n逐项核对退款与地区，列出异常订单。',
          )}
          onChange={(e) => body(e.target.value)}
        />
      </label>
      <small className="muted">
        {tr('说明与参考资料可按需发送给模型。导入时不会运行代码。')}
        {dependencies.runnable.length > 0 && tr('使用时只有主机逐次确认后才能运行程序。')}
      </small>
      {error && (
        <p className="error" role="alert">
          {error}
          <button className="quiet" type="button" onClick={() => warn('')}>
            {tr('继续编辑')}
          </button>
        </p>
      )}
      <div className="actions skill-actions">
        <button className="quiet" type="button" onClick={back} disabled={busy}>
          {tr('返回')}
        </button>
        <button
          className="primary"
          type="submit"
          disabled={!markdown.trim() || busy || loading || !!error}
        >
          {tr('保存技能')}
        </button>
      </div>
    </form>
  )
}
