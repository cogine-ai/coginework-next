import { createHash } from 'node:crypto'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export const write = (path: string, data: unknown) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data))
}
export function visible(id: string, content: string, status = 'completed') {
  return {
    input: [{ role: 'user', type: 'message', content: [{ type: 'text', text: '整理 ' + id }] }],
    response: {
      id,
      status,
      output: [
        { role: 'assistant', type: 'reasoning', content: [{ type: 'text', text: 'not for display' }] },
        {
          role: 'tool',
          type: 'function_call_output',
          content: [{ type: 'text', text: 'not for display' }],
        },
        { role: 'assistant', type: 'message', content: [{ type: 'text', text: content }] },
      ],
    },
  }
}
export function fixture(from: string, agent: string) {
  const dir = join(from, 'workspaces', agent)
  const file = (p: string, data: unknown) => write(join(dir, p), data)
  const chat = {
    id: 'shared-id',
    name: agent + ' 的复盘',
    session_id: 'console:one',
    user_id: 'default',
    channel: 'console',
    pinned: true,
  }
  file('agent.json', { id: agent, name: '同名助手', description: '整理材料', api_key: 'do not import' })
  file('PROFILE.md', '偏好 ' + agent)
  file('MEMORY.md', '备忘 ' + agent)
  file('chats.json', {
    version: 3,
    chats: [
      {
        ...chat,
        archived_at: null,
        meta: {
          __coginework_archive_v2: { archived_at: '2026-01-01' },
          runtime_context: { project_dirs: [{ path: '/old/path' }] },
        },
      },
      {
        ...chat,
        id: 'aside',
        session_id: 'two',
        side_chat_parent_id: chat.id,
        meta: { __coginework_archive_v2: { archived_at: '2026-01-01' } },
      },
      { ...chat, id: 'empty', session_id: 'empty' },
      { ...chat, id: 'index', session_id: 'unknown', status: 'running' },
    ],
  })
  file('sessions/console/default_console--one.json', {
    agent: {
      state: {
        session_id: 'console:one',
        context: ['do not import'],
        middle_context: {
          'coginework.display_history_v1': {
            schema_version: 1,
            visible_from: 1,
            turns: [visible('forgot', '不可见'), visible('answer', '来源 ' + agent)],
          },
        },
      },
    },
  })
  file('sessions/default_empty.json', {
    agent: {
      state: {
        middle_context: { 'coginework.display_history_v1': { turns: [visible('old', '隐藏的回退')] } },
      },
    },
  })
  file('display/empty.json', { display_turns: [] })
  file('display/aside.json', {
    has_more: true,
    display_turns: [visible('finished', '归档结果'), visible('cancelled', '旧的中断', 'cancelled')],
  })
  const learned = {
    owner_agent_id: agent,
    owner_scope_id: 'team',
    skill_id: 'same-skill',
    schema_version: 1,
    revision: 8,
  }
  file('skill.json', {
    skills: {
      recheck: { enabled: agent === 'north', channels: ['console'], self_improvement: learned },
      other: { enabled: true, self_improvement: { ...learned, owner_agent_id: 'elsewhere' } },
    },
  })
  for (const id of ['recheck', 'other'])
    file('skills/' + id + '/SKILL.md', '---\nname: 复核\ndescription: 核对明细\n---\n专属做法 ' + agent)
  file('jobs.json', {
    version: 1,
    jobs: [
      {
        id: 'followup',
        name: '每周提醒',
        schedule: { type: 'cron', cron: '0 9 * * 1', timezone: 'Asia/Shanghai' },
        task_type: 'text',
        text: '确认回款',
        enabled: true,
        dispatch: { type: 'channel', account: 'not copied' },
      },
      { id: 'manual', name: '一次性', schedule: { type: 'once', at: '2027-01-01' } },
    ],
  })
  return { dir, file }
}

// Old display projection plus bounded files from a v1 session-resource backup.
// The two Windows paths are opaque fixture references on every platform.
export function backedChat(from: string, agent: string) {
  const root = join(from, 'workspaces', agent)
  const save = (path: string, data: unknown) => write(join(root, path), data)
  const ref = 'file:///C:/Old/%E6%8A%A5%E4%BB%B7%20%2525.csv'
  const url = 'C:/Old/报价 %25.csv'
  const out = '/old/result/索引.md'
  const input = '客户,价格\n杏子,78\n'
  const result = '## 核对完成\n杏子单价 78。'
  const inputFile = 'media/.backup-resources/files/' + hash(input) + '.csv'
  const outputFile = 'media/results/索引.md'
  const pack = (refs: string[], data: string, path: string, windows = false) => ({
    references: refs,
    source_platform: windows ? 'windows' : 'posix',
    source_path: refs.at(-1),
    status: 'captured',
    workspace_path: path,
    size: Buffer.byteLength(data),
    sha256: hash(data),
  })
  const entries = [pack([ref, url], input, inputFile, true), pack([out], result, outputFile)]
  const indexPath = 'media/.backup-resources/index.json'
  const index = () => save(indexPath, { schema: 1, entries })
  const message = {
    input: [
      {
        role: 'user',
        type: 'message',
        content: [{ type: 'file', file_url: ref, file_name: '报价 %25.csv' }],
      },
    ],
    response: {
      id: 'continued',
      status: 'completed',
      output: [
        {
          type: 'function_call_output',
          role: 'tool',
          content: [{ type: 'text', text: '不迁移这行隐藏内容' }],
        },
        {
          type: 'message',
          role: 'assistant',
          content: [
            { type: 'text', text: '报价已整理' },
            { type: 'file', file_url: out, filename: '索引.md' },
          ],
        },
      ],
    },
  }
  const display = () => save('display/shared-id.json', { display_turns: [message] })
  save(inputFile, input)
  save(outputFile, result)
  index()
  display()
  return {
    root,
    save,
    entries,
    inputFile,
    outputFile,
    ref,
    input,
    result,
    display,
    message,
    index,
    pack,
  }
}
