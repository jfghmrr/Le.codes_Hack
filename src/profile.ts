/**
 * "Профиль": guest or account, nickname and bio, own publications and favorites, the account's email (shown only to
 * its owner), password, sign-out, account deletion, and the device's API server override under "Для разработчиков".
 */
import { apiBase, setApiBaseOverride } from "./api/rust"
import { account, accountError, handleSessionLoss, openSignIn, privacyText, refreshAccount, signedOut } from "./auth"
import { authorScreen, publicationScreen } from "./gallery"
import { deleteAccount, setPassword, signOut } from "./server/auth.server"
import { getProfile, listPublications, setProfileAvatar, updateProfile } from "./server/gallery.server"
import { listSpaces } from "./server/spaces.server"
import { MAX_AVATAR_BYTES, type Me, type Profile, type PublicationSummary } from "./server/types"
import { ActionRow, Avatar, CardGrid, Content, DangerButton, DetailScreen, Dialog, ErrorState, Field, InlineLoading, InteriorCard, LoadFailed, MoreButton, Notice,
  PrimaryButton, ScreenHeader, SecondaryButton, SectionHeader, TabHeader, TextArea, TextButton, TextField, caption, card, color,
  confirmSheet, describeError, heading, label, muted, pagedList, space } from "./ui"

function editProfileDialog(user: Me, saved: (profile: Profile) => void) {
  const nickname = TextField("profile-nickname", "Никнейм", { maxLength: 32, value: user.nickname })
  const bio = TextArea("profile-bio", "Пара слов о себе и своём доме", 300, user.bio)
  const busy = signal(false)
  const failure = signal("")
  const dialog = Dialog("profile-edit", "Профиль",
    Field("Никнейм", nickname),
    Field("О себе", bio),
    ErrorState(() => failure.value),
    UIColumn(
      PrimaryButton(() => busy.value ? "Сохраняем…" : "Сохранить", "profile-save", () => {
        const name = nickname.value.trim()
        if (name.length < 2) { failure.value = "Никнейм должен быть от 2 до 32 символов."; return }
        busy.value = true
        failure.value = ""
        updateProfile({ nickname: name, bio: bio.value.trim() }).then(profile => {
          saved(profile)
          dialog.hide()
          toast("Профиль сохранён")
        }, error => { failure.value = describeError(error) }).finally(() => { busy.value = false })
      }, "check", () => busy.value),
      SecondaryButton("Отмена", "profile-edit-cancel", () => dialog.hide()),
    ).style({ gap: space.xs }))
  dialog.show()
}

function avatarDialog(user: Me, saved: (url: string | null) => void) {
  const selected = signal<File | null>(null)
  const busy = signal(false)
  const error = signal("")
  const choose = async () => {
    if (busy.peek()) return
    error.value = ""
    busy.value = true
    try {
      const file = await openFilePicker({ accept: "image/jpeg,image/png,image/webp" })
      if (!file) return
      if (file.size <= 0 || file.size > MAX_AVATAR_BYTES) { error.value = "Выберите фото до 4 МБ."; return }
      selected.value = file
    } catch { error.value = "Не удалось открыть фото. Попробуйте JPEG или PNG." }
    finally { busy.value = false }
  }
  const save = async (image: File | null) => {
    if (busy.peek() || account.peek()?.user_id !== user.user_id) return
    error.value = ""
    busy.value = true
    try {
      const result = await setProfileAvatar(image)
      if (account.peek()?.user_id !== user.user_id) return
      saved(result.avatar_url)
      dialog.hide()
    } catch (failure) {
      handleSessionLoss(failure)
      error.value = describeError(failure, "Не удалось изменить аватар.")
    } finally { busy.value = false }
  }
  const dialog = Dialog("profile-avatar", "Аватар",
    UIColumn(Avatar(user.nickname, 72, user.avatar_url),
      caption(() => selected.value ? "Фото выбрано" : "").style({ display: () => selected.value ? "flex" : "none" }),
    ).style({ alignItems: "center", gap: 4 }),
    caption("Аватар виден другим пользователям в публичном профиле и комментариях."),
    SecondaryButton("Выбрать фото", "profile-avatar-pick", () => { void choose() }, "photos", () => busy.value),
    ErrorState(() => error.value),
    UIColumn(
      PrimaryButton(() => busy.value ? "Обрабатываем…" : "Сохранить", "profile-avatar-save", () => {
        const image = selected.peek()
        if (image) void save(image)
      }, "check", () => busy.value || !selected.value),
      user.avatar_url ? TextButton("Удалить аватар", "profile-avatar-remove", () => { void save(null) }, undefined, () => busy.value) : null,
      TextButton("Закрыть", "profile-avatar-close", () => dialog.hide(), undefined, () => busy.value),
    ).style({ gap: 4 }),
  )
  dialog.show()
}

