import { describe } from '../i18n/tables.ts'
import { commandName } from '../i18n/labels.ts'
import { tr } from '../i18n/methods.ts'
import { useEffect, useRef, useState } from 'react'
import {
  guideFiles,
  guideSources,
  toGuide,
  decodeGuide,
  needKey,
  resolveGuide,
  type Binding,
  type Guide,
  type Need,
  type Example,
} from '../../src/protocol/method-guide.ts'
import type { Method } from '../../src/protocol/views.ts'
import { useDesk } from '../context.ts'
import { client, message } from '../state/session.ts'
import { AddRoot } from '../Directories.tsx'
import { Form, Page } from './Page.tsx'

type Back = { back: () => void }
async function textFile(f: File) {
  if (f.size > 140000) throw Error(tr('请使用较小的公开文本。'))
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await f.arrayBuffer())
}
// Read exactly the listed text files. A file input never forwards a
// directory tree, a local path or the contents of unrelated material.
export async function readGuide(input: FileList) {
  const files = new Map<string, File>()
  for (const f of Array.from(input)) {
    const path = f.webkitRelativePath.split('/').slice(1).join('/')
    if (files.has(path)) throw Error(tr('目录中有重名文件。'))
    files.set(path, f)
  }
  async function read(name: string) {
    const file = files.get(name)
    if (!file) throw Error(tr('目录缺少 {0}', name))
    return textFile(file)
  }
  const body = await read('method.json')
  const loaded = new Map([['method.json', body]])
  await Promise.all(guideSources(body).map(async (name) => loaded.set(name, await read(name))))
  return decodeGuide((name) => loaded.get(name)!)
}

function Preview({ value: g }: { value: Guide }) {
  const files = guideFiles(g)
  return (
    <>
      <h3>{tr('{0} · 第 {1} 版', g.name, g.revision)}</h3>
      {!!g.description && <p>{g.description}</p>}
      <p className="plain">{g.instructions}</p>
      {g.recipe && <p>{describe(g.recipe)}</p>}
      {g.shortcut && <p>{tr('本机快捷指令 /{0}', commandName(g.shortcut))}</p>}
      <strong>{tr('公开样例')}</strong>
      <p className="plain">{g.example.prompt}</p>
      <strong>{tr('验收条件')}</strong>
      <p className="plain">{g.example.checks}</p>
      <details className="steps">
        <summary>{tr('查看目录中的 {0} 份文件', Object.keys(files).length)}</summary>
        {Object.entries(files).map(([path, text]) => (
          <div key={path}>
            <strong>{path}</strong>
            <pre className="plain">{text}</pre>
          </div>
        ))}
      </details>
    </>
  )
}

