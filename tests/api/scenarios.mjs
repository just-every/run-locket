// Group related checks while giving each its own fixture teardown and failure.
export async function exerciseScenarios(context, scenarios) {
  const failures = []
  for (const [name, run] of scenarios) {
    const teardown = []
    try {
      await run({ after: callback => teardown.push(callback) })
    } catch (error) {
      context.diagnostic(`${name}
${error?.stack ?? error}`)
      failures.push(new Error(name, { cause: error }))
    } finally {
      for (const dispose of teardown.reverse()) {
        try {
          await dispose()
        } catch (error) {
          context.diagnostic(`${name} (teardown)
${error?.stack ?? error}`)
          failures.push(new Error(`${name} (teardown)`, { cause: error }))
        }
      }
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Scenario checks failed')
}
