import { taskNotifications } from '../web/state/notifications.ts'
import { setEditorLanguage } from '../web/i18n/language.ts'
import type { ActivityPage } from '../src/protocol/activity.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { languageFor, languagePreference, formatMessage } from '../src/protocol/language.ts'
import {
  autoTitle,
  englishCommand,
  englishCommands,
  shortcutOf,
  shortcuts,
  usesLocalTool,
} from '../src/protocol/shortcuts.ts'
import { common } from '../web/i18n/common.ts'
import { messages as workspace } from '../web/i18n/workspace.ts'
import { messages as conversation } from '../web/i18n/conversation.ts'
import { messages as devices } from '../web/i18n/devices.ts'
import { messages as dialogs } from '../web/i18n/dialogs.ts'
import { messages as editors } from '../web/i18n/editors.ts'
import { messages as extensions } from '../web/i18n/extensions.ts'
import { messages as files } from '../web/i18n/files.ts'
import { messages as methods } from '../web/i18n/methods.ts'

test('language defaults to the primary system locale and rejects invalid saved settings', () => {
  for (const locale of ['zh', 'zh-CN', 'zh-Hant-TW', 'zh-Hans-SG', 'ZH_hk', 'zh_MO.UTF-8']) {
    assert.equal(languageFor('auto', locale), 'zh-CN')
    assert.equal(languageFor('en', locale), 'en')
  }
  for (const locale of [undefined, '', 'en', 'en-GB', 'es', 'fr-FR', 'zhong', 'ja-JP']) {
    assert.equal(languageFor('auto', locale), 'en')
    assert.equal(languageFor('zh-CN', locale), 'zh-CN')
  }
  for (const invalid of [undefined, 'auto', null, 'zh', 'en-US', 'other', 1, {}])
    assert.equal(languagePreference(invalid), 'auto')
  for (const value of ['en', 'zh-CN']) assert.equal(languagePreference(value), value)
})

test('message arguments can be reordered and their contents are never interpolated again', () => {
  const name = '设置 {1} $& $1 \\ 中文.md'
  assert.equal(formatMessage('v{1} · {0}', [name, 2]), 'v2 · ' + name)
  assert.equal(formatMessage('第 {0} 行', [0]), '第 0 行')
})

test('all interface translations preserve the original placeholders', () => {
  const slots = (s: string) => s.match(/\{\d+\}/g)?.sort() ?? []
  for (const dictionary of [
    common,
    workspace,
    conversation,
    devices,
    dialogs,
    editors,
    extensions,
    files,
    methods,
  ]) {
    for (const [source, text] of Object.entries(dictionary)) {
      assert.ok(text.length > 0, source)
      assert.deepEqual(slots(text), slots(source), source)
      if (dictionary !== common)
        assert.ok(!Object.hasOwn(common, source), 'Shared message shadowed: ' + source)
    }
  }
})

test('the browser extension defines the same messages and positional arguments in both languages', () => {
  const load = (locale: string) =>
    JSON.parse(
      readFileSync(
        new URL('../browser/_locales/' + locale + '/messages.json', import.meta.url),
        'utf8',
      ),
    ) as Record<string, { message: string }>
  const en = load('en'),
    zh = load('zh_CN')
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  for (const key of Object.keys(en)) {
    assert.deepEqual(
      en[key]!.message.match(/\$\d+/g)?.sort(),
      zh[key]!.message.match(/\$\d+/g)?.sort(),
      key,
    )
  }
})

test('both command spellings resolve to the same stored method without consuming ordinary text', () => {
  for (const key of shortcuts) {
    const command = '/' + englishCommands[key]
    for (const text of [
      command,
      command + ' Text',
      command + '\nBody',
      '/' + key,
      '  /' + key + ' Title',
    ]) {
      assert.equal(shortcutOf(text), key)
      assert.equal(usesLocalTool(text, []), true)
      assert.equal(englishCommand({ model: 'workbench', text }, key), text.startsWith(command))
      assert.equal(englishCommand({ model: 'custom', text }, key), false)
    }
    assert.equal(shortcutOf(command + 's'), undefined)
  }
  assert.equal(autoTitle('/note 设置\nNew task', ''), '设置')
  assert.equal(autoTitle('/report East', ''), 'East order summary')
  assert.equal(autoTitle('/表格 华东', ''), '华东订单汇总')
})

test('switching display language never repeats a pending notification', () => {
  const notify = taskNotifications()
  const activity: ActivityPage = {
    total: 1,
    needsInput: 1,
    offset: 0,
    rows: [
      {
        taskId: 'task',
        agentId: 'assistant',
        title: '中文标题',
        kind: 'permission',
        requestId: 'first',
        updated: 1,
      },
    ],
  }
  const observe = () => notify({ tasks: [], activity, access: 'owner' })
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: {} } })
  try {
    notify({ tasks: [] })
    assert.equal(observe()[0]?.title, '请在主机确认')
    setEditorLanguage('en')
    assert.deepEqual(observe(), [])
    activity.rows[0]!.requestId = 'second'
    assert.deepEqual(observe(), [{ taskId: 'task', title: 'Confirm on the host', body: '中文标题' }])
    setEditorLanguage('zh-CN')
    assert.deepEqual(observe(), [])
  } finally {
    setEditorLanguage('zh-CN')
    if (previous) Object.defineProperty(globalThis, 'document', previous)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})
