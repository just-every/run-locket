import type { LocketState, Row } from './api'
import type { Locket } from './app'
import { Empty, Field, Form, value } from './controls'
import { can, personName, when } from './format'
import { IntakeMailAddress, party, PartyField } from './intake'

type Message = LocketState['emailIntake']['messages'][number]

function MailMessage({ message, files, sender }: { message: Message; files: Row[]; sender: string }) {
  return <div>
    <p className="lk-muted">{sender} · {when(message.received_at)}</p>
    {message.body && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{message.body}</p>}
    {files.length > 0 && <ul>{files.map(file => <li key={file.id}><a href={`/api/locket/files/${file.id}`} title={`SHA-256 ${file.sha256}`} download>{file.filename}</a></li>)}</ul>}
  </div>
}

export function HeldIntakeMail({ state, locket }: { state: LocketState; locket: Locket }) {
  const intake = state.emailIntake
  if (!intake?.address && !intake?.held.length) return null
  return <section className="lk-panel">
    <h2>Held intake email</h2>
    <IntakeMailAddress address={intake.address} />
    {!intake.held.length && <Empty>No emails are waiting for review.</Empty>}
    {intake.held.map(message => <details className="lk-disclosure" key={message.id}>
      <summary>{message.subject ?? 'Email without a subject'}</summary>
      <p>{message.reason}</p>
      <MailMessage message={message} sender={message.sender_email ?? 'Unknown sender'} files={state.artifacts.filter(file => file.agreement_id === null && file.source_system === 'email-intake-held' && file.source_id === message.id)} />
      <p><a href="#new">Start a request manually</a></p>
      <button className="lk-button" type="button" disabled={locket.busy} onClick={() => void locket.run('email-intake.dismiss', { id: message.id })}>Dismiss and remove email</button>
    </details>)}
  </section>
}

export function AgreementIntakeMail({ state, agreement, locket }: { state: LocketState; agreement: Row; locket: Locket }) {
  const messages = state.emailIntake?.messages.filter(message => message.agreement_id === agreement.id) ?? []
  if (!messages.length) return null
  const pending = messages.find(message => message.needs_details)
  const canConfirm = can(state, 'owner', 'counsel') || (can(state, 'approver', 'requester') && agreement.requester_id === state.actor.id)
  return <section className="lk-panel">
    <h2>Intake email</h2>
    {pending && <p>Confirm the title and counterparty before submitting for review.</p>}
    {pending && canConfirm && agreement.status === 'draft' && <Form busy={locket.busy} submit="Confirm request details" onSubmit={data => void locket.run('request.email.confirm', {
      agreementId: agreement.id, version: agreement.version, title: value(data, 'title'), ...party(data),
    })}>
      <Field label="Agreement title" hint="Suggested from the email subject."><input name="title" required maxLength={200} defaultValue={pending.subject?.slice(0, 200) ?? ''} /></Field>
      <PartyField state={state} />
    </Form>}
    {messages.map(message => <details className="lk-disclosure" key={message.id}>
      <summary>{message.subject ?? 'Email without a subject'}</summary>
      <MailMessage message={message} sender={message.sender_id ? personName(state, message.sender_id) : 'Operator'} files={state.artifacts.filter(file => file.agreement_id === agreement.id && file.source_system === 'email-intake' && file.source_id === message.id)} />
    </details>)}
  </section>
}
