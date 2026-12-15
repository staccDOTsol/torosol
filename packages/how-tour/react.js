import {createElement, forwardRef, useEffect, useImperativeHandle, useRef} from 'react'
import {createHowTour} from './core.js'

// Use a stable array of authored steps. Change pageKey to bind a new route.
export const HowTour=forwardRef(function HowTour({
  steps,children='How',className='how-trigger',pageKey,root,sharePath,pathBase,
  exitPath,interval,syncUrl,onStep,onClose,onUnavailable,...button
},ref){
  const node=useRef(null),tour=useRef(null)
  const callbacks=useRef({})
  const handlesUnavailable=typeof onUnavailable==='function'
  callbacks.current={onStep,onClose,onUnavailable}
  useImperativeHandle(ref,()=>({
    open:(n=1)=>tour.current?.open(n)??false,
    close:()=>tour.current?.close(),
    refresh:()=>tour.current?.refresh()
  }),[])
  useEffect(()=>{
    const controller=createHowTour({
      trigger:node.current,steps,root,sharePath,pathBase,exitPath,interval,syncUrl,
      onStep:n=>callbacks.current.onStep?.(n),
      onClose:()=>callbacks.current.onClose?.(),
      onUnavailable:handlesUnavailable ? ()=>callbacks.current.onUnavailable?.() : undefined
    })
    tour.current=controller
    return ()=>{controller.destroy();tour.current=null}
  },[steps,root,sharePath,pathBase,exitPath,interval,syncUrl,pageKey,handlesUnavailable])
  return createElement('button',{...button,ref:node,type:'button',className,'aria-haspopup':'dialog'},children)
})
