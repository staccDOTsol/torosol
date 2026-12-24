import { useEffect, useMemo, useRef, useState } from 'react'
import type { LaunchedAssetItem } from '../lib/types'
type Activity = { latestActivitySlot: number; latestActivitySignature: string; latestActivityAt: number | null; latestActivitySource: string }
type Signature = { slot: number; signature: string; err: unknown; blockTime?: number | null }
const pubkey = (s: unknown): s is string => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) && s !== '11111111111111111111111111111111'
const newer = (a: Activity | undefined,b: Activity) => !a || b.latestActivitySlot > a.latestActivitySlot
export function useTokenActivity(assets: LaunchedAssetItem[]) {
  const [values, setValues] = useState<Map<string,Activity>>(new Map())
  const ref=useRef(assets); ref.current=assets
  const key=useMemo(()=>assets.map(a=>[a.mint,a.torosolPool,a.managedPairPda].join(':')).sort().join('|'),[assets])
  useEffect(()=>{
    if (!key) return
    let closed=false; let busy=false
    const ctrl=new AbortController()
    const addresses=new Map<string,Set<string>>()
    for(const a of ref.current) for(const addr of [a.mint,a.torosolPool,a.managedPairPda]){
      if(!pubkey(addr)) continue
      const set=addresses.get(addr)??new Set<string>();set.add(a.mint);addresses.set(addr,set)
    }
    const keys=[...addresses.keys()]; const groups:string[][]=[]
    for(let i=0;i<keys.length;i+=6)groups.push(keys.slice(i,i+6))
    const load=async(group:string[])=>{
      const req=group.map((addr,i)=>({jsonrpc:'2.0',id:i+1,method:'getSignaturesForAddress',params:[addr,{limit:5,commitment:'confirmed'}]}))
      const c=new AbortController(), onAbort=()=>c.abort();ctrl.signal.addEventListener('abort',onAbort,{once:true})
      const timeout=window.setTimeout(()=>c.abort(),12000)
      try{
        const response=await fetch('/api/rpc',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(req),signal:c.signal})
        if(!response.ok)return
        const rows=await response.json(); if(!Array.isArray(rows)||closed)return
        const fresh=new Map<string,Activity>()
        for(const row of rows){
          const addr=group[Number(row.id)-1];if(!addr||!Array.isArray(row.result))continue
          for(const item of row.result as Signature[]){
            if(item.err!==null||!item.signature||!Number.isSafeInteger(item.slot)||item.slot<=0)continue
            const next={latestActivitySlot:item.slot,latestActivitySignature:item.signature,latestActivityAt:item.blockTime??null,latestActivitySource:'confirmed_account_activity'}
            for(const mint of addresses.get(addr)??[])if(newer(fresh.get(mint),next))fresh.set(mint,next)
          }
        }
        if(!closed&&fresh.size)setValues(prev=>{const merged=new Map(prev);for(const [mint,receipt] of fresh)if(newer(merged.get(mint),receipt))merged.set(mint,receipt);return merged})
      }catch{}finally{window.clearTimeout(timeout);ctrl.signal.removeEventListener('abort',onAbort)}
    }
    const refresh=async()=>{if(busy||closed||document.hidden)return;busy=true;try{for(let i=0;i<groups.length&&!closed;i+=2)await Promise.all(groups.slice(i,i+2).map(load))}finally{busy=false}}
    void refresh()
    const timer=window.setInterval(()=>void refresh(),30000)
    document.addEventListener('visibilitychange',refresh)
    return()=>{closed=true;ctrl.abort();window.clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
  },[key])
  return useMemo(()=>assets.map(a=>{const hit=values.get(a.mint);return hit&&hit.latestActivitySlot>(a.latestActivitySlot??0)?{...a,...hit}:a}),[assets,values])
}
