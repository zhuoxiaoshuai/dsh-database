import {KnowledgeService} from '../../src/host/knowledge-service.ts'
export async function dispatchTemplate(store, body) {
 return new KnowledgeService(store).dispatch(body.dialect || 'mysql', body.connectionId || 'a', body)
}
