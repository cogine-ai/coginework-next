import { tr } from './messages.ts'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { windowResult, type WindowRequest, type WindowResult } from '../protocol/window.ts'

// Keep the actual AXUIElementRef for the selected window alive, including
// while the user switches apps. No window index, coordinates, global key
// presses, screen capture, or model-provided script. The private transport
// is a single request at a time over stdin, never a listening socket.
const bridge = String.raw`
ObjC.import('ApplicationServices')
ObjC.import('AppKit')
// Bridge CFTypeRef as Objective-C objects, including the result out pointer.
ObjC.bindFunction('AXUIElementCreateApplication',['id',['int']])
ObjC.bindFunction('AXUIElementCopyAttributeValue',['int',['id','id','id*']])
ObjC.bindFunction('AXUIElementPerformAction',['int',['id','id']])
ObjC.bindFunction('AXUIElementSetAttributeValue',['int',['id','id','id']])
ObjC.bindFunction('AXUIElementSetMessagingTimeout',['int',['id','float']])
const input=$.NSFileHandle.fileHandleWithStandardInput
const output=$.NSFileHandle.fileHandleWithStandardOutput
function reply(value){output.writeData($(JSON.stringify(value)+'\n').dataUsingEncoding($.NSUTF8StringEncoding))}
function string(data){return ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data,$.NSUTF8StringEncoding))}
function get(node,key){
  const out=Ref()
  if($.AXUIElementCopyAttributeValue(node,$(key),out)===0)return out[0]
}
function val(node,key){
  const raw=get(node,'AX'+key)
  if(raw)return ObjC.unwrap(raw)
}
function text(n,key,cap){
  const v=val(n,key)
  return typeof v==='string'?v.replace(/\s+/g,' ').trim().slice(0,cap):''
}
function items(n,k,max){
  const a=get(n,'AX'+k)
  const result=[]
  for(let i=0;a&&i<Math.min(max,Number(a.count));i++)result.push(a.objectAtIndex(i))
  return result
}
function attach(req){
 if(!$.AXIsProcessTrusted())return {error:'permission'}
 const process=req.fixture?$.NSRunningApplication.runningApplicationWithProcessIdentifier(req.fixture):$.NSWorkspace.sharedWorkspace.frontmostApplication
 const pid=Number(process.processIdentifier)
 if(!pid||pid===req.owner)return {error:'choose'}
 const app=$.AXUIElementCreateApplication(pid)
 $.AXUIElementSetMessagingTimeout(app,0.7)
 const selected=get(app,'AXFocusedWindow')
 if(!selected||val(selected,'Role')!=='AXWindow')return {error:'choose'}
 const title=text(selected,'Title',160)
 const name=ObjC.unwrap(process.localizedName)
 let previous=[]
 function alive(){
   return !process.terminated&&items(app,'Windows',128).some(n=>n.isEqual(selected))
 }
 function read(){
  const page={document:String(pid),title:text(selected,'Title',160),body:'',controls:[]}
  let refs=[],visited=0
  function walk(n,depth){
    if(page.human||++visited>400||depth>16||val(n,'Hidden')===true)return
    const kind=val(n,'Role')
    const sub=val(n,'Subrole')
    if(sub==='AXSecureTextField'||kind==='AXSecureTextField'||kind==='AXSheet'||kind==='AXDialog'){
      page.human=true
      return
    }
    if(kind==='AXStaticText'&&page.body.length<8000){
      const t=text(n,'Value',1200)||text(n,'Title',180)
      if(t)page.body+=t+'\n'
    }
    const role=({AXTextField:'field',AXTextArea:'field',AXButton:'button',AXLink:'link',AXCheckBox:'toggle',AXRadioButton:'toggle'})[kind]
    if(role&&refs.length<80&&!/^(AXClose|AXZoom|AXMinimize|AXFullScreen)/.test(sub||'')&&val(n,'Enabled')!==false){
      const label=text(n,'Title',180)||text(n,'Description',180)||text(n,'PlaceholderValue',180)
      if(!label)return
      if(role==='field'&&/password|passcode|one.time|credit.card|密码|口令|验证码|支付卡/i.test(label)){page.human=true;return}
      const control={id:String(refs.push(n)),role,label}
      if(role==='field')control.value=text(n,'Value',500)
      if(role==='toggle')control.value=String(val(n,'Value'))
      page.controls.push(control)
      return
    }
    if(visited<400&&!page.human)for(const child of items(n,'Children',400-visited))walk(child,depth+1)
  }
  walk(selected,0)
  if(page.human){page.body='';page.controls=[];refs=[]}
  page.body=page.body.trim().slice(0,8000)
  return {page,refs}
 }
 function key(p){return JSON.stringify([p.document,p.title,p.body,p.human,p.controls.map(c=>[c.id,c.label,c.role,c.value])])}
 function remember(r){previous=r.refs;return {state:'ok',snapshot:r.page}}
 handle=function(r){
  if(!alive())return {state:'closed'}
  if(r.action==='focus'){
   previous=[]
   process.activateWithOptions($.NSApplicationActivateIgnoringOtherApps)
   $.AXUIElementPerformAction(selected,$('AXRaise'))
   return {state:'ok',snapshot:{document:'pause',title:'',body:'',controls:[]}}
  }
  const now=read()
  if(r.action==='inspect')return remember(now)
  const i=Number(r.control)-1
  const n=now.refs[i]
  const role=now.page.controls[i]&&now.page.controls[i].role
  const prior=previous[i]
  previous=[]
  if(!n||!prior||!prior.isEqual(n)||!r.before||key(now.page)!==key(r.before)||now.page.human||!alive())return {state:'changed'}
  let result
  if(r.action==='fill'&&role==='field'&&typeof r.text==='string'){
    result=$.AXUIElementSetAttributeValue(n,$('AXValue'),$(r.text))
  }else if(r.action==='click'&&['button','link','toggle'].includes(role)){
    result=$.AXUIElementPerformAction(n,$('AXPress'))
  }else return {state:'changed'}
  if(result!==0)return {state:'uncertain'}
  delay(0.2)
  if(!alive())return {state:'uncertain'}
  const next=read()
  if(r.action==='fill'&&next.page.controls[i]&&next.page.controls[i].value!==r.text.replace(/\s+/g,' ').trim().slice(0,500))return {state:'uncertain'}
  return remember(next)
 }
 return {label:[name,title].filter(Boolean).join(' · ').slice(0,160)}
}
let handle=attach,buffer=''
while(true){
 const chunk=input.availableData
 if(!Number(chunk.length))break
 buffer+=string(chunk)
 let at=buffer.indexOf('\n')
 while(at>=0){
  const line=buffer.slice(0,at)
  buffer=buffer.slice(at+1)
  try{reply(handle(JSON.parse(string($.NSData.alloc.initWithBase64EncodedStringOptions($(line),0)))))}
  catch(error){reply({state:'uncertain'})}
  at=buffer.indexOf('\n')
 }
}
`

