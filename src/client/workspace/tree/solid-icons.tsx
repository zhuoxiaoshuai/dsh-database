import React from 'react'

/** 树行首图标的实心版本：fill=currentColor，细节用 evenodd 镂空，避免填充后糊成一团。 */
export type SolidIconProps = { size?: number; className?: string }

export function Glyph({ size = 16, className, evenOdd, children }: SolidIconProps & { evenOdd?: boolean; children: React.ReactNode }): React.ReactElement {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true" focusable="false">
    <g {...(evenOdd ? { fillRule: 'evenodd' as const } : {})}>{children}</g>
  </svg>
}

export function SolidFolder({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <path d="M1.5 6.2A2.8 2.8 0 0 1 4.3 3.4h3.9c.75 0 1.47.3 2 .84l1.2 1.2c.19.19.45.3.72.3h6.08a2.8 2.8 0 0 1 2.8 2.8v9.2a2.8 2.8 0 0 1-2.8 2.8H4.3a2.8 2.8 0 0 1-2.8-2.8z" />
  </Glyph>
}

export function SolidFolderOpen({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <path d="M1.5 6.2A2.8 2.8 0 0 1 4.3 3.4h3.9c.75 0 1.47.3 2 .84l1.2 1.2c.19.19.45.3.72.3h4.28a2.8 2.8 0 0 1 2.8 2.8v1.06H4.9c-1.3 0-2.45.9-2.75 2.16L1.5 16.6z" />
    <path d="M1.7 13.2c.2-.8.92-1.36 1.74-1.36h17.9c.96 0 1.67.9 1.44 1.83l-1.5 6.1a2.6 2.6 0 0 1-2.52 1.98H5.6a2.2 2.2 0 0 1-2.13-1.65z" />
  </Glyph>
}

export function SolidDatabase({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className} evenOdd>
    <path d="M12 2.6c4.66 0 8.4 1.32 8.4 2.95v12.9c0 1.63-3.74 2.95-8.4 2.95S3.6 20.08 3.6 18.45V5.55C3.6 3.92 7.34 2.6 12 2.6zM12 5.1c-4.1 0-7.1 1.03-7.1 2.05s3 2.05 7.1 2.05 7.1-1.03 7.1-2.05S16.1 5.1 12 5.1z" />
  </Glyph>
}

export function SolidTable({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className} evenOdd>
    <path d="M4.6 4h14.8A2.6 2.6 0 0 1 22 6.6v10.8a2.6 2.6 0 0 1-2.6 2.6H4.6A2.6 2.6 0 0 1 2 17.4V6.6A2.6 2.6 0 0 1 4.6 4zM4.6 8.1h14.8v1.5H4.6zM9.5 8.1h1.5v11.9H9.5z" />
  </Glyph>
}

export function SolidView({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className} evenOdd>
    <path d="M12 4.6c4.9 0 8.9 3.9 9.9 6.9.1.3.1.7 0 1-1 3-5 6.9-9.9 6.9S3.1 15.5 2.1 12.5c-.1-.3-.1-.7 0-1 1-3 5-6.9 9.9-6.9zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z" />
  </Glyph>
}

export function SolidFields({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <rect x="3" y="3.5" width="4.6" height="17" rx="1.3" />
    <rect x="9.7" y="3.5" width="4.6" height="17" rx="1.3" />
    <rect x="16.4" y="3.5" width="4.6" height="17" rx="1.3" />
  </Glyph>
}

export function SolidColumn({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <path d="M4.5 3.5h15v3.4h-5.6V20.5h-3.8V6.9H4.5z" />
  </Glyph>
}

export function SolidPrimaryKey({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className} evenOdd>
    <path d="M14.8 2.5a6.7 6.7 0 0 0-5.4 10.65l-6.2 6.2A1.5 1.5 0 0 0 2.2 20.4V21.8h1.4a1.5 1.5 0 0 0 1.06-.44l1.1-1.1.78.78a1.05 1.05 0 0 0 1.48 0l1.1-1.1.78.78a1.05 1.05 0 0 0 1.48 0l1.5-1.5A6.7 6.7 0 1 0 14.8 2.5zM14.8 5.6a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 0 0 0-7.2z" />
  </Glyph>
}

export function SolidIndex({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className} evenOdd>
    <path d="M11 2.4a6.6 6.6 0 0 1 2.9 12.5l6.1 6.1a1.6 1.6 0 0 1-2.26 2.26l-6.1-6.1A6.6 6.6 0 1 1 11 2.4zM11 5.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z" />
  </Glyph>
}

export function SolidIndexes({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <rect x="3" y="4.4" width="18" height="2.6" rx="1.3" />
    <rect x="3" y="10.7" width="13.6" height="2.6" rx="1.3" />
    <rect x="3" y="17" width="13.6" height="2.6" rx="1.3" />
  </Glyph>
}

export function SolidQueryGroup({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <circle cx="4.6" cy="5.6" r="1.6" />
    <rect x="8.4" y="4.4" width="12.6" height="2.4" rx="1.2" />
    <circle cx="4.6" cy="12" r="1.6" />
    <rect x="8.4" y="10.8" width="12.6" height="2.4" rx="1.2" />
    <circle cx="4.6" cy="18.4" r="1.6" />
    <rect x="8.4" y="17.2" width="12.6" height="2.4" rx="1.2" />
  </Glyph>
}

export function SolidQuery({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <path d="M15 2.7a2.9 2.9 0 0 1 4.1 0l2.2 2.2a2.9 2.9 0 0 1 0 4.1L10.4 20l-7.1 1.7a1.1 1.1 0 0 1-1.33-1.33L3.7 13.3z" />
  </Glyph>
}
