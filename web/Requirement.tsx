import { targetLabel } from './i18n/labels.ts'
import { tr } from './i18n/workspace.ts'
import { targets, type Target } from '../src/protocol/delivery.ts'

export function Requirement({ value, onChange }: { value?: Target; onChange: (v?: Target) => void }) {
  return (
    <label className="field">
      {tr('文件要求')}
      <select value={value ?? ''} onChange={(e) => onChange(targets.find((k) => k === e.target.value))}>
        <option value="">{tr('不指定')}</option>
        {targets.map((k) => (
          <option key={k} value={k}>
            {targetLabel(k)}
          </option>
        ))}
      </select>
    </label>
  )
}
