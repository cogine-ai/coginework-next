import { tr } from '../i18n/devices.ts'
import { useEffect, useState } from 'react'
import { Share2 } from 'lucide-react'
import type { Resource } from '../../src/protocol/views.ts'
import { client, message } from '../state/session.ts'
import { Dialog, IconButton, Spinner, sizeText } from '../ui.tsx'

export function SendFile({
  file,
  version,
  projectId,
  name = file.name,
}: {
  file: Resource
  version?: number
  projectId?: string
  name?: string
}) {
  const archive = projectId && version ? { id: projectId, version } : undefined
  const label = archive ? tr('分享工程包') : tr('分享原件')
  const [open, show] = useState(false)
  const [data, setData] = useState<File>()
  const [error, warn] = useState('')
  const [busy, saving] = useState(false)
  useEffect(() => {
    if (!open) return
    let current = true
    warn('')
    setData(undefined)
    const load =
      projectId && version ? client.downloadBundle(projectId, version) : client.download(file.id)
    void load
      .then((bytes) => {
        if (!current) return
        if (!projectId && bytes.byteLength !== file.size) throw Error(tr('下载的文件不完整，请重试。'))
        const copy = new File([new Uint8Array(bytes)], name, {
          type: projectId ? 'application/zip' : file.mime,
        })
        if (!navigator.canShare({ files: [copy] }))
          throw Error(tr('此设备无法直接分享这种格式。请先下载原件。'))
        setData(copy)
      })
      .catch((e) => {
        if (current) warn(message(e))
      })
    return () => {
      current = false
    }
  }, [open, file.id, name, file.mime, file.size, projectId, version])
  if (
    typeof navigator.share !== 'function' ||
    typeof navigator.canShare !== 'function' ||
    window.cogine
  )
    return null
  async function send() {
    if (!data || busy) return
    saving(true)
    warn('')
    try {
      // The user gesture must reach the system chooser without intervening I/O.
      await navigator.share({ files: [data] })
      show(false)
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) warn(message(e))
    } finally {
      saving(false)
    }
  }
  return (
    <>
      <IconButton label={label} onClick={() => show(true)}>
        <Share2 />
      </IconButton>
      {open && (
        <Dialog
          title={label}
          close={() => {
            if (!busy) show(false)
          }}
        >
          <div className="dialog-body">
            <strong className="ellipsis">{name}</strong>
            <small>
              {version ? tr('第 {0} 版 · ', version) : ''}
              {archive
                ? tr('含素材{0}', data ? ' · ' + sizeText(data.size) : '')
                : sizeText(file.size) + ' · ' + file.hash.slice(0, 10)}
            </small>
            <p>{tr('在系统分享菜单中选择接收方。只会带上这份文件，不会附上工作台地址或对话。')}</p>
            {error && <p className="error">{error}</p>}
            <div className="line">
              <a
                className="secondary"
                href={archive ? client.bundle(archive.id, archive.version) : client.asset(file.id)}
                download={name}
              >
                {tr('下载文件')}
              </a>
              <span className="push" />
              <button className="primary" disabled={!data || busy} onClick={() => void send()}>
                {busy || (!error && !data) ? <Spinner /> : <Share2 />}
                {tr('打开系统分享')}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
