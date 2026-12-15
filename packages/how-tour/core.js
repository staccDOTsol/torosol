// How Tour — ESM, no globals, no network. Only trusted host code supplies steps.
const active = new WeakMap()
const safeSegment = /^[a-z][a-z0-9-]{0,23}(?:\.html)?$/
function pathOK(s) {
  if (s === '/') return true
  if (typeof s !== 'string' || !/^(?:\.\/|\/)/.test(s) || s.length > 96) return false
  const parts=s.replace(/^\.?\//,'').split('/')
  return parts.length<=4 && parts.every(p => safeSegment.test(p))
}
function number(value) {
  if (!/^\d+$/.test(String(value))) return 1
  return Math.max(1,Math.min(Number(value),Number.MAX_SAFE_INTEGER))
}
export function parseHow(url, pathBase) {
  const u=new URL(url,'https://example.invalid/')
  const path=u.pathname.replace(/\/+$/,'')
  if (pathBase && pathOK(pathBase) && pathBase!=='/' && pathBase.startsWith('/') && (path===pathBase ||
      (path.startsWith(pathBase+'/') && /^\d+$/.test(path.slice(pathBase.length+1))))) {
    return {open:true,step:number(path.slice(pathBase.length+1)),pathMode:true}
  }
  const fileStep=u.protocol==='file:' && /^#how=\d+$/.test(u.hash) ? u.hash.slice(5) : null
  return {open:fileStep!==null || u.searchParams.has('how'),step:number(fileStep ?? u.searchParams.get('how')),pathMode:false}
}
// A route is a public constant chosen by the integrator. Never copy location.href.
export function buildHowLink(sharePath,step=1,pathMode=false) {
  if(!pathOK(sharePath) || (pathMode && (sharePath==='/' || !sharePath.startsWith('/')))) return null
  const n=number(step)
  return pathMode ? sharePath+(n>1?'/'+n:'') : sharePath+'?how='+n
}

const icons={
  prev:'M15 5 8 12l7 7',next:'m9 5 7 7-7 7',pause:'M8 5v14M16 5v14',
  play:'M7 4 19 12 7 20Z',close:'M5 5 19 19M5 19 19 5',
  replay:'M4 4v6h6M4 10a8 8 0 1 1 1 7',
  copy:'M10 13a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-2 2M14 11a4 4 0 0 0-6 0l-4 4a4 4 0 0 0 6 6l2-2',
  pointer:'M3 2 22 12l-9 2-4 8Z'
}
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(x,hi))

