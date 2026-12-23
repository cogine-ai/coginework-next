import { targets, deliverables, type Target } from '../src/protocol/delivery.ts'

export function Requirement({ value, onChange }: { value?: Target; onChange: (v?: Target) => void }) {
  return (
    <label className="field">
      文件要求
      <select value={value ?? ''} onChange={(e) => onChange(targets.find((k) => k === e.target.value))}>
        <option value="">不指定</option>
        {targets.map((k) => (
          <option key={k} value={k}>
            {deliverables[k].label}
          </option>
        ))}
      </select>
    </label>
  )
}
