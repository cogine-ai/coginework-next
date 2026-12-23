import { tr } from './i18n/extensions.ts'
import { ConnectorMapping } from './ConnectorMapping.tsx'
import { mappedRules, type Mapping } from '../src/protocol/connector-rules.ts'
import { useState } from 'react'
import { ChevronDown, Plug, ShieldCheck } from 'lucide-react'
import { mcpConfig, type Connector, type ToolsView } from '../src/protocol/extensions.ts'
import { client, message } from './state/session.ts'
import { Spinner } from './ui.tsx'

type Props = {
  back: () => void
  save: (connector: Connector, credential?: string) => Promise<void>
  busy: boolean
}
export function AddConnector({ back, save, busy }: Props) {
  const [kind, select] = useState<'stdio' | 'http'>('http')
  const [id, name] = useState('')
  const [about, describe] = useState('')
  const [command, exec] = useState('')
  const [url, address] = useState('')
  const [args, params] = useState('')
  const [env, variables] = useState('')
  const [token, auth] = useState('')
  const [temporary, local] = useState(false)
  const [secret, enter] = useState('')
  const credential = temporary && kind === 'http' ? secret.trim() : undefined
  const [status, checking] = useState(false)
  const [list, tools] = useState<ToolsView[]>()
  const [error, warn] = useState('')
  const [allow, setAllow] = useState<string[]>([])
  const [readOnly, setRead] = useState<string[]>([])
  const [rules, changeRules] = useState('')
  const [mappings, map] = useState<Mapping[]>([])
  const selected = mappings.filter((m) => allow.includes(m.tool) && !readOnly.includes(m.tool))
  function enable() {
    if (!rules.trim() && !selected.length) return save(config, credential)
    if (!rules.trim())
      for (const rule of selected) {
        if (!rule.receipt.trim() && !rule.read) return warn(tr('请选择只读查询或填写回执字段。'))
        if (rule.read && !readOnly.includes(rule.read))
          return warn(tr('已选的查询不再是只读工具，请重新选择。'))
        if (
          rule.read &&
          (!rule.key.trim() || !rule.identity.trim() || !rule.change.trim() || !rule.observed.trim())
        )
          return warn(tr('请填写对象编号和变更字段对应的提交参数与查回字段。'))
        if (rule.read && !!rule.revision.trim() !== !!rule.version.trim())
          return warn(tr('请同时填写版本参数和查回的版本，无版本时两项均留空。'))
        if (rule.receipt && !rule.confirmed.trim()) return warn(tr('请填写表示成功的回执值。'))
      }
    try {
      const input = rules.trim() ? JSON.parse(rules) : mappedRules(selected)
      const spec = Array.isArray(input) ? { checks: input } : input
      if (
        !spec ||
        typeof spec !== 'object' ||
        Object.keys(spec).some((k) => !['checks', 'operations', 'receipts'].includes(k))
      )
        throw Error()
      const parsed = mcpConfig.safeParse({
        ...config,
        checks: spec.checks,
        operations: spec.operations,
        receipts: spec.receipts,
      })
      if (parsed.success) return save(parsed.data, credential)
      warn(tr('请检查工具名、只读设置和比较字段。检查条件必须引用已选择的工具。'))
    } catch {
      warn(tr('请填写 JSON 数组或包含 checks、operations 或 receipts 的对象。'))
    }
  }
  const common = { id, enabled: true, description: about, allow, readOnly, timeoutMs: 30000 }
  const config: Connector =
    kind === 'stdio'
      ? {
          ...common,
          transport: 'stdio',
          command,
          args: args.split(/\r?\n/).filter(Boolean),
          env: env.split(/[\s,]+/).filter(Boolean),
        }
      : {
          ...common,
          transport: 'http',
          url,
          tokenEnv: temporary ? undefined : token.trim() || undefined,
          temporary: temporary ? true : undefined,
        }
  async function probe() {
    checking(true)
    warn('')
    setRead([])
    setAllow([])
    map([])
    changeRules('')
    try {
      const data = await client.manageExtensions({
        kind: 'probe',
        credential,
        config: { ...config, allow: [], readOnly: [] },
      })
      if (!data.tools?.length) {
        warn(tr('这个服务还没有提供工具。'))
        return
      }
      tools(data.tools)
    } catch (e) {
      warn(message(e))
    } finally {
      checking(false)
    }
  }
  function toggle(items: string[], id: string) {
    return items.includes(id) ? items.filter((t) => t !== id) : [...items, id]
  }
  if (list)
    return (
      <>
        <p>{tr('发现 {0} 个工具。选择允许助手使用的工具，写入前会询问你。', list.length)}</p>
        <section>
          {list.map((t) => (
            <div className="ext-tool" key={t.name}>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={allow.includes(t.name)}
                  disabled={busy || (!allow.includes(t.name) && allow.length >= 64)}
                  onChange={() => {
                    setAllow(toggle(allow, t.name))
                    setRead(readOnly.filter((n) => n !== t.name))
                  }}
                />
                {t.name}
              </label>
              {t.description && <small className="muted wrap">{t.description}</small>}
              {allow.includes(t.name) && (
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={readOnly.includes(t.name)}
                    disabled={busy}
                    onChange={() => setRead(toggle(readOnly, t.name))}
                  />
                  {tr('我确认此工具只读，允许免确认调用')}
                </label>
              )}
            </div>
          ))}
        </section>
        <details className="steps">
          <summary>
            {tr('写入核对{0}', rules.trim() || selected.length ? tr(' · 已填写') : tr('（可选）'))}
            <ChevronDown aria-hidden />
          </summary>
          {!rules.trim() && (
            <ConnectorMapping
              list={list}
              allowed={allow}
              reads={readOnly}
              rows={mappings}
              onChange={(next) => {
                warn('')
                map(next)
              }}
            />
          )}
          <details className="steps">
            <summary>
              {tr('高级配置')}
              <ChevronDown aria-hidden />
            </summary>
            {selected.length > 0 && !rules.trim() && (
              <button
                className="quiet"
                onClick={() => {
                  changeRules(JSON.stringify(mappedRules(selected), null, 2))
                  map([])
                }}
              >
                {tr('改用 JSON 编辑当前设置')}
              </button>
            )}
            <label className="field">
              {tr('核对条件或操作定义（JSON）')}
              <small className="muted">
                {tr(
                  '提交前按本轮查到的原件核对条件，缺少依据或条件不符时不提交。设置 after 为 true 可要求提交后按原参数查询并比对结果。也可填入包含 checks 和 operations 的对象，按固定编号分别核对。例如 ',
                )}
                <code>{'{"operations":[{"tool":"assign","keys":["jobId"]}]}'}</code>
                {tr('。 若有专用回执，列出能确认成功的值。未列出的值保留待核对。例如')}
                <code>
                  {
                    '{"receipts":[{"tool":"assign","field":"status","confirmed":["done"],"queued":["waiting"],"reconnect":["login"]}]}'
                  }
                </code>
                {tr('。')}
              </small>
              <textarea
                rows={6}
                spellCheck={false}
                maxLength={48000}
                disabled={busy || (!rules.trim() && !!selected.length)}
                value={rules}
                placeholder={tr(
                  '[{"tool":"assign","label":"修订号","left":{"argument":"revision"},"op":"eq","right":{"read":"inspect","field":"job.revision"}}]',
                )}
                onChange={(e) => {
                  changeRules(e.target.value)
                  warn('')
                }}
              />
            </label>
          </details>
        </details>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button className="quiet" onClick={() => tools(undefined)} disabled={busy}>
            {tr('修改连接')}
          </button>
          <button className="primary" disabled={busy || !allow.length} onClick={() => void enable()}>
            {tr('启用所选工具')}
          </button>
        </div>
      </>
    )
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void probe()
      }}
    >
      <div className="fields">
        <label className="field">
          {tr('服务标识')}
          <input
            placeholder={tr('例如 orders')}
            value={id}
            maxLength={42}
            required
            pattern="[A-Za-z0-9_\-]+"
            onChange={(e) => name(e.target.value)}
            disabled={status}
          />
        </label>
        <label className="field">
          {tr('传输方式')}
          <select
            value={kind}
            onChange={(e) => {
              select(e.target.value === 'http' ? 'http' : 'stdio')
              enter('')
            }}
            disabled={status}
          >
            <option value="http">{tr('HTTP 服务')}</option>
            <option value="stdio">{tr('本机命令 · stdio')}</option>
          </select>
        </label>
      </div>
      <label className="field">
        {tr('用途')}
        <input
          value={about}
          maxLength={500}
          required
          placeholder={tr('让助手知道何时使用它')}
          onChange={(e) => describe(e.target.value)}
          disabled={status}
        />
      </label>
      {kind === 'http' ? (
        <>
          <label className="field">
            {tr('服务地址')}
            <input
              type="url"
              value={url}
              placeholder="https://example.org/mcp"
              required
              onChange={(e) => {
                address(e.target.value)
                enter('')
              }}
              disabled={status}
            />
          </label>
          <label className="toggle">
            <input
              type="checkbox"
              checked={temporary}
              onChange={(e) => {
                local(e.target.checked)
                enter('')
              }}
              disabled={status}
            />
            {tr('仅本次启动使用临时令牌')}
          </label>
          {temporary ? (
            <label className="field">
              {tr('临时访问令牌')}
              <input
                type="password"
                required
                value={secret}
                disabled={status}
                autoComplete="new-password"
                placeholder={tr('粘贴 Bearer 令牌，不含 Bearer 前缀')}
                maxLength={16384}
                onChange={(e) => enter(e.target.value)}
              />
            </label>
          ) : (
            <label className="field">
              {tr('令牌环境变量名（可选）')}
              <input
                value={token}
                placeholder={tr('例如 ORDERS_TOKEN')}
                onChange={(e) => auth(e.target.value)}
                disabled={status}
              />
            </label>
          )}
        </>
      ) : (
        <>
          <label className="field">
            {tr('可执行文件')}
            <input
              value={command}
              placeholder={tr('例如 node 或完整路径')}
              required
              onChange={(e) => exec(e.target.value)}
              disabled={status}
            />
          </label>
          <label className="field">
            {tr('启动参数，每行一个')}
            <textarea
              rows={3}
              value={args}
              placeholder={tr('/绝对路径/server.mjs')}
              onChange={(e) => params(e.target.value)}
              disabled={status}
            />
          </label>
          <label className="field">
            {tr('额外传递的环境变量名（可选）')}
            <input
              value={env}
              placeholder={tr('多个名称用逗号分隔')}
              onChange={(e) => variables(e.target.value)}
              disabled={status}
            />
          </label>
        </>
      )}
      <small className="muted">
        {kind === 'stdio'
          ? tr('读取目录会在主机上执行此命令。仅连接你信任的程序。')
          : tr('读取目录会访问此服务。')}{' '}
        {temporary && kind === 'http'
          ? tr('临时令牌将发送给上方服务。主机只在内存中保留，停用或重启后需重新提供。')
          : tr('凭据请填写主机环境变量名，连接信息会保存在本机配置文件中。')}
      </small>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="quiet" onClick={back}>
          {tr('取消')}
        </button>
        <button className="primary" type="submit" disabled={status}>
          {status ? <Spinner /> : kind === 'stdio' ? <ShieldCheck /> : <Plug />}
          {kind === 'stdio' ? tr('运行并读取工具') : tr('读取工具')}
        </button>
      </div>
    </form>
  )
}
