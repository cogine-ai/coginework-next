import { tr } from './i18n/extensions.ts'
import { programRuntime, type SkillDependencies } from '../src/protocol/skill-files.ts'
export function SkillManifest({
  value,
  expanded = false,
}: {
  value?: SkillDependencies
  expanded?: boolean
}) {
  if (!value) return null
  const { programs, runnable, missing, problems, helpers } = value
  const pending = missing.length + problems.length
  if (!programs.length && !pending && !helpers) return null
  return (
    <details className="skill-manifest" open={expanded}>
      <summary>
        {tr(
          '步骤和依赖 · {0} 个程序入口{1}',
          runnable.length,
          pending ? tr(' · {0} 处引用待核对', pending) : '',
        )}
      </summary>
      {!!programs.length && (
        <ul>
          {programs.map((path) => (
            <li key={path}>
              <code>{path}</code> ·{' '}
              {programRuntime(path) === 'node'
                ? 'Node.js'
                : programRuntime(path) === 'python'
                  ? tr('需 Python 3')
                  : tr('仅保存，暂无对应运行环境')}
            </li>
          ))}
        </ul>
      )}
      {!!helpers && <small>{tr('另有 {0} 份程序依赖或静态资源。', helpers)}</small>}
      {pending > 0 && (
        <div role="status">
          {!!missing.length && <p>{tr('未随包提供 · {0}', missing.join(tr('、')))}</p>}
          {!!problems.length && <p>{tr('目录外或不支持的引用 · {0}', problems.join(tr('、')))}</p>}
          <small>{tr('请核对这些步骤是否需要其他文件。可补齐目录后重选，也可仅使用现有步骤。')}</small>
        </div>
      )}
    </details>
  )
}
