Review checks a version against your clause playbook; approval pins the exact version that will be signed.

## Templates and the clause playbook

Under **Library** the owner or counsel keep **Agreement templates**, with fields and clause wordings, and approve a template version before anyone can use it. A later template version never changes an agreement already made from an earlier one.

The **Clause playbook** holds your preferred wording, allowed alternatives, prohibited wording, and who decides an exception (counsel or an approver). Every finding records the playbook version it used. In the Library, add a `Prohibited:` line for each passage a rule disallows.

## Record findings

On an agreement's **Review** tab, select **Run review** to check the current draft against its applicable playbook. Use a readable DOCX or supply the draft text when uploading a PDF. The check looks for literal, case-sensitive wording. It cites the exact matching passage and treats prohibited wording as a breach even if accepted wording also appears. If no configured wording matches, counsel sees an inconclusive finding. The check runs within Locket without a model provider.

Counsel or the owner can edit a finding's result, explanation, cited passage and replacement wording before accepting it. They can also reject a finding or mark it as reviewed while it remains inconclusive. A finding marked met or breached needs an exact passage. Only accepted breaches from this check enter the exception approval route. A new draft, an attached signing PDF, or a change to the applicable playbook supersedes pending findings. Run review again to check the current draft and playbook.

The same tab also lets you record a manual finding against a playbook rule.

- **Result**: **Rule met**, **Rule breached** or **Cannot determine**.
- **Exact passage**: the words from the version, checked against its text.
- **Explanation**, **Proposed wording (optional)** and **Open questions (one per line)**.

## Approve the exact version

Every agreement needs commercial approval from the owner or an approver. Each breached or undetermined finding also needs an exception decision from the rule's authority. A requester cannot approve their own request unless they are the owner.

An approval counts only for the version and context it was given on: the version's files and text, the value, the counterparty and the findings that need a decision. A new version or a changed value withdraws earlier approvals, visibly, and the agreement goes back to review. A finding that a rule is met changes nothing an approval rests on.

An owner can set named commercial approval stages under **Library → Conditional approval rules**. Save the draft, preview the conditions and publish it. Each request captures the current publication when it is created. Try a newly created request when testing a rule change.

## Approval reminders

Once you email an approval link to an approver, Locket reminds them by email: by default after 1 business day, then every business day, at the time of day the request was sent. Business days are Monday to Friday in the approver's US time zone, skipping US federal holidays. After 3 business days the approval escalates once to the approver's delegate, or to the escalation contact, or to the owner. The owner sets the intervals and the escalation contact under Activity; each approver sets their own time zone and delegate there. Locket checks every hour.

On the Approvals tab, anyone working on the agreement can press Remind approver, at most once every 4 hours per approver. Reminders stop as soon as the approval is given or declined, a new version is added, or the agreement leaves review. Every reminder and escalation appears in the agreement's history with the mail provider's outcome; acceptance by the provider is not proof the email reached the mailbox.

Locket organizes and prepares agreements. It does not give legal advice or decide whether an agreement is valid or enforceable.
