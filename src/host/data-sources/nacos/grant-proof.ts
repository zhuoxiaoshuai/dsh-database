/**
 * Nacos AI 写入的一次性授权凭证：人工授权后由 Host 签发，只绑定本次目标与变更，消费一次即失效。
 * 模型输入无法伪造：AI 入口会剥离所有内部字段，凭证只由 runNacosAiOperation 在授权通过后注入。
 */
import { createHash, randomBytes } from 'node:crypto'

const TTL_MS = 300_000
const MAX_PROOFS = 64

export type NacosGrantProofInput = {
  owner: string
  connectionId: string
  generation: string
  action: 'nacos-write' | 'nacos-instance-write'
  /** 配置写为 previewToken 的 sha256；实例写为规范化实例目标的 sha256。 */
  targetKey: string
}

type StoredProof = NacosGrantProofInput & { expiresAt: number }

const proofs = new Map<string, StoredProof>()

function prune(now = Date.now()): void {
  for (const [token, proof] of proofs) {
    if (proof.expiresAt <= now) proofs.delete(token)
  }
  while (proofs.size >= MAX_PROOFS) {
    const oldest = proofs.keys().next().value
    if (oldest === undefined) break
    proofs.delete(oldest)
  }
}

export function nacosGrantTargetKey(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function issueNacosGrantProof(input: NacosGrantProofInput): string {
  prune()
  const token = randomBytes(24).toString('base64url')
  proofs.set(token, { ...input, expiresAt: Date.now() + TTL_MS })
  return token
}

export function consumeNacosGrantProof(token: unknown, expected: NacosGrantProofInput): boolean {
  if (typeof token !== 'string' || !token) return false
  const now = Date.now()
  prune(now)
  const proof = proofs.get(token)
  if (!proof || proof.expiresAt <= now) return false
  if (proof.owner !== expected.owner || proof.connectionId !== expected.connectionId
    || proof.generation !== expected.generation || proof.action !== expected.action
    || proof.targetKey !== expected.targetKey) return false
  proofs.delete(token)
  return true
}

/** 仅测试隔离用：清空凭证。 */
export function clearNacosGrantProofs(): void {
  proofs.clear()
}