import { tr } from '../i18n/dialogs.ts'
import { useState } from 'react'
import { useDesk } from '../context.ts'
import { Page, Form } from './Page.tsx'

export default function Rename() {
  const { item, send, modal } = useDesk()
  const [title, change] = useState(item?.task.title ?? '')
  return (
    <Page title={tr('重命名任务')}>
      <Form
        save={async () => {
          if (item) await send({ kind: 'task.update', taskId: item.task.id, title })
          modal()
        }}
      >
        <label className="field">
          {tr('标题')}
          <input
            autoFocus
            value={title}
            maxLength={128}
            required
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => change(e.target.value)}
          />
        </label>
      </Form>
    </Page>
  )
}
