import type { Bindings } from './auth.server'
import type { AuthConfig } from './modules/operator-auth/index.mjs'

export function publicDevEntry(request: Request, env: Bindings, authConfig: (env: Bindings) => AuthConfig): Promise<Response | null>
