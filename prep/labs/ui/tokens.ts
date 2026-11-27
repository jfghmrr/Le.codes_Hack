/**
 * Нейтральные токены учебного стенда.
 *
 * Палитра намеренно не повторяет будущую оболочку MoveLogic: стенд проверяет
 * общие правила композиции, состояния и кириллицу.
 */
export const palette = {
  background: "#F4F5F2",
  surface: "#FFFFFF",
  text: "#18211D",
  textMuted: "#5F6963",
  accent: "#2D5F50",
  accentSoft: "#E5EFEA",
  border: "#D8DDD9",
  error: "#B33F3B",
  warning: "#8F5E17",
  success: "#2D6A4F",
} as const

export const colors = theme({
  bg: palette.background,
  surface: palette.surface,
  border: palette.border,
  text: palette.text,
  textMuted: palette.textMuted,
  accent: palette.accent,
  colorScheme: "light",
  "comfort-left": 20,
  "comfort-right": 20,
  "comfort-top": 16,
  "comfort-bottom": 16,
  accentSoft: palette.accentSoft,
  error: palette.error,
  warning: palette.warning,
  success: palette.success,
})

export const spacing = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  xl: 24,
  xxl: 32,
} as const

export const radius = {
  control: 12,
  card: 16,
  round: 999,
} as const

export const typeScale = {
  title: { fontSize: 28, lineHeight: 34, fontWeight: 700, textWrap: "balance" } as Style<UIText>,
  section: { fontSize: 20, lineHeight: 26, fontWeight: 700 } as Style<UIText>,
  body: { fontSize: 16, lineHeight: 23, fontWeight: 400 } as Style<UIText>,
  bodyStrong: { fontSize: 16, lineHeight: 23, fontWeight: 600 } as Style<UIText>,
  caption: { fontSize: 13, lineHeight: 18, color: colors.textMuted } as Style<UIText>,
  button: { fontSize: 16, lineHeight: 20, fontWeight: 700 } as Style<UIText>,
} as const
