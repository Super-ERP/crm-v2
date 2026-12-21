import type { ServerTableQuery } from '@/lib/table-pagination'
import { formatTableField } from './values'
import type { TableFieldDefinition } from './types'
export const MAX_TABLE_EXPORT_ROWS=100_000
export type ExportColumn<T>={field:TableFieldDefinition;value:(row:T)=>unknown;currency?:(row:T)=>string|undefined}
function cell(value:string,numeric=false):string {
  const plainNumber=numeric&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)
  const safe=!plainNumber&&/^[\s\u0000-\u001f]*[=+@-]/.test(value)?`'${value}`:value
  return `"${safe.replaceAll('"','""')}"`
}
function exportMatrix<T>(rows:readonly T[],columns:readonly ExportColumn<T>[],timezone:string) {
  const output=columns.filter(column=>column.field.type!=='action')
  const headers=output.flatMap(column=>column.field.type==='money'?[column.field.label,`${column.field.label} currency`]:[column.field.label])
  const values=rows.map(row=>output.flatMap(column=>{
    const raw=column.value(row)
    let value=formatTableField(raw,column.field,timezone)
    if(column.field.type==='money'){
      let currency=column.field.currency??column.currency?.(row)??''
      if(Array.isArray(raw)&&raw.length===1&&raw[0]&&typeof raw[0]==='object'&&'total' in raw[0]){value=String(raw[0].total);currency=String(raw[0].currency??'')}
      else if(Array.isArray(raw))currency=raw.length?'Multiple':''
      return [{value,numeric:true},{value:value?currency:'',numeric:false}]
    }
    return [{value,numeric:column.field.type==='number'}]
  }))
  return {headers,values}
}
export function tableCsv<T>(rows:readonly T[],columns:readonly ExportColumn<T>[],timezone:string):string {
  const {headers,values}=exportMatrix(rows,columns,timezone)
  return '\uFEFF'+[headers.map(value=>cell(value)).join(','),...values.map(row=>row.map(({value,numeric})=>cell(value,numeric)).join(','))].join('\r\n')
}
const TABLE_EXPORT_PAGE_SIZE=100
function appendExportPage<T>(page:{rows:T[];total:number},expectedTotal:number,rows:T[],identities:Set<string>):void {
  if(!Number.isSafeInteger(page.total)||page.total<0)throw new Error('The export returned an invalid record count.')
  if(page.total!==expectedTotal)throw new Error('Records changed during export. Please try again.')
  if(rows.length+page.rows.length>expectedTotal)throw new Error('Records changed during export. Please try again.')
  for(const row of page.rows){
    const record=row as {id?:unknown;quotationId?:unknown;code?:unknown}
    const id=record.id??record.quotationId??record.code
    if(typeof id==='string'){
      if(identities.has(id))throw new Error('Records changed during export. Please try again.')
      identities.add(id)
    }
  }
  rows.push(...page.rows)
}
/** Reuse the panel loader, including parent scope, auth, filters and order. Fail closed on partial results. */
export async function collectTableExport<T>(
  query:ServerTableQuery,
  loadPage:(query:ServerTableQuery)=>Promise<{rows:T[];total:number}>,
  options?:{onProgress?:(loaded:number,total:number)=>void;concurrency?:number}
):Promise<T[]> {
  const rows:T[]=[]
  const identities=new Set<string>()
  const firstPage=await loadPage({...query,pageIndex:0,pageSize:TABLE_EXPORT_PAGE_SIZE})
  if(!Number.isSafeInteger(firstPage.total)||firstPage.total<0)throw new Error('The export returned an invalid record count.')
  const total=firstPage.total
  if(total>MAX_TABLE_EXPORT_ROWS)throw new Error(`This export exceeds ${MAX_TABLE_EXPORT_ROWS.toLocaleString()} rows. Add filters and try again.`)
  appendExportPage(firstPage,total,rows,identities)
  options?.onProgress?.(rows.length,total)
  if(rows.length===total)return rows
  if(!firstPage.rows.length)throw new Error('The export stopped before all matching rows were loaded. Please try again.')

  const pageCount=Math.ceil(total/TABLE_EXPORT_PAGE_SIZE)
  const requestedConcurrency=options?.concurrency??4
  const concurrency=Number.isFinite(requestedConcurrency)?Math.max(1,Math.min(Math.trunc(requestedConcurrency),8)):4
  for(let start=1;start<pageCount;start+=concurrency){
    const end=Math.min(start+concurrency,pageCount)
    const batch=await Promise.all(
      Array.from({length:end-start},(_,offset)=>loadPage({...query,pageIndex:start+offset,pageSize:TABLE_EXPORT_PAGE_SIZE}))
    )
    for(const page of batch){
      appendExportPage(page,total,rows,identities)
      if(!page.rows.length)throw new Error('The export stopped before all matching rows were loaded. Please try again.')
    }
    options?.onProgress?.(rows.length,total)
  }

  // Handle short first pages when total <= pageSize (preserves fail-closed checks on subsequent pages).
  if(pageCount===1){
    for(let pageIndex=1;rows.length<total;pageIndex++){
      const page=await loadPage({...query,pageIndex,pageSize:TABLE_EXPORT_PAGE_SIZE})
      appendExportPage(page,total,rows,identities)
      options?.onProgress?.(rows.length,total)
      if(rows.length===total)return rows
      if(!page.rows.length)throw new Error('The export stopped before all matching rows were loaded. Please try again.')
    }
  }

  if(rows.length!==total)throw new Error('The export stopped before all matching rows were loaded. Please try again.')
  return rows
}
