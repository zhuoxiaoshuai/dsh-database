import { registerAiTools } from '../ai-tools.ts'

/** All SQL dialects share the SQL tool group. */
export const sqlAi = Object.freeze({ key: 'sql', register: registerAiTools })
