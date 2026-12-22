import { createElement, type ReactNode, type ReactElement } from "react"
import { act, create, type ReactTestRenderer } from "react-test-renderer"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
vi.mock("next/link", () => ({default: ({children,...props}: {children:ReactNode}) => createElement("a",props,children)}))
vi.mock("@/components/ui/button", () => ({Button: ({children,render,...props}: {children:ReactNode;render?:ReactElement}) => render ? createElement("a",{...props,...render.props as object},children) : createElement("button",props,children)}))
vi.mock("@/components/ui/select", () => ({
  Select: ({children,onValueChange,value}: {children:ReactNode;onValueChange?:(next:string|null)=>void;value?:string|null}) =>
    createElement("div",{"data-mock-select":true,"data-value":value??"",onValueChange},children),
  SelectTrigger: ({children,...props}: {children:ReactNode}) => createElement("button",{type:"button",...props},children),
  SelectValue: ({children,placeholder}: {children?:ReactNode;placeholder?:string}) => createElement("span",null,children??placeholder??""),
  SelectContent: ({children}: {children:ReactNode}) => createElement("div",null,children),
  SelectItem: ({children,value}: {children:ReactNode;value:string}) => createElement("div",{"data-value":value},children),
}))
import { FunnelCreateAction } from "@/app/(app)/accounts/[id]/funnel-create-action"
import { RecordReference } from "@/components/record-reference"
import { DealValue } from "@/components/deal-value"
let view: ReactTestRenderer
beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true))
afterEach(() => { act(() => view?.unmount()); vi.unstubAllGlobals() })
it("requires an explicit Funnel choice and links the chosen record rather than reader order", () => {
  act(() => { view=create(createElement(FunnelCreateAction,{accountId:"a",kind:"quotation",funnels:[{funnelId:"first",name:"First deal"},{funnelId:"chosen",name:"Chosen deal"}]})) })
  const actionButton = view.root.find(
    (node) =>
      node.type === "button" &&
      node.children.some((child) => typeof child === "string" && child.includes("quotation"))
  )
  expect(actionButton.props.disabled).toBe(true)
  expect(view.root.findAllByType("a")).toHaveLength(0)
  const select = view.root.find((node) => node.props["data-mock-select"] === true)
  const trigger = view.root.findByProps({ id: view.root.findByType("label").props.htmlFor })
  expect(trigger.props["aria-label"]).toBe("Choose Funnel for new quotation")
  act(() => select.props.onValueChange("chosen"))
  expect(view.root.findByType("a").props.href).toBe("/quotations/new?funnelId=chosen")
})
it("shows actual BOM amount over estimate when present and falls back to explicit zero estimate when amount is null", () => {
  act(() => { view=create(createElement(DealValue,{row:{estimatedAmount:"0",amount:"120",currency:"USD"}})) })
  expect(JSON.stringify(view.toJSON())).toContain("US$120.00")
  expect(JSON.stringify(view.toJSON())).toContain("BOM")
  expect(view.root.findAllByType("a")).toHaveLength(0)
  act(() => view.update(createElement(DealValue,{row:{estimatedAmount:"0",amount:null,currency:"USD"}})))
  expect(JSON.stringify(view.toJSON())).toContain("US$0.00")
  expect(JSON.stringify(view.toJSON())).toContain("Estimated")
  expect(view.root.findAllByType("a")).toHaveLength(0)
})

it("keeps an out-of-scope record label readable without an actionable link", () => {
  act(() => {view=create(createElement(RecordReference,{href:"/opportunities/other",label:"Parent Opportunity",available:false}))})
  expect(view.root.findAllByType("a")).toHaveLength(0)
  expect(JSON.stringify(view.toJSON())).toContain("Parent Opportunity")
})
