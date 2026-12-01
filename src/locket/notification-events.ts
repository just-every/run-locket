// Current business doors emit notifications in their own guarded write batch.
import type { Ctx, Outcome } from './commands'
import { notificationWrites, watcherNotificationWrites } from './notifications'
import type { AgreementRow } from './records'
import type { Sql } from './model'

export async function approvalNotifications(c: Ctx, a: AgreementRow, roles: string[], key: string): Promise<Sql[]> {
  const people = (await c.db.prepare(`SELECT o.id FROM oa_operators o LEFT JOIN lk_roles r ON r.operator_id=o.id
    WHERE o.status='active' AND (CASE WHEN o.role='owner' THEN 'owner' ELSE COALESCE(r.role,'viewer') END) IN (SELECT value FROM json_each(?)) AND (o.role='owner' OR o.id<>?)`).bind(JSON.stringify(roles),a.requester_id).all<{id:string}>()).results
  return people.flatMap(person=>notificationWrites(c,{key,agreementId:a.id,recipientId:person.id,kind:'approval'}))
}

const watchKinds: Record<string, string> = {
  'agreement.submit': 'watch_review',
  'approval.approved': 'watch_approval_approved',
  'approval.rejected': 'watch_approval_rejected',
  'package.sent': 'watch_signature_sent',
  'package.void': 'watch_signature_voided',
  'execution.record': 'watch_signature_completed',
  'execution.accept': 'watch_signature_completed',
}

export async function commandNotifications(c: Ctx, out: Outcome): Promise<Sql[]> {
  const writes: Sql[] = []
  for (const { action, agreementId } of out.audit) {
    const kind = watchKinds[action]
    if (!agreementId || !kind) continue
    if (action === 'execution.record' && (out.result as { status: string }).status !== 'reconciled') continue
    if (kind.startsWith('watch_signature_')) {
      const a = await c.db.prepare('SELECT owner_id,requester_id FROM lk_agreements WHERE id=?').bind(agreementId).first<{owner_id:string;requester_id:string}>()
      // A direct recipient who also watches the agreement gets the existing event once.
      if (a) for (const recipientId of new Set([a.owner_id, a.requester_id])) {
        writes.push(...notificationWrites(c, { key: c.commandId, agreementId, recipientId, kind: 'signature' }))
      }
    }
    writes.push(...watcherNotificationWrites(c, agreementId, kind))
  }
  return writes
}
