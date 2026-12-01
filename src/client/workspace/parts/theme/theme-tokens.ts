export type ThemeScheme = 'light' | 'dark'
export type ThemeTokens = Record<`--db-${string}`, string>
export type WorkbenchTheme = { name: string; shared: ThemeTokens; light: ThemeTokens; dark: ThemeTokens }

/** Complete palettes live here; components consume semantic CSS variables only. */
export const workbenchThemes: Record<string, WorkbenchTheme> = {
  // 键名保留 mist-green 以兼容已保存的主题偏好；配色已按用户 2026-11-18 要求改为 remote-exec 的中性蓝灰。
  'mist-green': {
    name: '中性蓝灰（exec）',
    shared: {
      // 几何不变：控件圆角 3，面板 6，浮层/菜单 2。
      '--db-radius-control': '3px', '--db-radius-panel': '6px', '--db-radius-overlay': '2px',
      '--db-transition': '140ms', '--db-border-width': '1px',
    },
    light: {
      '--db-bg': '#F6F8FA', '--db-panel': '#FFFFFF', '--db-editor': '#FFFFFF', '--db-overlay-panel': '#FFFFFF', '--db-surface': '#FFFFFF',
      '--db-nav': '#E8EEF4', '--db-hover': '#EDF2F7', '--db-tree-sel': '#EAF1FD', '--db-row-sel': '#EAF1FD', '--db-selection': '#EAF1FD',
      '--db-text': '#283546', '--db-muted': '#5F6B78', '--db-muted-strong': '#55616F', '--db-placeholder': '#7C8896',
      '--db-line': '#D7DEE7', '--db-line-strong': '#B9C4D2', '--db-grid-line': '#CFD8E3', '--db-control-line': '#7C8B9D', '--db-accent': '#2563EB', '--db-on-accent': '#FFFFFF',
      '--db-accent-hover': '#1D4ED8', '--db-accent-active': '#1E40AF', '--db-tint': '#E6EEFC',
      '--db-ok': '#1F7A45', '--db-warn': '#9A4A08', '--db-error': '#B42318', '--db-danger': '#B42318', '--db-info': '#1A5FA8',
      '--db-ok-tint': '#E6F2EA', '--db-warn-tint': '#F7EDE1', '--db-error-tint': '#FBE9E7', '--db-info-tint': '#E7F0FA',
      '--db-on-danger': '#FFFFFF', '--db-danger-hover': '#991B1B', '--db-state-mix': '8%',
      '--db-disabled-text': '#7C8896', '--db-disabled-bg': '#EDF1F6', '--db-disabled-line': '#D5DDE7',
      '--db-shadow': '0 6px 22px #10182814', '--db-shadow-soft': '0 1px 3px #1018280A', '--db-backdrop': '#28354638',
      '--db-sql-keyword': '#1D4ED8', '--db-sql-string': '#1F7A45', '--db-sql-number': '#B45309',
      '--db-code-property': '#1A5FA8', '--db-code-comment': '#6B7785', '--db-search-match': '#FDE68A',
      '--db-diff-add': '#E6F2EA', '--db-diff-remove': '#FBE9E7', '--db-diff-add-text': '#166534', '--db-diff-remove-text': '#991B1B',
    },
    dark: {
      // 2026-11-18 深色提亮：面板与正文整体抬亮，选中底加蓝灰层次，保留 accent #6BAAFF。
      '--db-bg': '#171C24', '--db-panel': '#22272F', '--db-editor': '#1B2028', '--db-overlay-panel': '#22272F', '--db-surface': '#272D36',
      '--db-nav': '#2C323B', '--db-hover': '#343B46', '--db-tree-sel': '#2F3E56', '--db-row-sel': '#2F3E56', '--db-selection': '#2F3E56',
      '--db-text': '#FFFFFF', '--db-muted': '#D7DEE8', '--db-muted-strong': '#EEF2F7', '--db-placeholder': '#C4CEDB',
      '--db-line': '#414954', '--db-line-strong': '#616B79', '--db-grid-line': '#4B545F', '--db-control-line': '#A6B1BE', '--db-accent': '#6BAAFF', '--db-on-accent': '#131820',
      '--db-accent-hover': '#8CBEFF', '--db-accent-active': '#A9D0FF', '--db-tint': '#2A3A50',
      '--db-ok': '#7BDD8A', '--db-warn': '#F0B75E', '--db-error': '#FFB4A9', '--db-danger': '#FFB4A9', '--db-info': '#79BCF2',
      '--db-ok-tint': '#1F3A28', '--db-warn-tint': '#453821', '--db-error-tint': '#452828', '--db-info-tint': '#20344A',
      '--db-on-danger': '#2A1B1B', '--db-danger-hover': '#FFC9C0', '--db-state-mix': '14%',
      '--db-disabled-text': '#B7C1CD', '--db-disabled-bg': '#2C323B', '--db-disabled-line': '#4C5461',
      '--db-shadow': '0 6px 24px #00000040', '--db-shadow-soft': '0 1px 3px #0000002E', '--db-backdrop': '#03060B80',
      '--db-sql-keyword': '#8FC3FF', '--db-sql-string': '#8FE89C', '--db-sql-number': '#F7C56B',
      '--db-code-property': '#8AC8FF', '--db-code-comment': '#C4CEDB', '--db-search-match': '#7A6A3C',
      '--db-diff-add': '#1F3A28', '--db-diff-remove': '#452828', '--db-diff-add-text': '#A3F2AE', '--db-diff-remove-text': '#FFD0C8',
    },
  },
}

export function themeVariables(paletteId: string, scheme: ThemeScheme): ThemeTokens {
  const theme = Object.hasOwn(workbenchThemes, paletteId) ? workbenchThemes[paletteId] : workbenchThemes['mist-green']
  return { ...theme.shared, ...theme[scheme] }
}

/** Generated CSS supplies defaults for isolated previews and legacy db-dark fixtures. */
export function defaultThemeCss(): string {
  const css = (scheme: ThemeScheme) => Object.entries(themeVariables('mist-green', scheme)).map(([key, value]) => `${key}:${value}`).join(';')
  return `/* Generated from theme-tokens.ts. */\n:where(.db-workbench,.db-search-select-menu,.cm-tooltip.cm-tooltip-autocomplete){${css('light')}}\n:where(.db-workbench.db-dark,.db-search-select-menu.db-dark,.cm-tooltip.cm-tooltip-autocomplete.db-dark,body[data-ds-dark-theme] .db-workbench,body[data-ds-dark-theme] .db-search-select-menu,body[data-ds-dark-theme] .cm-tooltip.cm-tooltip-autocomplete,html.dark .db-workbench,html[data-theme=dark] .db-workbench){${css('dark')}}\n`
}
