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
        步骤和依赖 · {runnable.length} 个程序入口{pending ? ' · ' + pending + ' 处引用待核对' : ''}
      </summary>
      {!!programs.length && (
        <ul>
          {programs.map((path) => (
            <li key={path}>
              <code>{path}</code> ·{' '}
              {programRuntime(path) === 'node'
                ? 'Node.js'
                : programRuntime(path) === 'python'
                  ? '需 Python 3'
                  : '仅保存，暂无对应运行环境'}
            </li>
          ))}
        </ul>
      )}
      {!!helpers && <small>另有 {helpers} 份程序依赖或静态资源。</small>}
      {pending > 0 && (
        <div role="status">
          {!!missing.length && <p>未随包提供 · {missing.join('、')}</p>}
          {!!problems.length && <p>目录外或不支持的引用 · {problems.join('、')}</p>}
          <small>请核对这些步骤是否需要其他文件。可补齐目录后重选，也可仅使用现有步骤。</small>
        </div>
      )}
    </details>
  )
}
