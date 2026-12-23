import assert from 'node:assert/strict'
export const question =
  '在回款记录里查一下合同 XQ-73H5 的实收金额和负责组。请用原表里的单元格地址标明出处，方便我复核。'
export function receipts(large = false) {
  const rows = ['合同号,负责组,实收金额,状态']
  for (let i = 1; i <= 5000; i++)
    rows.push(
      i === 4372
        ? 'XQ-73H5,湖滨组,78431,到账'
        : 'RX-' + (35000 + i) + ',项目' + (i % 13) + ',' + ((i * 17) % 50000) + ',到账',
    )
  // Force the large-file path to require an actual tool call.
  if (large) for (let i = 0; i < rows.length; i++) rows[i] += i ? ',' + '批次记录'.repeat(50) : ',备注'
  return Buffer.from(rows.join('\n'))
}
export function verifyReading(turn, resourceId) {
  assert.equal(turn.status, 'done')
  if (turn.sample) {
    assert.equal(turn.sample.reading.resource.id, resourceId)
    assert.equal(turn.sample.reading.point.cell, 'A4373')
    assert.ok(turn.sample.fields.some((f) => f.cell === 'C4373' && f.value === '78431'))
  } else assert.ok(turn.steps.some((s) => s.name === 'read_material'))
  const reply = turn.reply.replaceAll(',', '')
  assert.match(reply, /78431/)
  assert.match(reply, /湖滨组/)
  assert.match(reply, /C\$?4373/i)
  const actual = turn.steps.find(
    (s) => s.reading?.resource?.id === resourceId && s.reading.point.cell?.endsWith('4373'),
  )
  if (turn.sample) return turn.sample.reading
  assert.ok(actual, 'The model must read a value in the target row')
  return actual.reading
}
