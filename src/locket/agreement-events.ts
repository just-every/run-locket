import type { EventActor } from '../modules/agent-door/index.ts'
import { actorLabel } from './agent-provenance'
import type { Ctx } from './commands'
import { json, sql } from './model'

export type AgreementEvent =
  | { type: 'request.created'; agreementId: string }
  | { type: 'version.changed'; agreementId: string; versionId: string }
  | { type: 'approval.decided'; agreementId: string; versionId: string; approvalId: string
      approvalKind: 'commercial' | 'exception'; decision: 'approved' | 'rejected' }

export function agreementEventWrites(c: Ctx, events: AgreementEvent[] = []) {
  const person = { id: c.actor.id, name: c.actor.name }
  const actor: EventActor = c.actor.agentAdmission
    ? { kind: 'agent', agent: c.actor.agentAdmission.agent, for: person, label: actorLabel(c.actor) }
    : { kind: 'person', person }
  return events.map(event => {
    const id = crypto.randomUUID()
    const at = new Date(c.now).toISOString()
    const uri = event.type === 'approval.decided'
      ? `locket://approvals/${event.approvalId}` : `locket://agreements/${event.agreementId}`
    const data = event.type === 'approval.decided'
      ? { agreementId: event.agreementId, versionId: event.versionId,
          classes: [{ class: event.approvalKind === 'commercial' ? 'commitment' : 'gated' }], decision: event.decision }
      : event.type === 'version.changed' ? { versionId: event.versionId } : {}
    return sql('INSERT INTO agent_door_events (id,uri,event) VALUES(?,?,?)',
      id, uri, json({ id, type: event.type, uri, actor, at, ...data }))
  })
}
