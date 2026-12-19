export const mysqlQuote = value => '`' + String(value).replaceAll('`', '``') + '`'
