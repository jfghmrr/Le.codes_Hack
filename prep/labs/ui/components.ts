import { colors, palette, radius, spacing, typeScale } from "./tokens"

export type ShowcaseState = "empty" | "error" | "loading" | "success"

type Action = () => void

const setOptionalName = <T extends UINode & { named(name: string): T }>(node: T, name?: string): T => {
  if (name) node.named(name)
  return node
}

/** Основная кнопка с крупной областью касания и явной обратной связью. */
export const PrimaryButton = (label: string, onClick: Action, name?: string): UIButton => {
  const button = UIButton(UIText(label).style({ ...typeScale.button, color: "#FFFFFF" }))
    .style({
      minHeight: 48,
      px: spacing.lg,
      py: spacing.sm,
      borderRadius: radius.control,
      backgroundColor: colors.accent,
      alignItems: "center",
      justifyContent: "center",
      $hovered: { opacity: 0.92, duration: 100 },
      $pressed: { transform: "scale(0.98)", opacity: 0.84, duration: 100 },
      $focused: { border: `3px solid ${palette.accentSoft}` },
    })
    .onClick(() => {
      device.vibrate("light")
      onClick()
    })

  return setOptionalName(button, name)
}

/** Вторичная кнопка, не зависящая только от цвета благодаря рамке. */
export const SecondaryButton = (label: string, onClick: Action, name?: string): UIButton => {
  const button = UIButton(UIText(label).style({ ...typeScale.button, color: colors.accent }))
    .style({
      minHeight: 48,
      px: spacing.lg,
      py: spacing.sm,
      borderRadius: radius.control,
      backgroundColor: colors.surface,
      border: `1px solid ${palette.border}`,
      alignItems: "center",
      justifyContent: "center",
      $hovered: { backgroundColor: colors.accentSoft, duration: 100 },
      $pressed: { transform: "scale(0.98)", opacity: 0.82, duration: 100 },
      $focused: { border: `3px solid ${palette.accent}` },
    })
    .onClick(onClick)

  return setOptionalName(button, name)
}

/** Универсальная поверхность для группировки связанного содержимого. */
export const Card = (...children: UINodeChild[]): UIColumn =>
  UIColumn(children).style({
    backgroundColor: colors.surface,
    border: `1px solid ${palette.border}`,
    borderRadius: radius.card,
    p: spacing.lg,
    gap: spacing.md,
  })

const StateMark = (color: string): UIColumn =>
  UIColumn().style({
    width: 40,
    height: 8,
    borderRadius: radius.round,
    backgroundColor: color,
  })

const StateBody = (title: string, description: string, color: string): UIColumn =>
  UIColumn(
    StateMark(color),
    UIText(title).style(typeScale.section),
    UIText(description).style({ ...typeScale.body, color: colors.textMuted, textWrap: "pretty" }),
  ).style({ gap: spacing.sm, alignItems: "flex-start" })

/**
 * Четыре состояния одной области. `display` привязан к сигналу, поэтому скрытые
 * состояния не попадают в семантический рендер и flow-проверки.
 */
export const StateShowcase = (current: Signal<ShowcaseState>): UIColumn =>
  Card(
    UIColumn(
      StateBody("Пока нет данных", "Добавьте первый элемент, чтобы начать работу.", colors.accent)
        .style({ display: () => current.value === "empty" ? "flex" : "none" }),
      StateBody("Не удалось загрузить данные", "Проверьте соединение и повторите попытку.", colors.error)
        .style({ display: () => current.value === "error" ? "flex" : "none" }),
      StateBody("Данные загружаются", "Можно продолжать пользоваться остальной частью экрана.", colors.warning)
        .style({ display: () => current.value === "loading" ? "flex" : "none" }),
      StateBody("Готово", "Последнее действие завершилось успешно.", colors.success)
        .style({ display: () => current.value === "success" ? "flex" : "none" }),
    ),
  )

/** Простая форма с валидацией, видимым фокусом и сообщением результата. */
export const FormExample = (): UIColumn => {
  const message = signal("Поле обязательно для заполнения.")
  const valid = signal(false)
  const input = UIInput()
    .style({
      minHeight: 48,
      px: spacing.md,
      py: spacing.sm,
      borderRadius: radius.control,
      border: `1px solid ${palette.border}`,
      backgroundColor: colors.surface,
      color: colors.text,
      placeholder: "Имя",
      placeholderColor: palette.textMuted,
      type: "text",
      enterKey: "done",
      autocapitalize: "words",
      maxLength: 60,
      $focused: { border: `2px solid ${palette.accent}` },
    })
    .named("name-input")

  const submit = () => {
    const value = input.value.trim()
    valid.value = value.length > 0
    message.value = valid.value ? `Сохранено: ${value}` : "Введите имя"
    device.vibrate(valid.value ? "success" : "error")
  }
  input.onSubmit(submit)

  return Card(
    UIText("Форма").style(typeScale.section),
    UIText("Проверьте длинную кириллическую строку и работу клавиатуры.")
      .style({ ...typeScale.caption, textWrap: "pretty" }),
    input,
    UIText(() => message.value).style({
      ...typeScale.caption,
      color: () => valid.value ? colors.success : colors.error,
    }).named("form-message"),
    PrimaryButton("Сохранить", submit, "submit-form"),
  )
}
