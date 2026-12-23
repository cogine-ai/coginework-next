import { tr } from '../i18n/dialogs.ts'
import { useState, type ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Dialog, Spinner } from '../ui.tsx'
import { useDesk } from '../context.ts'
import { message } from '../state/session.ts'

export function Page({
  title,
  children,
  wide = false,
}: {
  title: string
  children: ReactNode
  wide?: boolean
}) {
  const { modal } = useDesk()
  return (
    <Dialog close={() => modal()} title={title} wide={wide}>
      <div className="dialog-body">{children}</div>
    </Dialog>
  )
}
export function Form({
  children,
  save,
  disabled,
  submit = tr('保存'),
  cancel,
}: {
  children: ReactNode
  save: () => Promise<unknown>
  disabled?: boolean
  submit?: string
  cancel?: () => void
}) {
  const [busy, set] = useState(false)
  const [error, warn] = useState('')
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy) return
        set(true)
        warn('')
        try {
          await save()
        } catch (e) {
          warn(message(e))
        } finally {
          set(false)
        }
      }}
    >
      {children}
      <div className="form-footer">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          {cancel && (
            <button type="button" className="quiet" onClick={cancel}>
              <ArrowLeft />
              {tr('返回')}
            </button>
          )}
          <span className="push" />
          <button className="primary" disabled={busy || disabled}>
            {busy && <Spinner />}
            {submit}
          </button>
        </div>
      </div>
    </form>
  )
}
