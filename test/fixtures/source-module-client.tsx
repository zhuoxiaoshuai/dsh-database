
import { mockDescriptor } from './source-module-host.ts'

export const mockClientModule = {
  id: 'mock-source', descriptor: mockDescriptor,
  logo: { viewBox: '0 0 1 1', artwork: null },
  connection: { id: 'mock-source', createInput: () => ({}), showCredentials: () => false, fields: () => null },
  history: { id: 'mock-source', renderText: record => record.title, resultEnvelope: (_record, payload) => ({ sourceId: 'mock-source', kind: 'mock', status: 'succeeded', truncated: false, payload }), renderResult: envelope => <p>{envelope.payload?.value}</p> },
}

const Editor = ({ value, disabled, onChange, onRun }) => <textarea aria-label="模拟源操作" disabled={disabled} value={value}
  onChange={event => onChange(event.target.value)} onKeyDown={event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      onRun(value)
    }
  }} />
const Result = ({ result }) => result ? <p>{result.value}</p> : null

export function mockCommandConfig(host, connection) {
  return {
    sourceName: '模拟源',
    initialQuery: 'READ item',
    Editor,
    Result,
    runText: (text, signal) => host.executeText(connection, text, {}, signal),
  }
}