export function createHowTour(options) {
  const {trigger,steps,sharePath,pathBase,exitPath,root=trigger?.ownerDocument}=options
  if(!trigger?.ownerDocument || !Array.isArray(steps)) throw new TypeError('Pass a trigger and steps')
  const doc=trigger.ownerDocument, win=doc.defaultView
  const motion=win.matchMedia('(prefers-reduced-motion: reduce)')
  const sync=options.syncUrl!==false
  const delay=options.interval ?? 2200
  if(!Number.isFinite(delay)||delay<1000) throw new RangeError('interval must be at least 1000 ms')
  let timer,frame,copyTimer,probe,observer,resize,empty,emptyTimer,dialog,aim,hint,label,bar,spot,pointer,notice
  let destroyed=false,paused=false,pathMode=false,idx=-1,focusBack,copyToken=0,session=0
  const buttons={}
  const life=new win.AbortController()
  let opened
  function listen(el,event,fn) { el.addEventListener(event,fn,{signal:life.signal}) }
  function whileOpen(el,event,fn,capture=false) {
    el.addEventListener(event,fn,{capture,signal:opened.signal})
  }
  function node(tag,cls,parent) {
    const e=doc.createElement(tag)
    e.className='how-'+cls
    parent.append(e)
    return e
  }
  function icon(name) {
    const ns='http://www.w3.org/2000/svg'
    const svg=doc.createElementNS(ns,'svg'),p=doc.createElementNS(ns,'path')
    svg.setAttribute('viewBox','0 0 24 24')
    svg.setAttribute('aria-hidden','true')
    p.setAttribute('d',icons[name])
    svg.append(p)
    return svg
  }
  function target(i) {
    const s=steps[i]
    if(!s || typeof s.bubble!=='string' || !s.bubble.trim()) return null
    const el=typeof s.target==='function' ? s.target() :
      (typeof s.anchor==='string' && /^[\w-]+$/.test(s.anchor) ?
        root.querySelector('[data-how-step="'+s.anchor+'"]') : null)
    if(!el?.isConnected || !root.contains(el) || dialog?.contains(el) ||
       el.closest('[hidden],[inert],[aria-hidden="true"]')) return null
    const r=el.getBoundingClientRect()
    if(!r.width || !r.height) return null
    if(el.checkVisibility && !el.checkVisibility({opacityProperty:true,visibilityProperty:true})) return null
    const css=win.getComputedStyle(el)
    if(css.visibility!=='visible' || css.opacity==='0') return null
    return el
  }
  function seek(start,delta) {
    for(let i=start;i>=0 && i<steps.length;i+=delta) if(target(i)) return i
    return -1
  }
  function writeStep(step,push=false) {
    if(!sync) return
    const u=new URL(win.location.href)
    if(pathMode && pathOK(pathBase) && pathOK(exitPath)) {
      u.pathname=step ? buildHowLink(pathBase,step,true) : exitPath
      u.searchParams.delete('how')
    } else {
      if(step) u.searchParams.set('how',String(step))
      else u.searchParams.delete('how')
    }
    if(u.protocol==='file:' && /^#how=\d+$/.test(u.hash)) u.hash=''
    if(u.href===win.location.href) return
    const update=url=>win.history[push?'pushState':'replaceState'](win.history.state,'',url)
    try { update(u.href) }
    catch {
      if(u.protocol==='file:' && (!win.location.hash || /^#how=\d+$/.test(win.location.hash))) {
        try { update(step ? '#how='+step : '#') } catch { /* inert file preview */ }
      }
    }
  }
  function relayout() {
    if(frame || !dialog) return
    frame=win.requestAnimationFrame(()=>{frame=0;refresh()})
  }
  function layout(scroll) {
    if(!aim || !dialog) return
    const w=dialog.clientWidth,h=dialog.clientHeight
    let r=aim.getBoundingClientRect()
    const dockHigh=r.bottom>h-bar.offsetHeight-26 && r.top>h*.42
    bar.classList.toggle('how-high',dockHigh)
    const bounds=bar.getBoundingClientRect()
    const start=dockHigh?bounds.bottom+10:8
    const end=dockHigh?h-8:bounds.top-12
    if(scroll && (r.top<start+8 || r.bottom>end || r.right>w || r.left<0)) {
      aim.scrollIntoView({block:'center',inline:'nearest',behavior:motion.matches?'instant':'smooth'})
      r=aim.getBoundingClientRect()
    }
    const x=clamp(r.left-5,6,w-12), y=clamp(r.top-5,start,end-6)
    const right=clamp(r.right+5,x+6,w-6), bottom=clamp(r.bottom+5,y+6,end)
    const off=r.bottom<=start||r.top>=end||r.right<=0||r.left>=w
    spot.hidden=pointer.hidden=off
    Object.assign(spot.style,{left:x+'px',top:y+'px',width:(right-x)+'px',height:(bottom-y)+'px'})
    const cx=clamp(r.left+r.width*.62,8,w-34),cy=clamp(r.top+r.height*.56,10,end-34)
    pointer.style.transform='translate3d('+cx+'px,'+cy+'px,0)'
    const bw=hint.offsetWidth,bh=hint.offsetHeight
    let left=clamp(cx-bw*.5,10,w-bw-10),top
    if(bottom+bh+18<=end) top=bottom+16
    else if(y-bh>=start+16) top=y-bh-16
    else {
      if(right+bw+25<=w) left=right+14
      else if(x>bw+25) left=x-bw-14
      top=cy<h*.5 ? end-bh : 10
    }
    hint.style.transform='translate3d('+Math.round(left)+'px,'+Math.round(clamp(top,start,end-bh))+'px,0)'
  }
  function setButton(key,text,graphic=key) {
    const btn=buttons[key]
    if(btn.getAttribute('aria-label')===text)return
    btn.setAttribute('aria-label',text)
    btn.title=text
    btn.replaceChildren(icon(graphic))
  }
  function add(key,text,action) {
    const btn=buttons[key]=node('button','button',bar)
    btn.type='button'
    btn.dataset.howAction=key
    setButton(key,text)
    btn.onclick=()=>{if(btn.getAttribute('aria-disabled')!=='true')action()}
  }
  function schedule() {
    win.clearTimeout(timer)
    if(!dialog)return
    const last=seek(idx+1,1)===-1
    buttons.prev.setAttribute('aria-disabled',String(seek(idx-1,-1)<0))
    buttons.next.setAttribute('aria-disabled',String(last))
    buttons.pause.setAttribute('aria-disabled',String(last))
    setButton('pause',last?'End of tour':paused?'Resume tour':'Pause tour',paused?'play':'pause')
    if(!last && !paused && !doc.hidden) timer=win.setTimeout(()=>advance(1,false),delay)
  }
  function select(i,push=false) {
    if(!dialog)return
    const el=target(i)
    if(!el){close();return}
    const changed=idx!==i
    idx=i
    aim=el
    copyToken++
    notice.textContent=''
    dialog.dataset.howStepNum=String(i+1)
    dialog.classList.toggle('how-final',!!steps[i].isCta)
    const progress='Step '+(i+1)+' of '+steps.length
    label.textContent=progress
    hint.lastChild.textContent=steps[i].bubble
    resize?.disconnect()
    for(const item of [aim,bar,hint])resize?.observe(item)
    layout(true)
    win.clearTimeout(probe)
    probe=win.setTimeout(relayout,280)
    schedule()
    if(changed) {
      writeStep(i+1,push)
      options.onStep?.(i+1)
    }
  }
  function refresh() {
    if(!dialog)return
    const now=target(idx)
    if(!now){const next=seek(idx+1,1);select(next<0?seek(idx-1,-1):next);return}
    if(aim!==now){select(idx);return}
    layout(false)
    const end=seek(idx+1,1)<0
    if((buttons.next.getAttribute('aria-disabled')==='true')!==end) schedule()
    buttons.prev.setAttribute('aria-disabled',String(seek(idx-1,-1)<0))
  }
  function advance(dir,manual=true) {
    if(manual)paused=true
    const next=seek(idx+dir,dir)
    if(next>=0)select(next)
    else schedule()
  }
  async function copy() {
    paused=true
    schedule()
    const local=buildHowLink(sharePath,idx+1,pathMode && sharePath===pathBase)
    if(!local)return
    const absolute=local.startsWith('/') && /^https?:$/.test(win.location.protocol)
    const text=absolute?win.location.origin+local:local
    const current=++copyToken
    let message='Link copied'
    try { await win.navigator.clipboard.writeText(text) }
    catch {message='Copy unavailable'}
    if(dialog && current===copyToken){
      notice.textContent=message
      win.clearTimeout(copyTimer)
      copyTimer=win.setTimeout(()=>{if(dialog && current===copyToken)notice.textContent=''},2600)
    }
  }
  function close({syncURL=true,restore=true}={}) {
    if(!dialog)return
    const ended=dialog
    dialog=null
    opened.abort()
    session++
    copyToken++
    observer.disconnect()
    resize?.disconnect()
    win.clearTimeout(probe)
    win.clearTimeout(timer)
    win.clearTimeout(copyTimer)
    win.cancelAnimationFrame(frame);frame=0
    if(ended.open)ended.close()
    ended.remove()
    if(active.get(doc)===api)active.delete(doc)
    if(syncURL) writeStep(0)
    if(restore && focusBack?.isConnected){
      focusBack.focus({preventScroll:true})
      const b=focusBack.getBoundingClientRect()
      if(b.top<4 || b.bottom>win.innerHeight-4 || b.left<0 || b.right>win.innerWidth) {
        focusBack.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})
      }
    }
    idx=-1;aim=null
    options.onClose?.()
  }
  function show(n,fromURL=false,isPath=false){
    if(destroyed)return false
    win.clearTimeout(emptyTimer)
    empty?.remove()
    const desired=clamp(number(n)-1,0,steps.length-1)
    let i=seek(desired,1)
    if(i<0)i=seek(desired,-1)
    if(i<0){
      if(dialog)close()
      if(options.onUnavailable)options.onUnavailable()
      else {
        empty=node('span','unavailable',doc.body)
        empty.setAttribute('role','status')
        empty.textContent='No walkthrough steps available here.'
        emptyTimer=win.setTimeout(()=>empty.remove(),3000)
      }
      return false
    }
    if(dialog){paused=motion.matches;select(i);return true}
    active.get(doc)?.close()
    opened=new win.AbortController()
    active.set(doc,api)
    pathMode=isPath && pathOK(pathBase) && pathOK(exitPath)
    paused=motion.matches
    focusBack=trigger
    dialog=node('dialog','layer',doc.body)
    dialog.setAttribute('aria-label','Interactive page walkthrough')
    dialog.setAttribute('aria-modal','true')
    const current=++session
    spot=node('div','halo',dialog)
    spot.setAttribute('aria-hidden','true')
    pointer=node('div','pointer',dialog)
    pointer.append(icon('pointer'))
    hint=node('div','bubble',dialog)
    hint.setAttribute('role','status')
    hint.setAttribute('aria-atomic','true')
    label=node('span','count',hint)
    node('span','message',hint)
    notice=node('span','notice',dialog)
    notice.setAttribute('role','status')
    bar=node('div','bar',dialog)
    bar.setAttribute('role','group')
    bar.setAttribute('aria-label','Walkthrough controls')
    add('prev','Previous step',()=>advance(-1))
    add('pause','Pause tour',()=>{if(seek(idx+1,1)>=0){paused=!paused;schedule()}})
    add('next','Next step',()=>advance(1))
    add('replay','Replay walkthrough',()=>{paused=false;select(seek(0,1))})
    if(buildHowLink(sharePath))add('copy','Copy how link',copy)
    add('close','Close walkthrough',()=>close())
    dialog.onclick=e=>{if(e.target===dialog)close()}
    dialog.oncancel=e=>{e.preventDefault();close()}
    dialog.onclose=()=>{if(session===current)close()}
    dialog.onkeydown=e=>{
      if(e.altKey||e.ctrlKey||e.metaKey)return
      if(e.key==='Tab'){
        const first=buttons.prev,last=buttons.close
        if(e.shiftKey&&doc.activeElement===first){e.preventDefault();last.focus()}
        else if(!e.shiftKey&&doc.activeElement===last){e.preventDefault();first.focus()}
      }
      if(!['ArrowLeft','ArrowRight','Escape'].includes(e.key))return
      e.preventDefault()
      e.stopPropagation()
      if(e.key==='Escape')close()
      else advance(e.key==='ArrowRight'?1:-1)
    }
    observer=new win.MutationObserver(events=>{
      if(events.some(e=>dialog && !dialog.contains(e.target)))relayout()
    })
    if(win.ResizeObserver)resize=new win.ResizeObserver(relayout)
    dialog.showModal()
    select(i,!fromURL)
    if(!dialog)return false
    const firstFocus=seek(idx+1,1)<0?buttons.close:buttons.pause
    firstFocus.focus({preventScroll:true})
    observer.observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:['class','style','hidden','inert','open','aria-hidden','data-how-step']})
    whileOpen(win,'resize',relayout)
    whileOpen(win,'scroll',relayout,true)
    whileOpen(doc,'visibilitychange',()=>{if(doc.hidden)paused=true;schedule()})
    whileOpen(motion,'change',()=>{if(motion.matches)paused=true;schedule()})
    return true
  }
  const api={open:(n=1)=>show(n),close:()=>close(),refresh,destroy(){
    destroyed=true
    life.abort()
    win.clearTimeout(emptyTimer)
    empty?.remove()
    close({syncURL:false,restore:false})
  }}
  function fromLocation(){
    if(!sync)return
    const u=parseHow(win.location.href,pathBase)
    if(u.open)show(u.step,true,u.pathMode)
    else close({syncURL:false})
  }
  listen(trigger,'click',event=>{event.preventDefault();show(1)})
  if(sync){
    listen(win,'popstate',fromLocation)
    fromLocation()
  }
  return api
}
