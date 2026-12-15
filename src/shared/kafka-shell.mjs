/**
 * Kafka 官方 CLI 脚本生成：纯函数、无 DOM / Node 依赖，浏览器与 node 测试共用。
 * 只生成命令文本，不读取也不导出任何密码；连接凭据仅以占位符形式出现在 client.properties 模板里。
 */

const CLIENT_CONFIG_NOTE = '连接启用了 TLS / SASL：需要把 client.properties 放在执行目录（模板见导出弹窗）。'
const CONSOLE_CONSUMER = 'kafka-console-consumer.sh'
const CONSOLE_PRODUCER = 'kafka-console-producer.sh'
const TOPICS_TOOL = 'kafka-topics.sh'
const CONFIG_TOOL = 'kafka-configs.sh'
const GROUPS_TOOL = 'kafka-consumer-groups.sh'

/** POSIX 单引号转义：' → '\'' */
export function shellQuote(text) {
  return `'${String(text).replace(/'/g, `'\\''`)}'`
}

function brokerList(profile) {
  const brokers = Array.isArray(profile?.brokers) ? profile.brokers : []
  return brokers.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim())
}

export function kafkaSecure(profile) {
  return profile?.tls === true || !!(profile?.saslMechanism && profile.saslMechanism !== 'none')
}

/** 从已保存的连接设置里提取生成脚本所需的连接参数（不含密码）。 */
export function kafkaShellProfile(settings) {
  const source = settings && typeof settings === 'object' ? settings : {}
  return {
    brokers: Array.isArray(source.brokers) ? source.brokers.filter(item => typeof item === 'string') : [],
    tls: source.tls === true,
    saslMechanism: typeof source.saslMechanism === 'string' ? source.saslMechanism : 'none',
    username: typeof source.username === 'string' ? source.username : '',
  }
}

/** client.properties 模板：密码一律用占位符，绝不导出真实凭据。 */
export function kafkaClientProperties(profile) {
  if (!kafkaSecure(profile)) return ''
  const mechanism = profile?.saslMechanism && profile.saslMechanism !== 'none' ? profile.saslMechanism : ''
  const protocol = profile?.tls === true ? (mechanism ? 'SASL_SSL' : 'SSL') : 'SASL_PLAINTEXT'
  const lines = ['# client.properties —— 密码请自行填写，本工具不会写入真实凭据', `security.protocol=${protocol}`]
  if (mechanism) {
    const user = profile?.username || 'USER'
    lines.push(`sasl.mechanism=${mechanism === 'plain' ? 'PLAIN' : mechanism.toUpperCase()}`)
    lines.push(mechanism === 'plain'
      ? `sasl.jaas.config=org.apache.kafka.common.security.plain.PlainLoginModule required username="${user}" password="PASSWORD";`
      : `sasl.jaas.config=org.apache.kafka.common.security.scram.ScramLoginModule required username="${user}" password="PASSWORD";`)
  }
  if (profile?.tls === true) {
    lines.push('ssl.truststore.location=/path/to/truststore.jks', 'ssl.truststore.password=CHANGEIT')
  }
  return lines.join('\n')
}

function binaryNote(value, label) {
  return value && typeof value === 'object' && typeof value.base64 === 'string'
    ? `${label} 为二进制（base64 原始字节），官方 CLI 无法直接写入，请在应用侧或专用客户端执行。` : ''
}

function consumerOffset(operation) {
  if (operation.from === 'beginning') return 'earliest'
  if (operation.from === 'latest') return 'latest'
  return String(operation.offset ?? '0')
}

function produceScript(kind, operation, notes, run) {
  const messages = kind === 'produce-batch' ? (Array.isArray(operation.messages) ? operation.messages : []) : [operation]
  const problems = []
  let unsupported = ''
  for (const [index, message] of messages.entries()) {
    const label = kind === 'produce-batch' ? `第 ${index + 1} 条消息` : '消息'
    const binary = binaryNote(message?.value, `${label} Value`) || binaryNote(message?.key, `${label} Key`)
    if (binary) {
      problems.push(binary)
      unsupported ||= binary
    }
    if (message?.headers && Object.keys(message.headers).length) problems.push(`${label} 含 Headers：kafka-console-producer.sh 不支持写入 Headers。`)
    if (message?.partition !== undefined) problems.push(`${label} 指定了分区：console-producer 不能按分区直发，需应用侧分区器。`)
  }
  if (problems.length) notes.push(...new Set(problems))
  if (unsupported) return { body: '', unsupported }
  const withKey = messages.some(message => message?.key !== undefined)
  const parseKey = withKey ? ['--property', 'parse.key=true', '--property', "key.separator=$'\\t'"] : []
  if (kind === 'produce-batch') {
    const prints = messages.map(message => withKey && message?.key !== undefined
      ? `printf '%s\\t%s\\n' ${shellQuote(message.key)} ${shellQuote(message.value ?? '')}`
      : `printf '%s\\n' ${shellQuote(message.value ?? '')}`)
    return { body: `{ ${prints.join('; ')}; } | ${run(CONSOLE_PRODUCER, parseKey)}`, unsupported: '' }
  }
  const payload = withKey
    ? `printf '%s\\t%s\\n' ${shellQuote(operation.key ?? '')} ${shellQuote(operation.value ?? '')}`
    : `printf '%s' ${shellQuote(operation.value ?? '')}`
  return { body: `${payload} | ${run(CONSOLE_PRODUCER, parseKey)}`, unsupported: '' }
}

/**
 * 输出一条可直接粘贴执行的 Kafka 官方 CLI 命令：Broker 与 client.properties 全部内联，
 * 不生成 shebang、KAFKA_HOME / BOOTSTRAP 变量或 set -euo pipefail 之类的脚本骨架。
 * @param {Record<string, any>} operation parseKafkaCommand 的输出
 * @param {{brokers?: string[], tls?: boolean, saslMechanism?: string, username?: string}} profile
 * @returns {{script: string, notes: string[], unsupported?: string}}
 */
export function formatKafkaShell(operation, profile = {}) {
  if (!operation || typeof operation !== 'object') throw new Error('Kafka 操作无效。')
  const brokers = brokerList(profile)
  if (!brokers.length) throw new Error('缺少 Broker 地址，无法生成服务器命令。')
  const secure = kafkaSecure(profile)
  const notes = []
  if (secure) notes.push(CLIENT_CONFIG_NOTE)
  const base = ['--bootstrap-server', shellQuote(brokers.join(',')), ...(secure ? ['--command-config', 'client.properties'] : [])]
  const run = (tool, parts = [], tail = '') => [tool, ...base, ...parts, tail].filter(Boolean).join(' ')
  const topic = () => shellQuote(operation.topic ?? '')
  const group = () => shellQuote(operation.groupId ?? '')
  const kind = operation.kind
  let body = ''
  let unsupported = ''
  if (kind === 'peek') {
    body = run(CONSOLE_CONSUMER, ['--topic', topic(), '--partition', String(operation.partition ?? 0), '--offset', consumerOffset(operation),
      '--max-messages', String(operation.limit ?? 20), '--timeout-ms', '10000',
      '--property', 'print.partition=true', '--property', 'print.offset=true', '--property', 'print.key=true'])
    notes.push('--timeout-ms 到期且没有新消息时会以非零码退出，属正常结束；需要更长等待请自行调大该值。')
  } else if (kind === 'describe') {
    body = run(TOPICS_TOOL, ['--describe', '--topic', topic()])
  } else if (kind === 'topics') {
    body = `${run(TOPICS_TOOL, ['--list'])}${operation.search ? ` | grep -F ${shellQuote(operation.search)}` : ''}`
  } else if (kind === 'topic-config') {
    body = run(CONFIG_TOOL, ['--describe', '--entity-type', 'topics', '--entity-name', topic()])
  } else if (kind === 'topic-groups') {
    body = `${run(GROUPS_TOOL, ['--all-groups', '--describe'])} | awk -v topic=${shellQuote(operation.topic ?? '')} 'NR==1 || $2==topic'`
    notes.push('--all-groups 需要 Kafka ≥ 2.4；更早版本请先 --list 再逐个 --describe --group。')
  } else if (kind === 'groups') {
    body = run(GROUPS_TOOL, ['--list'])
  } else if (kind === 'group') {
    body = run(GROUPS_TOOL, ['--describe', '--group', group(), '--members', '--verbose'])
    notes.push('--members --verbose 需要 Kafka ≥ 2.5，用于查看成员各自持有的分区。')
  } else if (kind === 'group-topics') {
    body = `${run(GROUPS_TOOL, ['--describe', '--group', group()])} | awk 'NR>1 && $2!="" {print $2}' | sort -u`
    notes.push('CLI 按分区展开输出，这里用 awk + sort -u 收敛成 Topic 列表。')
  } else if (kind === 'group-topic') {
    body = `${run(GROUPS_TOOL, ['--describe', '--group', group()])} | awk -v topic=${shellQuote(operation.topic ?? '')} 'NR==1 || $2==topic'`
  } else if (kind === 'time-offsets') {
    body = run('kafka-get-offsets.sh', ['--topic', topic(), '--time', String(operation.timestamp ?? 0)])
    notes.push('kafka-get-offsets.sh 需要 Kafka ≥ 3.5；更早版本用 kafka-run-class.sh kafka.tools.GetOffsetShell --broker-list "$BOOTSTRAP" --topic ... --time ...。')
  } else if (kind === 'create-topic') {
    body = run(TOPICS_TOOL, ['--create', '--topic', topic(), '--partitions', String(operation.partitions ?? 1),
      '--replication-factor', String(operation.replicationFactor ?? 1), '--config', `cleanup.policy=${operation.cleanupPolicy ?? 'delete'}`])
  } else if (kind === 'create-partitions') {
    body = run(TOPICS_TOOL, ['--alter', '--topic', topic(), '--partitions', String(operation.partitions ?? 1)])
    notes.push('Kafka 只能增分区、不能减；--partitions 是扩容后的目标总数。')
  } else if (kind === 'delete-topic') {
    body = run(TOPICS_TOOL, ['--delete', '--topic', topic()])
    notes.push('删除 Topic 不可恢复；是否真正删除还取决于 Broker 的 delete.topic.enable。')
  } else if (kind === 'create-acls') {
    const allowed = operation.permission !== 'deny'
    const parts = ['--add', allowed ? '--allow-principal' : '--deny-principal', shellQuote(operation.principal)]
    if (operation.host && operation.host !== '*') parts.push(allowed ? '--allow-host' : '--deny-host', shellQuote(operation.host))
    for (const name of operation.operations || []) {
      parts.push('--operation', name === 'all' ? 'All' : `${String(name)[0].toUpperCase()}${String(name).slice(1)}`)
    }
    parts.push('--topic', topic())
    body = run('kafka-acls.sh', parts)
    notes.push('ACL 生效依赖 Broker 的 authorizer.class.name 配置；写入前建议先用 --list --topic 核对现有授权。')
  } else if (kind === 'produce' || kind === 'produce-batch') {
    const produced = produceScript(kind, operation, notes, run)
    body = produced.body
    if (produced.unsupported) unsupported = produced.unsupported
  } else if (kind === 'tombstone') {
    unsupported = 'TOMBSTONE 需要写入 null value，kafka-console-producer.sh 无法表达；请改用应用侧客户端或 kcat 等支持 null value 的工具。'
  } else if (kind === 'set-group-offsets') {
    const targets = operation.offsets && typeof operation.offsets === 'object' ? operation.offsets : {}
    const partitions = Array.isArray(operation.partitions) ? operation.partitions : Object.keys(targets).map(Number)
    const lines = []
    if (operation.timestamp !== undefined) {
      lines.push(run(GROUPS_TOOL, ['--group', group(), '--topic', topic(),
        ...(partitions.length ? ['--partitions', partitions.join(',')] : []),
        '--reset-offsets', '--to-datetime', new Date(Number(operation.timestamp)).toISOString(), '--execute']))
    } else {
      for (const [partition, offset] of Object.entries(targets)) {
        lines.push(run(GROUPS_TOOL, ['--group', group(), '--topic', topic(),
          '--partitions', String(partition), '--reset-offsets', '--to-offset', String(offset), '--execute']))
      }
    }
    body = lines.length ? lines.join('\n') : run(GROUPS_TOOL, ['--describe', '--group', group()])
    notes.push('先把 --execute 换成 --dry-run 核对目标；重置位点属于危险操作，需确认消费组无运行成员。')
  } else if (kind === 'scan') {
    unsupported = 'SCAN 的跨分区有界扫描是本工具的组合能力，官方 CLI 没有等价命令；可对每个分区分别执行 kafka-console-consumer.sh 后自行过滤。'
  } else {
    unsupported = `暂不支持把 ${String(kind)} 导出为服务器命令。`
  }
  const chunks = []
  if (unsupported) chunks.push(`# ${unsupported}`)
  if (body) chunks.push(body)
  return { script: `${chunks.join('\n')}\n`, notes, ...(unsupported ? { unsupported } : {}) }
}
