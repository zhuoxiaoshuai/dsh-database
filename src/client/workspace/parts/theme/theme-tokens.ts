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
      '--db-nav': '#EEF2F7', '--db-hover': '#F1F5FA', '--db-tree-sel': '#E1EBFB', '--db-row-sel': '#E1EBFB', '--db-selection': '#B6D2FF', '--db-current-row': '#EEF1F5',
      '--db-text': '#1B242E', '--db-muted': '#55616E', '--db-muted-strong': '#48535F', '--db-placeholder': '#66727F',
      '--db-line': '#E2E8EF', '--db-line-strong': '#C9D4DF', '--db-tree-guide': '#E2E8EF', '--db-tree-rail': '#86909B', '--db-tree-folder': '#2F8F88', '--db-grid-line': '#E7EDF3', '--db-control-line': '#7C8B9D', '--db-accent': '#2563EB', '--db-on-accent': '#FFFFFF',
      '--db-connection-control-line': '#8493A5', '--db-connection-hairline': '#E7EDF3',
      '--db-connection-placeholder': '#66727F', '--db-connection-submit-line': '#C9D4DF',
      '--db-accent-hover': '#1D4ED8', '--db-accent-active': '#1E40AF', '--db-tint': '#E7EFFC',
      '--db-ok': '#1F7A45', '--db-warn': '#9A4A08', '--db-error': '#B42318', '--db-danger': '#B42318', '--db-info': '#1A5FA8',
      '--db-ok-tint': '#E6F2EA', '--db-warn-tint': '#F7EDE1', '--db-error-tint': '#FBE9E7', '--db-info-tint': '#E7F0FA',
      '--db-error-bar': '#E5484D', '--db-error-line': '#F1B5AD', '--db-warn-bar': '#D97706',
      '--db-on-danger': '#FFFFFF', '--db-danger-hover': '#991B1B', '--db-state-mix': '8%',
      '--db-disabled-text': '#7C8896', '--db-disabled-bg': '#EDF1F6', '--db-disabled-line': '#D5DDE7',
      '--db-shadow': '0 10px 28px #0F172A14', '--db-shadow-soft': '0 1px 2px #0F172A10', '--db-shadow-menu': '0 2px 6px #0F172A12, 0 14px 36px #0F172A24', '--db-backdrop': '#28354638',
      '--db-sql-keyword': '#1D4ED8', '--db-sql-string': '#1F7A45', '--db-sql-number': '#B45309',
      '--db-code-property': '#1A5FA8', '--db-code-comment': '#6B7785', '--db-search-match': '#FDE68A',
      '--db-diff-add': '#E6F2EA', '--db-diff-remove': '#FBE9E7', '--db-diff-add-text': '#166534', '--db-diff-remove-text': '#991B1B',
    },
    dark: {
      // 2026-12-11 视觉改版：底色压深、面板抬亮一档，层次靠明度差而不是描边。
      '--db-bg': '#14181E', '--db-panel': '#1D222A', '--db-editor': '#1B2028', '--db-overlay-panel': '#1D222A', '--db-surface': '#232A33',
      '--db-nav': '#222831', '--db-hover': '#2A313B', '--db-tree-sel': '#2F4160', '--db-row-sel': '#2F4160', '--db-selection': '#3A5C91', '--db-current-row': '#242B35',
      '--db-text': '#F3F6FA', '--db-muted': '#B7C1CD', '--db-muted-strong': '#DCE3EA', '--db-placeholder': '#8A96A3',
      '--db-line': '#333B45', '--db-line-strong': '#4A5460', '--db-tree-guide': '#333B45', '--db-tree-rail': '#6A737E', '--db-tree-folder': '#76C7BF', '--db-grid-line': '#2C333C', '--db-control-line': '#A6B1BE', '--db-accent': '#6BAAFF', '--db-on-accent': '#131820',
      '--db-connection-control-line': '#6E7B8A', '--db-connection-hairline': '#2C333C',
      '--db-connection-placeholder': '#8A96A3', '--db-connection-submit-line': '#4A5460',
      '--db-accent-hover': '#8CBEFF', '--db-accent-active': '#A9D0FF', '--db-tint': '#25344A',
      '--db-ok': '#7BDD8A', '--db-warn': '#F0B75E', '--db-error': '#FFB4A9', '--db-danger': '#FFB4A9', '--db-info': '#79BCF2',
      '--db-ok-tint': '#1F3A28', '--db-warn-tint': '#453821', '--db-error-tint': '#452828', '--db-info-tint': '#20344A',
      '--db-error-bar': '#FF6B5E', '--db-error-line': '#7A4038', '--db-warn-bar': '#FBBF24',
      '--db-on-danger': '#2A1B1B', '--db-danger-hover': '#FFC9C0', '--db-state-mix': '14%',
      '--db-disabled-text': '#8A96A3', '--db-disabled-bg': '#222831', '--db-disabled-line': '#3B434E',
      '--db-shadow': '0 12px 32px #00000059', '--db-shadow-soft': '0 1px 2px #00000038', '--db-shadow-menu': '0 2px 8px #00000040, 0 16px 40px #00000073', '--db-backdrop': '#03060B80',
      '--db-sql-keyword': '#8FC3FF', '--db-sql-string': '#8FE89C', '--db-sql-number': '#F7C56B',
      '--db-code-property': '#8AC8FF', '--db-code-comment': '#C4CEDB', '--db-search-match': '#7A6A3C',
      '--db-diff-add': '#1F3A28', '--db-diff-remove': '#452828', '--db-diff-add-text': '#A3F2AE', '--db-diff-remove-text': '#FFD0C8',
    },
  },
}