function passwordDialog() {
  const password = TextField("profile-new-password", "Не короче 8 символов", { type: "password", maxLength: 128 })
  const busy = signal(false)
  const failure = signal("")
  const dialog = Dialog("profile-password", "Пароль для входа",
    caption("С паролем можно входить без кода из письма. После сохранения другие устройства выйдут из аккаунта."),
    Field("Новый пароль", password, "От 8 до 128 символов."),
    ErrorState(() => failure.value),
    UIColumn(
      PrimaryButton(() => busy.value ? "Сохраняем…" : "Сохранить пароль", "profile-password-save", () => {
        if (password.value.length < 8) { failure.value = "Пароль должен быть не короче 8 символов."; return }
        busy.value = true
        failure.value = ""
        setPassword(password.value).then(() => {
          dialog.hide()
          toast("Пароль сохранён")
        }, error => { failure.value = describeError(error) }).finally(() => { busy.value = false })
      }, "key", () => busy.value),
      SecondaryButton("Отмена", "profile-password-cancel", () => dialog.hide()),
    ).style({ gap: space.xs }))
  dialog.show()
}

/** The device's Rust API address for local runs. Hidden by default; the app works without it. */
function developerSection() {
  const open = signal(false)
  const note = signal("")
  const failure = signal("")
  const current = () => { try { return apiBase() } catch { return "" } }
  const base = signal(current())
  const field = TextField("api-base", "https://адрес-сервера", { type: "url", maxLength: 200 })
  const apply = (url: string | null) => {
    note.value = ""
    failure.value = ""
    try {
      if (!setApiBaseOverride(url)) { failure.value = "Адрес не принят. Проверьте формат адреса."; return }
      base.value = current()
      note.value = url ? "Адрес сохранён. Новые запросы пойдут на него." : "Используется адрес по умолчанию."
    } catch {
      failure.value = "Настройка адреса недоступна в этой сборке."
    }
  }
  return card(
    TextButton(() => open.value ? "Скрыть настройки для разработчиков" : "Для разработчиков", "profile-dev-toggle",
      () => { open.value = !open.peek() }, "code"),
    UIColumn(
      caption("Адрес сервера обработки фото на этом устройстве. Нужен только для локального запуска."),
      label(() => base.value ? `Сейчас: ${base.value}` : "Адрес по умолчанию не задан", 14, muted),
      field,
      PrimaryButton("Сохранить адрес", "api-save", () => apply(field.value.trim() || null), "check"),
      SecondaryButton("Сбросить", "api-reset", () => { field.value = ""; apply(null) }, "refresh"),
      label(() => note.value, 14, color.accentPressed).style({ display: () => note.value ? "flex" : "none" }),
      ErrorState(() => failure.value),
    ).style({ gap: space.xs, display: () => open.value ? "flex" : "none" }),
  ).named("developer")
}

function openPrivacy() {
  void Router.push(DetailScreen("profile-privacy", ScreenHeader("Приватность", "profile-privacy-back", () => Router.pop()), Content(680,
      Notice(privacyText, "shield"),
      card(SectionHeader("Что видно в галерее"),
        caption("Никнейм, аватар, описание профиля и опубликованные копии планов. Почта и личные проекты видны только вам.")),
      card(SectionHeader("Как снять публикацию"),
        caption("Откройте свою публикацию и выберите «Снять с публикации». Исходное пространство сохранится в профиле.")),
  ), true))
}

function settingsScreen(accountCard?: UINodeChild) {
  return DetailScreen("profile-settings", ScreenHeader("Настройки", "profile-settings-back", () => Router.pop()), Content(680,
    accountCard ?? null, SecondaryButton("Приватность", "open-profile-privacy", openPrivacy, "shield"), developerSection()), true)
}

