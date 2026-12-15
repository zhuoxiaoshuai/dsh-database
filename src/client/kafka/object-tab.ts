/** Kafka 对象页签的统一构造：列表双击与左树点击必须生成同一个 id，避免复用失效。 */
export type KafkaObjectKind = 'topic' | 'group'

export function kafkaObjectTab(connectionId: string, kind: KafkaObjectKind, name: string): {
  id: string
  kind: 'object'
  ownerConnectionId: string
  schema: string
  name: string
  objectKind: KafkaObjectKind
} {
  const scope = kind === 'group' ? 'groups' : 'topics'
  return {
    id: `object:${connectionId}:${scope}:${kind}:${name}`,
    kind: 'object',
    ownerConnectionId: connectionId,
    schema: scope,
    name,
    objectKind: kind,
  }
}
