// Exercise a real AppKit window we create ourselves. Never enumerate other
// apps, switch to a personal window or ask the OS to grant access in tests.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { openMacWindow } from '../dist/desktop/mac-window.js'
if (process.platform !== 'darwin') throw Error('This check requires macOS.')
const source = String.raw`
ObjC.import('AppKit')
const app=$.NSApplication.sharedApplication
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory)
const w=$.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(150,300,440,220),3,$.NSBackingStoreBuffered,false)
w.title='CW native acceptance'
const field=$.NSTextField.alloc.initWithFrame($.NSMakeRect(18,154,280,34))
field.setAccessibilityLabel('值班分区')
field.placeholderString='值班分区'
const label=$.NSTextField.labelWithString('未登记')
label.frame=$.NSMakeRect(20,30,400,44)
const action=$.NSButton.alloc.initWithFrame($.NSMakeRect(12,94,136,36))
action.title='核对登记'
ObjC.registerSubclass({
 name:'CWNativeTestTarget',superclass:'NSObject',
 methods:{'press:':{types:['void',['id']],implementation:function(){label.stringValue=ObjC.unwrap(field.stringValue)+' 已登记 802'}}}
})
const target=$.CWNativeTestTarget.alloc.init
action.target=target
action.action='press:'
const hand=$.NSButton.alloc.initWithFrame($.NSMakeRect(160,94,136,36))
hand.title='结束登记'
hand.target=w
hand.action='orderOut:'
w.contentView.addSubview(field)
w.contentView.addSubview(action)
w.contentView.addSubview(hand)
w.contentView.addSubview(label)
w.makeKeyAndOrderFront(null)
app.finishLaunching
$.NSFileHandle.fileHandleWithStandardOutput.writeData($('ready\n').dataUsingEncoding($.NSUTF8StringEncoding))
app.run
`
const fixture = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', source], {
  stdio: ['ignore', 'pipe', 'pipe'],
})
fixture.stderr.on('data', (b) => process.stderr.write(b))
const closed = once(fixture, 'exit')
let session
try {
  await Promise.race([
    once(fixture.stdout, 'data'),
    closed.then(() => {
      throw Error('fixture failed')
    }),
  ])
  await delay(320)
  session = await openMacWindow(fixture.pid)
  assert.match(session.label, /CW native acceptance/)
  let serial = 0
  const call = async (action) => session.run({ id: 'test' + ++serial, ...action })
  const initial = await call({ action: 'inspect' })
  assert.equal(initial.state, 'ok')
  const page = initial.snapshot
  const field = page.controls.find((c) => c.label === '值班分区')
  const button = page.controls.find((c) => c.label === '核对登记')
  assert(field && button, JSON.stringify(page))
  const filled = await call({ action: 'fill', control: field.id, text: '泉南', before: page })
  assert.equal(filled.state, 'ok')
  assert.equal(filled.snapshot.controls.find((c) => c.id === field.id).value, '泉南')
  const stale = await call({ action: 'click', control: button.id, before: page })
  assert.equal(stale.state, 'changed')
  const read = await call({ action: 'inspect' })
  assert.match(read.snapshot.body, /未登记/)
  const done = await call({ action: 'click', control: button.id, before: read.snapshot })
  assert.equal(done.state, 'ok')
  assert.match(done.snapshot.body, /泉南 已登记 802/)
  console.log('PASS AppKit • inspect, fill, reject stale click, press, read back', done.snapshot.body)
} finally {
  session?.close()
  fixture.kill()
  await closed
}
