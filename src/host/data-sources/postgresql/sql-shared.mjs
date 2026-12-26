/** PostgreSQL 标识符引号：双引号包裹，内部双引号成对转义；未加引号的标识符由数据库折叠为小写。 */
export function postgresQuote(value) {
  return '"' + String(value).replaceAll('"', '""') + '"'
}
