import { demoSockets } from './src/modules/demo/vite.mjs'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { archiveOutputGuard } from '@runeditrun/rer/archive-output'
import { seedIcons } from '@runeditrun/rer/seed-icons'
import { startWordPdfServer } from './scripts/word-pdf-server'

// Only `vite dev` loads the local-only entry and the checkout's dev key; a build
// keeps src/server.ts and never sees either (rer build checks its output).
const local = (name: string) => process.env[name] ? { [name]: process.env[name] } : {}
const serve = { main: './src/server.dev.ts', vars: { ...local('RER_DEMO'), ...local('RER_DEMO_EXPIRES'), ...local('RER_DEV_ORIGIN'), ...local('RER_DEV_KEY'), ...local('RER_DEV_IDENTITY'), ...local('RER_MODELS_SERVICE'), ...local('RER_MODELS_KEY') } }

// `vite dev` serves only the folders the app is built from (and what they
// import, plus the public run site declaration its identity reads), never the rest of the checkout: not rer's private folders (the dev
// key, installer state), export archives, settings or local data.
const server = { fs: { allow: ['src', 'public', 'node_modules', 'deploy-site.json'], deny: ['**/.rer/**', '**/.seed/**', '**/exports/**', '**/*.rer'] } }

export default defineConfig(async ({ command, isPreview }) => {
  const dev = command === 'serve' && !isPreview
  const wordPdf = dev && process.env.RER_DEMO !== '1' ? await startWordPdfServer() : null
  const config = dev ? { ...serve, vars: { ...serve.vars, ...wordPdf?.vars } }
    : process.env.RER_DEV_ORIGIN ? { vars: local('RER_DEV_ORIGIN') } : undefined
  return { server, plugins: [demoSockets(), seedIcons(), wordPdf?.plugin, cloudflare({ inspectorPort: false, viteEnvironment: { name: 'ssr' }, persistState: { path: process.env.RER_STATE_DIR ?? '.wrangler/state' }, config }), tanstackStart(), react(), archiveOutputGuard()] }
})
