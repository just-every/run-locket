import type { EditionIdentity } from './base/identity'
import branding from './branding.json'
import site from '../deploy-site.json'

// The public run site keeps the seed's identity across local installations.
export const siteIdentity: EditionIdentity = {
  product: 'Locket',
  deployment: 'Locket',
  purpose: '{deployment} keeps your agreements, the exact versions approved, the signed records and the notices that follow.',
  tagline: 'Keep every signed agreement, and decide each renewal before its notice deadline passes.',
  signInPath: '/signin',
  // The run site `rer deploy --site` publishes (deploy-site.json).
  runSite: `https://${site.domain}`,
  // An installed instance serves the Lobby at /.
  installedHome: 'lobby',
  theme: '/rer-theme.css',
  mark: '/brand/mark.svg',
  fonts: '/fonts/fonts.css',
  accentColor: '#8E0F34',
}

export const identity: EditionIdentity = {
  ...siteIdentity,
  product: branding.name,
  deployment: branding.name,
  accentColor: branding.primaryColor,
}
