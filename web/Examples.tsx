import { tr } from './i18n/workspace.ts'
import { ArrowUpRight } from 'lucide-react'
export type Example = 'table' | 'note' | 'design'
function Paper({ kind }: { kind: Example }) {
  if (kind === 'table')
    return (
      <svg viewBox="0 0 86 70" aria-hidden="true">
        <g transform="rotate(-8 43 38)">
          <rect x="15" y="12" width="57" height="50" rx="5" fill="#469C86" />
          <rect x="13" y="9" width="57" height="50" rx="5" fill="#FAFFFE" stroke="#91BFB0" />
          <path d="M13 15q0-6 6-6h45q6 0 6 6v5H13Z" fill="#459C82" />
          <path d="M13 30h57M13 40h57M13 50h57M27 20v39M41 20v39M55 20v39" stroke="#C7DDD7" />
          <rect x="28" y="31" width="26" height="8" fill="#C3E4D6" />
          <path d="M19 15h12" stroke="white" strokeWidth="2" strokeLinecap="round" />
          <g transform="rotate(14 60 45)">
            <rect x="42" y="30" width="35" height="28" rx="5" fill="#22725E" />
            <path d="M50 50v-7m9 7V37m9 13V41" strokeWidth="4" strokeLinecap="round" stroke="white" />
          </g>
        </g>
      </svg>
    )
  if (kind === 'note')
    return (
      <svg viewBox="0 0 86 70" aria-hidden="true">
        <rect x="26" y="10" width="42" height="53" rx="4" fill="#9BBDEF" transform="rotate(9 47 39)" />
        <g transform="rotate(-6 40 35)">
          <path d="M22 7h27l11 11v38q0 4-4 4H22q-4 0-4-4V11q0-4 4-4Z" fill="#FAFBFF" stroke="#9EAFCB" />
          <path d="M49 7v9q0 3 3 3h8" fill="#D5E1F4" stroke="#A4B9DC" />
          <path d="M26 21h14" stroke="#456EAC" strokeLinecap="round" strokeWidth="3" />
          <path
            d="M26 30h26M26 36h26m-26 6h20M26 48h13"
            stroke="#B0C6E6"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </g>
        <path d="M50 45 68 22q2-3 5 0l2 2q2 2 0 4L56 50l-9 4Z" fill="#426AA9" />
        <path d="m50 45 6 5-9 4Z" fill="#F5BD6C" />
        <path d="m65 26 7 5" stroke="#AAC7ED" strokeWidth="2" />
      </svg>
    )
  return (
    <svg viewBox="0 0 86 70" aria-hidden="true">
      <rect x="12" y="14" width="53" height="43" rx="5" fill="#EDA975" transform="rotate(-10 39 36)" />
      <g transform="rotate(8 49 33)">
        <rect x="22" y="10" width="52" height="49" rx="4" fill="#FFFAF3" stroke="#D7B097" />
        <path d="M27 15h42v35H27Z" fill="#F8D7A4" />
        <circle cx="54" cy="26" r="8" fill="#EA744E" />
        <path d="M27 35q11-14 24 2l-9 13H27Z" fill="#D57250" />
        <path d="M27 48q15-3 28-14 7-5 14-3v19H27Z" fill="#86432E" />
        <path d="M27 54h13" stroke="#B69688" strokeWidth="1.8" strokeLinecap="round" />
      </g>
    </svg>
  )
}
export function Examples({ choose, disabled }: { choose: (e: Example) => void; disabled: boolean }) {
  const cards = [
    ['table', tr('分析表格'), tr('汇总订单，生成 Excel')],
    ['note', tr('整理笔记'), tr('把想法写成文档')],
    ['design', tr('设计海报'), tr('生成可编辑的画布')],
  ] as const
  return (
    <div className="examples" aria-label={tr('试试示例')}>
      {cards.map(([id, title, caption]) => (
        <button
          type="button"
          key={id}
          disabled={disabled}
          className={'example ' + id}
          onClick={() => choose(id)}
        >
          <Paper kind={id} />
          <span>
            {title}
            <small>{caption}</small>
          </span>
          <ArrowUpRight className="example-open" />
        </button>
      ))}
    </div>
  )
}
