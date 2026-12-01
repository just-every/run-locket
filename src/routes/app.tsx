import { createFileRoute } from '@tanstack/react-router'
import { HydrationUnit } from '../base/hydration/unit'
import branding from '../branding.json'
import { LocketApp } from '../ui/app'

export const Route = createFileRoute('/app')({
  head: () => ({ meta: [{ title: `${branding.name} — agreements` }] }),
  component: () => <HydrationUnit><LocketApp /></HydrationUnit>,
})
