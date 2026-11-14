import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

/** Test bundle registrations plus explicit mock AI scope; production source files stay unchanged. */
export function sourceFixtureRegistrations() {
  const host = JSON.stringify(resolve('test/fixtures/source-module-host.ts'))
  const client = JSON.stringify(resolve('test/fixtures/source-module-client.tsx'))
  const edits = [
    // The production AI gate supports the shipped source families only. The
    // isolated seventh-source fixture declares its one scope without bypassing
    // the actual approval, target, generation, revision or dispatch checks.
    ['src/host/ai-tool-registration.ts', '',
      "!['sql','redis','kafka','nacos'].includes(route.family)",
      "!['sql','redis','kafka','nacos','mock-source'].includes(route.family)"],
    ['src/shared/data-sources/registry.ts', `import { mockDescriptor } from ${host}\n`, 'mysqlSource, oracleSource, oceanbaseOracleSource, redisSource, kafkaSource, nacosSource,', 'mysqlSource, oracleSource, oceanbaseOracleSource, redisSource, kafkaSource, nacosSource, mockDescriptor,', "['mysql', 'oracle', 'oceanbase-oracle', 'redis', 'kafka', 'nacos']", "['mysql', 'oracle', 'oceanbase-oracle', 'redis', 'kafka', 'nacos', 'mock-source']"],
    ['src/host/data-sources/modules.ts', `import { mockHostModule } from ${host}\n`, '[mysqlModule, oracleModule, oceanbaseOracleModule, redisModule, kafkaModule, nacosModule]', '[mysqlModule, oracleModule, oceanbaseOracleModule, redisModule, kafkaModule, nacosModule, mockHostModule]'],
    ['src/host/knowledge-policy-registry.ts', `import { mockPolicy } from ${host}\n`, '[redisKnowledgePolicy, kafkaKnowledgePolicy]', '[redisKnowledgePolicy, kafkaKnowledgePolicy, mockPolicy]', "['redis' as DataSourceId, 'kafka' as DataSourceId]", "['redis' as DataSourceId, 'kafka' as DataSourceId, 'mock-source']"],
    ['src/client/data-sources/registry.ts', `import { mockClientModule } from ${client}\n`, '[mysqlModule, oracleModule, oceanbaseOracleModule, redisModule, kafkaModule, nacosModule]', '[mysqlModule, oracleModule, oceanbaseOracleModule, redisModule, kafkaModule, nacosModule, mockClientModule]'],
  ]
  return { name: 'test-only-static-source', setup(build) {
    build.onLoad({ filter: /(?:registry|modules|knowledge-policy-registry|ai-tool-registration)\.(?:ts|mjs)$/ }, async args => {
      const edit = edits.find(item => resolve(item[0]) === args.path)
      if (!edit) return
      let contents = await readFile(args.path, 'utf8')
      for (let i = 2; i < edit.length; i += 2) {
        assert.equal(contents.split(edit[i]).length, 2, `Test registration changed: ${edit[0]}`)
        contents = contents.replace(edit[i], edit[i + 1])
      }
      return { contents: edit[1] + contents, loader: 'ts' }
    })
  } }
}