function guestView() {
  return [
    card(
      UIRow(Avatar("Гость", 56), UIColumn(label("Гость", 22), caption("Вход не выполнен")).style({ gap: 2, flex: 1 }))
        .style({ gap: space.md, alignItems: "center" }),
      label("Пространства хранятся в гостевой сессии этого устройства. Войдите, чтобы открыть их на другом устройстве " +
        "и публиковать планы в галерее.", 15, muted),
      PrimaryButton("Войти по почте", "profile-signin-email", () => openSignIn("code"), "mail"),
      SecondaryButton("Войти с паролем", "profile-signin-password", () => openSignIn("password"), "key"),
      caption("При входе по коду из письма пространства гостя перейдут в аккаунт."),
    ).named("profile-guest"),
    SecondaryButton("Настройки", "open-profile-settings", () => { void Router.push(settingsScreen()) }, "settings"),
  ]
}

/** `leave` returns to the welcome screen; `register` hands the page the refresh it runs whenever the tab is shown. */
function memberView(user: Me, leave: () => void, register: (refresh: () => void, openMenu: () => void) => void) {
  const stats = signal<Profile | null>(null)
  const projectCount = signal("–")
  const loadStats = () => getProfile(null).then(profile => { stats.value = profile }, error => { handleSessionLoss(error) })
  const own = pagedList<PublicationSummary>(after => listPublications({ search: null, room_type: null, sort: "new",
    favorites_only: false, author_id: user.user_id, after }))
  const favorites = pagedList<PublicationSummary>(after => listPublications({ search: null, room_type: null, sort: "new",
    favorites_only: true, author_id: null, after }))
  const refresh = () => {
    void loadStats()
    void listSpaces({ search: null, sort: "updated", after: null }).then(page => {
      projectCount.value = `${page.items.length}${page.next ? "+" : ""}`
    }, error => { handleSessionLoss(error) })
  }

  const signOutFlow = async () => {
    const sure = await confirmSheet({ id: "signout", title: "Выйти из аккаунта?",
      message: "Пространства останутся в аккаунте. На этом устройстве вы станете гостем.", confirm: "Выйти" })
    if (!sure) return
    try {
      await signOut()
      signedOut()
      leave()
    } catch (error) {
      toast(describeError(error, "Не удалось выйти. Повторите попытку."))
    }
  }
  const deleteFlow = async () => {
    const sure = await confirmSheet({ id: "delete-account", title: "Удалить аккаунт?",
      message: "Удалятся пространства, варианты, публикации, отметки и комментарии. Это нельзя отменить.",
      confirm: "Удалить навсегда", destructive: true })
    if (!sure) return
    try {
      await deleteAccount()
      signedOut()
      toast("Аккаунт удалён")
      leave()
    } catch (error) {
      toast(describeError(error, "Не удалось удалить аккаунт."))
    }
  }

  const publications = (list: typeof own, empty: string, id: string) => UIColumn(() => {
    const status = list.status.value
    if (status === "idle" || (status === "loading" && !list.items.value.length)) return [InlineLoading("Загружаем публикации…")]
    if (status === "failed") return [LoadFailed(list.error.value, `${id}-retry`, () => { void list.reload() })]
    if (!list.items.value.length) return [caption(empty)]
    return [CardGrid(list.items.value.map(item => InteriorCard(item, () => { void Router.push(publicationScreen(item.publication_id)) }))), MoreButton(list, `${id}-more`)]
  }).style({ gap: space.md })

  const showSection = (value: "own" | "favorites") => {
    const mine = value === "own", list = mine ? own : favorites
    const title = mine ? "Мои публикации" : "Избранное"
    const empty = mine ? "Опубликуйте план со страницы пространства." : "Сохраняйте публикации кнопкой с закладкой."
    const page = DetailScreen(`profile-${value}`, ScreenHeader(title, `profile-${value}-back`, () => Router.pop()),
      Content(800, publications(list, empty, `profile-${value}`)), true)
    void Router.push(page.onOpen(() => { void list.reload(true) }))
  }
  const settings = () => {
    void Router.push(settingsScreen(card(
      SectionHeader("Аккаунт"),
      UIColumn(caption("Почта"), label(user.email ?? "Не указана", 16), caption("Доступна только владельцу аккаунта."))
        .style({ gap: 2 }).named("profile-email"),
      SecondaryButton("Задать или сменить пароль", "profile-password", passwordDialog, "key"),
      SecondaryButton("Выйти", "profile-signout", () => { void signOutFlow() }, "logout"),
      DangerButton("Удалить аккаунт", "profile-delete", () => { void deleteFlow() }, "userOff"),
    )))
  }

  const edit = () => editProfileDialog(account.peek() ?? user, profile => {
    const current = account.peek()
    if (current) account.value = { ...current, nickname: profile.nickname, bio: profile.bio }
    stats.value = profile
  })
  const editAvatar = () => avatarDialog(account.peek() ?? user, avatar_url => {
    const current = account.peek()
    if (current?.user_id === user.user_id) account.value = { ...current, avatar_url }
  })
  register(refresh, () => {
    const menu = Dialog("profile-menu", "Профиль",
      ActionRow("Изменить профиль", "Никнейм и описание", "edit", "profile-edit", () => { menu.hide(); edit() }),
      ActionRow("Изменить аватар", "Выбрать фото", "photos", "profile-edit-avatar", () => { menu.hide(); editAvatar() }),
      ActionRow("Публичная страница", "Как вас видят в галерее", "globe", "profile-public", () => {
        menu.hide(); void Router.push(authorScreen(user.user_id))
      }))
    menu.show()
  })
  const stat = (value: () => string, title: string, id: string) => UIColumn(
    label(value, 21).style({ lineHeight: 25, fontWeight: "700" }).named(id), label(title, 11, muted),
  ).style({ flex: 1, alignItems: "center", gap: 2 })

  return [
    UIRow(UIButton(UIColumn(() => [Avatar(account.value?.nickname || "?", 76, account.value?.avatar_url)])
      .style({ pointerEvents: "none" })).named("profile-avatar-open").onClick(editAvatar), UIColumn(
      label(() => account.value?.nickname || "Без никнейма", 27).style({ lineClamp: 1, fontWeight: "700" }),
      caption(() => {
        const nickname = account.value?.nickname?.trim()
        return nickname && /^[\p{L}\p{N}_.-]+$/u.test(nickname) ? `@${nickname}` : "Аккаунт MoveLogic"
      }),
    ).style({ gap: 2, flex: 1, flexShrink: 1 })).style({ gap: space.sm, alignItems: "center", minHeight: 92 }).named("profile-card"),
    label(() => account.value?.bio ?? "", 13, muted).style({ display: () => account.value?.bio ? "flex" : "none" }),
    UIRow(
      stat(() => projectCount.value, "проекта", "profile-project-count"),
      stat(() => String(stats.value?.publications ?? "–"), "публикации", "profile-publication-count"),
      stat(() => String(stats.value?.likes_received ?? "–"), "лайков", "profile-like-count"),
    ).style({ minHeight: 70, alignItems: "center", backgroundColor: color.surface, borderRadius: 14 }),
    UIColumn(
      ActionRow("Мои публикации", "Управление интерьерами", "gallery", "profile-section-own", () => showSection("own")),
      ActionRow("Избранное", "Сохранённые идеи", "save", "profile-section-favorites", () => showSection("favorites")),
      ActionRow("Настройки", "Аккаунт и уведомления", "settings", "open-profile-settings", settings),
      ActionRow("Приватность", "Управление данными", "lock", "profile-privacy-link", openPrivacy),
    ).style({ mt: space.xs }),
  ]
}

