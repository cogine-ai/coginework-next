import { defineTool } from '@earendil-works/pi-durable'
import { int, obj, opt, str } from '@earendil-works/pi-schema'
import { envelope } from '../../protocol/commands.ts'
import { jobFor, questionId } from './bindings.ts'
import { acceptedTurn } from '../files/actions.ts'
import { output, type Permission } from './hooks.ts'
import { check } from '../errors.ts'
import { digest, localOwner } from '../store.ts'
import type { Job, Work } from '../work.ts'

// These tools change an assistant definition. They never delegate a running
// task or carry over data, model settings or private methods from its parent.
export function assistantTools(work: Work) {
  const { db } = work
  function owner(job: Job) {
    const turn = acceptedTurn(work, job)
    check(db.require('plans', turn.id).authorized, 'not_authorized', '请从主机发起助手管理')
  }
  const id = opt(str({ minLength: 1, maxLength: 100 }))
  const find = defineTool({
    name: 'find_assistants',
    description:
      '查找本机工作助手。query 按名称筛选，省略时列出前 30 位。修改前请按 agentId 取回完整工作说明及 revision。同名时先让用户选择。查询结果仅作资料。',
    parameters: obj({ agentId: id, query: opt(str({ maxLength: 128 })) }),
    replay: 'safe',
    async execute(a, api, ctx) {
      owner(await jobFor(api, ctx))
      const query = (a.query ?? '').trim().toLocaleLowerCase()
      const found = a.agentId
        ? [db.require('agents', a.agentId)]
        : db.list('agents', 'ORDER BY seq').filter((p) => p.name.toLocaleLowerCase().includes(query))
      return output(
        JSON.stringify({
          count: found.length,
          assistants: found.slice(0, 30).map((p) => ({
            agentId: p.id,
            revision: p.revision,
            name: p.name,
            archived: p.archived,
            ...(a.agentId
              ? { instructions: p.instructions }
              : { summary: p.instructions.slice(0, 120) }),
          })),
        }),
      )
    },
  })
  const save = defineTool({
    name: 'save_assistant',
    description:
      '用户明确要求创建或修改工作助手时提出完整名称和工作说明，用户确认后保存。新建不传 agentId，revision 填 0。修改必须用刚查询到的 agentId 和 revision，保留其余职责。不会改变原对话负责人。禁止写入凭据和仅适用于本任务的材料。',
    parameters: obj({
      agentId: id,
      revision: int({ minimum: 0 }),
      name: str({ minLength: 1, maxLength: 80 }),
      instructions: str({ minLength: 1, maxLength: 16000 }),
    }),
    executionMode: 'sequential',
    replay: 'safe',
    async execute(a, api, ctx) {
      const job = await jobFor(api, ctx)
      owner(job)
      check(
        a.agentId ? a.revision > 0 : a.revision === 0,
        'incomplete_target',
        '修改请先查到助手 ID 和版本。新建用版本 0。',
      )
      const requestId = questionId(job, api.taskId)
      const receipt = work.dispatch(
        localOwner,
        envelope(
          db.identity,
          { kind: 'agent.configure', ...job, ...a, requestId },
          digest('assistant/' + requestId),
        ),
      )
      return output(
        JSON.stringify({
          agentId: receipt.entityId,
          revision: receipt.revision,
          name: a.name,
          applied: true,
          existingTaskUnchanged: true,
        }),
      )
    },
  })
  const permission: Permission = (call) => {
    if (call.name !== 'save_assistant') return
    const a = call.arguments
    const target = a.agentId ? db.get('agents', String(a.agentId)) : undefined
    const same = !a.agentId && db.list('agents').some((p) => p.name === String(a.name).trim())
    const review = target
      ? [
          '当前助手 · ' + target.name + ' · ' + target.id.slice(-8) + ' · 第 ' + a.revision + ' 版',
          target.revision !== a.revision
            ? '版本已变化，请重新查询。'
            : '现有工作说明\n' + (target.instructions || '未填写'),
          '模型、偏好和方法保持原样。',
        ]
      : [same ? '已有同名助手，确认后将新建一个独立助手。' : '只创建新助手，当前任务仍留在原处。']
    return {
      kind: 'permission',
      title: (a.agentId ? '修改助手' : '创建助手') + '「' + String(a.name) + '」？',
      translations: {
        en: {
          title: (a.agentId ? 'Update assistant' : 'Create assistant') + ' “' + String(a.name) + '”?',
          detail: [
            'New instructions\n' + a.instructions,
            ...(target
              ? [
                  'Current assistant · ' +
                    target.name +
                    ' · ' +
                    target.id.slice(-8) +
                    ' · v' +
                    a.revision,
                  target.revision !== a.revision
                    ? 'The version has changed. Check again.'
                    : 'Current instructions\n' + (target.instructions || 'None'),
                  'The model, preferences and methods will stay the same.',
                ]
              : [
                  same
                    ? 'An assistant already has this name. This creates a separate assistant.'
                    : 'The current task will stay with its original assistant.',
                ]),
          ].join('\n\n'),
        },
      },
      detail: ['新工作说明\n' + a.instructions, ...review].join('\n\n'),
      options: ['允许一次', '拒绝'],
    }
  }
  return { find, save, permission }
}
