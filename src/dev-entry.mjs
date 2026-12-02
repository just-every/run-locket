import { devGate, DEV_KEY_PATH } from './modules/operator-auth/dev-gate.mjs'
import { managedInstallation } from './modules/operator-auth/dev/index.mjs'

// The public hand-off serves the same exchange script without querying the
// team. Keep the membership-dependent guidance behind the checkout-wide gate.
export async function publicDevEntry(request, env, authConfig) {
  if (!['GET', 'HEAD'].includes(request.method) || new URL(request.url).pathname !== DEV_KEY_PATH
    || managedInstallation(env)) return null
  const gate = devGate({ key: env.RER_DEV_KEY, origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true' })
  if (!gate || await gate.admits(request)) return null
  return gate.exchange(request, authConfig(env).branding)
}
