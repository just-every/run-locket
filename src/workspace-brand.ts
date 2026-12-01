import branding from './branding.json'
import { ink } from './base/theme-frame'

export const workspaceBrand: {
  name: string
  primaryColor: string
  emptyAgreementsMessage?: string
} = branding

const defaultColor = '#8e0f34'
const color = workspaceBrand.primaryColor
export const workspaceAccent = /^#[0-9a-f]{6}$/i.test(color) && color.toLowerCase() !== defaultColor
  ? { '--lk-brand-color': color, '--lk-brand-ink': ink(color) }
  : undefined
