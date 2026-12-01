import { runPdfRenditions } from '../../src/locket/pdf-renditions'
import { runExecutionRetrievals } from '../../src/locket/execution-retrieval'
import { runConnectionExpiry } from '../../src/locket/connection-expiry'
import { runLifecycleWebhooks } from '../../src/locket/lifecycle-webhooks'
import { runApprovalChannels } from '../../src/locket/approval-channel-automatic'
import { runOutcomeReports } from '../../src/locket/outcome-report-dispatch'
import { runRenewalBriefs } from '../../src/locket/renewal-briefs'
import { runRemediation } from '../../src/locket/remediation-mail'
import { runRenewalLifecycle } from '../../src/locket/renewal-lifecycle'
import { runRenewalCalendars } from '../../src/locket/renewal-calendar'
import { runRetentionReminders } from '../../src/locket/retention-reminders'
import { runRuleReminders } from '../../src/locket/approval-rules'
import { runQueueEscalations } from '../../src/locket/request-queue'
import { runNoticeAgent } from '../../src/locket/notice-agent-runtime'
import { runNotifications } from '../../src/locket/notification-dispatch'
import { runReports } from '../../src/locket/report-dispatch'
import { locketResponse } from '../../src/locket/api'
import { authResponse } from '../../src/auth.server'
import { locketAgentDoor } from '../../src/agent-door/index.server'
import { businessSettings } from '../../src/agent-door/business'
import { runApprovalReminders } from '../../src/locket/approval-reminder-dispatch'
import { runDeadlineReminders } from '../../src/locket/deadline-reminder-dispatch'

const systemNow = Date.now
let testNow: number | undefined

function useTestClock(env: { TEST_NOW?: string }) {
  const now = testNow ?? (env.TEST_NOW ? Number(env.TEST_NOW) : undefined)
  Date.now = now === undefined ? systemNow : () => now
}

export default {
  async fetch(request: Request, env: any) {
    const path = new URL(request.url).pathname
    // This entry point is bundled only by the test harness. Advance its existing
    // controlled clock without restarting the Worker and reopening D1.
    if (path === '/__test/clock' && request.method === 'POST') {
      const value = await request.json()
      if (typeof value !== 'number' || !Number.isFinite(value)) return new Response(null, { status: 400 })
      testNow = value
      return new Response(null, { status: 204 })
    }
    useTestClock(env)
    if (path.startsWith('/test-assets/') && env.TEST_BROWSER_ASSETS) return env.TEST_BROWSER_ASSETS.fetch(request)
    if (path === '/api/rer/business-settings') return (await businessSettings(env).handle(request))!
    if (path === '/mcp' || path === '/api/rer/agent-policy' || path === '/api/rer/agent-decisions' || path.startsWith('/agents/api/')) {
      return (await (await locketAgentDoor(env)).handle(request))!
    }
    return (await locketResponse(request, env)) ?? (await authResponse(request, env)) ?? new Response('Not found', { status: 404 })
  },
  async scheduled(controller: ScheduledController, env: any) {
    useTestClock(env)
    await runPdfRenditions(env,controller.scheduledTime)
    await runExecutionRetrievals(env,controller.scheduledTime)
    if(controller.cron==='* * * * *') {
      await runLifecycleWebhooks(env,controller.scheduledTime)
      return
    }
    await runConnectionExpiry(env,controller.scheduledTime)
    await runRenewalLifecycle(env,controller.scheduledTime)
    await runRenewalCalendars(env,controller.scheduledTime)
    await runRemediation(env,controller.scheduledTime)
    await runRuleReminders(env, controller.scheduledTime)
    await runQueueEscalations(env, controller.scheduledTime)
    await runApprovalReminders(env, controller.scheduledTime)
    await runDeadlineReminders(env, controller.scheduledTime)
    await runRenewalBriefs(env, controller.scheduledTime)
    await runRetentionReminders(env, controller.scheduledTime)
    await runApprovalChannels(env, controller.scheduledTime)
    await runNotifications(env, controller.scheduledTime)
    await runNoticeAgent(env, controller.scheduledTime)
    await runReports(env, controller.scheduledTime)
    await runOutcomeReports(env, controller.scheduledTime)
  },
}
