import { stateLabel } from './i18n/receipts.ts'
import { modelName, modelProvider } from './i18n/labels.ts'
import { tr } from './i18n/extensions.ts'
import { useState, useEffect } from 'react'
import { ArrowLeft, CheckCircle2, ChevronRight, Cpu, Link2, Plus, RefreshCw } from 'lucide-react'
import type { Configure, ModelSettings, Connection } from '../src/protocol/models.ts'
import { client, message } from './state/session.ts'
import { Dialog, Spinner } from './ui.tsx'
import { useDesk } from './context.ts'

function KeyField({ value, edit }: { value: string; edit: (v: string) => void }) {
  return (
    <>
      <label className="field">
        {tr('API 密钥')}
        <input
          value={value}
          type="password"
          autoComplete="new-password"
          maxLength={4096}
          onChange={(e) => edit(e.target.value)}
          placeholder={tr('本机服务不需要密钥时可留空')}
        />
      </label>
      {value && (
        <small className="muted">
          {tr('保存后，密钥会以明文写入主机数据目录的 models.json。也可通过主机环境变量配置服务。')}
        </small>
      )}
    </>
  )
}
type Actions = {
  busy: boolean
  apply: (a: Configure, text: string) => Promise<void>
  back: () => void
  revision: number
}
function AddModel({ apply, busy, revision, back }: Actions) {
  const [apiKey, key] = useState('')
  const [name, label] = useState('')
  const [baseUrl, address] = useState('')
  const [model, select] = useState('')
  const [found, list] = useState<string[]>([])
  const [load, working] = useState(false)
  const [error, warn] = useState('')
  const [context, tokens] = useState('32768')
  const [vision, image] = useState(false)
  const [prefer, toggle] = useState(true)
  async function probe() {
    if (load) return
    working(true)
    warn('')
    try {
      const rows = await client.probe({ baseUrl, apiKey })
      list(rows)
      if (!model && rows.length === 1) select(rows[0]!)
    } catch (e) {
      warn(message(e))
    } finally {
      working(false)
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (load) return
        void apply(
          {
            kind: 'add',
            name: name.trim() || new URL(baseUrl).hostname,
            baseUrl,
            apiKey,
            model,
            window: Number(context),
            vision,
            prefer,
            revision,
          },
          tr('已添加模型'),
        )
      }}
    >
      <p className="muted">{tr('接入支持 Chat Completions 的服务。建议选用支持工具调用的模型。')}</p>
      <label className="field">
        {tr('服务地址')}
        <input
          autoFocus
          type="url"
          autoComplete="off"
          required
          disabled={load}
          value={baseUrl}
          onChange={(e) => {
            address(e.target.value)
            list([])
            warn('')
          }}
          placeholder="https://example.com/v1"
          maxLength={1024}
        />
      </label>
      <KeyField
        value={apiKey}
        edit={(v) => {
          key(v)
          list([])
        }}
      />
      <div className="line">
        <span>{tr('模型 ID')}</span>
        <span className="push" />
        <button
          className="quiet"
          type="button"
          onClick={probe}
          disabled={!baseUrl.trim() || busy || load}
        >
          {load ? <Spinner /> : <RefreshCw />}
          {tr('读取模型列表')}
        </button>
      </div>
      <input
        required
        autoComplete="off"
        aria-label={tr('模型 ID')}
        placeholder={tr('填写服务提供的模型 ID')}
        value={model}
        onChange={(e) => select(e.target.value)}
        maxLength={120}
      />
      {error && (
        <small className="error" role="alert">
          {error}
        </small>
      )}
      {found.length > 0 && (
        <label className="field">
          {tr('读取到 {0} 个模型', found.length)}
          <select
            aria-label={tr('可选模型')}
            value={found.includes(model) ? model : ''}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">{tr('选择一个模型')}</option>
            {found.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
      )}
      <div className="fields">
        <label className="field">
          {tr('服务简称')}
          <input
            placeholder={tr('可选')}
            maxLength={60}
            value={name}
            onChange={(e) => label(e.target.value)}
          />
        </label>
        <label className="field">
          {tr('上下文长度')}
          <input
            type="number"
            min={8192}
            max={2000000}
            required
            value={context}
            onChange={(e) => tokens(e.target.value)}
          />
        </label>
      </div>
      <label className="toggle">
        <input type="checkbox" checked={vision} onChange={(e) => image(e.target.checked)} />
        {tr('支持图片输入')}
      </label>
      <label className="toggle">
        <input type="checkbox" checked={prefer} onChange={(e) => toggle(e.target.checked)} />
        {tr('设为新任务默认模型')}
      </label>
      <div className="actions">
        <button type="button" className="quiet" onClick={back}>
          {tr('取消')}
        </button>
        <button disabled={busy || load} className="primary" type="submit">
          {tr('保存模型')}
        </button>
      </div>
    </form>
  )
}
function EditModel({
  connection: c,
  apply,
  busy,
  revision,
  back,
}: Actions & { connection: Connection }) {
  const [apiKey, key] = useState('')
  const [confirm, remove] = useState(false)
  return (
    <>
      <div className="pick-row">
        <Link2 />
        <span>
          {c.name} · {c.model}
          <small>{c.baseUrl}</small>
        </span>
      </div>
      {confirm ? (
        <>
          <p>{tr('移除后，使用这个模型的任务和助手需要重新选择模型。已有记录会保留。')}</p>
          <div className="actions">
            <button className="quiet" onClick={() => remove(false)}>
              {tr('取消')}
            </button>
            <button
              className="secondary danger"
              disabled={busy}
              onClick={() => void apply({ kind: 'remove', revision, id: c.id }, tr('已移除连接'))}
            >
              {tr('确认移除')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted">
            {c.hasKey ? tr('主机已保存密钥。要替换，请输入新的密钥。') : tr('当前没有配置密钥。')}
          </p>
          <KeyField value={apiKey} edit={key} />
          <div className="actions">
            <button className="quiet danger" onClick={() => remove(true)}>
              {tr('移除连接')}
            </button>
            <span className="push" />
            <button className="quiet" onClick={back}>
              {tr('返回')}
            </button>
            <button
              className="secondary"
              disabled={busy || (!c.hasKey && !apiKey.trim())}
              onClick={() => void apply({ kind: 'key', id: c.id, apiKey, revision }, tr('密钥已更新'))}
            >
              {apiKey ? tr('保存密钥') : tr('清除密钥')}
            </button>
          </div>
        </>
      )}
    </>
  )
}
export function Models() {
  const { session, modal, toast } = useDesk()
  const [state, set] = useState<ModelSettings>()
  const [error, warn] = useState('')
  const [busy, lock] = useState(false)
  const [mode, open] = useState<'add' | Connection>()
  useEffect(() => {
    const ac = new AbortController()
    void client
      .models(ac.signal)
      .then((s) => {
        if (!ac.signal.aborted) set(s)
      })
      .catch((e) => {
        if (!ac.signal.aborted) warn(message(e))
      })
    return () => ac.abort()
  }, [])
  function move(value?: typeof mode) {
    open(value)
    warn('')
  }
  async function apply(change: Configure, text: string) {
    if (busy) return
    lock(true)
    warn('')
    try {
      const saved = await client.changeModels(change)
      set(saved)
      move()
      session.refresh()
      toast(text)
    } catch (e) {
      warn(message(e))
    } finally {
      lock(false)
    }
  }
  const actions = { apply, busy, back: () => move(), revision: state?.revision ?? 0 }
  return (
    <Dialog
      title={!mode ? tr('模型服务') : mode === 'add' ? tr('添加兼容模型') : tr('管理连接')}
      close={() => modal()}
    >
      <div className="dialog-body">
        {!state && !error && <Spinner />}
        {mode === 'add' ? (
          <AddModel {...actions} />
        ) : mode ? (
          <EditModel connection={mode} {...actions} />
        ) : (
          state && (
            <>
              {state.disabled ? (
                <p className="muted">{stateLabel(state.disabled)}</p>
              ) : (
                <>
                  <label className="field">
                    {tr('新任务默认模型')}
                    <select
                      value={state.preferred}
                      disabled={busy}
                      onChange={(e) =>
                        void apply(
                          { kind: 'prefer', revision: state.revision, model: e.target.value },
                          tr('已更新默认模型'),
                        )
                      }
                    >
                      {state.list.map((m) => (
                        <option key={m.id} value={m.id}>
                          {modelProvider(m)} · {modelName(m)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="muted">
                    {tr('已有任务和指定过模型的助手保持原设置。本地工具可以离线使用斜杠指令。')}
                  </p>
                  {state.localDiscovery && (
                    <button
                      className="pick-row"
                      disabled={busy}
                      onClick={() =>
                        void apply(
                          { kind: 'refresh', revision: state.revision },
                          tr('已重新检测本机模型'),
                        )
                      }
                    >
                      <Cpu />
                      <span>
                        {tr('重新检测 Ollama')}
                        <small>{tr('检测这台主机已安装的模型')}</small>
                      </span>
                      {busy ? <Spinner /> : <RefreshCw />}
                    </button>
                  )}
                  <button className="pick-row" onClick={() => move('add')} disabled={busy}>
                    <Plus />
                    <span>
                      {tr('添加模型')}
                      <small>{tr('兼容 OpenAI 的其他服务')}</small>
                    </span>
                    <ChevronRight />
                  </button>
                  {state.connections.length > 0 && (
                    <section>
                      <h3>{tr('已添加的连接')}</h3>
                      {state.connections.map((c) => (
                        <button
                          key={c.id}
                          className="pick-row model-connection"
                          disabled={busy}
                          onClick={() => move(c)}
                        >
                          <Link2 />
                          <span>
                            {c.name} · {c.model}
                            <small>{c.baseUrl}</small>
                          </span>
                          {state.preferred === c.id + '/' + c.model && <CheckCircle2 className="ok" />}
                          <ChevronRight />
                        </button>
                      ))}
                    </section>
                  )}
                </>
              )}
              <div className="actions">
                <button className="quiet" onClick={() => modal('settings')}>
                  <ArrowLeft />
                  {tr('设置')}
                </button>
                <span className="push" />
                <button className="primary" onClick={() => modal()}>
                  {tr('完成')}
                </button>
              </div>
            </>
          )
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  )
}
