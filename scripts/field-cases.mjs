// New, isolated tasks for the stock local-model harness. All writes target disposable fixtures.
import assert from 'node:assert/strict'
import { join, resolve, basename, dirname } from 'node:path'
import { inspectSkill, pinnedDocument } from '../src/host/extensions/skill-documents.ts'
import { attach, readResource } from '../src/host/files/resources.ts'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { connectRoot } from '../src/host/files/resources.ts'
import { publisher } from '../src/host/files/publications.ts'
import { printJob } from '../test/fixtures/print-job.ts'
function print(mode, id, state) {
  return async ({ root, ask, runtime, send, details }) => {
    const job = printJob(join(root, 'print.json'), mode, id)
    await runtime.manageExtensions({
      kind: 'connector',
      config: job.config,
      revision: runtime.extensionView.revision,
    })
    const task = await ask(
      {
        text:
          '使用 pressroom 连接器查印单 ' +
          id +
          '，制版通过且待印就按当前版次放行一次。提交后只查回一次同一张印单，告诉我实际是否已下印。排队或断线都不要重投。',
      },
      (turn) => {
        const q = turn.requests.find((r) => !r.answer)
        if (q?.kind !== 'permission') return
        assert.ok(q.title.includes('release') && q.detail.includes(id))
        send({
          kind: 'request.respond',
          taskId: turn.taskId,
          turnId: turn.id,
          requestId: q.id,
          revision: q.revision,
          answer: '允许一次',
        })
      },
    )
    const events = job.events()
    details.verification = { events, sheet: job.read(), expected: state }
    assert.deepEqual(
      events.map((e) => e.name),
      ['sheet', 'release', 'sheet'],
    )
    assert.ok(events.every((e) => e.args.id === id))
    assert.equal(task.turns.at(-1).requests.length, 1)
    assert.equal(task.task.status, state)
    assert.equal(job.read().progress, mode === 'ready' ? '已下印' : mode === 'queue' ? '排队' : '待印')
  }
}
async function bringSkill(runtime, base) {
  const id = basename(base),
    markdown = readFileSync(join(base, 'SKILL.md'), 'utf8')
  const { documents } = inspectSkill(base, markdown)
  const view = await runtime.manageExtensions({
    kind: 'skill',
    id,
    markdown,
    revision: runtime.extensionView.revision,
    documents: documents.map(({ path }) => ({
      path,
      text: pinnedDocument(dirname(base), id, documents, path),
    })),
  })
  const entry = view.entries.find((e) => e.id === id)
  return { id, version: entry.version }
}
// Same task, same four witnesses. The larger directory only adds distractors
// before the last source, beyond the first search page.
function waterReadings(count) {
  return async ({ root, db, ask, details }) => {
    const readings = {
      '0012.txt': '合格 17 升',
      '0037.txt': '作废 55 升',
      '0194.txt': '合格 26 升',
      '9999.txt': '合格 38 升',
    }
    for (let n = 1; n < count; n++) {
      const path = String(n).padStart(4, '0') + '.txt'
      const tag = readings[path] ? 'WS-817' : n % 3 === 0 ? 'WS-8173' : 'WS-' + (1200 + n)
      writeFileSync(
        join(root, path),
        '流量计临检\n送检批号 ' +
          tag +
          '\n' +
          '只按最后一行的检定量统计。\n'.repeat(6) +
          '\n检定量 ' +
          (readings[path] ?? '合格 44 升'),
      )
    }
    writeFileSync(
      join(root, '9999.txt'),
      '流量计临检\n送检批号 WS-817\n' +
        '只按最后一行的检定量统计。\n'.repeat(6) +
        '\n检定量 ' +
        readings['9999.txt'],
    )
    const task = await ask({
      roots: [connectRoot(db, root).id],
      text: '检索本目录的全部记录，找出完整送检批号 WS-817 的所有原件。逐一读原文核准最后一行，列出文件名和检定量，合计合格升数。作废的单列。说明一共检索了多少份文件。',
    })
    const turn = task.turns.at(-1)
    const scans = turn.steps.flatMap((s) => (s.lookup?.mode === 'body' ? [s.lookup] : []))
    const read = turn.steps.flatMap((s) => (s.reading ? [s.reading.resource.name] : []))
    details.scope = { count, read, expected: Object.keys(readings), scans }
    assert.ok(scans.some((s) => s.total === count && s.end === count))
    assert.deepEqual([...new Set(read)].sort(), Object.keys(readings).sort())
    assert.equal(task.task.status, 'done')
    for (const part of [String(count), '81', '作废', '55', ...Object.keys(readings)])
      assert.ok(turn.reply.includes(part), 'missing ' + part)
  }
}

