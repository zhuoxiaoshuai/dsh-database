import { supportedAllDataSources } from '../../shared/data-sources/registry.ts'
import { mysqlModule } from './mysql.tsx'
import { oceanbaseMysqlModule } from './oceanbase-mysql.tsx'
import { oceanbaseOracleModule } from './oceanbase-oracle.tsx'
import { oracleModule } from './oracle.tsx'
import { sqliteModule } from './sqlite.tsx'
import { sqlserverModule } from './sqlserver.tsx'
import { postgresqlModule } from './postgresql.tsx'
import { redisModule } from './redis.tsx'
import { kafkaModule } from './kafka.tsx'
import { nacosModule } from './nacos.tsx'
import { createClientModuleRegistry } from './registry-core.ts'

export const clientModules = createClientModuleRegistry([mysqlModule, oceanbaseMysqlModule, oracleModule, oceanbaseOracleModule, sqliteModule, sqlserverModule, postgresqlModule, redisModule, kafkaModule, nacosModule], supportedAllDataSources)
