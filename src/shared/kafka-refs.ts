/** Kafka 组-主题引用键：客户端与 Host 唯一构造入口，解析仍由 Host explorer 负责。 */
export function groupTopicRef(groupId: string, topic: string): string {
  return `gtopic:${encodeURIComponent(groupId)}:${encodeURIComponent(topic)}`
}
