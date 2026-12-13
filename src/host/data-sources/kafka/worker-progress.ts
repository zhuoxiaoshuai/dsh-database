export function preserveKafkaWorkerProgress(action: string, error: Error, progress?: Record<string, unknown>): void {
  if (action === 'kafka-produce-batch' && progress?.kind === 'produce-batch') {
    Object.assign(error, { effect: 'unknown', phase: 'receipt', sourceResult: { ...progress, status: 'unknown' } })
  }
}
