import type { Bindings } from '../auth.server'
import { state } from '../locket/views'
import { canonical } from '../locket/model'
import { ToolRefusal, type ToolContext, type ToolDefinition } from '../modules/agent-door/index.ts'
import { agentActor, nativeCall } from './native'
import { recordListClassification, requireApprovedRecordList } from './records'

/** Each decision binds the exact native projection, including the sponsor's
 * current role. Keep separate snapshots for simultaneous invocations. */
export function peopleProjection(env: Bindings): Pick<ToolDefinition, 'classify' | 'run'> {
  const snapshots = new WeakMap<Record<string, unknown>, string>()
  const read = async (ctx: ToolContext) => {
    const actor = await agentActor(env, ctx)
    const members = (await nativeCall(() => state(env, actor))).operators
    return { result: { members }, snapshot: canonical({ person: actor.id, role: actor.role, members }) }
  }
  return {
    async classify(args, ctx) {
      snapshots.delete(args)
      const current = await read(ctx)
      snapshots.set(args, current.snapshot)
      return recordListClassification(current.result.members)
    },
    async run(args, ctx) {
      const snapshot = snapshots.get(args)
      if (snapshot === undefined) throw new ToolRefusal('resource_unavailable')
      const current = await read(ctx)
      if (current.snapshot !== snapshot) throw new ToolRefusal('resource_changed')
      await requireApprovedRecordList(ctx, 'locket.people.list', current.result.members)
      return { result: current.result }
    },
  }
}
