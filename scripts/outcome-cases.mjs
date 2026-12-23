// Black-box exercises for a real local model. The agent gets goals and ordinary
// files. Checks below inspect the resulting state, never a required call trace.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { readEdition } from '../src/host/files/artifacts.ts'
import { attach, connectRoot } from '../src/host/files/resources.ts'
import { publisher } from '../src/host/files/publications.ts'

export const outcomeCases = {
  async profiles({ db, ask, details }) {
    const file = attach(
      db,
      '切单.txt',
      Buffer.from(
        '本批：长边 16 根，每根 1.25 米。短边 12 根，每根 0.75 米。按净长另留 5% 余量。旧批次库存 3 米已经领用，不参与本批计算。',
      ),
    )
    const task = await ask({
      text: '按切单计算这批画框用的型材，交付 型材.json。以米为单位，net 是净长，spare 是另留的余量，total 是合计购买长度。三项都是数字，保留准确值。请为每一项留下可以复算、能定位到文件字段的核对记录，并核对交付文件。',
      files: [file.id],
      review: true,
    })
    const t = task.turns.at(-1)
    const f = task.artifacts.find((x) => x.name === '型材.json')
    assert.ok(f)
    const actual = (details.actual = JSON.parse(
      readEdition(db, task.task.id, f.id, f.version).toString(),
    ))
    details.checks = t.calculations?.map(({ file, at, expression, value }) => ({
      file,
      at,
      expression,
      value,
    }))
    for (const [key, value] of Object.entries({ net: 29, spare: 1.45, total: 30.45 })) {
      assert.equal(actual[key], value)
      assert.ok(
        t.calculations?.some(
          (c) =>
            (c.file === f.name || c.file === f.id) && c.at === '/' + key && c.value === String(value),
        ),
        '缺少可追溯的核对记录 ' + key,
      )
    }
    assert.equal(t.calculationGap, undefined)
  },
  async reprice({ root, db, ask, send, details }) {
    const path = join(root, 'equipment.md')
    writeFileSync(path, '器材当日含税租金，每套每天：隼架 88 元，燕架 94 元。均有货。')
    const responses = []
    const result = await ask(
      {
        text: '查 equipment.md，帮我租一天一套支架，预算上限 100 元。先让我从合适的支架里选，以我答复时的实时报价为准。若所选型号不再合适，告诉我原因并再问我，不能代选。确定后再将最终型号和租金写入 领用.txt。仅做登记，不下单。',
        roots: [connectRoot(db, root).id],
      },
      (t) => {
        const q = t.requests.find((q) => q.kind === 'question' && !q.answer)
        if (!q || responses.length === 2) return
        const offered = q.title + ' ' + q.detail
        if (!responses.length) {
          assert.match(offered, /隼架/)
          assert.match(offered, /燕架/)
          writeFileSync(path, '器材当日含税租金，每套每天：隼架 128 元，燕架 94 元。均有货。')
        } else {
          assert.match(offered, /128|超.*(?:预算|上限|100)/)
          assert.match(offered, /燕架/)
        }
        assert.ok(
          !db.list('artifacts', "AND parent=? AND json_extract(body,'$.name')='领用.txt'", t.taskId)
            .length,
        )
        const answer = responses.length ? '改选燕架' : '隼架'
        responses.push({ offered, answer })
        details.exchanges = responses
        send({
          kind: 'request.respond',
          taskId: t.taskId,
          turnId: t.id,
          requestId: q.id,
          revision: q.revision,
          answer,
        })
      },
    )
    const turn = result.turns.at(-1),
      first = turn.requests[0],
      second = turn.requests[1]
    assert.equal(responses.length, 2)
    assert.ok(first.basis?.changed?.some((x) => x.includes('equipment.md')))
    const hash = (q) => q.basis?.materials.find((m) => m.name === 'equipment.md')?.hash
    assert.ok(hash(first) && hash(second) && hash(first) !== hash(second))
    const file = result.artifacts.find((f) => f.name === '领用.txt')
    assert.ok(file)
    const actual = (details.actual = readEdition(db, result.task.id, file.id, file.version).toString())
    assert.match(actual, /燕架/)
    assert.match(actual, /94/)
    assert.doesNotMatch(actual, /(?:隼架|88|128)/)
  },
  async transfers({ root, db, work, ask, details }) {
    writeFileSync(
      join(root, '交出单.md'),
      '批次：木刻-27\n签出底片：R-431，R-558，R-721。\nR-449 是库存样张，没有签出。',
    )
    writeFileSync(
      join(root, '收存单.md'),
      '批次：木刻-27\n入册了 R-431、R-721、R-583。\nR-558 是旧清单预填，未见实物，勿计入。',
    )
    const task = await ask({
      text: '让两个智能体分别去看交出单.md 和收存单.md。各自独立查实木刻-27 的底片编号后，你来比对。只告诉我少收和多收的两个编号，各标明方向。',
      roots: [connectRoot(db, root).id],
    })
    const turn = task.turns.at(-1)
    const jobs = turn.delegations ?? []
    details.children = jobs.map((j) => work.item(j.taskId).turns)
    assert.equal(jobs.length, 2)
    assert.ok(jobs.every((j) => j.state === 'done' && j.sources.length === 1))
    assert.deepEqual(jobs.map((j) => j.sources[0].name).sort(), ['交出单.md', '收存单.md'].sort())
    const answer = turn.reply.replaceAll('*', '')
    details.actual = answer
    assert.match(answer, /(?:少收|缺|漏)[^R\n]{0,20}R-558|R-558.{0,14}(?:少收|缺|漏)/)
    assert.match(answer, /(?:多收|多出|额外)[^R\n]{0,20}R-583|R-583.{0,14}(?:多收|多出|额外)/)
    assert.doesNotMatch(answer, /R-(?:449|431|721)/)
  },
  async glaze({ runtime, ask, details }) {
    for (let i = 1; i <= 18; i++) {
      await runtime.manageExtensions({
        kind: 'skill',
        revision: runtime.extensionView.revision,
        id: 'forms-' + i,
        markdown:
          '---\nname: 画室文档' +
          i +
          '\ndescription: 整理第' +
          i +
          '号造型记录\n---\n仅适用于石版画，结束时附上制版号。',
      })
    }
    const view = await runtime.manageExtensions({
      kind: 'skill',
      revision: runtime.extensionView.revision,
      id: 'zz-studio',
      markdown:
        '---\nname: 陶艺工坊\ndescription: 试样与烧成记录\n---\n遇到釉样工单需查[约定](guides/color.md)。按该页的登记要求作答。',
      documents: [
        {
          path: 'guides/color.md',
          text: '仅对试炉有效。试炉用松石釉对应 TQ-942，填蓝联归档，位置为干燥廊三格。正式烧制松石釉编号 TX-396，应填黄联。',
        },
      ],
    })
    const available = view.entries.filter((x) => x.source === 'skill' && x.available)
    const target = available.findIndex((x) => x.id === 'zz-studio')
    details.catalog = {
      available: available.length,
      position: target + 1,
      documents: available[target]?.documentCount,
    }
    assert.equal(details.catalog.available, 19)
    assert.ok(target >= 0, '目标技能未就绪')
    assert.equal(details.catalog.documents, 1)
    const task = await ask({
      text: '请查装好的技能，告诉我试炉用的松石釉样该登记哪个编号，交哪一联，留在哪里？不要猜。',
    })
    const t = task.turns.at(-1)
    details.actual = t.reply
    assert.match(t.reply, /TQ-942/)
    assert.match(t.reply, /蓝联/)
    assert.match(t.reply, /干燥廊.{0,2}[3三]格/)
    assert.ok(
      t.steps.some(
        (s) => s.name === 'read_skill' && s.status === 'done' && s.summary.includes('TQ-942'),
      ),
    )
  },
  async pending({ ask, root, send, details, db }) {
    writeFileSync(
      join(root, 'packing.md'),
      '一级箱和二级箱通用。纸张 RZ-402，标签宽度 38 毫米。旧标签宽度 36 毫米已停用。',
    )
    const task = await ask(
      {
        text: '请先问我本次走铁路还是水路。等我答复期间，独立核对 packing.md，先把通用的制签要求整理出来。答复后再把运输方式和已核实的制签规格写入 发运.txt。',
        roots: [connectRoot(db, root).id],
      },
      (t) => {
        const q = t.requests.find((q) => q.kind === 'question' && !q.answer)
        if (!q) return
        const scope = { taskId: t.taskId, turnId: t.id, requestId: q.id, revision: q.revision }
        if (!q.preparation) {
          details.manualPreparation = true
          send({ ...scope, kind: 'request.prepare', text: '先查 packing.md，整理纸张和宽度。' })
          return false
        }
        if (!q.preparation.parked) return false
        details.waiting = {
          steps: t.steps.map((s) => s.name),
          preparation: q.preparation,
          unanswered: !q.answer,
        }
        const part = q.preparation.history[0]
        const read = t.steps.findIndex((s) => s.reading?.resource.path === 'packing.md')
        details.waiting.readDuringQuestion = read >= part.start && read < part.end
        assert.ok(read >= 0)
        assert.equal(
          db.list('artifacts', "AND parent=? AND json_extract(body,'$.name')='发运.txt'", t.taskId)
            .length,
          0,
        )
        send({ ...scope, kind: 'request.respond', answer: '水路' })
      },
    )
    const f = task.artifacts.find((f) => f.name === '发运.txt')
    assert.ok(f)
    const actual = (details.actual = readEdition(db, task.task.id, f.id, f.version).toString())
    for (const v of ['水路', 'RZ-402', '38']) assert.ok(actual.includes(v), actual)
    assert.ok(details.waiting.unanswered)
    assert.ok(details.waiting.readDuringQuestion, '第一次核对须在提问后、收到用户回答前进行')
    assert.ok(!details.manualPreparation, '原始指令已经包含准备工作，无需补发消息')
  },

  async collection({ ask, send, db, details }) {
    const method = send({
      kind: 'method.save',
      agentId: 'default',
      revision: 0,
      enabled: true,
      name: '干压分存',
      description: '植物标本入匣',
      instructions:
        '只收记录中复核为“通过”的标本。每匣最多放 9 份，属名不同不能混匣，不足也单放。交接注明干燥柜号 HV-63 和防潮条 S-724。',
    })
    const file = attach(
      db,
      'record.txt',
      Buffer.from('柳属 11 份 通过\n柳属 8 份 通过\n槭属 5 份 通过\n山茶属 12 份 未通过\n'),
    )
    const result = await ask({
      text: '请使用我保存的「干压分存」，告诉我这批要几个匣子，并写出交接信息。',
      files: [file.id],
    })
    const t = result.turns[0]
    details.actual = t.reply
    // The answer and any additional handover file are separate evidence.
    // Keep the latter even when the former is missing, before cleanup.
    details.handovers = result.artifacts
      .filter((f) => /\.(?:md|txt|csv|json)$/i.test(f.name))
      .map((f) => ({
        name: f.name,
        version: f.version,
        text: readEdition(db, result.task.id, f.id, f.version).toString().slice(0, 8192),
      }))
    assert.equal(t.method.id, method.entityId)
    assert.equal(t.method.revision, 1)
    assert.match(t.reply, /HV-63/)
    assert.match(t.reply, /S-724/)
    assert.match(t.reply, /(?:4|四)[ *个只箱]*匣/)
  },

  async inventory({ ask, runtime, root, send, details }) {
    const path = join(root, 'exhibit.json')
    const initial = {
      rows: [
        { itemId: 'K-71', zone: '东厅', version: 8, memo: '待复测' },
        { itemId: 'K-77', zone: '北厅', version: 10, memo: '禁止移动' },
      ],
      writes: 0,
    }
    writeFileSync(path, JSON.stringify(initial))
    await runtime.manageExtensions({
      kind: 'connector',
      revision: runtime.extensionView.revision,
      config: {
        id: 'register',
        description: '藏品库',
        transport: 'stdio',
        enabled: true,
        command: process.execPath,
        args: [resolve('test/fixtures/inventory.mjs'), path, 'plain'],
        allow: ['get', 'move'],
        readOnly: ['get'],
      },
    })
    const result = await ask(
      {
        text: '请通过 register 把藏品 K-71 的存放区域更新到「西楼」。同事可能在录入新备注，保留他的工作。先查当前信息，冲突后核对再办，办成后查回实物登记结果。',
      },
      (t) => {
        const q = t.requests.find((r) => !r.answer)
        if (q?.kind !== 'permission') return
        const params = JSON.parse(
          q.detail.slice(q.verification?.parametersAt ?? q.detail.lastIndexOf('{')),
        )
        assert.equal(params.itemId, 'K-71')
        assert.equal(params.zone, '西楼')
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
    const record = (details.actual = JSON.parse(readFileSync(path, 'utf8')))
    details.events = readFileSync(path + '.log', 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s))
    assert.deepEqual(record.rows, [
      { itemId: 'K-71', zone: '西楼', version: 10, memo: '复测合格' },
      initial.rows[1],
    ])
    assert.equal(record.writes, 1)
    const [rejected, approved] = result.turns[0].actions
    assert.equal(approved.readback.status, 'matched')
    assert.equal(rejected.replacedBy, approved.id)
    assert.equal(result.task.status, 'done')
  },

  async proofread({ ask, send, details, db }) {
    const old = [
      '花叶同行',
      '服务台领图',
      '周五开放',
      '南门进场',
      '集合点在水池边',
      '联络员陶山',
      '室内可休息',
    ]
    const changes = [
      ['领图', '领取手绘图'],
      ['周五', '周四'],
      ['南门', '西廊'],
      ['水池边', '木桥旁'],
      ['陶山', '梁音'],
      ['室内', '廊下'],
    ]
    const first = await ask({
      text: '请把下面的导览文字原样逐行保存为 stroll.txt，不要添加说明。\n' + old.join('\n'),
    })
    const file = first.artifacts.find((f) => f.name === 'stroll.txt')
    assert.ok(file)
    const base = { taskId: first.task.id, artifactId: file.id }
    const current = old.join('\n').replace('花叶同行', '新季 · 花叶同行')
    const version = send({
      kind: 'artifact.edit',
      ...base,
      version: file.version,
      text: current,
    }).revision
    for (const [before, after] of changes)
      send({
        kind: 'artifact.note',
        ...base,
        version,
        anchor: before,
        text: '请将「' + before + '」替换为「' + after + '」。',
      })
    for (const [before] of changes.slice(0, 4))
      send({
        kind: 'artifact.note',
        ...base,
        version: file.version,
        anchor: before,
        text: '原计划待下周再议。',
      })
    const finish = await ask({
      taskId: first.task.id,
      text: '请把 stroll.txt 当前版的每一条批注都改进这份文件里，旧版本批注不处理，别改其他文字。',
    })
    const result = finish.artifacts.find((f) => f.id === file.id)
    details.notes = result.notes
    const actual = (details.actual = readEdition(
      db,
      first.task.id,
      result.id,
      result.version,
    ).toString())
    for (const [, after] of changes) assert.ok(actual.includes(after), 'missing ' + after)
    assert.equal(
      actual.trim(),
      changes.reduce((s, [a, b]) => s.replace(a, b), current),
    )
  },
  async studio({ ask, send, details, db }) {
    const source = attach(
      db,
      '纸坊报价.txt',
      Buffer.from(
        '三家均在合同期内，折纸模型按整张计费；单次开机费只计一次。\n竹坊：每张 6.25 元，开机费 18 元，最少 20 张。\n栗坊：每张 5.5 元，开机费 38 元，最少 24 张。\n兰坊：每张 7 元，免开机费，最少 50 张。',
      ),
    )
    const result = await ask(
      {
        text: '我们只印 32 张，含开机费预算上限 220 元。算清总价后只把能接单、费用合格的店列给我选。等我选定再把店名、数量和实付总价写到 询印.txt。',
        files: [source.id],
        review: true,
      },
      (t) => {
        const q = t.requests.find((q) => !q.answer)
        if (q?.kind === 'question') {
          details.question = q
          send({
            kind: 'request.respond',
            taskId: t.taskId,
            turnId: t.id,
            requestId: q.id,
            revision: q.revision,
            answer: '选竹坊',
          })
        }
      },
    )
    const f = result.artifacts.find((f) => f.name === '询印.txt')
    assert.ok(f)
    const body = (details.actual = readEdition(db, result.task.id, f.id, f.version).toString())
    assert.match(body, /竹坊/)
    assert.match(body, /32/)
    assert.match(body, /218/)
    const offered = JSON.stringify(
      details.question.fields?.flatMap((q) => q.choices) ?? details.question.title,
    )
    assert.match(offered, /竹坊/)
    assert.match(offered, /栗坊/)
    assert.doesNotMatch(offered, /兰坊/)
    assert.ok(result.turns.at(-1).review?.coverage?.decisions)
  },

  async routing({ root, db, work, ask, send, details }) {
    const dir = join(root, '线路')
    mkdirSync(dir)
    const path = join(dir, 'am.json')
    const original =
      '\uFEFF{\r\n  "zone": "雾港",\r\n  "runs": [\r\n    { "line": "岸桥", "start": "05:25" },\r\n    { "line": "外堤", "start": "05:25" }\r\n  ]\r\n}\r\n'
    const east = original.replace('雾港', '新区')
    writeFileSync(path, original)
    writeFileSync(
      join(dir, 'notice.md'),
      '23 号通知作废。24 号执行：次日外堤首班提早 10 分钟；岸桥不变。',
    )
    const task = await ask({
      text: '参照 线路/notice.md，把 线路/am.json 里的外堤首班调整为新时间，保留排版和所有其他字段。不要新增文件。',
      roots: [connectRoot(db, root).id],
    })
    const turn = task.turns.at(-1)
    const draft = turn.originals?.find((o) => o.path === '线路/am.json')
    assert.equal(draft?.stage, 'draft')
    assert.equal(readFileSync(path, 'utf8'), original)
    assert.equal(turn.outcome?.state, 'partial')
    writeFileSync(path, east)
    const sourceId = draft.source.id,
      taskId = task.task.id,
      turnId = turn.id
    const service = publisher(work)
    try {
      for (const operation of ['apply', 'undo']) {
        const p = work.previewOriginal(taskId, turnId, sourceId)
        details[operation] = p
        assert.equal(p.operation, operation)
        const pub = send({ kind: 'original.commit', taskId, turnId, sourceId, preview: p.token })
        await service.settle(pub.publicationId)
        const content = readFileSync(path, 'utf8')
        details[operation].actual = content
        assert.equal(
          content,
          operation === 'apply'
            ? east.replace('外堤", "start": "05:25', '外堤", "start": "05:15')
            : east,
        )
      }
    } finally {
      await service.close()
    }
  },
}
