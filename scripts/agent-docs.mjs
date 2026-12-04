import { readFile, writeFile } from 'node:fs/promises'

const source = new URL('../agent-surface.json', import.meta.url)
const target = new URL('../docs/agents.md', import.meta.url)
const { specialist, tools, resources } = JSON.parse(await readFile(source, 'utf8'))
const code = value => '\`' + value + '\`'
const lines = [
  'Generated from `agent-surface.json` by `node scripts/agent-docs.mjs`.',
  '',
  '## Connect',
  '',
  `Use \`/mcp\` on your Locket installation to connect the ${specialist}.`,
  'An unauthenticated request returns HTTP 401 and a Bearer challenge pointing to `/.well-known/oauth-protected-resource/mcp`.',
  'With a scoped Business token, call `tools/list` to discover the tools available to the current sponsor.',
  'Calls also require the sponsor’s native permissions and the Business policy’s approval for the action.',
  '',
  '## Tools',
  '',
  '| Tool | Scope | Access | Possible policy classes | Contract |',
  '| --- | --- | --- | --- | --- |',
  ...tools.map(({ name, scope, readOnly, classes, clauses }) =>
    `| ${code(name)} | ${code(scope)} | ${readOnly ? 'Read' : 'Write'} | ${classes.join(', ')} | ${clauses.join(', ')} |`),
  '',
  '## Resource templates',
  '',
  ...resources.map(uri => `- ${code(uri)}`),
  '',
  'See the [company agent API](https://github.com/just-every/run-locket/blob/main/API.md#company-agent-door) for request shapes and native safeguards.',
  '',
]
const markdown = lines.join('\n')
if (process.argv[2] === '--check') {
  if (await readFile(target, 'utf8') !== markdown) throw Error('Rebuild docs/agents.md with node scripts/agent-docs.mjs')
} else {
  await writeFile(target, markdown)
}
