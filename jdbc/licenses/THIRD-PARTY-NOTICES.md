# JDBC bridge dependencies

- OceanBase Connector/J (`com.oceanbase:oceanbase-client:2.4.11`), LGPL-2.1, upstream https://github.com/oceanbase/obconnector-j . The unmodified driver is distributed separately as `oceanbase-client-2.4.11.jar`; corresponding published sources are included in `oceanbase-client-2.4.11-sources.jar`. A user can replace the separate driver JAR with a compatible modified version. It is not shaded into the bridge.
- Gson (`com.google.code.gson:gson:2.11.0`), Apache-2.0, upstream https://github.com/google/gson . Included in the bridge JAR.
- Error Prone annotations (`com.google.errorprone:error_prone_annotations:2.27.0`), Apache-2.0, upstream https://github.com/google/error-prone . Included in the bridge JAR.

The accompanying LGPL-2.1 and Apache-2.0 texts apply to these dependencies. The DSH bridge source is part of this repository, under its root LICENSE. Building a modified bridge requires Java and Maven; see `jdbc/pom.xml` and `scripts/build-ob-jdbc.mjs`.
