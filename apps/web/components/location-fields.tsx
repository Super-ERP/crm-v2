"use client"
import * as React from "react"
import { PencilIcon } from "lucide-react"
import { Combobox } from "@/components/ui/combobox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { searchLocations } from "@/app/(app)/locations/actions"
import { useAppQuery, useDebouncedState } from "@/hooks/use-app-query"
import type { LocationAddress, LocationOption } from "@/server/services/locations"

type LocationFieldProps = {
  kind: 'country' | 'state' | 'city'
  value: LocationAddress
  onChange: (next: LocationAddress) => void
  onCommit?: (next: LocationAddress) => void
  variant?: 'default' | 'ghost'
  id?: string
  required?: boolean
  disabled?: boolean
  invalid?: boolean
  describedBy?: string
}
export function LocationField(props: LocationFieldProps) {
  if (props.kind === 'city') {
    if (props.variant === 'ghost') return <GhostCityField {...props} />
    return <Input id={props.id} value={props.value.city ?? ''} maxLength={120} required={props.required} disabled={props.disabled} aria-invalid={props.invalid} aria-describedby={props.describedBy}
      autoComplete="address-level2" onChange={event=>props.onChange({...props.value,city:event.target.value,locationCityId:null})}/>
  }
  return <CatalogueLocationField {...props}/>
}
function GhostCityField({ value, onChange, onCommit, id, required = false, disabled = false, invalid = false, describedBy }: LocationFieldProps) {
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(value.city ?? '')
  const closingRef = React.useRef(false)
  const current = value.city ?? ''
  if (disabled) return <span>{current || '—'}</span>
  if (!editing) {
    return (
      <button
        id={id}
        type="button"
        aria-label="Edit city/town"
        onClick={() => {
          closingRef.current = false
          setDraft(current)
          setEditing(true)
        }}
        className="group/inline -mx-2 inline-flex min-h-7 w-[calc(100%+1rem)] items-center justify-between gap-1.5 rounded-md px-2 py-0.5 text-left text-sm transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span className={current ? 'min-w-0 break-words' : 'text-muted-foreground'}>{current || '—'}</span>
        <PencilIcon className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/inline:opacity-100 group-focus-visible/inline:opacity-100" aria-hidden />
      </button>
    )
  }
  function commit() {
    if (closingRef.current) return
    closingRef.current = true
    const trimmed = draft.trim()
    setEditing(false)
    if (trimmed === current.trim()) return
    const next = { ...value, city: trimmed, locationCityId: null }
    onChange(next)
    onCommit?.(next)
  }
  function cancel() {
    if (closingRef.current) return
    closingRef.current = true
    setEditing(false)
  }
  return (
    <Input
      id={id}
      autoFocus
      value={draft}
      maxLength={120}
      required={required}
      aria-label="city/town"
      aria-invalid={invalid}
      aria-describedby={describedBy}
      autoComplete="address-level2"
      className="-mx-2 h-7 w-[calc(100%+1rem)] px-2 text-sm"
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); commit() }
        else if (event.key === 'Escape') { event.preventDefault(); cancel() }
      }}
    />
  )
}
function CatalogueLocationField({ kind, value, onChange, onCommit, variant = 'default', id, required = false, disabled = false, invalid = false, describedBy }: LocationFieldProps) {
  const { debouncedValue: debouncedQuery, setValue: setQuery } = useDebouncedState("", 250)
  const country = kind==='country' ? '' : value.country ?? ''
  const state = kind==='city' ? value.state ?? '' : ''
  const enabled = kind==='country' || Boolean(country)
  const locationQuery = useAppQuery<LocationOption[]>({
    queryKey: ["locations", kind, country, state, debouncedQuery],
    queryFn: () => searchLocations(kind, country, state, debouncedQuery),
    enabled,
    staleTime: 60_000,
    retry: false,
  })
  const rows = locationQuery.data ?? []
  const loading = enabled && locationQuery.isFetching
  const error = enabled && locationQuery.isError
  const current=value[kind] ?? ''
  const selected=rows.find(row => kind==='city' && value.locationCityId ? row.id===value.locationCityId : row.name===current || row.id===current)
  const options=rows.map(row=>({value:row.id,label:row.label}))
  if(!required)options.unshift({value:"__clear__",label:kind==='country'?'No Country selected':kind==='state'?'No State/Province selected':'No City/Town selected'})
  // Preserve historical values while fetching or when absent from the catalogue.
  if(current && !selected) options.unshift({value:'__current__',label:current})
  return <div className="min-w-0 space-y-1">
    <Combobox id={id} variant={variant} aria-label={kind==='country' ? 'Country' : kind==='state' ? 'State/Province' : 'City/Town'} aria-required={required} aria-invalid={!!error || invalid} aria-describedby={describedBy} value={selected?.id ?? (current ? '__current__' : '')} options={options} filterLocally={false}
      onSearchChange={setQuery} disabled={disabled || (kind!=='country' && !value.country)}
      placeholder={variant === 'ghost' ? '—' : kind==='country' ? 'Select Country' : kind==='state' ? 'Select State/Province' : 'Select City/Town'}
      searchPlaceholder={`Search ${kind==='city' ? 'cities/towns' : kind==='state' ? 'states/provinces' : 'countries'}…`}
      statusMessage={loading ? "Loading…" : error ? "Unable to load locations." : !rows.length ? (kind==='state' ? "No State/Province available." : "No matching location. Ask an administrator to verify missing places.") : undefined}
      emptyMessage={loading ? 'Loading…' : error ? 'Unable to load locations.' : kind==='state' ? 'No State/Province available.' : 'No matching location. Ask an administrator to verify missing places.'}
      onChange={next=>{
        const emit=(addr:LocationAddress)=>{onChange(addr);onCommit?.(addr)}
        if(next==='__clear__'){emit(kind==='country'?{...value,country:'',state:'',city:'',locationCityId:null}:kind==='state'?{...value,state:'',city:'',locationCityId:null}:{...value,city:'',locationCityId:null});return}
        const row=rows.find(item=>item.id===next)
        if(!row)return
        if(kind==='country')emit({...value,country:row.name,state:'',city:'',locationCityId:null})
        else if(kind==='state')emit({...value,state:row.name,city:'',locationCityId:null})
        else emit({...value,city:row.name,state:row.stateName || value.state || '',locationCityId:row.id})
      }} />
    {error ? <div role="status" className="flex items-center gap-2 text-xs text-destructive">Unable to load locations.<Button type="button" size="sm" variant="ghost" onClick={()=>void locationQuery.refetch()}>Retry</Button></div> : null}
  </div>
}
export function LocationFields({ value,onChange,idPrefix,countryRequired=false,disabled=false,countryError,children }: {
  value:LocationAddress;onChange:(next:LocationAddress)=>void;idPrefix:string;countryRequired?:boolean;disabled?:boolean;countryError?:string;children?:React.ReactNode
}) {
  return <div className="grid gap-4 sm:grid-cols-2">{(['country','state','city'] as const).map(kind=><div className="grid min-w-0 gap-2" key={kind}>
    <Label htmlFor={`${idPrefix}-${kind}`} required={kind==='country' && countryRequired}>{kind==='country'?'Country':kind==='state'?'State/Province':'City/Town'}</Label>
    <LocationField kind={kind} value={value} onChange={onChange} id={`${idPrefix}-${kind}`} required={kind==='country' && countryRequired} disabled={disabled} invalid={kind==='country' && !!countryError} describedBy={kind==='country' && countryError ? `${idPrefix}-country-error` : undefined}/>
    {kind==='country' && countryError ? <p id={`${idPrefix}-country-error`} role="alert" className="text-sm text-destructive">{countryError}</p> : null}
  </div>)}{children}</div>
}
