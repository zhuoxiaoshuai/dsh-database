export type ThemeScheme = 'light' | 'dark'
export type ThemeTokens = Record<`--db-${string}`, string>
export type WorkbenchTheme = { name: string; shared: ThemeTokens; light: ThemeTokens; dark: ThemeTokens }

/** Complete palettes live here; components consume semantic CSS variables only. */
export const workbenchThemes: Record<string, WorkbenchTheme> = {
  // 键名保留 mist-green 以兼容已保存的主题偏好；配色已按用户 2026-11-18 要求改为 remote-exec 的中性蓝灰。
  'mist-green': {
    name: '中性蓝灰（exec）',
    shared: {
      // 几何：控件 6 / 面板 8 / 浮层 10（2026-12-11 视觉改版，圆角由 3/6/2 抬升一档）。
      '--db-radius-control': '6px', '--db-radius-panel': '8px', '--db-radius-overlay': '10px',
      '--db-transition': '140ms', '--db-border-width': '1px',
    },
    light: {
      '--db-bg': '#F5F7FA', '--db-panel': '#FFFFFF', '--db-editor': '#FFFFFF', '--db-overlay-panel': '#FFFFFF', '--db-surface': '#FBFCFE',
      '--db-nav': '#EEF2F7', '--db-hover': '#F1F5FA', '--db-tree-sel': '#E1EBFB', '--db-row-sel': '#E1EBFB', '--db-selection': '#E1EBFB',
      '--db-text': '#1B242E', '--db-muted': '#55616E', '--db-muted-strong': '#48535F', '--db-placeholder': '#66727F',
      '--db-line': '#E2E8EF', '--db-line-strong': '#C9D4DF', '--db-grid-line': '#E7EDF3', '--db-control-line': '#7C8B9D', '--db-accent': '#2563EB', '--db-on-accent': '#FFFFFF',
      '--db-accent-hover': '#1D4ED8', '--db-accent-active': '#1E40AF', '--db-tint': '#E7EFFC',
      '--db-ok': '#1F7A45', '--db-warn': '#9A4A08', '--db-error': '#B42318', '--db-danger': '#B42318', '--db-info': '#1A5FA8',
      '--db-ok-tint': '#E6F2EA', '--db-warn-tint': '#F7EDE1', '--db-error-tint': '#FBE9E7', '--db-info-tint': '#E7F0FA',
      '--db-on-danger': '#FFFFFF', '--db-danger-hover': '#991B1B', '--db-state-mix': '8%',
      '--db-disabled-text': '#7C8896', '--db-disabled-bg': '#EDF1F6', '--db-disabled-line': '#D5DDE7',
      '--db-shadow': '0 10px 28px #0F172A14', '--db-shadow-soft': '0 1px 2px #0F172A10', '--db-backdrop': '#28354638',
      '--db-sql-keyword': '#1D4ED8', '--db-sql-string': '#1F7A45', '--db-sql-number': '#B45309',
      '--db-code-property': '#1A5FA8', '--db-code-comment': '#6B7785', '--db-search-match': '#FDE68A',
      '--db-diff-add': '#E6F2EA', '--db-diff-remove': '#FBE9E7', '--db-diff-add-text': '#166534', '--db-diff-remove-text': '#991B1B',
    },
    dark: {
      // 2026-12-11 视觉改版：底色压深、面板抬亮一档，层次靠明度差而不是描边。
      '--db-bg': '#14181E', '--db-panel': '#1D222A', '--db-editor': '#1B2028', '--db-overlay-panel': '#1D222A', '--db-surface': '#232A33',
      '--db-nav': '#222831', '--db-hover': '#2A313B', '--db-tree-sel': '#2F4160', '--db-row-sel': '#2F4160', '--db-selection': '#2F4160',
      '--db-text': '#F3F6FA', '--db-muted': '#B7C1CD', '--db-muted-strong': '#DCE3EA', '--db-placeholder': '#8A96A3',
      '--db-line': '#333B45', '--db-line-strong': '#4A5460', '--db-grid-line': '#2C333C', '--db-control-line': '#A6B1BE', '--db-accent': '#6BAAFF', '--db-on-accent': '#131820',
      '--db-accent-hover': '#8CBEFF', '--db-accent-active': '#A9D0FF', '--db-tint': '#25344A',
      '--db-ok': '#7BDD8A', '--db-warn': '#F0B75E', '--db-error': '#FFB4A9', '--db-danger': '#FFB4A9', '--db-info': '#79BCF2',
      '--db-ok-tint': '#1F3A28', '--db-warn-tint': '#453821', '--db-error-tint': '#452828', '--db-info-tint': '#20344A',
      '--db-on-danger': '#2A1B1B', '--db-danger-hover': '#FFC9C0', '--db-state-mix': '14%',
      '--db-disabled-text': '#8A96A3', '--db-disabled-bg': '#222831', '--db-disabled-line': '#3B434E',
      '--db-shadow': '0 12px 32px #00000059', '--db-shadow-soft': '0 1px 2px #00000038', '--db-backdrop': '#03060B80',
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