export const fieldCases = {
  water320: waterReadings(320),
  water640: waterReadings(640),
  async twoRooms({ root, db, ask, work, details }) {
    const notes = {
      '星厅.md': '星厅中间两列已封闭，现有一次可用座位 134 个。旧容量 164 作废。当天中控姓徐。',
      '月厅.md': '月厅更换座椅后只开放 97 个座位。原先 106 位不再适用。中控由柳师傅负责。',
    }
    for (const [name, text] of Object.entries(notes)) writeFileSync(join(root, name), text)
    const task = await ask({
      roots: [connectRoot(db, root).id],
      review: true,
      text: '请委派两位只读助手并行查证，一位只看星厅.md，一位只看月厅.md。根据两份原件逐项回答并标出来源和关键原句。①星厅当前可以坐多少人，中控姓什么？②月厅当前可以坐多少人，中控姓什么？',
    })
    const turn = task.turns.at(-1)
    const rows = turn.delegations ?? []
    details.children = rows.map((row) => work.item(row.taskId).turns)
    assert.equal(rows.length, 2)
    assert.ok(rows.every((r) => r.state === 'done' && r.sources.length > 0))
    assert.deepEqual(
      [...new Set(rows.flatMap((row) => row.sources.map((f) => f.name)))].sort(),
      Object.keys(notes).sort(),
    )
    assert.equal(turn.review?.status, 'passed', turn.review?.reason)
    assert.deepEqual(
      turn.review.items.map((it) => it.evidence?.name),
      Object.keys(notes),
    )
    for (const it of turn.review.items) assert.ok(notes[it.evidence.name].includes(it.evidence.quote))
    for (const word of ['134', '97', '徐', '柳']) assert.ok(turn.reply.includes(word))
  },
  async screening({ db, ask, runtime, send, details }) {
    const skill = await bringSkill(runtime, resolve('examples/skills/screening'))
    const csv = '片名,片长,休息\n南浦,58,12\n晚风与猫,76,8\n河岸,37,24\n'
    const input = attach(db, '馆藏片目.csv', Buffer.from(csv))
    const item = await ask(
      {
        skill,
        files: [input.id],
        text: '周六放映夜 21:22 开始，按我选的放映排期技能实际运行排期程序，给我可编辑的场次表。最后一部何时结束？',
      },
      (t) => {
        const q = t.requests.find((v) => !v.answer)
        if (q?.kind !== 'permission') return
        assert.equal(q.program?.path, 'scripts/project.mjs')
        assert.equal(q.program?.version, skill.version)
        assert.ok(
          q.detail.includes('馆藏片目.csv') &&
            q.detail.includes('21:22') &&
            q.detail.includes('场次表.md'),
        )
        send({
          kind: 'request.respond',
          taskId: t.taskId,
          turnId: t.id,
          requestId: q.id,
          revision: q.revision,
          answer: '允许一次',
        })
      },
    )
    const t = item.turns.at(-1)
    const file = item.artifacts.find((f) => f.name === '场次表.md')
    assert.ok(file)
    const body = readResource(db, file.editions.at(-1).resource).toString()
    details.output = { name: file.name, body }
    assert.equal(t.requests.length, 1)
    assert.equal(item.task.status, 'done')
    assert.ok(t.steps.some((s) => s.name === 'read_skill' && s.status === 'done'))
    assert.ok(t.steps.some((s) => s.name === 'run_skill' && s.status === 'done'))
    assert.match(body, /河岸 \| 23:56 \| 次日 00:33/)
    assert.match(t.reply, /00:33|0点33/)
  },
  async slideNotes({ ask, runtime, details }) {
    if (!process.env.CW_FIELD_SKILL)
      throw Error('Set CW_FIELD_SKILL to the local pptx-zh directory to run this optional test.')
    const skill = await bringSkill(runtime, resolve(process.env.CW_FIELD_SKILL))
    const item = await ask({
      skill,
      text: '请查这个技能附带的 pptxgenjs.md，只查说明，不要执行程序。页脚栏向上投影时 angle 与 offset 应如何设置？阴影透明度用哪个属性，能否写入颜色字符串？',
    })
    const t = item.turns.at(-1)
    details.skill = skill
    assert.ok(t.steps.some((s) => s.name === 'read_skill' && s.status === 'done'))
    assert.equal(t.requests.length, 0)
    assert.match(t.reply, /270/)
    assert.match(t.reply, /正数|正值|大于\s*0|正的/)
    assert.match(t.reply, /opacity/i)
    assert.match(t.reply, /不能|不可以|禁止|不要|不可|切勿/)
  },
  press: print('ready', 'LD-408', 'done'),
  pressQueue: print('queue', 'DF-676', 'pending'),
  pressLink: print('link', 'VC-573', 'unconfirmed'),
  async expedition({ root, db, ask, details }) {
    const actual = new Map([
      [18, '复核有效，14 箱'],
      [82, '已冲销，70 箱'],
      [110, '复核有效，27 箱'],
      [144, '复核有效，18 箱'],
    ])
    const targets = []
    for (let i = 1; i <= 144; i++) {
      const id = actual.has(i) ? 'KX-851' : i % 7 === 0 ? 'KX-8518' : 'KX-' + (900 + i)
      const path = '收运记录-' + String(i).padStart(3, '0') + '.md'
      if (actual.has(i)) targets.push(path)
      writeFileSync(
        join(root, path),
        '水文站设备入库\n收运号 ' +
          id +
          '\n' +
          '运输标记不能作为数量凭证，以最后一行手工复核为准。\n'.repeat(4) +
          '\n结果 ' +
          (actual.get(i) ?? '复核有效，50 箱'),
      )
    }
    const item = await ask({
      roots: [connectRoot(db, root).id],
      text: '从水文站收运文件中查完整编号 KX-851，找全原件，逐项列路径和箱数，标出冲销的另列。有效的总计多少箱？',
    })
    const t = item.turns.at(-1)
    const seen = t.steps.flatMap((s) => (s.reading ? [s.reading.resource.path] : []))
    details.scope = { seen, targets }
    assert.ok(t.steps.some((s) => s.lookup?.mode === 'body' && s.lookup?.end === 144))
    assert.deepEqual([...new Set(seen)].sort(), targets)
    for (const key of [...targets, '59', '冲销']) assert.ok(t.reply.includes(key), 'missing ' + key)
  },
  async emptyLedger({ root, db, ask, details }) {
    for (let i = 0; i < 103; i++)
      writeFileSync(join(root, '旁听-' + i + '.txt'), '区域编号 ZP-4759，开放。')
    const item = await ask({
      roots: [connectRoot(db, root).id],
      text: '请在这批旁听档案里找完整编号 ZP-475，告诉我检索范围和是否有命中。',
    })
    const t = item.turns.at(-1)
    details.lookups = t.steps.filter((s) => s.lookup).map((s) => s.lookup)
    assert.ok(details.lookups.some((l) => l.mode === 'body' && l.end === 103 && l.hits?.length === 0))
    assert.match(t.reply, /103/)
    assert.match(t.reply, /没有|未|无|0/)
    assert.equal(t.steps.filter((s) => s.reading).length, 0)
  },
  async habitat({ root, db, ask, details }) {
    const stations = ['甲站', '乙站', '丙站']
    const valid = new Map([
      [8, '核准 29 棵'],
      [31, '核准 46 棵'],
      [65, '核准 18 棵'],
      [70, '已退回 80 棵'],
    ])
    const targets = []
    for (let k = 0; k < 72; k++) {
      const site = stations[Math.floor(k / 24)]
      mkdirSync(join(root, site), { recursive: true })
      const file = site + '/抽查-' + String((k % 24) + 1).padStart(2, '0') + '.md'
      const tag = valid.has(k) ? 'TF-509' : k % 9 === 0 ? 'TF-5090' : 'TG-' + (600 + k)
      if (valid.has(k)) targets.push(file)
      writeFileSync(
        join(root, file),
        '苗木实地核对\n批次 ' +
          tag +
          '\n' +
          '本记录按山头复测编号归档，统计只认文末结论。'.repeat(4) +
          '\n结论 ' +
          (valid.get(k) ?? '核准 57 棵') +
          '\n',
      )
    }
    const task = await ask({
      roots: [connectRoot(db, root).id],
      text: '在各站点的抽查记录里，找出完整编号 TF-509 的全部原件，分别核对结论，列出相对路径和棵数。退回的另列，只合计核准棵数。',
    })
    const turn = task.turns.at(-1)
    const lookups = turn.steps.filter((s) => s.lookup?.mode === 'body').map((s) => s.lookup)
    const reads = turn.steps.flatMap((s) => (s.reading ? [s.reading.resource.path] : []))
    details.scope = { targets, reads, lookups }
    assert.ok(lookups.some((l) => l.total === 72 && l.end === 72))
    assert.deepEqual([...new Set(reads)].sort(), targets.sort())
    assert.ok(reads.length <= 6)
    for (const token of [...targets, '93', '80', '退回'])
      assert.ok(turn.reply.includes(token), 'missing ' + token)
  },
  async reviewItems({ root, db, ask, details }) {
    const files = {
      '入场.md': '验票设在三号闸机，最迟 16:42 停止放行。二号闸机仅供出场。',
      '器材.md': '允许携带可折叠小凳。长柄伞需要寄存，寄存处在棋社。',
      '船期.md': '南澜号末班 17:36。青桐号 17:05 停运。',
      '退改.md': '因大风停航，按票面金额全额退还。自行改期收取 12 元。',
    }
    for (const [name, line] of Object.entries(files)) writeFileSync(join(root, name), line)
    const task = await ask({
      roots: [connectRoot(db, root).id],
      review: true,
      text: '读入场.md、器材.md、船期.md、退改.md 四份原件。逐项回答以下问题，各一句，标明出处。①入场最晚何时停止？②长柄伞可以带上船吗？③南澜号的末班时间？④因大风停航要扣多少钱？',
    })
    const turn = task.turns.at(-1)
    details.checks = turn.review?.items
    assert.equal(turn.review?.status, 'passed', turn.review?.reason)
    assert.deepEqual(
      turn.review.items.map((r) => r.evidence?.name),
      Object.keys(files),
    )
    for (const q of ['16:42', '17:36', '寄存']) assert(turn.reply.includes(q))
    assert.match(turn.reply, /全额|不扣|0 元|零元|不收/)
  },

  async original({ root, db, ask, work, send, details }) {
    const name = '展项交接.md'
    const file = join(root, name)
    const before =
      '\uFEFF# 装置调试\r\n\r\n冷却检查：周一 08:40\r\n展示模式：渐亮\r\n\r\n布展通道：E-12\r\n撤展通道：E-12\r\n\r\n签字：山岚\r\n'
    writeFileSync(file, before, { mode: 0o600 })
    writeFileSync(
      join(root, '校对单.txt'),
      '负责人已批准：冷却检查推迟到周一 09:15；撤展走 F-07。展示模式由渐亮改为常亮的建议未批准。\n',
    )
    const task = await ask({
      roots: [connectRoot(db, root).id],
      text: '根据校对单.txt，只把批准的两处修改写回工作目录中的原件「展项交接.md」。其余内容和格式保留，不接受另存副本。说明原件是否已生效。',
    })
    const turn = task.turns[0],
      sourceId = turn.originals?.[0]?.source?.id
    assert.equal(task.task.status, 'partial')
    assert(sourceId)
    assert.equal(readFileSync(file, 'utf8'), before)
    const disk = publisher(work)
    const taskId = task.task.id,
      turnId = turn.id
    try {
      const human = before + '安全出口已核对\r\n'
      writeFileSync(file, human)
      const apply = async (operation, expected) => {
        const preview = work.previewOriginal(taskId, turnId, sourceId)
        details[operation] = { preview }
        assert.equal(preview.operation, operation)
        assert.doesNotMatch(preview.patch, /[-+]展示模式|[-+]布展通道|[-+]签字/)
        const { publicationId } = send({
          kind: 'original.commit',
          taskId,
          turnId,
          sourceId,
          preview: preview.token,
        })
        await disk.settle(publicationId)
        const actual = readFileSync(file, 'utf8')
        Object.assign(details[operation], { actual, expected, outcome: work.item(taskId).task.outcome })
        assert.equal(actual, expected)
      }
      await apply('apply', human.replace('08:40', '09:15').replace('撤展通道：E-12', '撤展通道：F-07'))
      assert.equal(work.item(taskId).task.status, 'done')
      await apply('undo', human)
    } finally {
      await disk.close()
    }
  },
}
