import type { QuotationDocument } from "../../actions"
import { QuotationDescription } from "@/components/quotation-description-view"
import { formatAccounting, formatDate, formatMalaysianPhone, toCents } from "@/lib/format"
import { formatQuantity } from "@/lib/quotation-quantity"
import { lineSubaccountLabel } from "@/lib/quotation-subaccount-label"
import { quotationTaxLabel } from "@/lib/quotation-tax-label"

function addressLines(address: NonNullable<QuotationDocument["account"]>["address"]): string[] {
  if (!address) return []
  const town = [address.postcode, address.city, address.state].filter(Boolean).join(" ")
  return [address.line1, address.line2, town, address.country].filter(
    (line): line is string => Boolean(line?.trim())
  )
}

const figure = "text-right whitespace-nowrap tabular-nums"

/**
 * Formal quotation for companies without their own format. Every line amount
 * excludes tax, so the column adds up to the subtotal; tax appears once, in
 * the totals.
 */
export function DefaultQuotationDocument({ doc }: { doc: QuotationDocument }) {
  const { quotation: q, company, account, contact, lines } = doc
  const companyName = company.legalName || doc.entityName
  const discount = toCents(q.discountTotal)
  const subtotal = toCents(q.subtotal)
  const hasLineDiscount = lines.some((line) => Number(line.discountAmount) > 0)
  const meta: [string, string | null][] = [
    ["Quotation no.", q.quoteNumber],
    ["Date", formatDate(q.quoteDate ?? q.createdAt)],
    ["Valid until", q.validUntil ? formatDate(q.validUntil) : null],
    ["Currency", q.currency],
    ["Payment term", q.paymentTerm],
    ["Delivery", q.delivery],
  ]
  const recipient: [string, string | null | undefined][] = [
    ["Attention", contact?.name],
    ["Tel", formatMalaysianPhone(contact?.phone || account?.phone)],
    ["Email", contact?.email],
  ]
  const totals: [string, number][] = [
    ...(discount > 0 ? ([["Subtotal", subtotal], ["Discount", -discount]] as [string, number][]) : []),
    ["Total excluding tax", subtotal - discount],
    [quotationTaxLabel(doc), toCents(q.taxTotal)],
  ]
  const sections = [
    ["Notes", q.notes],
    ["Payment details", company.bankDetails],
    ["Terms", company.quoteFooter],
  ].filter((section): section is [string, string] => Boolean(section[1]?.trim()))

  return (
    <div
      id="quote-doc"
      data-template="default"
      className="mx-auto min-h-[297mm] w-[210mm] bg-white p-[15mm] text-[12px] leading-normal text-zinc-900 shadow-lg print:min-h-0 print:w-full print:shadow-none"
    >
      <header className="flex items-start justify-between gap-8 border-b-2 border-zinc-900 pb-4">
        <div className="min-w-0">
          {company.hasLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`/api/tenant-logo?v=${encodeURIComponent(company.logoVersion ?? "none")}`}
              alt={companyName}
              className="mb-2 h-12 max-w-52 object-contain object-left"
            />
          ) : null}
          <p className="text-[15px] font-semibold">{companyName}</p>
          {company.registrationNo ? <p>Company reg. no. {company.registrationNo}</p> : null}
          {company.sstRegistrationNo ? <p>SST reg. no. {company.sstRegistrationNo}</p> : null}
          {company.address ? <p className="whitespace-pre-line">{company.address}</p> : null}
          <p>
            {[company.phone ? `Tel ${formatMalaysianPhone(company.phone)}` : null, company.email, company.website]
              .filter(Boolean)
              .join(", ")}
          </p>
        </div>
        <h1 className="shrink-0 text-[22px] font-semibold">Quotation</h1>
      </header>

      <section className="grid grid-cols-2 gap-8 py-5">
        <div>
          <p className="text-zinc-500">Bill to</p>
          <p className="font-semibold">{account?.name ?? "—"}</p>
          {addressLines(account?.address ?? null).map((line) => <p key={line}>{line}</p>)}
          <dl className="mt-2 grid grid-cols-[5.5rem_1fr]">
            {recipient.map(([label, value]) => value ? (
              <div key={label} className="contents">
                <dt className="text-zinc-500">{label}</dt>
                <dd className="break-words">{value}</dd>
              </div>
            ) : null)}
          </dl>
        </div>
        <dl className="grid grid-cols-[7rem_1fr] content-start gap-y-0.5">
          {meta.map(([label, value]) => value ? (
            <div key={label} className="contents">
              <dt className="text-zinc-500">{label}</dt>
              <dd className={label === "Quotation no." ? "font-semibold" : undefined}>{value}</dd>
            </div>
          ) : null)}
        </dl>
      </section>

      <table className="w-full border-collapse">
        <thead>
          <tr className="border-y border-zinc-900 text-left align-bottom">
            <th className="w-8 py-2 pr-2 font-semibold">No.</th>
            <th className="py-2 pr-4 font-semibold">Description</th>
            <th className="py-2 pr-4 text-right font-semibold">Qty</th>
            <th className="py-2 pr-4 font-semibold">UOM</th>
            <th className="py-2 pr-4 text-right font-semibold">Unit price{q.taxInclusive ? " (incl. tax)" : ""}</th>
            {hasLineDiscount ? <th className="py-2 pr-4 text-right font-semibold">Discount</th> : null}
            <th className="py-2 text-right font-semibold whitespace-nowrap">Amount ({q.currency})</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line, index) => {
            const subaccount = lineSubaccountLabel(lines, account?.name, line)
            return (
              <tr key={line.id ?? index} className="border-b border-zinc-200 align-top">
                <td className="py-2.5 pr-2 tabular-nums">{index + 1}</td>
                <td className="py-2.5 pr-4">
                  {subaccount ? <p className="mb-1 text-zinc-500">{subaccount}</p> : null}
                  <QuotationDescription value={line.description || "—"} className="text-[12px]" />
                </td>
                <td className={`${figure} py-2.5 pr-4`}>{formatQuantity(line.quantity)}</td>
                <td className="py-2.5 pr-4">{line.uom || "—"}</td>
                <td className={`${figure} py-2.5 pr-4`}>{formatAccounting(toCents(line.unitPrice))}</td>
                {hasLineDiscount ? (
                  <td className={`${figure} py-2.5 pr-4`}>
                    {Number(line.discountAmount) > 0 ? formatAccounting(-toCents(line.discountAmount)) : "—"}
                  </td>
                ) : null}
                <td className={`${figure} py-2.5`}>{formatAccounting(toCents(line.lineSubtotal))}</td>
              </tr>
            )
          })}
          {lines.length === 0 ? (
            <tr><td colSpan={7} className="py-6 text-center text-zinc-500">No line items.</td></tr>
          ) : null}
        </tbody>
      </table>

      <dl className="avoid-break mt-3 ml-auto w-80">
        {totals.map(([label, cents]) => (
          <div key={label} className="flex justify-between gap-6 py-1">
            <dt>{label}</dt>
            <dd className={figure}>{formatAccounting(cents)}</dd>
          </div>
        ))}
        <div className="mt-1 flex justify-between gap-6 border-t border-b-3 border-double border-t-zinc-900 border-b-zinc-900 py-1.5 text-[13px] font-semibold [border-top-style:solid]">
          <dt>Total including tax ({q.currency})</dt>
          <dd className={figure}>{formatAccounting(toCents(q.total))}</dd>
        </div>
      </dl>

      {sections.map(([title, body]) => (
        <section key={title} className="avoid-break mt-6">
          <h2 className="font-semibold">{title}</h2>
          <p className="whitespace-pre-wrap">{body}</p>
        </section>
      ))}

      <p className="mt-10 text-zinc-500">
        This quotation is computer generated and no signature is required. Please quote our quotation number when placing an order.
      </p>
    </div>
  )
}