export async function openMacWindow(fixturePid?: number) {
  if (process.platform !== 'darwin') throw Error(tr('当前系统不提供 macOS 辅助功能。'))
  const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', bridge], {
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const lines = createInterface({ input: child.stdout })
  let pending: ((r: unknown) => void) | undefined
  let closed = false
  function close() {
    if (closed) return
    closed = true
    pending?.({ state: 'uncertain' })
    lines.close()
    child.stdin.destroy()
    child.kill()
  }
  child.once('error', close)
  child.once('exit', close)
  child.stdin.on('error', close)
  lines.on('line', (line) => {
    if (!pending) return
    try {
      pending(JSON.parse(line))
    } catch {
      close()
    }
  })
  function call(request: object) {
    if (closed || pending) return Promise.resolve({ state: 'closed' })
    return new Promise<unknown>((resolve) => {
      const timer = setTimeout(close, 12000)
      pending = (value) => {
        clearTimeout(timer)
        pending = undefined
        resolve(value)
      }
      child.stdin.write(Buffer.from(JSON.stringify(request)).toString('base64') + '\n')
    })
  }
  // Only the isolated AppKit acceptance harness supplies its own child pid.
  // No IPC request or model argument can specify a process.
  const picked = (await call({ owner: process.pid, fixture: fixturePid })) as {
    label?: string
    error?: string
  }
  if (!picked?.label) {
    close()
    if (picked?.error === 'permission')
      throw Error(tr('请先在系统设置的「隐私与安全性 → 辅助功能」中允许本应用，再连接窗口。'))
    throw Error(tr('未选到可操作的窗口。请切换到目标应用的普通窗口再试。'))
  }
  return {
    label: picked.label,
    close,
    async run(request: WindowRequest): Promise<WindowResult> {
      return windowResult.safeParse(await call(request)).data ?? { state: 'uncertain' }
    },
  }
}
