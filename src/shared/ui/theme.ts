// 轻量视觉 token（不引入主题包依赖；颜色/间距集中管理）。

export const colors = {
  background: '#f5f7f9',
  card: '#ffffff',
  text: '#182026',
  muted: '#5c6b78',
  border: '#d7dee5',
  primary: '#0b6e4f',
  onPrimary: '#ffffff',
  danger: '#b3261e',
  warning: '#8a5a00',
  success: '#1b7f3b',
  disabled: '#a9b3bc',
  chipBg: '#e8eef3',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
} as const;

export const radius = {
  sm: 6,
  md: 10,
  lg: 16,
} as const;
