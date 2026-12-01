/** One parser session per call; diagnostics never write to the process console. */
async function oracleParser(sql) {
  const { CharStream, CommonTokenStream } = await import('antlr4')
  const { PlSqlLexer, PlSqlParser } = await import('@griffithswaite/ts-plsql-parser')
  const lexer = new PlSqlLexer(new CharStream(sql)), tokens = new CommonTokenStream(lexer), parser = new PlSqlParser(tokens)
  let invalid = false
  // 只留第一条语法错误：给用户定位用，不往外抛 ANTLR 的整段诊断。
  let firstError
  const listener = {
    syntaxError(_recognizer, _offending, line, column, message) {
      invalid = true
      firstError ||= { line, column, message: String(message ?? '') }
    },
    reportAmbiguity() {}, reportAttemptingFullContext() {}, reportContextSensitivity() {},
  }
  lexer.removeErrorListeners(); lexer.addErrorListener(listener); parser.removeErrorListeners(); parser.addErrorListener(listener)
  return { parser, invalid: () => invalid, error: () => firstError }
}

export async function parseOracleScript(sql) {
  const { parser, invalid, error } = await oracleParser(sql)
  const root = parser.sql_script(), units = root.unit_statement_list()
  return { root, units, invalid: invalid(), error: error() }
}

export async function oracleUnitEnd(sql) {
  const { parser, invalid } = await oracleParser(sql)
  const unit = parser.unit_statement()
  const next = parser.getCurrentToken()
  if (invalid() || !unit.stop || (next.type !== -1 && next.text !== ';')) return
  return unit.stop.stop + 1
}
