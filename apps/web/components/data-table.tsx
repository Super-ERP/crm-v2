"use client"

import * as React from "react"
import { useIsMobile } from "@/hooks/use-mobile"
import Link from "next/link"
import { useBusinessTimezone, useTablePreferenceIdentity } from "@/components/table-controls/business-timezone"
import { AdvancedFilterEditor } from "@/components/table-controls/advanced-filter-editor"
import {describeFilter,removeFilterNode} from "@/lib/table-controls/header-filters"
import { evaluateFilterTree } from "@/lib/table-controls/evaluate"
import { validateFilterTree } from "@/lib/table-controls/filter-tree"
import { ColumnControls } from "@/components/table-controls/column-controls"
import { readTableRelationships, readTableFieldOptions, readTablePreferences, saveTablePreferences } from "@/app/(app)/_shared/table-preference-actions"
import { getAvailableTableFields, tableExists, tableSupportsAdvancedFilters } from "@/lib/table-controls/registry"
import { tableFieldSignature, mergeQuickFilterTree, compactTableLayout, normalizeTableLayout, validateTableState } from "@/lib/table-controls/state"
import { collectTableExport, tableCsv } from "@/lib/table-controls/export"
import {relationRecordId,relatedProjectionFields} from "@/lib/table-controls/relationships"
import { optionalTableValue, displayTableValue, formatTableField, resolveTableValue, completeTableFieldOptions } from "@/lib/table-controls/values"
import { EMPTY_FILTER_TREE, type TableLayout, type FilterGroup } from "@/lib/table-controls/types"
import { usePathname, useSearchParams } from "next/navigation"
import { toast } from "sonner"
import { formatMoney } from "@/lib/format"
import {
  type Column,
  type ColumnDef,
  type ColumnFiltersState,
  type PaginationState,
  type SortingState,
  type VisibilityState,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Download,
  ListFilter,
  Search,
  X,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { useAppQuery } from "@/hooks/use-app-query"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  matchesGlobalSearch,
  matchesFilter,
  parseDataTableFilterParam,
  validateFilterValue,
  type DataTableFilterDefinition,
  type DataTableFilterValue,
  type DateFilterOperator,
  type NumericFilterOperator,
  type TextFilterOperator,
} from "@/lib/data-table-filters"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { EmptyState } from "@/components/empty-state"
import { StatusCallout } from "@/components/status-callout"
import { SavedViewMenu } from "@/components/saved-view-menu"
import type { SavedViewPayload } from "@/lib/saved-views"
import { applySavedViewPayload } from "@/lib/data-table-saved-views"
import { normalizeTablePageSize, TABLE_PAGE_SIZES, type ServerTableQuery } from "@/lib/table-pagination"
import type { LucideIcon } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

export type DataTableSortOption = {
  value: string
  label: string
  sort: { id: string; desc: boolean } | null
}

export interface DataTableProps<TData, TValue> {
  columns: ColumnDef<TData, TValue>[]
  data: TData[]
  searchColumn?: string
  searchPlaceholder?: string
  /** Title shown in the empty state when there are no rows. */
  emptyMessage?: string
  /** Optional guidance copy under the empty-state title. */
  emptyDescription?: string
  /** Optional icon for the empty state. */
  emptyIcon?: LucideIcon
  /** Optional call-to-action (e.g. a create button) for the empty state. */
  emptyAction?: React.ReactNode
  /** Optional leading toolbar controls (e.g. Board | List switcher) placed before search. */
  leading?: React.ReactNode
  toolbar?: React.ReactNode
  /** Preset sort choices surfaced in the unified Row 1 toolbar and synced with table sorting. */
  sortOptions?: readonly DataTableSortOption[]
  /** Keep quick-filter pills rendered on Row 2 even in List mode. */
  showQuickFilters?: boolean
  /** Restrict which configured `filters` render as quick-filter pills (defaults to all). */
  quickFilterIds?: readonly string[]
  /** Render a second view using the same filtered rows and toolbar state. */
  renderRowDetails?: (row: TData) => React.ReactNode
  renderFilteredView?: (rows: TData[], query: ServerTableQuery) => React.ReactNode
  pageSize?: number
  /** Typed, datatype-aware column filters. */
  filters?: DataTableFilterDefinition[]
  /** Namespaces the URL state params so multiple tables can coexist on a page. */
  tableId?: string
  /** Explicitly disable saved views only for a table that cannot persist them. */
  savedViews?: boolean
  fieldCurrencies?: Record<string,string>
  advancedFilters?: boolean
  /** Fetch a bounded page after search, filters, sorting, or page controls change. */
  server?: {
    total: number
    loadPage: (query: ServerTableQuery) => Promise<{ rows: TData[]; total: number }>
  }
}

const typedFilterFn = (
  row: { getValue: (id: string) => unknown },
  id: string,
  value: DataTableFilterValue
) => matchesFilter(row.getValue(id), value)

function hasActiveFilterValue(value: DataTableFilterValue | undefined): boolean {
  if (!value) return false
  switch (value.type) {
    case "text":
      return value.value != null && value.value.trim() !== ""
    case "number":
    case "money":
      return value.operator === "between"
        ? value.min != null && value.max != null
        : value.value != null
    case "date":
      return value.operator === "between"
        ? value.from != null && value.to != null
        : value.value != null && value.value !== ""
    case "boolean":
      return value.value != null
    case "enum":
      return !!value.value?.length
    case "relation":
      return Array.isArray(value.value) ? value.value.length > 0 : !!value.value
  }
}

// Global search: a row matches when ANY column's value contains the query
// (case-insensitive substring). tanstack ORs this across every filterable
// column, so one search box searches the whole table — the right behaviour as
// the imported data set keeps growing.
const globalFilterFn = (
  row: { getValue: (id: string) => unknown },
  columnId: string,
  value: string
) => {
  return matchesGlobalSearch(row.getValue(columnId), value)
}

async function enrichRelatedRows<T>(key:string,rows:T[],fields:string[],tree:FilterGroup):Promise<T[]>{
 if(!rows.length||(!fields.length&&!JSON.stringify(tree).includes('related.')))return rows
 const ids=[...new Set(rows.map(row=>relationRecordId(key,row)).filter((id):id is string=>!!id))]
 if(ids.length!==new Set(rows.map(row=>relationRecordId(key,row))).size)throw new Error('This table has an unsupported record identity for related fields.')
 const values:Record<string,Record<string,unknown>>={}
 for(let offset=0;offset<ids.length;offset+=500)Object.assign(values,await readTableRelationships(key,ids.slice(offset,offset+500),fields,tree))
 return rows.map(row=>{
  const id=relationRecordId(key,row)!,extra=values[id]
  if(!extra)throw new Error('Related fields are unavailable for one or more records. Check your permissions and reload.')
  return {...row,tableFields:{...((row as Record<string,unknown>).tableFields as Record<string,unknown>??{}),...extra}}
 })
}

