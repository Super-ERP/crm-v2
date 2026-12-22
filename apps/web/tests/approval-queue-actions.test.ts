import {beforeEach,expect,it,vi} from 'vitest'
const mocks=vi.hoisted(()=>({stage:vi.fn(),mine:vi.fn(),quotation:vi.fn(),lead:vi.fn(),voids:vi.fn(),records:vi.fn(),funnels:vi.fn(),salesOrders:vi.fn(),reversals:vi.fn()}))
vi.mock('@/app/(app)/approvals/actions',()=>({listIncomingApprovals:mocks.stage,listMyApprovals:mocks.mine}))
vi.mock('@/app/(app)/approvals/quotation-actions',()=>({listQuotationApprovals:mocks.quotation}))
vi.mock('@/app/(app)/approvals/lead-conversion-actions',()=>({listLeadConversionApprovals:mocks.lead}))
vi.mock('@/app/(app)/approvals/void-actions',()=>({listFunnelVoidApprovals:mocks.voids}))
vi.mock('@/app/(app)/_shared/record-void-actions',()=>({listUniversalVoidRequests:mocks.records}))
vi.mock('@/app/(app)/approvals/funnel-creation-actions',()=>({listFunnelCreationApprovals:mocks.funnels}))
vi.mock('@/app/(app)/approvals/sales-order-actions',()=>({listSalesOrderApprovals:mocks.salesOrders}))
vi.mock('@/app/(app)/approvals/reversal-actions',()=>({listReversalApprovals:mocks.reversals}))
import {listApprovalQueue} from '@/app/(app)/approvals/queue-actions'
import {decodeApprovalCursor} from '@/lib/approval-queue'
const id=(n:number)=>`00000000-0000-4000-8000-${n.toString().padStart(12,'0')}`
beforeEach(()=>{vi.clearAllMocks();for(const mock of Object.values(mocks))mock.mockResolvedValue({rows:[],total:0})})
it('merges bounded candidates from existing scoped readers, newest first across workflow types',async()=>{
 mocks.stage.mockResolvedValue({rows:[{id:id(2),queueSortKey:'2000000'}],total:1})
 mocks.quotation.mockResolvedValue({rows:[{id:id(1),queueSortKey:'1000000'}],total:1})
 mocks.lead.mockResolvedValue({rows:[{id:id(3),queueSortKey:'3000000'}],total:1})
 const page=await listApprovalQueue()
 expect(page.items.map(i=>i.kind)).toEqual(['lead','stage','quotation'])
 expect(page.counts).toEqual({stage:1,quotation:1,lead:1,void:0,record_void:0,funnel_create:0,sales_order:0,reversal:0})
 expect(mocks.stage).toHaveBeenCalledWith(0,{order:'newest',search:'',cursor:null})
})
it('includes new Funnel requests in the shared queue',async()=>{
 mocks.funnels.mockResolvedValue({rows:[{id:id(4),queueSortKey:'500000'}],total:1})
 mocks.quotation.mockResolvedValue({rows:[{id:id(1),queueSortKey:'1000000'}],total:1})
 const page=await listApprovalQueue({tab:'mine'})
 expect(page.items.map(i=>i.kind)).toEqual(['quotation','funnel_create'])
 expect(page.counts.funnel_create).toBe(1)
 expect(mocks.funnels).toHaveBeenCalledWith('mine',{order:'newest',search:'',cursor:null})
})
it('returns 25 requests with a cursor for the last displayed request, not the lookahead',async()=>{
 mocks.stage.mockResolvedValue({rows:Array.from({length:26},(_,i)=>({id:id(i),queueSortKey:String(1000000+i)})),total:40})
 const page=await listApprovalQueue({type:'stage'})
 expect(page.items).toHaveLength(25);expect(page.hasNextPage).toBe(true)
 expect(decodeApprovalCursor(page.nextCursor!)).toMatchObject({id:id(1),kind:'stage'})
 expect(mocks.quotation).not.toHaveBeenCalled();expect(mocks.lead).not.toHaveBeenCalled()
})
it('rejects invalid cursor and oversized search before calling a reader',async()=>{
 await expect(listApprovalQueue({cursor:'invalid'})).rejects.toThrow()
 await expect(listApprovalQueue({search:'x'.repeat(201)})).rejects.toThrow()
 expect(mocks.stage).not.toHaveBeenCalled()
})
it('uses requester-scoped history for My requests and forwards all queue constraints',async()=>{
 await listApprovalQueue({tab:'mine',type:'stage',order:'oldest',search:'Renewal'})
 expect(mocks.stage).not.toHaveBeenCalled()
 expect(mocks.mine).toHaveBeenCalledWith(0,{order:'oldest',search:'Renewal',cursor:null})
})

it('includes Sales Admin void requests and their searchable requester history',async()=>{
 mocks.voids.mockResolvedValue({rows:[{id:id(7),queueSortKey:'1'}],total:1})
 const page=await listApprovalQueue({tab:'mine',type:'void',search:'Duplicate'})
 expect(page.items[0].kind).toBe('void')
 expect(page.counts.void).toBe(1)
 expect(mocks.voids).toHaveBeenCalledWith('mine',{order:'newest',search:'Duplicate',cursor:null})
 expect(mocks.stage).not.toHaveBeenCalled()
})
