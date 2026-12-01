import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { operatorInstaller, developmentTarget, previewTarget } from '@runeditrun/rer/operator-installer';
import { selectLocalState } from '@runeditrun/rer/local/state';
import { commandAdapter as createCommandAdapter } from '@runeditrun/rer/adapter';
import { ownerDeploy } from '@runeditrun/rer/deploy';
import { localPortability } from '@runeditrun/rer/portability';
import * as model from './ui/seed.mjs';
import { saveProductSecrets } from './product-secrets.mjs';
import archivePolicy from './archive-policy.mjs';
import { updatingDeploy } from './update.mjs';
import { exportHosted } from './hosted-archive.mjs';
import { refuse } from '@runeditrun/rer/errors';

export { selectLocalState };
const lifecycle = operatorInstaller({
 database: 'contracts-locket', features: model.features,
 async prepare({ root, input, store }) {
  await saveProductSecrets({ root, input, store });
  // export and import run prepare without answers; the saved branding stays.
  if (input.APP_NAME === undefined && input.PRIMARY_COLOR === undefined) return;
  await store.step('Saving application branding');
  const path = join(root, 'src/branding.json');
  const branding = JSON.parse(await readFile(path, 'utf8'));
  branding.name = input.APP_NAME ?? branding.name;
  branding.primaryColor = input.PRIMARY_COLOR ?? branding.primaryColor;
  await writeFile(path, JSON.stringify(branding, null, 2) + '\n');
 },
});
export const adapter = lifecycle;
export const { install } = lifecycle;
const portable = localPortability({database:'contracts-locket',policy:archivePolicy,transient:['local runtime caches and logs']});
export const commandAdapter = createCommandAdapter(lifecycle, {
 dev: developmentTarget, preview: previewTarget, verify: ['pnpm', ['run', 'verify:app']], deploy: updatingDeploy(ownerDeploy('deploy.json', lifecycle)),
 portability: {...portable,remote:true,
  export: async context => context.target === 'remote' ? (await exportHosted({...context,environment:'production'})).receipt : portable.export(context),
  import: context => { if (context.target === 'remote') throw refuse('Hosted restore is unsupported. Restore the verified archive into an empty local installation.'); return portable.import(context); },
 },
 mailOffSignIn: 'rer signin',
 setup: { manifestFile: 'rer-setup.json' }, browserModule: 'scripts/installer/ui/seed.mjs',
 // The public run site (run-locket.com): the homepage, /run and the docs, built by `rer build --site`.
 site: { entry: 'src/site/pages.tsx', output: 'dist/site', declaration: 'deploy-site.json', config: 'vite.site.config.ts' },
 // Local dev identity: the local-only Worker entry, the build output rer build
 // scans for the dev layer, and the kept end-to-end email-link test.
 devIdentity: { entry: 'src/server.dev.ts', output: ['dist'], emailLinkTest: 'tests/email-link.mjs' },
 localOnlyKeys: ['RER_DEV_ORIGIN', 'RER_DEV_IDENTITY'],
 product: model.product.name, input: { names: { email: 'OWNER_EMAIL', name: 'displayName' }, async defaults(root) { const branding = JSON.parse(await readFile(join(root, 'src/branding.json'), 'utf8')); return { APP_NAME: branding.name, PRIMARY_COLOR: branding.primaryColor }; } },
});
