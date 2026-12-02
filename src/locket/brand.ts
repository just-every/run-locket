import branding from '../branding.json'

// The installation's name, from src/branding.json (the file rer setup writes and sign-in reads).
// Staff mail and chat name the business with it; HTML bodies take the escaped form.
export const brandHtml = branding.name.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