/**
 * 宿主主题别名层：语义色优先取宿主的 `--dsw-alias-*`（宿主自定义主题因此能生效），
 * 宿主未定义时回落到本插件自建色板。仅映射已在本机宿主包 CSS 中实际使用的 token 名。
 * 只在下发到 DOM 的路径上套用；`themeVariables()` 保持纯色值，供对比度计算与独立预览使用。
 */
const hostTokenAliases: Record<`--db-${string}`, string> = {
  '--db-bg': '--dsw-alias-bg-base',
  '--db-panel': '--dsw-alias-bg-layer-1',
  '--db-editor': '--dsw-alias-bg-base',
  '--db-surface': '--dsw-alias-bg-layer-1',
  '--db-nav': '--dsw-alias-bg-module-platform',
  '--db-text': '--dsw-alias-label-primary',
  '--db-muted': '--dsw-alias-label-secondary',
  '--db-muted-strong': '--dsw-alias-label-secondary',
  '--db-placeholder': '--dsw-alias-label-tertiary',
  '--db-line': '--dsw-alias-border-l2',
  '--db-line-strong': '--dsw-alias-border-l3',
  '--db-tree-guide': '--dsw-alias-border-l2',
  '--db-tree-rail': '--dsw-alias-border-l3',
  '--db-hover': '--dsw-alias-interactive-bg-hover',
  '--db-tree-sel': '--dsw-alias-interactive-bg-hover-solid',
  // 选区底色必须固定为插件蓝：宿主 --dsw-alias-interactive-bg-hover-solid 在亮色是中性灰，
  // 与 --db-hover / --db-current-row 几乎同色，会让框选、行选、列选和当前行分不清。
  '--db-accent': '--dsw-alias-state-business-primary',
  '--db-on-accent': '--dsw-alias-label-on-color',
  '--db-backdrop': '--dsw-alias-bg-mask-1',
}

/** 把自建色包成 `var(宿主 token, 自建色)`，独立预览页没有宿主变量时行为不变。 */
export function hostAliasedVariables(tokens: ThemeTokens): ThemeTokens {
  const aliased: ThemeTokens = { ...tokens }
  for (const [key, hostToken] of Object.entries(hostTokenAliases)) {
    const own = aliased[key as `--db-${string}`]
    if (own) aliased[key as `--db-${string}`] = `var(${hostToken}, ${own})`
  }
  return aliased
}

export function themeVariables(paletteId: string, scheme: ThemeScheme): ThemeTokens {
  const theme = Object.hasOwn(workbenchThemes, paletteId) ? workbenchThemes[paletteId] : workbenchThemes['mist-green']
  return { ...theme.shared, ...theme[scheme] }
}

/** Generated CSS supplies defaults for isolated previews and legacy db-dark fixtures. */
export function defaultThemeCss(): string {
  const css = (scheme: ThemeScheme) => Object.entries(hostAliasedVariables(themeVariables('mist-green', scheme))).map(([key, value]) => `${key}:${value}`).join(';')
  return `/* Generated from theme-tokens.ts. */\n:where(.db-workbench,.db-search-select-menu,.cm-tooltip.cm-tooltip-autocomplete){${css('light')}}\n:where(.db-workbench.db-dark,.db-search-select-menu.db-dark,.cm-tooltip.cm-tooltip-autocomplete.db-dark,body[data-ds-dark-theme] .db-workbench,body[data-ds-dark-theme] .db-search-select-menu,body[data-ds-dark-theme] .cm-tooltip.cm-tooltip-autocomplete,html.dark .db-workbench,html[data-theme=dark] .db-workbench){${css('dark')}}\n`
}