function Mappings({
  value: g,
  choices,
  set,
}: {
  value: Guide
  choices: Binding[]
  set: (b: Binding[]) => void
}) {
  const { home } = useDesk()
  const resolved = resolveGuide(g.requires, choices, home.extensions)
  if (!g.requires.length) return <p>{tr('不依赖本机扩展。')}</p>
  return (
    <>
      <h3>{tr('在本机使用')}</h3>
      {resolved.map(({ need: n, selection, reason }) => {
        const key = needKey(n)
        const local = home.extensions.filter((e) => e.source === n.source && e.available)
        return (
          <label className="field" key={key}>
            {n.purpose} · {n.optional ? tr('可选') : tr('必需')}
            <small>
              {key}
              {n.version ? ' @ ' + n.version : ''}
              {n.tools?.length ? ' · ' + n.tools.join(tr('、')) : ''}
            </small>
            {n.source !== 'builtin' && (
              <select
                aria-label={tr('对应到 {0}', key)}
                value={selection.local}
                onChange={(e) => {
                  const local = e.target.value
                  set([
                    ...choices.filter((x) => needKey(x) !== key),
                    {
                      source: n.source,
                      id: n.id,
                      local,
                      version: home.extensions.find((x) => x.source === n.source && x.id === local)
                        ?.version,
                    },
                  ])
                }}
              >
                {!local.some((e) => e.id === selection.local) && (
                  <option value={selection.local}>{tr('未接入 · {0}', selection.local)}</option>
                )}
                {local.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} · {e.id}
                    {e.version ? ' @ ' + e.version.slice(0, 10) : ''}
                  </option>
                ))}
              </select>
            )}
            <small>
              {reason
                ? n.optional
                  ? tr('{0}，可跳过', reason)
                  : tr('{0}。请到扩展与工具连接或换一个对应项。', reason)
                : tr('本机已提供')}
            </small>
          </label>
        )
      })}
    </>
  )
}
export function ReceiveGuide({ method, back }: { method?: Method } & Back) {
  const { agent, send, modal, nav, toast, home } = useDesk()
  const [value, load] = useState<Guide>()
  const [choices, set] = useState<Binding[]>(method?.guide?.bindings ?? [])
  const [error, warn] = useState('')
  const generation = useRef(0)
  useEffect(() => {
    if (!method) return
    let live = true
    client.methodExample(method.id, method.revision).then(
      (v) => {
        if (live) load(v)
      },
      (e) => {
        if (live) warn(message(e))
      },
    )
    return () => {
      live = false
    }
  }, [method])
  const title = method ? tr('公开样例与依赖') : tr('导入方法目录')
  const mapped = value ? resolveGuide(value.requires, choices, home.extensions) : []
  const blocked = mapped.some((x) => x.reason && !x.need.optional)
  const bindings = mapped.filter((x) => !x.reason).map((x) => x.selection)
  const changed = method?.guide && JSON.stringify(bindings) !== JSON.stringify(method.guide.bindings)
  async function save() {
    if (!value || blocked) throw Error(tr('请先对应必需的依赖。'))
    if (method) {
      if (changed) {
        await send({ kind: 'method.bind', methodId: method.id, revision: method.revision, bindings })
        toast(tr('已保存本机依赖对应关系。'))
        back()
        return
      }
      const receipt = await send({
        kind: 'method.example',
        methodId: method.id,
        revision: method.revision,
      })
      modal()
      nav(receipt.taskId, method.agentId)
      return
    }
    await send({ kind: 'method.import', agentId: agent.id, guide: value, bindings })
    toast(tr('已导入「{0}」，尚未运行。', value.name))
    back()
  }
  return (
    <Page title={title}>
      {!method && (
        <label className="field">
          {tr('选择包含 METHOD.md 的目录')}
          <input
            type="file"
            multiple
            {...{ webkitdirectory: '' }}
            ref={(node) => {
              node?.setAttribute('webkitdirectory', '')
            }}
            onChange={async (e) => {
              const files = e.target.files
              const n = ++generation.current
              set([])
              load(undefined)
              warn('')
              if (!files?.length) return
              try {
                const guide = await readGuide(files)
                if (n === generation.current) load(guide)
              } catch (err) {
                if (n === generation.current) warn(message(err))
              }
            }}
          />
          <small>{tr('仅载入方法、清单、验收条件和声明的样例，不安装插件或连接服务。')}</small>
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      {value ? (
        <Form
          save={save}
          cancel={back}
          submit={method ? (changed ? tr('保存本机映射') : tr('独立试跑样例')) : tr('加入方法库')}
        >
          <Preview value={value} />
          <Mappings value={value} choices={choices} set={set} />
          {method && changed && <small>{tr('将生成新版本，使用旧版的固定计划会暂停。')}</small>}
          {method && !changed && (
            <p>
              {tr(
                '只使用示例材料，不会提交外部操作。{0}',
                !method.recipe && !method.shortcut ? tr('试跑会使用当前对话模型。') : '',
              )}
            </p>
          )}
          {method?.guide && value.requires.some((n) => n.source !== 'builtin') && (
            <button
              type="button"
              className="quiet"
              onClick={() => set(choices.map(({ version: _, ...c }) => c))}
            >
              {tr('重新核对本机版本')}
            </button>
          )}
        </Form>
      ) : (
        <button className="quiet" onClick={back}>
          {tr('返回')}
        </button>
      )}
    </Page>
  )
}

export function ShareGuide({ method, back }: { method: Method } & Back) {
  const { home, toast } = useDesk()
  const [root, select] = useState(home.roots[0]?.id ?? '')
  const [folder, rename] = useState('method-' + method.revision)
  const [sample, edit] = useState<Example>({ prompt: '', checks: '' })
  const [needs, requireItems] = useState<Need[]>(method.guide?.requires ?? [])
  const [problem, warn] = useState('')
  const [preview, inspect] = useState<Guide>()
  const [loading, lock] = useState(!!method.guide)
  useEffect(() => {
    if (!method.guide) return
    let live = true
    client
      .methodExample(method.id, method.revision)
      .then(
        (g) => {
          if (live) edit(g.example)
        },
        (e) => {
          if (live) warn(message(e))
        },
      )
      .finally(() => {
        if (live) lock(false)
      })
    return () => {
      live = false
    }
  }, [method])
  async function save() {
    if (!preview) {
      if (!sample.prompt.trim() || !sample.checks.trim())
        throw Error(tr('请填写一条公开样例和验收条件。'))
      if (loading || problem) throw Error(tr('请先核对样例文件。'))
      inspect(toGuide(method, sample, needs))
      return
    }
    if (!root || !folder.trim()) throw Error(tr('请选择位置和新目录名。'))
    const result = await client.exportMethod(root, folder.trim(), preview)
    toast(tr('已写出 {0} 份文件 · {1}', result.files.length, result.root))
    back()
  }
  const available = home.extensions.filter((e) => e.available && e.source !== 'builtin')
  return (
    <Page title={preview ? tr('确认分享范围') : tr('分享做法')}>
      <Form
        cancel={preview ? () => inspect(undefined) : back}
        submit={preview ? tr('写入新目录') : tr('预览分享内容')}
        save={save}
      >
        {preview ? (
          <>
            <Preview value={preview} />
            <p>{tr('请逐项确认文字和样例适合公开。清单不含本机对应关系、密钥配置和任务历史。')}</p>
            <label className="field">
              {tr('目标工作目录')}
              <select value={root} onChange={(e) => select(e.target.value)}>
                <option value="">{tr('选择位置')}</option>
                {home.roots.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.path}
                  </option>
                ))}
              </select>
            </label>
            <AddRoot scope={root} selected={(r) => select(r.id)} />
            <label className="field">
              {tr('新目录名')}
              <input maxLength={60} value={folder} onChange={(e) => rename(e.target.value)} />
            </label>
          </>
        ) : (
          <>
            <h3>{tr('{0} · 第 {1} 版', method.name, method.revision)}</h3>
            <p className="plain">{method.instructions}</p>
            <p>{tr('只分享已保存的做法。用虚构数据写一条别人可以亲自验证的任务。')}</p>
            <label className="field">
              {tr('样例要求')}
              <textarea
                rows={3}
                maxLength={3000}
                disabled={loading}
                value={sample.prompt}
                onChange={(e) => edit({ ...sample, prompt: e.target.value, verify: undefined })}
              />
            </label>
            <label className="field">
              {tr('公开样例材料{0}', method.recipe ? tr(' · CSV 或 TSV') : tr('（可选）'))}
              <input
                type="file"
                disabled={loading}
                accept=".csv,.tsv,.txt,.md,.json"
                onChange={async (e) => {
                  const f = e.target.files?.[0]
                  warn('')
                  if (!f) return
                  lock(true)
                  try {
                    const text = await textFile(f)
                    edit((prev) => ({ ...prev, material: { name: f.name, text }, verify: undefined }))
                  } catch (e) {
                    warn(message(e))
                  } finally {
                    lock(false)
                  }
                }}
              />
              {sample.material && <small>{sample.material.name}</small>}
            </label>
            {problem && <p role="alert">{problem}</p>}
            <label className="field">
              {tr('验收条件')}
              <textarea
                rows={3}
                disabled={loading}
                maxLength={3000}
                value={sample.checks}
                onChange={(e) => edit({ ...sample, checks: e.target.value, verify: undefined })}
                placeholder={tr('打开实际成果，逐项说明怎样才算正确')}
              />
            </label>
            {sample.verify && (
              <small>{tr('已包含可自动核对的样例条件。更换样例后只保留你填写的文字条件。')}</small>
            )}
            {needs.map((n, i) => (
              <div key={needKey(n)} className="actions">
                <span>
                  {needKey(n)} · {n.purpose}
                </span>
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={!!n.optional}
                    onChange={(e) =>
                      requireItems(
                        needs.map((x, index) =>
                          index === i ? { ...x, optional: e.target.checked } : x,
                        ),
                      )
                    }
                  />
                  {tr('可选')}
                </label>
                <button
                  type="button"
                  className="quiet"
                  onClick={() => requireItems(needs.filter((x) => x !== n))}
                >
                  {tr('移除依赖')}
                </button>
              </div>
            ))}
            {!!available.length && (
              <label className="field">
                {tr('声明依赖')}
                <select
                  value=""
                  onChange={(e) => {
                    const n = available.find((x) => needKey(x) === e.target.value)
                    if (n)
                      requireItems([
                        ...needs,
                        {
                          id: n.id,
                          source: n.source,
                          purpose: n.name,
                          optional: true,
                          version: n.source === 'mcp' ? undefined : n.version,
                        },
                      ])
                  }}
                >
                  <option value="">{tr('只记录标识和用途，不带配置')}</option>
                  {available
                    .filter((x) => !needs.some((n) => needKey(n) === needKey(x)))
                    .map((e) => (
                      <option key={needKey(e)} value={needKey(e)}>
                        {e.name} · {e.source}
                      </option>
                    ))}
                </select>
              </label>
            )}
          </>
        )}
      </Form>
    </Page>
  )
}