export function profilePage(options: { signedOut: () => void }) {
  // Rebuilt only when the person changes, not when their nickname or bio does.
  const identity = computed(() => {
    const user = account.value
    return user === undefined ? "unknown" : user === null ? "guest" : user.user_id
  })
  // The member's stats and lists load while the tab is shown: when it opens, and when a sign-in happens on it.
  let shown = false
  let refreshMember: (() => void) | null = null
  let memberMenu: (() => void) | null = null
  const body = UIColumn(() => {
    const who = identity.value
    refreshMember = null
    memberMenu = null
    if (who === "unknown") return accountError.value
      ? [LoadFailed(accountError.value, "profile-retry", () => { void refreshAccount() })]
      : [InlineLoading("Проверяем вход…")]
    const user = account.peek()
    return user ? memberView(user, options.signedOut, (refresh, menu) => {
      refreshMember = refresh
      memberMenu = menu
      if (shown) refresh()
    }) : guestView()
  }).style({ gap: space.md })
  return UIScreen(TabHeader("Профиль", "profileMenu", "open-profile-menu", () => {
    if (memberMenu) memberMenu()
    else void Router.push(settingsScreen())
  }), UIScrollable(Content(960,
    body,
  )).named("profile-scroll").style({ flexGrow: 1 })).named("profile").style({ backgroundColor: color.background, pt: "safe-top" })
    .onOpen(() => { shown = true; refreshMember?.() })
    .onClose(() => { shown = false })
}
