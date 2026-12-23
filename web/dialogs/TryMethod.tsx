import { describe } from '../i18n/tables.ts'
import { modelName, commandName } from '../i18n/labels.ts'
import { tr } from '../i18n/methods.ts'
import { Paperclip, ChevronDown } from 'lucide-react'
import { useState } from 'react'
import type { Method } from '../../src/protocol/views.ts'
import { requiredColumns } from '../../src/protocol/analysis.ts'
import { useDesk } from '../context.ts'
import { client, message } from '../state/session.ts'
import { Form, Page } from './Page.tsx'

export function TryMethod({ method: m, back }: { method: Method; back: () => void }) {
  const { send, modal, nav, home, toast } = useDesk()
  const [files, select] = useState<File[]>([])
  const [input, type] = useState('')
  const [expected, want] = useState('')
  const [model, choose] = useState('')
  const local = !!m.recipe || !!m.shortcut
  async function run() {
    const current = home.methods.find(
      (row) => row.id === m.id && row.enabled && row.agentId === m.agentId,
    )
    if (!current || current.revision !== m.revision)
      throw Error(tr('方法已更新或停用，请返回重新选择。'))
    if (!files.length && !input.trim()) throw Error(tr('请先添加新材料。'))
    const ids = []
    for (const file of files) ids.push((await client.upload(file.name, file)).id)
    const text = m.recipe
      ? ''
      : input.trim() + (expected.trim() ? tr('\n期望结果\n{0}', expected.trim()) : '')
    const { taskId } = await send({
      kind: 'task.start',
      agentId: m.agentId,
      methodId: m.id,
      methodRevision: m.revision,
      model: local ? 'workbench' : model || undefined,
      title: tr('试用 · {0}', m.name),
      text,
      files: ids,
    })
    modal()
    nav(taskId, m.agentId)
  }
  return (
    <Page title={tr('试用 · {0}', m.name)}>
      <Form cancel={back} save={run} submit={tr('在新任务中试用')}>
        <p className="muted">{tr('第 {0} 版 · 在新任务中使用本次材料，原任务不变。', m.revision)}</p>
        {m.guide && (
          <button
            type="button"
            className="secondary"
            onClick={async () => {
              try {
                const { taskId } = await send({
                  kind: 'method.example',
                  methodId: m.id,
                  revision: m.revision,
                  model: model || undefined,
                })
                modal()
                nav(taskId, m.agentId)
              } catch (e) {
                toast(message(e))
              }
            }}
          >
            {tr('先试公开样例')}
          </button>
        )}
        <details className="steps">
          <summary>
            {tr('查看本次做法')}
            <ChevronDown aria-hidden />
          </summary>
          <p className="plain">{m.instructions}</p>
        </details>
        {m.recipe ? (
          <>
            <strong>{tr('期望结果')}</strong>
            <p>{describe(m.recipe)}</p>
            <small>{tr('需要包含 {0} 的明细表', requiredColumns(m.recipe).join(tr('、')))}</small>
          </>
        ) : (
          <>
            <label className="field">
              {tr('新材料或要求')}
              <textarea
                rows={4}
                value={input}
                onChange={(e) => type(e.target.value)}
                placeholder={tr('粘贴文字，或说明要处理的内容')}
              />
            </label>
            {m.shortcut ? (
              <p>{tr('将通过 /{0} 在本机处理', commandName(m.shortcut))}</p>
            ) : (
              <label className="field">
                {tr('期望结果')}
                <textarea
                  rows={2}
                  value={expected}
                  onChange={(e) => want(e.target.value)}
                  placeholder={m.description || tr('希望得到什么？')}
                />
              </label>
            )}
          </>
        )}
        <label className="trial-files">
          <Paperclip aria-hidden />
          <span>{tr('选择新材料')}</span>
          <small>{files.length ? files.map((f) => f.name).join(tr('、')) : tr('尚未选择')}</small>
          <input
            type="file"
            aria-label={tr('选择新材料')}
            multiple={!m.recipe}
            accept={m.recipe ? '.csv,.tsv,.xlsx' : undefined}
            onChange={(e) => select(Array.from(e.currentTarget.files ?? []))}
          />
        </label>
        {!local && (
          <label className="field">
            {tr('使用模型')}
            <select value={model} onChange={(e) => choose(e.target.value)}>
              <option value="">{tr('助手默认模型')}</option>
              {home.models
                .filter((m) => m.id !== 'workbench')
                .map((model) => (
                  <option key={model.id} value={model.id}>
                    {modelName(model)}
                  </option>
                ))}
            </select>
          </label>
        )}
      </Form>
    </Page>
  )
}
