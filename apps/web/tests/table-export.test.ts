import { describe,it,expect } from 'vitest'
import { collectTableExport,tableCsv } from '@/lib/table-controls/export'
import { getTableFields } from '@/lib/table-controls/registry'
const query={pageIndex:5,pageSize:25,search:'needle',filters:[],sorting:[{id:'name',desc:true}]}
describe('complete table exports',()=>{
 it('exports every matching page while retaining the captured query',async()=>{
  const calls:unknown[]=[]
  const rows=await collectTableExport(query,async q=>{calls.push(q);return {rows:Array.from({length:q.pageIndex===2?5:100},(_,i)=>i+q.pageIndex*100),total:205}})
  expect(rows).toHaveLength(205)
  expect(calls).toEqual([0,1,2].map(pageIndex=>({...query,pageIndex,pageSize:100})))
 })
 it('never downloads a silently truncated or changing result',async()=>{
  await expect(collectTableExport(query,async q=>({rows:q.pageIndex?[]:[1],total:2}))).rejects.toThrow('before all matching')
  await expect(collectTableExport(query,async q=>({rows:[1],total:q.pageIndex?3:2}))).rejects.toThrow('Records changed')
  await expect(collectTableExport(query,async()=>({rows:[],total:100001}))).rejects.toThrow('exceeds')
 })
 it('rejects duplicate stable identities in quotation usage and code directory pages',async()=>{
  for(const key of ['quotationId','code'])await expect(collectTableExport(query,async()=>({rows:[{[key]:'same'}],total:2}))).rejects.toThrow('Records changed')
 })
 it('quotes multiline data, protects spreadsheet formulas, excludes actions and preserves currency',()=>{
  const fields=getTableFields('accounts',['name','actions'])
  const csv=tableCsv([{name:' =HYPERLINK("x")\nnext'}],fields.map(field=>({field,value:(r:{name:string})=>r.name})),'UTC')
  expect(csv).toContain('"\' =HYPERLINK(""x"")\nnext"')
  expect(csv).not.toContain('Actions')
  const money=getTableFields('payment-milestones',['amount'])[0]
  expect(tableCsv([{amount:'100.00'}],[{field:money,value:r=>r.amount,currency:()=> 'MYR'}],'UTC')).toContain('\"100.00\",\"MYR\"')
 })
 it('keeps negative numeric amounts usable in Excel while blocking formulas',()=>{
  const field=getTableFields('payment-milestones',['amount'])[0]
  expect(tableCsv([{amount:'-12.50'}],[{field,value:row=>row.amount,currency:()=> 'MYR'}],'UTC')).toContain('"-12.50","MYR"')
 })
 it('fetches multi-batch exports concurrently in ascending order and reports progress',async()=>{
  const progress:Array<[number,number]>=[]
  const completed:number[]=[]
  let inFlight=0
  let maxInFlight=0
  const rows=await collectTableExport(
   query,
   async q=>{
    inFlight++
    maxInFlight=Math.max(maxInFlight,inFlight)
    const yields=q.pageIndex>=1&&q.pageIndex<=4?4-q.pageIndex:0
    for(let i=0;i<yields;i++)await Promise.resolve()
    completed.push(q.pageIndex)
    inFlight--
    const length=q.pageIndex===6?50:100
    return {
     rows:Array.from({length},(_,i)=>({id:`row-${q.pageIndex*100+i}`,index:q.pageIndex*100+i})),
     total:650,
    }
   },
   {onProgress:(loaded,total)=>progress.push([loaded,total])}
  )
  expect(rows).toHaveLength(650)
  expect(rows.map(row=>row.index)).toEqual(Array.from({length:650},(_,i)=>i))
  expect(maxInFlight).toBe(4)
  expect(completed.slice(0,5)).toEqual([0,4,3,2,1])
  expect(progress).toEqual([[100,650],[500,650],[650,650]])
 })
 it('rejects changing totals, empty pages, and duplicate identities in parallel batches',async()=>{
  await expect(collectTableExport(query,async q=>({rows:Array.from({length:q.pageIndex===6?50:100},(_,i)=>({id:`${q.pageIndex}-${i}`})),total:q.pageIndex===3?651:650}))).rejects.toThrow('Records changed')
  await expect(collectTableExport(query,async q=>({rows:q.pageIndex===2?[]:Array.from({length:100},(_,i)=>({id:`${q.pageIndex}-${i}`})),total:250}))).rejects.toThrow('before all matching')
  await expect(collectTableExport(query,async q=>({rows:Array.from({length:q.pageIndex===2?50:100},(_,i)=>({id:q.pageIndex===1&&i===0?'0-0':`${q.pageIndex}-${i}`})),total:250}))).rejects.toThrow('Records changed')
 })
 it('clamps concurrency to 1..8 and reports progress for single-page exports',async()=>{
  const progress:Array<[number,number]>=[]
  let inFlight=0
  let maxInFlight=0
  const rows=await collectTableExport(
   query,
   async q=>{
    inFlight++
    maxInFlight=Math.max(maxInFlight,inFlight)
    await Promise.resolve()
    inFlight--
    return {rows:Array.from({length:100},(_,i)=>({id:`${q.pageIndex}-${i}`})),total:1000}
   },
   {concurrency:99,onProgress:(loaded,total)=>progress.push([loaded,total])}
  )
  expect(rows).toHaveLength(1000)
  expect(maxInFlight).toBe(8)
  expect(progress).toEqual([[100,1000],[900,1000],[1000,1000]])

  const singleProgress:Array<[number,number]>=[]
  expect(await collectTableExport(query,async()=>({rows:[],total:0}),{concurrency:0,onProgress:(loaded,total)=>singleProgress.push([loaded,total])})).toEqual([])
  expect(singleProgress).toEqual([[0,0]])
 })
})
