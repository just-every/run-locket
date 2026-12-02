import { createFileRoute } from '@tanstack/react-router'
import branding from '../branding.json'
import { HydrationUnit } from '../base/hydration/unit'
import { LocketApp } from '../ui/app'
import { workspaceBrand } from '../workspace-brand'

export const Route = createFileRoute('/app')({
  head: () => ({ meta: [{ title: `${workspaceBrand.name} — agreements` }] }),
  component: () => <HydrationUnit><LocketApp /></HydrationUnit>,
})
