import { tr } from './i18n/conversation.ts'
import { createContext, useMemo, useState, type ReactNode } from 'react'
import { Search, ArrowUpRight } from 'lucide-react'
import type { Reading, RowSample } from '../src/protocol/material.ts'
import type { Step } from '../src/protocol/views.ts'
import { randomId } from '../src/protocol/envelope.ts'
import { useDesk } from './context.ts'

export const InlineFiles = createContext<((name: string) => ReactNode) | undefined>(undefined)

// Resolve only names the host actually read for this answer. Two distinct
// snapshots at the same path stay in the versioned reading list below.
export function FileReferences({ steps, children }: { steps: Step[]; children: ReactNode }) {
  const { tool } = useDesk()
  const inline = useMemo(() => {
    const files = new Map<string, Reading | null>()
    for (const { reading, status } of steps) {
      if (!reading || status !== 'done') continue
      const name = reading.resource.path ?? reading.resource.name
      const prior = files.get(name)
      if (prior === undefined) files.set(name, reading)
      else if (prior?.resource.id !== reading.resource.id) files.set(name, null)
      else if (reading.point.query) files.set(name, reading)
    }
    if (!files.size) return
    return (name: string) => {
      const reading = files.get(name)
      return (
        reading && (
          <button
            type="button"
            className="inline-file"
            aria-label={tr('打开已查阅的文件 {0}', name)}
            title={name + ' · ' + reading.resource.hash.slice(0, 10)}
            onClick={() => tool({ type: 'resource', ...reading, focusId: randomId() })}
          >
            <code>{name}</code>
          </button>
        )
      )
    }
  }, [steps, tool])
  return <InlineFiles.Provider value={inline}>{children}</InlineFiles.Provider>
}

export function SampleRow({ sample }: { sample: RowSample }) {
  const { tool } = useDesk()
  const {
    reading: { resource, point },
    fields,
  } = sample
  return (
    <button
      className="sample-row"
      onClick={() => tool({ type: 'resource', resource, point, focusId: randomId() })}
    >
      <span className="sample-head">
        <Search />
        <span className="ellipsis">
          {tr('原表已定位 · {0}{1}', resource.name, point.sheet ? ' · ' + point.sheet : '')}
        </span>
        <strong>{point.cell}</strong>
        <ArrowUpRight />
      </span>
      <span className="sample-data">
        {fields.map(({ cell, label, value }) => (
          <span key={cell} title={[cell, label, value].join(' · ')}>
            <small className="ellipsis">{label || cell}</small>
            <span className="ellipsis">{value}</span>
          </span>
        ))}
      </span>
    </button>
  )
}

export function ReadingLinks({ steps, initial }: { steps: Step[]; initial?: Reading }) {
  const { tool } = useDesk()
  const [expanded, expand] = useState(false)
  const distinct = new Map<string, Reading>()
  const add = (reading: Reading) => {
    const { resource, point } = reading
    distinct.set(
      JSON.stringify([resource.id, point.sheet, point.cell, point.query, point.ordinal, point.offset]),
      reading,
    )
  }
  if (initial) add(initial)
  for (const step of steps) if (step.reading && step.status === 'done') add(step.reading)
  const locations = [...distinct.values()]
  if (!locations.length) return null
  const versions = new Map<string, Set<string>>()
  for (const { resource } of locations) {
    if (!versions.has(resource.name)) versions.set(resource.name, new Set())
    versions.get(resource.name)!.add(resource.id)
  }
  return (
    <div className="reading-links" aria-label={tr('查阅位置')}>
      {locations.slice(0, expanded ? locations.length : 3).map(({ resource, point }, i) => {
        const at =
          point.cell ||
          (point.page
            ? tr('第 {0} 页', point.page)
            : point.range?.unit === 'row'
              ? point.range.complete
                ? tr('全表 · {0} 行', point.range.total)
                : tr('第 {0}–{1} 行', point.offset + 1, point.range.end)
              : point.range?.unit === 'text' && point.range.complete
                ? tr('全文')
                : tr('第 {0} 字符', point.offset + 1))
        const label =
          versions.get(resource.name)!.size > 1
            ? (resource.path ?? resource.name) + ' · ' + resource.hash.slice(0, 7)
            : resource.name
        const place = [label, point.sheet, at].filter(Boolean).join(' · ')
        return (
          <button
            key={i}
            aria-label={tr('定位原文 {0}', place)}
            title={[
              resource.path ?? resource.name,
              resource.hash.slice(0, 10),
              point.query ? tr('查找「{0}」', point.query) : '',
              place,
            ]
              .filter(Boolean)
              .join(' · ')}
            onClick={() => tool({ type: 'resource', resource, point, focusId: randomId() })}
          >
            <Search />
            <span className="ellipsis">
              {label}
              {point.sheet ? ' · ' + point.sheet : ''}
            </span>
            <strong>{at}</strong>
            {(point.count ?? 0) > 1 && <small>{tr('共 {0} 处', point.count)}</small>}
          </button>
        )
      })}
      {locations.length > 3 && (
        <button onClick={() => expand(!expanded)}>
          {expanded ? tr('收起') : tr('另 {0} 处', locations.length - 3)}
        </button>
      )}
    </div>
  )
}
