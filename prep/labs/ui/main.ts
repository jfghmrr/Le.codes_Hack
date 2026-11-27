import { Card, FormExample, PrimaryButton, SecondaryButton, StateShowcase, type ShowcaseState } from "./components"
import { colors, spacing, typeScale } from "./tokens"

const showcaseState = signal<ShowcaseState>("empty")
const stateOrder: ShowcaseState[] = ["empty", "error", "loading", "success"]

const nextState = () => {
  const current = stateOrder.indexOf(showcaseState.value)
  showcaseState.value = stateOrder[(current + 1) % stateOrder.length]
}

const isTablet = device.width >= 700

const buttonCard = Card(
  UIText("Действия").style(typeScale.section),
  UIText("Минимальная высота — 48 px; состояния нажатия и фокуса видимы.")
    .style({ ...typeScale.caption, textWrap: "pretty" }),
  PrimaryButton("Основное действие", () => toast("Основное действие выполнено"), "primary-action"),
  SecondaryButton("Вторичное действие", () => toast("Вторичное действие выполнено"), "secondary-action"),
)

const statesCard = UIColumn(
  UIText("Состояния").style(typeScale.section),
  UIText("Пусто → ошибка → загрузка → успех. Процент не имитируется.")
    .style({ ...typeScale.caption, textWrap: "pretty" }),
  StateShowcase(showcaseState),
  SecondaryButton("Следующее состояние", nextState, "state-next"),
).style({ gap: spacing.md })

const leftColumn = UIColumn(buttonCard, FormExample()).style({
  gap: spacing.lg,
  flex: isTablet ? 1 : undefined,
})
const rightColumn = UIColumn(statesCard).style({
  gap: spacing.lg,
  flex: isTablet ? 1 : undefined,
})

const responsiveBody = (isTablet
  ? UIRow(leftColumn, rightColumn).style({ gap: spacing.xl, alignItems: "flex-start" })
  : UIColumn(leftColumn, rightColumn).style({ gap: spacing.lg }))
  .style({ width: "100%", maxWidth: 1040, alignSelf: "center" })

const screen = UIScreen(
  UIColumn(
    UIText("Учебный UI-стенд").style(typeScale.title),
    UIText(isTablet ? "Планшетная двухколоночная компоновка" : "Мобильная одноколоночная компоновка")
      .style(typeScale.caption),
  ).style({ px: "comfort-x", pt: "comfort-top", pb: spacing.md, gap: spacing.xs }),
  UIScrollable(responsiveBody).style({
    flexGrow: 1,
    px: "comfort-x",
    pb: "comfort-bottom",
    showScrollbar: false,
    keyboardDismissMode: "interactive",
  }),
)
  .style({ backgroundColor: colors.bg })
  .named("ui-lab")

screen.open()
