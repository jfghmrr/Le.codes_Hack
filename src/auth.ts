/**
 * Identity on the LeCodes platform: the welcome screen, sign-in by emailed code or password, the optional password
 * after a code sign-in, and the account state every screen reads. Guests use the platform's session of this device.
 */
import { claimScans } from "./api/rust"
import { me, requestCode, setPassword, signInPassword, verifyCode } from "./server/auth.server"
import type { Me } from "./server/types"
import { Content, DetailScreen, Dialog, Field, Notice, PasswordControl, PrimaryButton, ScreenHeader, SecondaryButton, TextButton, TextField,
  caption, color, describeError, ErrorState, heading, isWide, label, muted, radius, space } from "./ui"

/** undefined while the first check is pending or failed, null for a guest. */
export const account = signal<Me | null | undefined>(undefined)
/** Why the last account check failed; empty when it did not. */
export const accountError = signal("")
/** Bumped by every sign-in and sign-out: an answer to an older me() must not overwrite what happened since. */
let accountChange = 0

export async function refreshAccount() {
  const asked = accountChange
  accountError.value = ""
  try {
    const user = await me()
    if (asked === accountChange) account.value = user
  } catch (error) {
    if (asked !== accountChange) return
    if (error instanceof RpcError && error.status === 401) account.value = null
    else accountError.value = describeError(error, "Не удалось проверить вход.")
  }
}

/** The device is a guest now (sign-out, deleted account). */
export function signedOut() {
  accountChange++
  account.value = null
  accountError.value = ""
}

/**
 * A 401 means this device is a guest: the session was revoked on another device, or the first check had not answered.
 * Returns true when it was a 401.
 */
export function handleSessionLoss(error: unknown) {
  if (!(error instanceof RpcError) || error.status !== 401) return false
  const wasSignedIn = !!account.peek()
  signedOut()
  if (wasSignedIn) toast("Сеанс завершён. Войдите снова.")
  return true
}

