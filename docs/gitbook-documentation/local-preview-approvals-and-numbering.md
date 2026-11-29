# Lead and Funnel approvals in the local preview

These instructions apply to the November 2026 local CRM preview. Production rollout is pending verification.

## Convert a Lead and approve its first Funnel

1. **Sales** opens the Lead and chooses **Convert**. Select the existing Account or request a new one. Enter the first Opportunity, Funnel and required Project Nature. Under **Supporting documents**, Sales can attach a file. Compatible devices with a detected camera also offer **Take photo**. For a new Account, Sales Admin enters the SSM number, Account Code and billing address during account review.
2. **Sales Admin** opens **Approvals → Needs my review**. For a new Account, enter its details, check the SSM registration number and company matches, and assign a unique Account Code. Choose **Confirm account** to send the request to the salesperson’s reporting Sales Manager. The request is still pending at this point.
3. **Sales Manager** opens the request, reviews the Account, Opportunity and Funnel, and can open **Open the Lead's documents**. Final approval completes conversion and approves the first Funnel at **0e** in the same decision. If the requester has final approval permission and no manager above them, step 2 completes the conversion and step 3 is skipped. The requester can track the request under **My requests**.

## Create a separate Funnel or change its stage

| Sales action | What happens |
|---|---|
| Submit a new standalone Funnel | The form button reads **Submit Funnel**. The request appears as **New Funnel** in the reporting Manager's **Approvals → Needs my review** queue, and in the salesperson's **My requests**. The Manager reviews the account, amount, stage, Project Nature and close date, then chooses **Approve Funnel** or **Reject** with a required reason. The salesperson can **Cancel request** while it is pending. Approval creates the Funnel at the first open stage. |
| Advance between open stages below 4a | After the required fields are complete, the stage changes immediately. The eligible reporting Manager can see the move in the **Recent Funnel stage changes** panel below the Approvals queue. It lists the last 30 days of moves, needs no decision, and links to each Funnel. |
| Enter or pass 4a from an earlier stage, or skip from below 4a to Won | Select or generate a Project Code and complete the **Payment Milestones** from the primary quotation. They must equal the quotation net amount excluding tax. The stage waits for Manager approval. |
| Move from 4a to Closed Won | Confirm the Project Code and Payment Milestones and complete the required closing information. The stage changes directly. |
| Move back to an earlier open stage, including reopening KIV | Submit for Manager approval. The current stage remains visible until approval. |
| Move to Lost or KIV | Enter the reason. The stage changes directly. |

A manager with **Approve stage advances** and no manager above them creates Funnels and makes these moves directly instead of submitting a request. Requests from anyone else go to their reporting manager who holds that permission.

This approval rule is fixed. **Settings → Funnel Stages** no longer has a per-stage **Requires approval to enter** option.

## Read a Project Code

A newly generated code such as **26-QM-ACME-L-001** contains the two-digit year, entity, Account Code, Project Nature and running number. The counter is shared within the workspace for that project year and starts at 001 with the default three-digit padding. The generator uses the project or license year when supplied and otherwise uses the current year. Selecting an existing code lets multiple Funnels share it.

## Read a quotation number

| Situation | Example |
|---|---|
| New quotation addressed to the Funnel Account | Q-0123 |
| New quotation whose Attention contact belongs to a different Account with code ACME | Q-0124-ACME |
| First revision of that second quotation | Q-0124-ACME-R1 |

Every new quotation and every duplicate takes the next workspace running number. If the Attention contact belongs to another Account that has no Account Code, the quotation cannot be created until Sales Admin assigns one. A revision keeps the original series prefix. Existing legacy quotation series retain their revision convention.

## Following a request

Lead conversions show a four-step progress tracker in Approvals and on the Lead's **Workflow actions** card: **Submitted → Sales Admin confirms account → Sales Manager approves → Lead converted**. Each completed step shows who acted and when. A rejected or cancelled step is marked in red with the reason. In **My requests**, pending items show who they are waiting on: **Awaiting Sales Admin**, **Awaiting Sales Manager** or, for a New Funnel, **Awaiting manager**.

While a conversion is pending, the Lead hides **Convert** and **Disqualify**, and the requester sees **Cancel request**. After a rejection, the Lead shows the reason and offers **Convert** again.

## When a conversion is blocked

When a reviewer opens a pending conversion, the CRM checks it first. If something blocks approval, a red notice explains it, the approve button is disabled, and **Reject** stays available. **Check again** reruns the check after the problem is fixed.

| Situation | What happens |
|---|---|
| The Lead's name, email, phone, mobile, company, country or owner changed after submission | The reviewer is asked to reject with a note so the salesperson can check the Lead and convert again. Status or stage changes, activity and documents do not block the request. |
| The requester has no reporting Sales Manager with **Give final sales manager approval for lead conversions** | Sales cannot submit. The message asks an administrator to set the reporting manager. A requester who holds that permission and has no manager above them can submit; Sales Admin confirmation then completes the conversion. |
| The only Sales Admin is the requester or the requester's Sales Manager | Sales cannot submit. A Sales Admin who is also the requester's Sales Manager does not see the request at the account review step. |
| The Account Code was taken by another account during review | The Manager is asked to reject so Sales Admin can assign a new code. |
| The selected existing Account has no SSM number, Account Code or owner | Submission and review explain which detail Sales Admin must add on the Account. |
| A matching SSM number already exists | Sales Admin sees the match while confirming and cannot confirm a duplicate. |