export function DataTable<TData, TValue>({
  columns: suppliedColumns,
  data,
  searchColumn,
  searchPlaceholder = "Search…",
  emptyMessage = "No results.",
  emptyDescription,
  emptyIcon,
  emptyAction,
  leading,
  toolbar,
  sortOptions,
  showQuickFilters = false,
  quickFilterIds,
  renderFilteredView,
  renderRowDetails,
  pageSize = 25,
  filters,
  tableId,
  savedViews = true,
  advancedFilters,
  fieldCurrencies,
  server,
}: DataTableProps<TData, TValue>) {
  const isMobile=useIsMobile()
  const filterIds = React.useMemo(
    () => new Set((filters ?? []).map((filter) => filter.columnId)),
    [filters]
  )

  const definitionSignature=tableFieldSignature(suppliedColumns,fieldCurrencies)
  const fieldDefinitions = React.useMemo(() => {
    const metadata=JSON.parse(definitionSignature) as {ids:string[];currencies:Record<string,string>}
    return tableId && tableExists(tableId) ? getAvailableTableFields(tableId,metadata.ids).map(field=>({...field,currency:metadata.currencies[field.id]})) : []
  },[tableId,definitionSignature])
  const numericFieldIds = React.useMemo(
    () => new Set(fieldDefinitions.filter((field) => field.type === "money" || field.type === "number").map((field) => field.id)),
    [fieldDefinitions]
  )
  const preferenceIdentity=useTablePreferenceIdentity()
  const advancedEnabled = advancedFilters !== false && !!tableId && tableSupportsAdvancedFilters(tableId)
  const businessTimezone = useBusinessTimezone()
  const columns = React.useMemo<ColumnDef<TData,TValue>[]>(()=>[
    ...suppliedColumns,
    ...fieldDefinitions.filter(field=>!field.filterOnly&&!suppliedColumns.some(column=>((column as {id?:string;accessorKey?:string}).id??(column as {accessorKey?:string}).accessorKey)===field.id)).map(field=>({
      id:field.id, header:field.label, accessorFn:(row:TData)=>{const value=optionalTableValue(row,field.id);return (field.type==='money'&&Array.isArray(value)&&value.length===1?Number(value[0].total):value) as TValue},
      cell:({row}:{row:{original:TData}})=>formatTableField(optionalTableValue(row.original,field.id),field,businessTimezone)||'—',
      enableSorting:field.sortable,
    })),
  ],[suppliedColumns,fieldDefinitions,businessTimezone])
  const serverMode = !!server
  const needsDynamicOptions = Boolean(
    tableId &&
      advancedEnabled &&
      serverMode &&
      fieldDefinitions.some(
        (field) =>
          ["stageId", "stageName", "funnelStageName", "stage"].includes(field.id) &&
          field.type === "enum"
      )
  )
  const dynamicOptionsQuery = useAppQuery({
    queryKey: ["table-field-options", tableId ?? "", preferenceIdentity],
    queryFn: async () => {
      try {
        return await readTableFieldOptions(tableId!)
      } catch {
        return {}
      }
    },
    enabled: needsDynamicOptions,
    staleTime: 30_000,
    retry: false,
  })
  const dynamicOptions = React.useMemo(
    () => ({
      identity: preferenceIdentity,
      fields: (needsDynamicOptions ? dynamicOptionsQuery.data : undefined) ?? {},
    }),
    [preferenceIdentity, needsDynamicOptions, dynamicOptionsQuery.data]
  )
  const filterFields=React.useMemo(()=>fieldDefinitions.map(field=>{
    const quick=filters?.find(filter=>filter.columnId===field.id)
    const configured=quick&&'options' in quick?quick.options:field.options
    const dynamic=dynamicOptions.identity===preferenceIdentity?dynamicOptions.fields[field.id]:undefined
    // Only complete client lists may derive choices from row values; never a server page.
    const observed=!server&&['enum','relation'].includes(field.type)?completeTableFieldOptions(data,record=>{
      const column=columns.find(column=>((column as {id?:string;accessorKey?:string}).id??(column as {accessorKey?:string}).accessorKey)===field.id)
      return resolveTableValue(record,field.id,column&&'accessorFn' in column&&column.accessorFn?()=>column.accessorFn!(record as TData,0):undefined,tableId)
    }):undefined
    return {...field,options:configured?.length?configured:dynamic?.length?dynamic:observed}
  }),[fieldDefinitions,filters,dynamicOptions,preferenceIdentity,server,data,columns,tableId])

  const tableColumns = React.useMemo(
    () =>
      columns.map((c) => {
        const id =
          (c as { id?: string; accessorKey?: string }).id ??
          (c as { accessorKey?: string }).accessorKey
        const field = fieldDefinitions.find(field=>field.id===id)
        const configured = { ...c, size: c.size ?? field?.defaultWidth, minSize: c.minSize ?? field?.minWidth, enableSorting: field?.sortable === false ? false : c.enableSorting, enableHiding: field?.required ? false : c.enableHiding }
        return id && filterIds.has(id) ? { ...configured, filterFn: typedFilterFn } : configured
      }),
    [columns, filterIds, fieldDefinitions]
  )

  // --- URL-persisted table state (bookmarkable / shareable / survives nav) ---
  const searchParams = useSearchParams()
  const pathname = usePathname()
  // Namespace params per table so multiple tables on one page don't collide.
  const key = React.useCallback(
    (name: string) => (tableId ? `${tableId}_${name}` : name),
    [tableId]
  )

  // Read the initial state from the URL exactly once on mount.
  const initial = React.useMemo(() => {
    const sorting: SortingState = []
    const sortParam = searchParams.get(key("sort"))
    if (sortParam) {
      for (const piece of sortParam.split(",")) {
        const [id, dir] = piece.split(":")
        if (id) sorting.push({ id, desc: dir === "desc" })
      }
    }

    const columnFilters: ColumnFiltersState = []
    for (const filter of filters ?? []) {
      const typedValue = parseDataTableFilterParam(
        searchParams.get(key(`f_${filter.columnId}`)),
        filter.type
      )
      if (
        typedValue &&
        typedValue.type === filter.type &&
        hasActiveFilterValue(typedValue)
      ) {
        columnFilters.push({ id: filter.columnId, value: typedValue })
      }
    }

    const globalFilter = searchParams.get(key("q")) ?? ""

    const columnVisibility: VisibilityState = {}
    const hidden = searchParams.get(key("hide"))
    if (hidden) for (const c of hidden.split(",")) columnVisibility[c] = false

    const pageIndex = Math.max(0, (Number(searchParams.get(key("page"))) || 1) - 1)
    const requestedSize = Number(searchParams.get(key("size")))
    const size = TABLE_PAGE_SIZES.some((option) => option === requestedSize)
      ? requestedSize
      : pageSize

    let filterTree=EMPTY_FILTER_TREE
    let filterError=''
    const encodedTree=searchParams.get(key("filter_v2"))
    if(searchParams.get(key("filter_v2_view")))filterError="These filters must be loaded from a Saved View"
    if(encodedTree)try {filterTree=validateFilterTree(JSON.parse(encodedTree),fieldDefinitions)}catch(e){filterError=e instanceof Error?e.message:'Invalid filters'}
    let layout:TableLayout|undefined
    let layoutError=false
    const encoded=searchParams.get(key("layout_v2"))
    if(encoded)try {layout=normalizeTableLayout(JSON.parse(encoded),fieldDefinitions)}catch{layoutError=true}
    return {
      filterTree,filterError,layout,layoutError,
      sorting,
      columnFilters,
      globalFilter,
      columnVisibility,
      pagination: { pageIndex, pageSize: size } as PaginationState,
    }
    // Intentionally read the URL once on mount; state is the source of truth after.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const [filterTree,setFilterTree]=React.useState<FilterGroup>(initial.filterTree)
  const [filterError,setFilterError]=React.useState(initial.filterError)
  const [sorting, setSorting] = React.useState<SortingState>(initial.sorting)
  const [columnFilters, setColumnFilters] = React.useState<ColumnFiltersState>(
    initial.columnFilters
  )
  const [globalFilter, setGlobalFilter] = React.useState<string>(
    initial.globalFilter
  )
  const [columnVisibility, setColumnVisibility] = React.useState<VisibilityState>(
    initial.layout?.visibility ?? normalizeTableLayout({visibility:initial.columnVisibility},fieldDefinitions).visibility
  )
  const [columnOrder, setColumnOrder] = React.useState<string[]>(initial.layout?.order ?? [])
  const [columnSizing, setColumnSizing] = React.useState<Record<string, number>>(initial.layout?.widths ?? {})
  const [columnPinning, setColumnPinning] = React.useState<{left:string[];right:string[]}>(initial.layout?.pinning ?? {left:[],right:[]})
  const [preferencesReady, setPreferencesReady] = React.useState(false)
  const layoutChanged = React.useRef(false)
  const preferenceLoaded = React.useRef(false)
  const [pagination, setPagination] = React.useState<PaginationState>(
    initial.pagination
  )
  const [jumpDraft, setJumpDraft] = React.useState<{ pageIndex: number; text: string } | null>(null)
  const jumpValue =
    jumpDraft && jumpDraft.pageIndex === pagination.pageIndex
      ? jumpDraft.text
      : String(pagination.pageIndex + 1)
  const setJumpValue = (text: string) => setJumpDraft({ pageIndex: pagination.pageIndex, text })
  const [serverRows, setServerRows] = React.useState(data)
  const [serverTotal, setServerTotal] = React.useState(server?.total ?? data.length)
  const [serverLoading, setServerLoading] = React.useState(false)
  const [serverError, setServerError] = React.useState(false)
  const [refreshKey, setRefreshKey] = React.useState(0)
  const serverLoadPage = server?.loadPage
  const serverInitialTotal = server?.total

  const hasInitialUrlState =
    !!initial.filterTree.children.length || !!initial.filterError || !!initial.layout || initial.layoutError ||
    initial.sorting.length > 0 ||
    initial.columnFilters.length > 0 ||
    initial.globalFilter.length > 0 ||
    Object.keys(initial.columnVisibility).length > 0 ||
    initial.pagination.pageIndex > 0 ||
    initial.pagination.pageSize !== pageSize

  const effectiveFilters=React.useMemo(()=>{
    try{return {tree:advancedEnabled?mergeQuickFilterTree(filterTree,Object.fromEntries(columnFilters.map(filter=>[filter.id,filter.value])) as SavedViewPayload['filters']['columns'],fieldDefinitions):filterTree,error:''}}
    catch(error){return {tree:filterTree,error:error instanceof Error?error.message:'Check the filter values.'}}
  },[advancedEnabled,filterTree,columnFilters,fieldDefinitions])
  const projectionFields=React.useMemo(()=>relatedProjectionFields(fieldDefinitions,columnVisibility,effectiveFilters.tree,sorting),[fieldDefinitions,columnVisibility,effectiveFilters,sorting])
  const relationSignature=JSON.stringify({fields:projectionFields,tree:effectiveFilters.tree})
  const relationRequested=projectionFields.length>0||JSON.stringify(effectiveFilters.tree).includes('related.')
  const relationDataKey =
    !serverLoadPage && Boolean(tableId) && relationRequested
      ? data.map((row) => relationRecordId(tableId!, row) ?? "").join(",")
      : ""
  const clientRelationsQuery = useAppQuery({
    queryKey: [
      "table-client-relations",
      tableId ?? "",
      preferenceIdentity,
      relationRequested ? relationSignature : "",
      relationDataKey,
    ],
    queryFn: async () => {
      const request = JSON.parse(relationSignature) as { fields: string[]; tree: FilterGroup }
      try {
        const rows = await enrichRelatedRows(tableId!, data, request.fields, request.tree)
        return { rows, error: "" }
      } catch (error) {
        return {
          rows: [] as TData[],
          error: error instanceof Error ? error.message : "Could not load related fields",
        }
      }
    },
    enabled: !serverLoadPage && Boolean(tableId) && relationRequested,
    staleTime: 15_000,
    retry: false,
  })
  const clientRelationsReady =
    !relationRequested ||
    !!serverLoadPage ||
    (!clientRelationsQuery.isFetching && clientRelationsQuery.data !== undefined)
  const clientRelationError =
    relationRequested && !serverLoadPage && clientRelationsReady
      ? (clientRelationsQuery.data?.error ?? "")
      : ""
  const relatedClientData = React.useMemo(
    () =>
      relationRequested && !serverLoadPage
        ? clientRelationsReady
          ? (clientRelationsQuery.data?.rows ?? [])
          : []
        : data,
    [relationRequested, serverLoadPage, clientRelationsReady, clientRelationsQuery.data, data]
  )
  const [lastSyncedProps, setLastSyncedProps] = React.useState<{
    data: TData[]
    total: number | undefined
  }>({ data, total: serverInitialTotal })
  if (lastSyncedProps.data !== data || lastSyncedProps.total !== serverInitialTotal) {
    setLastSyncedProps({ data, total: serverInitialTotal })
    if (serverInitialTotal != null) {
      setServerRows(data)
      setServerTotal(serverInitialTotal)
      setRefreshKey((key) => key + 1)
    }
  }

  const skipInitialServerLoad = React.useRef(!hasInitialUrlState && !relationRequested)
  React.useEffect(() => {
    if (!serverLoadPage || filterError || effectiveFilters.error) return
    if (skipInitialServerLoad.current) {
      skipInitialServerLoad.current = false
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      setServerLoading(true)
      setServerError(false)
      serverLoadPage({
        pageIndex: pagination.pageIndex,
        pageSize: pagination.pageSize,
        search: globalFilter,
        ...(advancedEnabled?{filterTree:effectiveFilters.tree}:{}),
        sorting,
        filters: (advancedEnabled?columnFilters.filter(filter=>!fieldDefinitions.some(field=>field.id===filter.id)):columnFilters) as ServerTableQuery["filters"],
      }).then(async result=>tableId&&relationRequested?{...result,rows:await enrichRelatedRows(tableId,result.rows,projectionFields,effectiveFilters.tree)}:result).then((result) => {
        if (cancelled) return
        setServerRows(result.rows)
        setServerTotal(result.total)
        setServerLoading(false)
        const lastPage = Math.max(0, Math.ceil(result.total / pagination.pageSize) - 1)
        if (pagination.pageIndex > lastPage) {
          setPagination((current) => ({ ...current, pageIndex: lastPage }))
        }
      }).catch(() => {
        if (cancelled) return
        setServerLoading(false)
        setServerError(true)
      })
    }, globalFilter ? 180 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [serverLoadPage, pagination.pageIndex, pagination.pageSize, globalFilter, sorting, columnFilters, refreshKey,filterTree,filterError,advancedEnabled,effectiveFilters,fieldDefinitions,tableId,relationRequested,projectionFields,preferenceIdentity])

  // Write state back to the URL whenever it changes, using history.replaceState
  // (NOT router.replace): a soft router navigation re-runs the server component,
  // which hands us a fresh `data` array whose new reference trips tanstack's
  // autoResetPageIndex and snaps pagination back — so Next/sort/filter would
  // "jump back". history.replaceState keeps the URL bookmarkable while leaving
  // `data` stable and avoiding a server round-trip (instant, smooth).
  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const serializedTree=JSON.stringify(filterTree)
    if(filterTree.children.length && serializedTree.length<=4000){params.set(key("filter_v2"),serializedTree);params.delete(key("filter_v2_view"))}
    else if(filterTree.children.length){params.delete(key("filter_v2"));params.set(key("filter_v2_view"),"required")}
    else if(!filterError){params.delete(key("filter_v2"));params.delete(key("filter_v2_view"))}
    const compactLayout=compactTableLayout({visibility:columnVisibility,order:columnOrder,widths:columnSizing,pinning:columnPinning},fieldDefinitions)
    if(compactLayout.order.length || Object.keys(compactLayout.visibility).length || Object.keys(columnSizing).length || columnPinning.left.length || columnPinning.right.length)
      params.set(key("layout_v2"),JSON.stringify(compactLayout))
    else params.delete(key("layout_v2"))

    if (sorting.length)
      params.set(
        key("sort"),
        sorting.map((s) => `${s.id}:${s.desc ? "desc" : "asc"}`).join(",")
      )
    else params.delete(key("sort"))

    if (globalFilter) params.set(key("q"), globalFilter)
    else params.delete(key("q"))

    for (const filter of filters ?? []) {
      const fv = columnFilters.find((c) => c.id === filter.columnId)?.value as
        | DataTableFilterValue
        | undefined
      const validation = fv ? validateFilterValue(fv) : null
      if (
        fv &&
        fv.type === filter.type &&
        validation?.success &&
        hasActiveFilterValue(fv)
      ) {
        params.set(key(`f_${filter.columnId}`), JSON.stringify(fv))
      } else {
        params.delete(key(`f_${filter.columnId}`))
      }
    }

    const hiddenCols = Object.entries(columnVisibility)
      .filter(([id, v]) => v === false&&fieldDefinitions.find(field=>field.id===id)?.defaultVisible!==false)
      .map(([id]) => id)
    if (hiddenCols.length) params.set(key("hide"), hiddenCols.join(","))
    else params.delete(key("hide"))

    if (pagination.pageIndex > 0)
      params.set(key("page"), String(pagination.pageIndex + 1))
    else params.delete(key("page"))
    if (pagination.pageSize !== pageSize)
      params.set(key("size"), String(pagination.pageSize))
    else params.delete(key("size"))

    const qs = params.toString()
    const current = window.location.search.replace(/^\?/, "")
    if (qs !== current) {
      window.history.replaceState(
        null,
        "",
        qs ? `${pathname}?${qs}` : pathname
      )
    }
  }, [
    sorting,
    filterTree,filterError,
    columnFilters,
    globalFilter,
    columnVisibility,
    columnOrder,columnSizing,columnPinning,
    pagination,
    filters,
    pageSize,
    key,
    pathname,fieldDefinitions,
  ])

  const clientRows = React.useMemo(()=>sorting.length ? [...relatedClientData].sort((a,b)=>{const id=(row:TData)=>String(tableId?relationRecordId(tableId,row)??'':(row as Record<string,unknown>).id??'');return id(a)<id(b)?-1:id(a)>id(b)?1:0}) : relatedClientData,[relatedClientData,sorting.length,tableId])
  const tableData = React.useMemo(() => server ? serverRows : advancedEnabled && effectiveFilters.tree.children.length ? clientRows.filter(row=>evaluateFilterTree(row,effectiveFilters.tree,fieldDefinitions,{now:new Date(),timezone:businessTimezone},(record,id,condition)=>{
      if(condition&&fieldDefinitions.find(field=>field.id===id)?.type==='collection')return (record as {tableFields?:Record<string,unknown>}).tableFields?.[`match:${condition.id}`]
      const column=columns.find(c=>((c as {id?:string}).id??(c as {accessorKey?:string}).accessorKey)===id)
      return resolveTableValue(record,id,column&&'accessorFn' in column&&column.accessorFn?()=>column.accessorFn!(record as TData,0):undefined,tableId)
    })) : clientRows, [server,serverRows,clientRows,advancedEnabled,fieldDefinitions,businessTimezone,columns,effectiveFilters,tableId])
  const table = useReactTable({
    data: tableData,
    columns: tableColumns,
    state: {
      sorting,
      columnFilters,
      globalFilter,
      columnVisibility,
      columnOrder, columnSizing, columnPinning,
      pagination,
    },
    onSortingChange: (updater) => {
      setSorting(updater)
      setPagination((current) => ({ ...current, pageIndex: 0 }))
    },
    onColumnFiltersChange: (updater) => {
      setColumnFilters(updater)
      setPagination((current) => ({ ...current, pageIndex: 0 }))
    },
    onGlobalFilterChange: (updater) => {
      setGlobalFilter(updater)
      setPagination((current) => ({ ...current, pageIndex: 0 }))
    },
    globalFilterFn,
    onColumnVisibilityChange: updater => { layoutChanged.current=true; setColumnVisibility(updater) },
    onColumnOrderChange: updater => { layoutChanged.current=true; setColumnOrder(updater) },
    onColumnSizingChange: updater => { layoutChanged.current=true; setColumnSizing(updater) },
    onColumnPinningChange: updater => { layoutChanged.current=true; setColumnPinning(current=>{const next=typeof updater==='function'?updater(current):updater;return {left:next.left??[],right:next.right??[]}}) },
    columnResizeMode: "onChange",
    defaultColumn: { minSize:48, maxSize:800, size:160 },
    maxMultiSortColCount: 5,
    onPaginationChange: setPagination,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    manualPagination: !!server,
    manualFiltering: !!server,
    manualSorting: !!server,
    rowCount: server ? serverTotal : undefined,
  })


  const applyLayout = React.useCallback((layout:TableLayout) => {
    setColumnVisibility(layout.visibility); setColumnOrder(layout.order)
    setColumnSizing(layout.widths); setColumnPinning(layout.pinning)
  }, [])
  React.useEffect(() => {
    let cancelled=false
    preferenceLoaded.current=false;layoutChanged.current=false;setPreferencesReady(false)
    if (!hasInitialUrlState)applyLayout(normalizeTableLayout({},fieldDefinitions))
    if (!tableId || !tableExists(tableId)) {setPreferencesReady(true);return}
    void readTablePreferences(tableId).then(layout=>{
      if (!cancelled && layout && !hasInitialUrlState && !layoutChanged.current) applyLayout(normalizeTableLayout(layout,fieldDefinitions))
    }).catch(()=>{}).finally(()=>{if(!cancelled){preferenceLoaded.current=true;setPreferencesReady(true)}})
    return ()=>{cancelled=true}
  }, [tableId,preferenceIdentity,hasInitialUrlState,applyLayout,fieldDefinitions])
  React.useEffect(() => {
    if (!tableId || !preferencesReady || !preferenceLoaded.current || !layoutChanged.current) return
    const timer=setTimeout(()=>{
      void saveTablePreferences(tableId,{visibility:columnVisibility,order:columnOrder,widths:columnSizing,pinning:columnPinning}).then(result=>{if(!result.ok)toast.error(result.error)}).catch(()=>toast.error("Could not save table layout."))
    },700)
    return ()=>clearTimeout(timer)
  },[tableId,preferenceIdentity,preferencesReady,columnVisibility,columnOrder,columnSizing,columnPinning])
  const [exporting,setExporting]=React.useState(false)
  const [exportProgress,setExportProgress]=React.useState<{loaded:number;total:number}|null>(null)
  const exportScope=React.useRef<string|null>(preferenceIdentity)
  const attachExportScope=React.useCallback((el:HTMLDivElement|null)=>{
    if(!el)return
    exportScope.current=preferenceIdentity
    return ()=>{exportScope.current=null}
  },[preferenceIdentity])
  async function exportMatchingRows(){
    if(exporting)return
    setExporting(true)
    setExportProgress(null)
    try {
      if(!clientRelationsReady||clientRelationError)throw new Error(clientRelationError||'Related fields are still loading. Please try again.')
      if(filterError||effectiveFilters.error)throw new Error('Fix or clear invalid filters before exporting.')
      const query:ServerTableQuery={pageIndex:0,pageSize:100,search:globalFilter,sorting:[...sorting],
        filterTree:advancedEnabled?effectiveFilters.tree:undefined,
        filters:(advancedEnabled?columnFilters.filter(filter=>!fieldDefinitions.some(field=>field.id===filter.id)):columnFilters) as ServerTableQuery['filters']}
      const exportColumns=table.getVisibleLeafColumns().map(column=>({column,field:filterFields.find(field=>field.id===column.id)})).filter(item=>item.field&&item.field.type!=='action')
      const checkScope=()=>{if(exportScope.current!==preferenceIdentity)throw new Error('The active workspace changed. Please export again in the selected workspace.')}
      checkScope()
      const rows=server?await collectTableExport(query,async query=>{checkScope();const page=await server.loadPage(query);checkScope();return tableId&&relationRequested?{...page,rows:await enrichRelatedRows(tableId,page.rows,projectionFields,effectiveFilters.tree)}:page},{onProgress:(loaded,total)=>setExportProgress({loaded,total})}):table.getPrePaginationRowModel().rows.map(row=>row.original)
      checkScope()
      const mappedColumns=exportColumns.map(({column,field})=>({field:field!,currency:(row:TData)=>String((row as Record<string,unknown>).currency??''),value:(row:TData)=>{
        const configured=column.columnDef as {accessorFn?:(row:TData,index:number)=>unknown;accessorKey?:string}
        const raw=resolveTableValue(row,configured.accessorKey??column.id,configured.accessorFn?()=>configured.accessorFn!(row,0):undefined,tableId)
        return displayTableValue(row,field!,raw,tableId)
      }}))
      const content=tableCsv(rows,mappedColumns,businessTimezone)
      checkScope()
      const mime='text/csv;charset=utf-8'
      const url=URL.createObjectURL(new Blob([content],{type:mime}))
      const link=document.createElement('a');link.href=url;link.download=`${tableId??'records'}-${new Date().toISOString().slice(0,10)}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
      toast.success(`Exported ${rows.length} matching records`)
    }catch(error){toast.error(error instanceof Error?error.message:'Export failed. Please try again.')}finally{setExporting(false);setExportProgress(null)}
  }
  function resetColumnLayout(){layoutChanged.current=true;applyLayout(normalizeTableLayout({},fieldDefinitions))}
  const hasManualLayout = Object.keys(columnSizing).length > 0 || columnPinning.left.length > 0 || columnPinning.right.length > 0
  function columnStyle(column:Column<TData,unknown>):React.CSSProperties {
    const pin=isMobile?false:column.getIsPinned()
    const size = hasManualLayout ? column.getSize() : undefined
    return {width:size,minWidth:hasManualLayout ? size : column.columnDef.minSize,maxWidth:size,position:pin?'sticky':undefined,left:pin==='left'?column.getStart('left'):undefined,right:pin==='right'?column.getAfter('right'):undefined,zIndex:pin?1:undefined,background:pin?'var(--background)':undefined}
  }

  // Search is shown whenever a caller opts in via `searchColumn` (kept as the
  // enable flag) — but it now filters ACROSS ALL columns, not just that one.
  const showSearch = !!searchColumn
  const hasActiveFilters = columnFilters.length > 0 || globalFilter.length > 0 || filterTree.children.length>0 || !!filterError || !!effectiveFilters.error

  const currentSavedPayload = React.useMemo<SavedViewPayload>(
    () => ({
      ...(tableId && tableExists(tableId) ? {tableState:{version:2 as const,filterTree:effectiveFilters.tree,layout:{visibility:columnVisibility,order:columnOrder,widths:columnSizing,pinning:columnPinning}}} : {}),
      filters: {
        ...(globalFilter ? { global: globalFilter } : {}),
        columns: Object.fromEntries(columnFilters.filter(filter=>!advancedEnabled||!!effectiveFilters.error||!fieldDefinitions.some(field=>field.id===filter.id)).map((filter) => [filter.id, filter.value])) as SavedViewPayload["filters"]["columns"],
      },
      sorting: sorting.map(({ id, desc }) => ({ id, desc })),
      visibility: columnVisibility,
      pageSize: pagination.pageSize,
    }),
    [effectiveFilters,advancedEnabled,fieldDefinitions,columnFilters, columnVisibility, columnOrder, columnSizing, columnPinning, tableId, globalFilter, pagination.pageSize, sorting]
  )

  const applySavedView = React.useCallback(
    (payload: SavedViewPayload) => {
      let state
      try { state=payload.tableState ? validateTableState(payload.tableState,fieldDefinitions) : null }
      catch { toast.error("This view uses a filter that is no longer available. Update the view before applying it."); return }
      const result = applySavedViewPayload(
        payload,
        columns.map(
          (column) =>
            (column as { id?: string; accessorKey?: string }).id ??
            (column as { accessorKey?: string }).accessorKey
        ).filter((id): id is string => !!id),
        filters ?? [],
        []
      )
      if(result.invalidFilters){toast.error("This view uses filters that are no longer available. Update the view before applying it.");return}
      if(state?.filterTree.children.length&&!advancedEnabled){toast.error("Advanced filters are not available for this list yet.");return}
      setFilterTree(state?.filterTree??EMPTY_FILTER_TREE);setFilterError('')
      if(state)applyLayout(state.layout)
      setSorting(result.sorting)
      setColumnFilters(result.columnFilters)
      setGlobalFilter(payload.filters.global ?? "")
      if(!state)setColumnVisibility(normalizeTableLayout({visibility:result.columnVisibility},fieldDefinitions).visibility)
      setPagination({ pageIndex: 0, pageSize: server ? normalizeTablePageSize(result.pageSize) : result.pageSize })
      if (result.stale) toast.warning("Some saved view columns are no longer available.")
    },
    [columns, filters, server, fieldDefinitions, applyLayout,advancedEnabled]
  )

  const resetToBaseView = React.useCallback(() => {
    setFilterTree(EMPTY_FILTER_TREE);setFilterError('')
    setSorting([])
    setColumnFilters([])
    setGlobalFilter("")
    setColumnVisibility(normalizeTableLayout({},fieldDefinitions).visibility);setColumnOrder([]);setColumnSizing({});setColumnPinning({left:[],right:[]})
    setPagination({ pageIndex: 0, pageSize })
  }, [pageSize,fieldDefinitions])

  const splitQuickFilterRow = Boolean(renderFilteredView || showQuickFilters)
  const resolvedSortSelect = React.useMemo(() => {
    if (!sortOptions?.length) return null
    const matched = sorting.length === 0
      ? sortOptions.find((option) => option.sort === null)
      : sorting.length === 1
        ? sortOptions.find(
            (option) =>
              option.sort !== null &&
              option.sort.id === sorting[0]!.id &&
              option.sort.desc === sorting[0]!.desc
          )
        : undefined
    if (matched) {
      return {
        value: matched.value,
        items: sortOptions.map(({ value, label }) => ({ value, label })),
      }
    }
    const customLabel = sorting.length === 1
      ? `${fieldDefinitions.find((field) => field.id === sorting[0]!.id)?.label ?? sorting[0]!.id} (${sorting[0]!.desc ? "Z–A" : "A–Z"})`
      : `Sorted (${sorting.length} cols)`
    return {
      value: "__custom__",
      items: [
        ...sortOptions.map(({ value, label }) => ({ value, label })),
        { value: "__custom__", label: customLabel },
      ],
    }
  }, [sortOptions, sorting, fieldDefinitions])

  const rows = table.getRowModel().rows
  const currentPageIndex = table.getState().pagination.pageIndex
  const currentPageSize = table.getState().pagination.pageSize
  const currentPage = currentPageIndex + 1
  const pageCount = table.getPageCount() || 1
  const totalCount = server
    ? serverTotal
    : hasActiveFilters
    ? table.getFilteredRowModel().rows.length
    : data.length
  const rangeStart = totalCount > 0 ? Math.min(totalCount, currentPageIndex * currentPageSize + 1) : 0
  const rangeEnd = totalCount > 0 ? Math.min(totalCount, (currentPageIndex + 1) * currentPageSize) : 0
  const rangeLabel = totalCount > 0
    ? `Showing ${rangeStart.toLocaleString()}–${rangeEnd.toLocaleString()} of ${totalCount.toLocaleString()}`
    : server || hasActiveFilters
    ? "0 matching rows"
    : "0 rows"

  function commitJumpPage() {
    const trimmed = jumpValue.trim()
    const parsed = Number.parseInt(trimmed, 10)
    if (!trimmed || !Number.isFinite(parsed)) {
      setJumpValue(String(currentPage))
      return
    }
    const clamped = Math.max(1, Math.min(pageCount, parsed))
    setJumpValue(String(clamped))
    if (clamped - 1 !== currentPageIndex) {
      table.setPageIndex(clamped - 1)
    }
  }

  return (
    <div ref={attachExportScope} className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {leading ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <span className="contents">{leading}</span>
          </div>
        ) : null}
        {showSearch ? (
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              value={globalFilter}
              onChange={(e) => {
                setGlobalFilter(e.target.value)
                setPagination((current) => ({ ...current, pageIndex: 0 }))
              }}
              className="px-8"
            />
            {globalFilter ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setGlobalFilter("")
                  setPagination((current) => ({ ...current, pageIndex: 0 }))
                }}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>
        ) : null}

        <div className={splitQuickFilterRow ? "order-3 flex w-full min-w-0 flex-wrap items-center gap-2" : "contents"}>
          {(filters ?? []).filter(filter=>(!quickFilterIds||quickFilterIds.includes(filter.columnId))&&(!advancedEnabled||splitQuickFilterRow||!fieldDefinitions.some(field=>field.id===filter.columnId))).map((filter) => {
            const col = table.getColumn(filter.columnId)
            if (!col) return null
            return (
              <TypedFilter
                key={filter.columnId}
                column={col}
                definition={filter}
              />
            )
          })}

          {hasActiveFilters ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setFilterTree(EMPTY_FILTER_TREE);setFilterError('')
                setColumnFilters([])
                setGlobalFilter("")
                setPagination((current) => ({ ...current, pageIndex: 0 }))
              }}
              className="text-muted-foreground"
            >
              <X className="size-4" /> Reset
            </Button>
          ) : null}
        </div>

        <div className={cn("flex w-full min-w-0 flex-wrap items-center gap-2 sm:ml-auto sm:w-auto sm:justify-end", splitQuickFilterRow && "order-2")}>
          {advancedEnabled?<AdvancedFilterEditor fields={filterFields} value={effectiveFilters.tree} timezone={businessTimezone} onApply={tree=>{setColumnFilters(current=>current.filter(filter=>!fieldDefinitions.some(field=>field.id===filter.id)));setFilterTree(tree);setFilterError('');setPagination(current=>({...current,pageIndex:0}))}}/>:null}
          {resolvedSortSelect && sortOptions?.length ? (
            <Select
              value={resolvedSortSelect.value}
              onValueChange={(value) => {
                const chosen = sortOptions.find((option) => option.value === value)
                if (!chosen) return
                setSorting(chosen.sort ? [chosen.sort] : [])
                setPagination((current) => ({ ...current, pageIndex: 0 }))
              }}
              items={resolvedSortSelect.items}
            >
              <SelectTrigger aria-label="Sort records" className="max-w-[14rem]">
                <ArrowUpDown className="size-3.5 shrink-0 text-muted-foreground" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {resolvedSortSelect.items.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          {tableId && savedViews && preferencesReady ? (
            <SavedViewMenu
              key={`${preferenceIdentity}:${tableId}`}
              listKey={tableId}
              currentPayload={currentSavedPayload}
              currentStateValid={!filterError&&!effectiveFilters.error}
              applyDefault={!hasInitialUrlState}
              onApply={applySavedView}
              onReset={resetToBaseView}
            />
          ) : null}
          {!renderFilteredView ? (
            <ColumnControls table={table} onReset={resetColumnLayout} labels={Object.fromEntries(fieldDefinitions.map(field=>[field.id,field.label]))} />
          ) : null}
          <Button variant="outline" onClick={()=>void exportMatchingRows()} disabled={exporting || !!filterError || !!effectiveFilters.error} title="Export all matching rows with the current filters and visible columns"><Download className="size-4" />{exporting ? (exportProgress ? `Exporting ${exportProgress.loaded.toLocaleString()} / ${exportProgress.total.toLocaleString()}…` : "Exporting…") : "Export"}</Button>
          {toolbar ? <span className="contents">{toolbar}</span> : null}
        </div>
      </div>

      {advancedEnabled&&effectiveFilters.tree.children.length>0?<div aria-label="Active filters" className="flex min-w-0 flex-wrap items-center gap-2 text-sm"><span className="text-muted-foreground">{effectiveFilters.tree.logic==='and'?'Match all:':'Match any:'}</span>{effectiveFilters.tree.children.map(node=><div key={node.id} className="flex max-w-full min-w-0 items-center rounded-md border bg-muted/30 pr-1"><AdvancedFilterEditor fields={filterFields} value={effectiveFilters.tree} timezone={businessTimezone} title={describeFilter(node,filterFields)} onApply={tree=>{setColumnFilters(current=>current.filter(filter=>!fieldDefinitions.some(field=>field.id===filter.id)));setFilterTree(tree);setFilterError('');setPagination(current=>({...current,pageIndex:0}))}}/><Button size="icon-sm" variant="ghost" aria-label={`Remove ${describeFilter(node,filterFields)}`} onClick={()=>{setColumnFilters(current=>current.filter(filter=>!fieldDefinitions.some(field=>field.id===filter.id)));setFilterTree(removeFilterNode(effectiveFilters.tree,node.id));setPagination(current=>({...current,pageIndex:0}))}}><X className="size-3.5"/></Button></div>)}</div>:null}
      {JSON.stringify(filterTree).length>4000||initial.layoutError?(
        <div className="flex flex-wrap items-center gap-2">
          {initial.layoutError?(
            <div role="alert" data-table-layout-hint className="inline-flex h-7 items-center gap-2 rounded-full border border-border bg-secondary/60 px-2.5 text-xs text-foreground">
              <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
              <span>Saved layout invalid</span>
              <button type="button" onClick={resetColumnLayout} className="font-medium text-primary hover:underline">Reset layout</button>
            </div>
          ):null}
          {JSON.stringify(filterTree).length>4000?(
            <Popover>
              <PopoverTrigger
                render={
                  <button
                    type="button"
                    role="status"
                    data-table-filter-url-hint
                    className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-secondary/60 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                  >
                    <span className="size-1.5 shrink-0 rounded-full bg-info" aria-hidden />
                    Filters not in URL
                  </button>
                }
              />
              <PopoverContent align="start" className="w-72 p-3 text-xs text-muted-foreground">
                These filters exceed shareable link size — save them as a view to reuse them.
              </PopoverContent>
            </Popover>
          ):null}
        </div>
      ):null}
      {effectiveFilters.error?<StatusCallout role="alert" tone="danger">{effectiveFilters.error}</StatusCallout>:null}
      {filterError?<StatusCallout role="alert" tone="danger">{filterError}. Edit or clear the filters to continue.</StatusCallout>:null}
      {!clientRelationsReady?<p role="status" className="text-sm text-muted-foreground">Loading related fields…</p>:null}
      {clientRelationError?<StatusCallout role="alert" tone="danger">{clientRelationError}</StatusCallout>:null}
      {serverError ? (
        <StatusCallout role="alert" tone="danger" className="flex items-center gap-2">
          Could not load this page.
          <Button variant="outline" size="sm" onClick={() => setRefreshKey((key) => key + 1)}>Retry</Button>
        </StatusCallout>
      ) : null}

      {filterError || effectiveFilters.error ? null : renderFilteredView ? renderFilteredView(table.getFilteredRowModel().rows.map((row) => row.original), {
        pageIndex: pagination.pageIndex, pageSize: pagination.pageSize, search: globalFilter,
        sorting, ...(advancedEnabled?{filterTree:effectiveFilters.tree}:{}), filters: (advancedEnabled?columnFilters.filter(filter=>!fieldDefinitions.some(field=>field.id===filter.id)):columnFilters) as ServerTableQuery["filters"],
      }) : <div className="overflow-x-auto rounded-lg border">
        <Table style={hasManualLayout ? {tableLayout:"fixed",width:table.getTotalSize(),minWidth:"100%"} : {tableLayout:"auto",minWidth:"100%"}}>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {[...headerGroup.headers].sort((a,b)=>{const rank=(c:Column<TData,unknown>)=>c.getIsPinned()==='left'?0:c.getIsPinned()==='right'?2:1;return rank(a.column)-rank(b.column)}).map((header) => {
                  const field = fieldDefinitions.find((item) => item.id === header.column.id)
                  const isNumeric = numericFieldIds.has(header.column.id)
                  return (
                  <TableHead title={field?.description} aria-sort={header.column.getIsSorted() === "asc" ? "ascending" : header.column.getIsSorted() === "desc" ? "descending" : header.column.getCanSort() ? "none" : undefined} aria-label={header.column.getIsSorted() ? `${field?.label ?? header.column.id}, sort priority ${header.column.getSortIndex() + 1}` : undefined} key={header.id} style={columnStyle(header.column)} className={cn("relative", !hasManualLayout && "whitespace-nowrap", isNumeric && "text-right")}>
                    {header.isPlaceholder
                      ? null
                      : advancedEnabled && filterFields.find(field=>field.id===header.column.id)?.operators.length ? <AdvancedFilterEditor
                        fields={filterFields} value={effectiveFilters.tree} fieldId={header.column.id}
                        align={isNumeric ? "right" : "left"}
                        title={typeof header.column.columnDef.header==='string'?header.column.columnDef.header:filterFields.find(field=>field.id===header.column.id)!.label}
                        timezone={businessTimezone} sorting={header.column.getIsSorted()}
                        onSort={header.column.getCanSort()?direction=>{if(direction===false)header.column.clearSorting();else header.column.toggleSorting(direction==='desc')}:undefined}
                        onApply={tree=>{setColumnFilters(current=>current.filter(filter=>!fieldDefinitions.some(field=>field.id===filter.id)));setFilterTree(tree);setFilterError('');setPagination(current=>({...current,pageIndex:0}))}}
                      /> : flexRender(header.column.columnDef.header, header.getContext())}
                    <div role="separator" aria-orientation="vertical" aria-label={`Resize ${header.column.id}`} tabIndex={0} onMouseDown={header.getResizeHandler()} onTouchStart={header.getResizeHandler()} onDoubleClick={()=>header.column.resetSize()} onKeyDown={event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();layoutChanged.current=true;setColumnSizing(current=>({...current,[header.column.id]:Math.max(48,Math.min(800,header.column.getSize()+(event.key==='ArrowRight'?8:-8)))}))}}} className="absolute right-0 top-0 h-full w-1 cursor-col-resize touch-none bg-border opacity-0 hover:opacity-100 focus:opacity-100" />
                  </TableHead>
                  )
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody className={cn(serverLoading && rows.length > 0 && "opacity-60 pointer-events-none transition-opacity")}>
            {serverLoading && rows.length === 0 ? (
              <TableRow><TableCell colSpan={columns.length} className="py-8 text-center text-muted-foreground">Loading records…</TableCell></TableRow>
            ) : rows.length ? (
              rows.map((row) => (
                <React.Fragment key={row.id}><TableRow data-state={row.getIsSelected() && "selected"}>
                  {row.getVisibleCells().map((cell) => {
                    const isNumeric = numericFieldIds.has(cell.column.id)
                    return (
                      <TableCell key={cell.id} style={columnStyle(cell.column)} className={cn(isNumeric && "text-right tabular-nums whitespace-nowrap")} title={typeof cell.getValue() === "string" ? cell.getValue() as string : undefined}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </TableCell>
                    )
                  })}
                </TableRow>
                {renderRowDetails ? (() => { const details = renderRowDetails(row.original); return details ? <TableRow><TableCell colSpan={row.getVisibleCells().length} className="bg-muted/20">{details}</TableCell></TableRow> : null })() : null}
                </React.Fragment>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={columns.length} className="p-0">
                  <EmptyState
                    icon={emptyIcon}
                    title={emptyMessage}
                    description={emptyDescription}
                    action={emptyAction}
                  />
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-sm text-muted-foreground tabular-nums">
          <span>{rangeLabel}</span>
          {serverLoading ? (
            <span role="status" className="text-xs text-muted-foreground">Updating…</span>
          ) : null}
        </span>
        {!renderFilteredView ? <div className="flex flex-wrap items-center gap-2">
          <span className="hidden text-sm text-muted-foreground sm:inline">Per page</span>
          <Select
            value={String(currentPageSize)}
            onValueChange={(v) => table.setPageSize(Number(v))}
          >
            <SelectTrigger aria-label="Rows per page" className="h-8 w-[4.5rem]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[...new Set([pageSize, ...TABLE_PAGE_SIZES])].sort((a, b) => a - b).map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="First page"
            title="First page"
            onClick={() => table.setPageIndex(0)}
            disabled={!table.getCanPreviousPage()}
          >
            <ChevronsLeft className="size-4" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => table.previousPage()}
            disabled={!table.getCanPreviousPage()}
          >
            <ChevronLeft className="size-4" />
            Prev
          </Button>
          <span className="text-sm text-muted-foreground tabular-nums">
            Page {currentPage.toLocaleString()} of {pageCount.toLocaleString()}
          </span>
          {pageCount > 5 ? (
            <Input
              type="number"
              min={1}
              max={pageCount}
              inputMode="numeric"
              aria-label="Jump to page"
              title="Jump to page"
              value={jumpValue}
              onChange={(event) => setJumpValue(event.target.value)}
              onBlur={commitJumpPage}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault()
                  commitJumpPage()
                }
              }}
              className="h-8 w-16 text-center tabular-nums"
            />
          ) : null}
          <Button
            variant="outline"
            size="sm"
            onClick={() => table.nextPage()}
            disabled={!table.getCanNextPage()}
          >
            Next
            <ChevronRight className="size-4" />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Last page"
            title="Last page"
            onClick={() => table.setPageIndex(pageCount - 1)}
            disabled={!table.getCanNextPage()}
          >
            <ChevronsRight className="size-4" />
          </Button>
        </div> : null}
      </div>
    </div>
  )
}

type FilterColumn = Pick<
  Column<unknown, unknown>,
  "getFilterValue" | "setFilterValue"
>

function setTypedFilter(column: FilterColumn, value: DataTableFilterValue) {
  column.setFilterValue(value)
}

function clearTypedFilter(column: FilterColumn) {
  column.setFilterValue(undefined)
}

function filterTitle(definition: DataTableFilterDefinition): string {
  return definition.title ?? definition.label ?? definition.columnId
}

function filterOperators(
  configured: readonly string[] | undefined,
  fallback: readonly string[]
): readonly string[] {
  const allowed = configured?.filter((operator) => fallback.includes(operator))
  return allowed?.length ? allowed : fallback
}

function defaultOperator<T extends string>(
  configured: readonly T[] | undefined,
  fallback: readonly T[],
  current: string | undefined
): T {
  const options = filterOperators(configured, fallback)
  return (current && options.includes(current as T) ? current : options[0]) as T
}

// Menu typeahead must not consume typing or caret navigation in form controls.
function keepFilterInputFocus(event: React.KeyboardEvent<HTMLElement>) {
  if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation()
}

function OperatorSelect({
  value,
  options,
  onChange,
}: {
  value: string
  options: readonly string[]
  onChange: (value: string) => void
}) {
  const items = options.map((option) => ({
    value: option,
    label: option.replace(/-/g, " "),
  }))
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next != null) onChange(next)
      }}
      items={items}
    >
      <SelectTrigger
        width="full"
        aria-label="Filter operator"
        className="h-8 w-full text-sm"
        onKeyDown={keepFilterInputFocus}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="start">
        {items.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function TypedFilter<TData, TValue>({
  column,
  definition,
}: {
  column: Column<TData, TValue>
  definition: DataTableFilterDefinition
}) {
  const filterColumn = column as unknown as FilterColumn
  const current = column.getFilterValue() as DataTableFilterValue | undefined
  const title = filterTitle(definition)
  const active = hasActiveFilterValue(current)

  switch (definition.type) {
    case "text": {
      const typed = current?.type === "text" ? current : undefined
      const operator = defaultOperator(definition.operators, ["contains", "equals", "starts-with"], typed?.operator)
      return (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="outline" size="sm" className="border-dashed">
                <ListFilter className="size-4" />
                {title}
                {active ? <Badge variant="secondary" className="ml-1 rounded px-1 text-xs">1</Badge> : null}
              </Button>
            }
          />
          <DropdownMenuContent align="start" className="w-64 space-y-2 p-2">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="px-0 text-xs text-muted-foreground">
                {title}
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <OperatorSelect
              value={operator}
              options={filterOperators(definition.operators, ["contains", "equals", "starts-with"])}
              onChange={(next) =>
                setTypedFilter(filterColumn, {
                  type: "text",
                  operator: next as TextFilterOperator,
                  value: typed?.value ?? "",
                })
              }
            />
            <Input
              onKeyDown={keepFilterInputFocus}
              autoFocus
              value={typed?.value ?? ""}
              onChange={(event) =>
                setTypedFilter(filterColumn, {
                  type: "text",
                  operator,
                  value: event.target.value,
                })
              }
              placeholder="Value"
            />
            {active ? <DropdownMenuItem onClick={() => clearTypedFilter(filterColumn)}>Clear</DropdownMenuItem> : null}
          </DropdownMenuContent>
        </DropdownMenu>
      )
    }
    case "number":
    case "money": {
      const typed = current?.type === definition.type ? current : undefined
      const operator = defaultOperator(
        definition.operators,
        ["equals", "greater-than", "less-than", "between"],
        typed?.operator
      )
      const isBetween = operator === "between"
      const input = (field: "value" | "min" | "max", placeholder: string) => (
        <Input
              onKeyDown={keepFilterInputFocus}
          type="number"
          value={typed?.[field] == null ? "" : String(typed[field])}
          onChange={(event) => {
            const raw = event.target.value
            const nextValue = raw === "" ? undefined : Number(raw)
            setTypedFilter(filterColumn, {
              type: definition.type,
              operator,
              ...(field === "value" ? { value: nextValue } : { [field]: nextValue }),
              ...(field !== "value" && typed?.[field === "min" ? "max" : "min"] != null
                ? { [field === "min" ? "max" : "min"]: typed[field === "min" ? "max" : "min"] }
                : {}),
            } as DataTableFilterValue)
          }}
          placeholder={placeholder}
        />
      )
      return (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="outline" size="sm" className="border-dashed">
                <ListFilter className="size-4" />
                {title}
                {active ? <Badge variant="secondary" className="ml-1 rounded px-1 text-xs">1</Badge> : null}
              </Button>
            }
          />
          <DropdownMenuContent align="start" className="w-64 space-y-2 p-2">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="px-0 text-xs text-muted-foreground">
                {title}
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <OperatorSelect
              value={operator}
              options={filterOperators(definition.operators, ["equals", "greater-than", "less-than", "between"])}
              onChange={(next) =>
                setTypedFilter(filterColumn, {
                  type: definition.type,
                  operator: next as NumericFilterOperator,
                  ...(typed?.value != null ? { value: typed.value } : {}),
                  ...(typed?.min != null ? { min: typed.min } : {}),
                  ...(typed?.max != null ? { max: typed.max } : {}),
                })
              }
            />
            {isBetween ? (
              <div className="grid grid-cols-2 gap-2">
                {input("min", "Min")}
                {input("max", "Max")}
              </div>
            ) : (
              input("value", "Value")
            )}
            {active ? <DropdownMenuItem onClick={() => clearTypedFilter(filterColumn)}>Clear</DropdownMenuItem> : null}
          </DropdownMenuContent>
        </DropdownMenu>
      )
    }
    case "date": {
      const typed = current?.type === "date" ? current : undefined
      const operator = defaultOperator(definition.operators, ["on", "before", "after", "between"], typed?.operator)
      const isBetween = operator === "between"
      const dateInput = (field: "value" | "from" | "to", placeholder: string) => (
        <Input
              onKeyDown={keepFilterInputFocus}
          type="date"
          aria-label={placeholder}
          value={typed?.[field] ?? ""}
          onChange={(event) =>
            setTypedFilter(filterColumn, {
              type: "date",
              operator,
              ...(field === "value" ? { value: event.target.value } : { [field]: event.target.value }),
              ...(field !== "value" && typed?.[field === "from" ? "to" : "from"]
                ? { [field === "from" ? "to" : "from"]: typed[field === "from" ? "to" : "from"] }
                : {}),
            } as DataTableFilterValue)
          }
        />
      )
      return (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="outline" size="sm" className="border-dashed">
                <ListFilter className="size-4" />
                {title}
                {active ? <Badge variant="secondary" className="ml-1 rounded px-1 text-xs">1</Badge> : null}
              </Button>
            }
          />
          <DropdownMenuContent align="start" className="w-64 space-y-2 p-2">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="px-0 text-xs text-muted-foreground">
                {title}
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <OperatorSelect
              value={operator}
              options={filterOperators(definition.operators, ["on", "before", "after", "between"])}
              onChange={(next) =>
                setTypedFilter(filterColumn, {
                  type: "date",
                  operator: next as DateFilterOperator,
                  ...(typed?.value ? { value: typed.value } : {}),
                  ...(typed?.from ? { from: typed.from } : {}),
                  ...(typed?.to ? { to: typed.to } : {}),
                })
              }
            />
            {isBetween ? (
              <div className="grid grid-cols-2 gap-2">
                {dateInput("from", "From")}
                {dateInput("to", "To")}
              </div>
            ) : (
              dateInput("value", "Date")
            )}
            {active ? <DropdownMenuItem onClick={() => clearTypedFilter(filterColumn)}>Clear</DropdownMenuItem> : null}
          </DropdownMenuContent>
        </DropdownMenu>
      )
    }
    case "boolean": {
      const typed = current?.type === "boolean" ? current : undefined
      return (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="outline" size="sm" className="border-dashed">
                <ListFilter className="size-4" />
                {title}
                {active ? <Badge variant="secondary" className="ml-1 rounded px-1 text-xs">1</Badge> : null}
              </Button>
            }
          />
          <DropdownMenuContent align="start" className="w-40 p-2">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="px-0 text-xs text-muted-foreground">{title}</DropdownMenuLabel>
            </DropdownMenuGroup>
            <OperatorSelect
              value={typed?.value == null ? "any" : String(typed.value)}
              options={["any", "true", "false"]}
              onChange={(next) =>
                next === "any"
                  ? clearTypedFilter(filterColumn)
                  : setTypedFilter(filterColumn, { type: "boolean", value: next === "true" })
              }
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )
    }
    case "enum":
    case "relation":
      return (
        <OptionFilter
          column={filterColumn}
          definition={definition}
          current={current}
          title={title}
          active={active}
        />
      )
  }
}

function OptionFilter({
  column,
  definition,
  current,
  title,
  active,
}: {
  column: FilterColumn
  definition: Extract<DataTableFilterDefinition, { type: "enum" | "relation" }>
  current: DataTableFilterValue | undefined
  title: string
  active: boolean
}) {
  const [query, setQuery] = React.useState("")
  const selected =
    current?.type === "enum"
      ? new Set(current.value ?? [])
      : current?.type === "relation"
        ? new Set(Array.isArray(current.value) ? current.value : current.value ? [current.value] : [])
        : new Set<string>()
  const options = (definition.options ?? []).filter((option) =>
    option.label.toLocaleLowerCase().includes(query.toLocaleLowerCase())
  )
  const displayedOptions = options.length > 100
    ? [...options.filter((option) => selected.has(option.value)), ...options.filter((option) => !selected.has(option.value))].slice(0, 100)
    : options

  function toggle(value: string) {
    const next = new Set(selected)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    setTypedFilter(column, { type: definition.type, value: Array.from(next) })
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="outline" size="sm" className="border-dashed">
            <ListFilter className="size-4" />
            {title}
            {active ? <Badge variant="secondary" className="ml-1 rounded px-1 text-xs">{selected.size}</Badge> : null}
          </Button>
        }
      />
      <DropdownMenuContent
        align="start"
        className="max-h-[min(28rem,calc(100vh-6rem))] w-[min(22rem,calc(100vw-2rem))] overflow-auto p-2"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="px-0 text-xs text-muted-foreground">{title}</DropdownMenuLabel>
        </DropdownMenuGroup>
        {(definition.type === "relation" || (definition.options?.length ?? 0) > 20) ? (
          <Input
              onKeyDown={keepFilterInputFocus}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search"
            className="mb-2"
          />
        ) : null}
        {options.length === 0 ? (
          <div className="px-1 py-2 text-xs text-muted-foreground">No values</div>
        ) : (
          <DropdownMenuGroup>
            {displayedOptions.map((option) => (
              <DropdownMenuCheckboxItem
                key={option.value}
                checked={selected.has(option.value)}
                onCheckedChange={() => toggle(option.value)}
                className="min-h-9 whitespace-normal py-2 pr-10 pl-2 leading-5"
              >
                <FilterOptionLabel label={option.label} />
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuGroup>
        )}
        {options.length > displayedOptions.length ? (
          <p className="px-2 py-1 text-xs text-muted-foreground">Showing {displayedOptions.length} of {options.length}. Search to narrow the list.</p>
        ) : null}
        {active ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => clearTypedFilter(column)}>Clear</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function FilterOptionLabel({ label }: { label: string }) {
  const separator = " — "
  const splitAt = label.indexOf(separator)
  if (splitAt < 0) return <span>{label}</span>

  return (
    <span className="grid min-w-0 grid-cols-[4.25rem_minmax(0,1fr)] items-baseline gap-2">
      <span className="font-mono text-xs font-medium text-muted-foreground">
        {label.slice(0, splitAt)}
      </span>
      <span className="min-w-0 truncate" title={label.slice(splitAt + separator.length)}>
        {label.slice(splitAt + separator.length)}
      </span>
    </span>
  )
}

/** Reusable sortable column header. Use as a column's `header`. */
export function SortableHeader({
  column,
  title,
  className,
  align = "left",
}: {
  column: {
    getIsSorted: () => false | "asc" | "desc"
    toggleSorting: (desc?: boolean, isMulti?: boolean) => void
  }
  title: string
  className?: string
  align?: "left" | "right"
}) {
  const sorted = column.getIsSorted()
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn(
        "h-7 max-w-full min-w-0 data-[state=open]:bg-accent",
        align === "right" ? "ml-auto -mr-2 justify-end" : "-ml-2",
        sorted && "text-foreground",
        className
      )}
      title="Click to sort; Shift+click to add a sort field"
      onClick={(event) => column.toggleSorting(sorted === "asc",event.shiftKey)}
    >
      <span className="min-w-0 truncate">{title}</span>
      {sorted === "asc" ? (
        <ArrowUp className="ml-1 size-3.5" />
      ) : sorted === "desc" ? (
        <ArrowDown className="ml-1 size-3.5" />
      ) : (
        <ArrowUpDown className="ml-1 size-3.5 text-muted-foreground/60" />
      )}
    </Button>
  )
}

/* ------------------------------------------------------------------ */
/* Column-def factories for the cell shapes repeated across every      */
/* table: right-aligned money, and the primary-name record link.       */
/* ------------------------------------------------------------------ */

/** Right-aligned column header (pairs with moneyCell). */
export function rightHeader(title: string) {
  return function RightHeader() {
    return <div className="text-right">{title}</div>
  }
}

/** Right-aligned tabular money cell; em-dash when the amount is empty. */
export function moneyCell<TData>(
  amount: (row: TData) => string | number | null | undefined,
  currency: (row: TData) => string | null | undefined
) {
  return function MoneyCell({ row }: { row: { original: TData } }) {
    const value = amount(row.original)
    return (
      <div className="text-right tabular-nums">
        {value != null && value !== ""
          ? formatMoney(String(value), currency(row.original) ?? undefined)
          : "—"}
      </div>
    )
  }
}

/** Primary-name cell linking to the record's detail page. */
export function linkCell<TData>(
  href: (row: TData) => string,
  label: (row: TData) => React.ReactNode
) {
  return function LinkCell({ row }: { row: { original: TData } }) {
    return (
      <Link href={href(row.original)} className="block min-w-0 whitespace-normal [overflow-wrap:anywhere] font-medium link">
        {label(row.original)}
      </Link>
    )
  }
}