function signedIn(user: Me) {
  accountChange++
  account.value = user
  accountError.value = ""
  // Scans made as a guest on this device move to the account (Rust API). A failure leaves them with the guest session.
  claimScans().catch(() => undefined)
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const passwordOfferKey = (user: Me) => `movelogic.password-offer.${user.user_id}`

/** Russian copy for the platform's sign-in refusals (docs: sign-in, email codes, passwords). */
function signInError(error: unknown) {
  const message = error instanceof RpcError ? error.message : ""
  if (/try again in 30/i.test(message)) return "Новый код можно запросить через 30 секунд."
  if (/too many codes/i.test(message)) return "Слишком много кодов подряд. Попробуйте позже."
  if (/code expired/i.test(message)) return "Код устарел или запрошен на другом устройстве. Запросите новый."
  if (/invalid code/i.test(message)) return "Неверный код. Проверьте цифры из письма."
  if (/request a new code/i.test(message)) return "Слишком много попыток. Запросите новый код."
  if (/too many attempts/i.test(message)) return "Слишком много попыток. Попробуйте через 10 минут."
  if (/invalid login or password/i.test(message)) return "Неверная почта или пароль."
  if (/invalid email/i.test(message)) return "Проверьте адрес почты."
  if (/password must be/i.test(message)) return "Пароль должен быть не короче 8 символов."
  if (error instanceof RpcError && error.status === 401) return "Неверная почта или пароль."
  return describeError(error)
}

export const privacyText = "Фото обрабатываются на сервере MoveLogic. Оригиналы удаляются после обработки, превью хранятся до 7 дней. " +
  "В галерею попадает только то, что вы опубликуете сами."

/** First launch. `enter` opens the app shell; sign-in screens are pushed on top and call it when done. */
export function welcomeScreen(enter: () => void) {
  const open = (mode: SignInMode) => { void Router.push(signInScreen(mode, enter)) }
  const privacy = () => {
    void Router.push(DetailScreen("welcome-privacy", ScreenHeader("Приватность", "welcome-privacy-back", () => Router.pop()),
      Content(520, Notice(privacyText, "shield")), true))
  }
  const inputStyle = { minHeight: 51, borderRadius: 10, fontSize: 15, px: 14 }
  const email = TextField("welcome-address", "name@example.ru", { type: "email", maxLength: 254 }).style(inputStyle)
  const password = TextField("welcome-secret", "Пароль", { type: "password", maxLength: 128 }).style(inputStyle)
  const busy = signal(false), error = signal("")
  const signIn = async () => {
    if (busy.peek()) return
    const address = email.value.trim()
    if (!emailPattern.test(address)) { error.value = "Проверьте адрес почты."; return }
    if (!password.value) { error.value = "Введите пароль."; return }
    busy.value = true
    error.value = ""
    try {
      signedIn(await signInPassword(address, password.value))
      enter()
    } catch (failure) { error.value = signInError(failure) }
    finally { busy.value = false }
  }
  password.onSubmit(() => { void signIn() })
  const intro = UIColumn(
    UIColumn(label("MoveLogic", 29).style({ fontWeight: "700", lineHeight: 35 }),
      label("ПРОСТРАНСТВО / 01", 11, color.accent).style({ fontWeight: "600", lineHeight: 14 })).style({ gap: space.xs }),
    UIImage(asset("../assets/v64/welcome-room.svg")).style({ width: "100%", height: 190, objectFit: "contain", flexShrink: 0 }),
    UIColumn(label("Дома — по-вашему.", 27).style({ fontWeight: "700", lineHeight: 34 }),
      label("Измените интерьер, не двигая мебель вслепую.", 14, color.textSecondary)).style({ gap: space.xxs }),
  ).style({ gap: space.lg, flex: () => isWide() ? 1 : undefined, width: () => isWide() ? undefined : "100%" })
  const accountField = (title: string, control: UINodeChild) => UIColumn(
    label(title, 12, color.textSecondary).style({ fontWeight: "600" }), control,
  ).style({ gap: space.xxs })
  const actions = UIColumn(
    accountField("Почта", email), accountField("Пароль", PasswordControl(password, "welcome-password-visibility")),
    TextButton("Забыли пароль?", "welcome-reset", () => open("reset")).style({ alignSelf: "flex-end", minHeight: 44 }),
    ErrorState(() => error.value),
    PrimaryButton(() => busy.value ? "Входим…" : "Войти", "welcome-password", () => { void signIn() }, "right", () => busy.value).style({ minHeight: 52 }),
    SecondaryButton("Войти по коду из письма", "welcome-email", () => open("code")).style({ minHeight: 52 }),
    TextButton("Нет аккаунта? Зарегистрироваться", "welcome-register", () => open("register")),
    TextButton("Продолжить без входа", "welcome-continue", enter, undefined, () => busy.value),
    TextButton("Приватность", "welcome-privacy", privacy),
  ).style({ gap: space.xs, flex: () => isWide() ? 1 : undefined, width: () => isWide() ? undefined : "100%", minWidth: 0 })
  return UIScreen(UIScrollable(UIColumn(
    UIColumn(intro, actions).style({ gap: () => isWide() ? space.section : space.xl,
      flexDirection: () => isWide() ? "row" : "column", alignItems: () => isWide() ? "center" : "stretch" }),
  ).style({ width: "100%", maxWidth: 900, alignSelf: "center", gap: space.md,
    px: () => isWide() ? space.section : space.xl, py: space.lg })).named("welcome-scroll").style({ flexGrow: 1 }))
    .named("welcome").style({ backgroundColor: color.background, pt: "safe-top", pb: "safe-bottom" })
}

export type SignInMode = "code" | "password" | "register" | "reset"
type Step = "email" | "code" | "set-password"

/**
 * Sign-in as a pushed screen. `done` runs after the account is known (and after the optional password step);
 * the screen itself only pops on its back button.
 */
export function signInScreen(mode: SignInMode, done: (user: Me) => void) {
  const reset = mode === "reset", register = mode === "register"
  const step = signal<Step>("email")
  const busy = signal(false)
  const error = signal("")
  const sentTo = signal("")
  const resendAt = signal(0)
  const now = signal(Date.now())
  let ticker = 0
  let user: Me | null = null

  const email = TextField("signin-email", "Ваша почта", { type: "email", maxLength: 254 })
  const digitsShown = signal("")
  const codeFocused = signal(false)
  const code = TextField("signin-code", "6 цифр", { type: "number", maxLength: 6 })
    .onChange(value => { digitsShown.value = value.replace(/\D/g, "").slice(0, 6) })
    .onFocus(() => { codeFocused.value = true })
    .onBlur(() => { codeFocused.value = false })
    .style({ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, opacity: 0.02, color: "transparent",
      backgroundColor: "transparent", placeholderColor: "transparent", borderWidth: 0, $focused: { borderWidth: 0 }, enterKey: "done" })
  const password = TextField("signin-password", "Пароль", { type: "password", maxLength: 128 })
  const newPassword = TextField("password-new", "Не короче 8 символов", { type: "password", maxLength: 128 })

  const run = async (work: () => Promise<void>) => {
    if (busy.value) return
    busy.value = true
    error.value = ""
    try { await work() } catch (failure) { error.value = signInError(failure) } finally { busy.value = false }
  }
  const startTicker = () => {
    clearInterval(ticker)
    now.value = Date.now()
    ticker = setInterval(() => { now.value = Date.now() }, 1000)
  }
  const secondsLeft = () => Math.max(0, Math.ceil((resendAt.value - now.value) / 1000))
  const finish = (signedInUser: Me) => {
    clearInterval(ticker)
    done(signedInUser)
  }

  const sendCode = () => run(async () => {
    const address = email.value.trim()
    if (!emailPattern.test(address)) { error.value = "Проверьте адрес почты."; return }
    await requestCode(address)
    sentTo.value = address
    code.value = ""
    digitsShown.value = ""
    resendAt.value = Date.now() + 30_000
    startTicker()
    step.value = "code"
  })
  const verify = () => run(async () => {
    const digits = code.value.replace(/\D/g, "")
    if (digits.length !== 6) { error.value = "Введите 6 цифр из письма."; return }
    user = await verifyCode(sentTo.value, digits)
    signedIn(user)
    clearInterval(ticker)
    if (!reset && !register && localStorage.getItem(passwordOfferKey(user))) { finish(user); return }
    localStorage.setItem(passwordOfferKey(user), "1")
    step.value = "set-password"
  })
  code.onSubmit(() => { void verify() })
  const savePassword = () => run(async () => {
    if (newPassword.value.length < 8) { error.value = "Пароль должен быть не короче 8 символов."; return }
    await setPassword(newPassword.value)
    toast("Пароль сохранён")
    if (user) finish(user)
  })
  const passwordSignIn = () => run(async () => {
    const address = email.value.trim()
    if (!emailPattern.test(address)) { error.value = "Проверьте адрес почты."; return }
    if (!password.value) { error.value = "Введите пароль."; return }
    const signedInUser = await signInPassword(address, password.value)
    signedIn(signedInUser)
    finish(signedInUser)
  })

  const shown = (value: Step) => () => step.value === value ? "flex" as const : "none" as const
  const busyLabel = (idle: string, working: string) => () => busy.value ? working : idle
  const errorLine = ErrorState(() => error.value)

  // Only the form of this mode is built: a node has one parent, and both forms hold the email field.
  const codeForm = () => UIColumn(
    UIColumn(
      Field("Почта", email, reset ? "Укажите почту аккаунта. Пришлём код для входа и смены пароля."
        : "Пришлём код из 6 цифр. Первый вход создаёт аккаунт."),
      PrimaryButton(busyLabel("Получить код", "Отправляем…"), "signin-send-code", () => { void sendCode() }, "mail", () => busy.value),
    ).style({ gap: space.md, display: shown("email") }),
    UIColumn(
      heading("Проверьте почту"), caption("Введите шестизначный код из письма."),
      UIColumn(code, UIRow(Array.from({ length: 6 }, (_, index) => {
        const current = () => codeFocused.value && index === Math.min(digitsShown.value.length, 5)
        return UIColumn(
          label(() => digitsShown.value[index] ?? (current() ? "" : "–"), 20),
          UIColumn().style({ display: () => current() ? "flex" : "none", position: "absolute",
            left: () => digitsShown.value.length === 6 ? "70%" : "50%", top: 17, width: 2, height: 22,
            backgroundColor: color.accentPressed, borderRadius: 1 }),
        ).named(`signin-digit-${index + 1}`).style({ flex: 1, minHeight: 56, borderRadius: radius.small, borderWidth: 1,
          borderColor: () => current() ? color.accentPressed : color.border,
          backgroundColor: color.surface, alignItems: "center", justifyContent: "center", pointerEvents: "none" })
      })).style({ gap: space.xs, pointerEvents: "none" })).style({ position: "relative" }),
      caption(() => `Код отправлен на ${sentTo.value}. Он действует 10 минут.`),
      PrimaryButton(busyLabel("Войти", "Проверяем…"), "signin-verify", () => { void verify() }, "check", () => busy.value),
      TextButton(() => secondsLeft() > 0 ? `Новый код через ${secondsLeft()} с` : "Отправить код ещё раз", "signin-resend",
        () => { void sendCode() }, "refresh", () => busy.value || secondsLeft() > 0),
      TextButton("Изменить почту", "signin-change-email", () => { clearInterval(ticker); error.value = ""; step.value = "email" }),
    ).style({ gap: space.md, display: shown("code") }),
    UIColumn(
      label(reset ? "Смените пароль" : "Задайте пароль", 20),
      label("С паролем можно входить без кода. Если задать его сейчас, другие устройства выйдут из аккаунта.", 15, muted),
      Field("Новый пароль", PasswordControl(newPassword, "new-password-visibility"), "От 8 до 128 символов."),
      PrimaryButton(busyLabel("Сохранить пароль", "Сохраняем…"), "password-save", () => { void savePassword() }, "key", () => busy.value),
      TextButton("Не сейчас", "password-skip", () => { if (user) finish(user) }),
    ).style({ gap: space.md, display: shown("set-password") }),
  ).style({ gap: space.md })

  const passwordForm = () => UIColumn(
    Field("Почта", email),
    Field("Пароль", PasswordControl(password, "signin-password-visibility")),
    PrimaryButton(busyLabel("Войти", "Входим…"), "signin-password-submit", () => { void passwordSignIn() }, "key", () => busy.value),
    caption("Пароль задаётся в профиле или сразу после входа по коду из письма."),
    TextButton("Забыли пароль?", "signin-reset", () => { void Router.replace(signInScreen("reset", done)) }, "key"),
    TextButton("Войти по коду из письма", "signin-use-code", () => { void Router.replace(signInScreen("code", done)) }, "mail"),
  ).style({ gap: space.md })

  // Signed in already on the password step: leaving it is the same as "Не сейчас".
  const leave = () => {
    clearInterval(ticker)
    if (step.peek() === "set-password" && user) finish(user)
    else Router.pop()
  }
  const title = reset ? "Восстановление доступа" : register ? "Регистрация" : mode === "password" ? "Вход с паролем" : "Вход по почте"
  const screen = DetailScreen(reset ? "password-reset" : register ? "registration" : "sign-in",
    ScreenHeader(title, "signin-back", leave),
    Content(520,
      mode === "password" ? passwordForm() : codeForm(),
      errorLine,
      Notice("Почту видите только вы. Другим людям показываем только никнейм.", "lock"),
    ), true)
  screen.onBack(leave)
  screen.onClose(() => clearInterval(ticker))
  screen.onOpen(() => { if (step.peek() === "code") startTicker() })
  return screen
}

/** Opens sign-in over the current screen and returns to it afterwards. */
export function openSignIn(mode: SignInMode) {
  void Router.push(signInScreen(mode, () => Router.pop()))
}

/** For guests who tried something that needs an account. */
export function signInPrompt(reason: string) {
  const dialog = Dialog("signin-prompt", "Нужен вход",
    label(reason, 15, muted),
    UIColumn(
      PrimaryButton("Войти по почте", "prompt-email", () => { dialog.hide(); openSignIn("code") }, "mail"),
      SecondaryButton("Войти с паролем", "prompt-password", () => { dialog.hide(); openSignIn("password") }, "key"),
      TextButton("Не сейчас", "prompt-cancel", () => dialog.hide()),
    ).style({ gap: space.xs }))
  dialog.show()
}
