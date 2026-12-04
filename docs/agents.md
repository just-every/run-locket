Generated from `agent-surface.json` by `node scripts/agent-docs.mjs`.

## Connect

Use `/mcp` on your Locket installation to connect the contract operations clerk.
An unauthenticated request returns HTTP 401 and a Bearer challenge pointing to `/.well-known/oauth-protected-resource/mcp`.
With a scoped Business token, call `tools/list` to discover the tools available to the current sponsor.
Calls also require the sponsor’s native permissions and the Business policy’s approval for the action.

## Tools

| Tool | Scope | Access | Possible policy classes | Contract |
| --- | --- | --- | --- | --- |
| `locket.events.list` | `events:read` | Read | standard | BASE-AGENT-010 |
| `locket.requests.create` | `locket:write` | Write | standard, sensitive | INTAKE-001, SEC-001, SEC-002 |
| `locket.requests.update` | `locket:write` | Write | standard, sensitive | INTAKE-001, SEC-001, SEC-002 |
| `locket.agreements.read` | `locket:read` | Read | standard, sensitive | ACCESS-001 |
| `locket.repo.search_and_structured_filters` | `locket:read` | Read | standard, sensitive | REPO-006 |
| `locket.proposals.prepare` | `locket:write` | Write | standard, sensitive | PROPOSE-001 |
| `locket.access.update` | `locket:access` | Write | access, sensitive | ACCESS-001 |
| `locket.people.update` | `locket:people` | Write | access | ROLE-001 |
| `locket.people.list` | `locket:read` | Read | standard, sensitive | ROLE-001 |
| `locket.records.count` | `locket:read` | Read | standard | ACCESS-001 |

## Resource templates

- `locket://agreements/{id}`
- `locket://versions/{id}`
- `locket://approvals/{id}`

See the [company agent API](https://github.com/just-every/run-locket/blob/main/API.md#company-agent-door) for request shapes and native safeguards.
