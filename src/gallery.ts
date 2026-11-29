/**
 * "Галерея": public layouts people chose to publish. Filters, a publication with its read-only 3D view, likes,
 * favorites, comments, reports, and author profiles. Publications are sanitized copies: no photos or recognition data.
 */
import { account, handleSessionLoss, openSignIn, signInPrompt } from "./auth"
import { openSceneEditor } from "./editor"
import { galleryFiltersScreen } from "./gallery-filters"
import { addComment, deleteComment, getProfile, getPublication, listPublications, report, similarTo, toggleFavorite, toggleLike,
  unpublish } from "./server/gallery.server"
import { listSpaces } from "./server/spaces.server"
import type { CommentItem, GalleryBounds, Profile, PublicationDetail, PublicationQuery, PublicationSummary, RoomType } from "./server/types"
import { Avatar, Badge, CardGrid, Content, DangerButton, DetailScreen, Dialog, EmptyState, ErrorState,
  IconButton, InlineLoading, InteriorCard, InteriorPreview, LoadFailed, MoreButton, Notice, PrimaryButton, ScreenHeader,
  SecondaryButton, SectionHeader, TabHeader, TextArea, TextButton, TextField, caption, card, color, confirmSheet, count,
  describeError, formatArea, formatDate, goBack, icon, isWide, label, muted, pagedList, radius, roomTypeTitle,
  space } from "./ui"

/** Opens a publication inside the current tab, or over the current screen when no tab is shown. */
export function openPublication(publicationId: string) {
  if (UIPager.current) UIPager.push(publicationScreen(publicationId))
  else void Router.push(publicationScreen(publicationId))
}

const openAuthor = (userId: string) => {
  if (UIPager.current) UIPager.push(authorScreen(userId))
  else void Router.push(authorScreen(userId))
}

/** Guests are asked to sign in before an action that needs an account; a 401 from the server asks the same. */
function needsAccount(error: unknown, reason: string) {
  if (!(error instanceof RpcError) || error.status !== 401) return false
  handleSessionLoss(error)
  signInPrompt(reason)
  return true
}

const listQuery = (base: Partial<PublicationQuery>, after: string | null): PublicationQuery => ({
  search: null, room_type: null, sort: "new", favorites_only: false, author_id: null, ...base, after,
})

export function galleryPage() {
  const query = signal("")
  const roomType = signal<RoomType | null>(null)
  const sort = signal<"popular" | "similar" | "new">("new")
  const favoritesOnly = signal(false)
  const bounds = signal<GalleryBounds>({})
  const list = pagedList<PublicationSummary>(async after => {
    try {
      const mode = sort.peek()
      if (mode === "similar" && !favoritesOnly.peek()) {
        const spaces = await listSpaces({ search: null, sort: "updated", after: null })
        const first = spaces.items[0]
        const items = first ? await similarTo(first.space_id) : []
        const term = query.peek().trim().toLowerCase()
        const filter = bounds.peek(), room = roomType.peek()
        return { items: items.filter(post => (!room || post.room_type === room) &&
          (!term || [post.title, post.author.nickname, roomTypeTitle[post.room_type]].some(value => value.toLowerCase().includes(term))) &&
          (filter.rooms === undefined || post.rooms === filter.rooms) &&
          (filter.min_area === undefined || (post.area_m2 !== null && post.area_m2 >= filter.min_area)) &&
          (filter.max_area === undefined || (post.area_m2 !== null && post.area_m2 <= filter.max_area))), next: null }
      }
      return await listPublications(listQuery({ search: query.peek() || null, room_type: roomType.peek(), sort: mode === "new" ? "new" : "popular",
        favorites_only: favoritesOnly.peek(), bounds: bounds.peek() }, after))
    } catch (error) {
      handleSessionLoss(error)
      throw error
    }
  })
  const hasBounds = () => Object.values(bounds.value).some(value => value !== undefined)
  const filtered = () => !!query.value || roomType.value !== null || favoritesOnly.value || hasBounds()
  const change = (apply: () => void) => { apply(); void list.reload() }
  let typing = 0
  const search = TextField("gallery-search", "Интерьер, стиль или площадь", { type: "search", maxLength: 80 })
    .style({ height: 44, minHeight: 44, pl: 42, fontSize: 13 })
  search.onChange(value => {
    clearTimeout(typing)
    typing = setTimeout(() => { if (query.peek() !== value.trim()) change(() => { query.value = value.trim() }) }, 300)
  })
  const guestFavorites = () => favoritesOnly.value && account.value === null

  type Reaction = Partial<Pick<PublicationSummary, "liked" | "likes" | "favorited" | "favorites">>
  const reactions = new WeakMap<PublicationSummary, Signal<Reaction>>()
  const reactionFor = (post: PublicationSummary) => {
    const previous = reactions.get(post)
    if (previous) return previous
    const state = signal<Reaction>({})
    reactions.set(post, state)
    return state
  }
  const pending = signal(new Set<string>())
  const reactionKey = (id: string, kind: "like" | "favorite") => `${id}:${kind}`
  const toggleReaction = async (id: string, kind: "like" | "favorite") => {
    const reason = kind === "like" ? "Войдите, чтобы поставить отметку «нравится»." : "Войдите, чтобы сохранить публикацию."
    const viewer = account.peek()
    if (viewer === null) { signInPrompt(reason); return }
    const key = reactionKey(id, kind)
    if (pending.peek().has(key)) return
    pending.value = new Set([...pending.peek(), key])
    try {
      const patch = kind === "like" ? await toggleLike(id) : await toggleFavorite(id)
      if (account.peek()?.user_id !== viewer.user_id) return
      const items = list.items.peek()
      const post = items.find(item => item.publication_id === id)
      if (post) {
        const state = reactionFor(post)
        state.value = { ...state.peek(), ...patch }
        if (favoritesOnly.peek() && "favorited" in patch && !patch.favorited) {
          list.items.value = items.filter(item => item.publication_id !== id)
        }
      }
    } catch (error) {
      if (!needsAccount(error, reason)) toast(describeError(error))
    } finally {
      const remaining = new Set(pending.peek())
      remaining.delete(key)
      pending.value = remaining
    }
  }
  const reactionActions = (post: PublicationSummary) => {
    const state = reactionFor(post)
    const control = (kind: "like" | "favorite", active: () => boolean, total: () => number,
      glyph: "heart" | "save", filled: "heartFilled" | "saveFilled", title: string, undo: string) => {
      const waiting = () => pending.value.has(reactionKey(post.publication_id, kind))
      const id = `gallery-${kind}-${post.publication_id}`
      return UIButton(UIRow(
        icon(glyph, muted, 16).style({ display: () => active() ? "none" : "flex" }),
        icon(filled, color.accentPressed, 16).style({ display: () => active() ? "flex" : "none" }),
        label(() => String(total()), 12, () => active() ? color.accentPressed : muted)
          .named(`${id}-count`).style({ fontWeight: "600" }),
      ).style({ gap: 4, alignItems: "center", pointerEvents: "none" }))
        .named(id).onClick(() => { void toggleReaction(post.publication_id, kind) })
        .onLongPress(() => toast(active() ? undo : title))
        .style({ minWidth: 44, minHeight: 44, px: 6, borderRadius: radius.small, justifyContent: "center",
          alignItems: "center", opacity: () => waiting() ? 0.5 : 1, $pressed: { backgroundColor: color.accentSoft },
          $focused: { borderWidth: 1, borderColor: color.accentPressed } })
    }
    return UIRow(
      control("like", () => state.value.liked ?? post.liked, () => state.value.likes ?? post.likes,
        "heart", "heartFilled", "Нравится", "Убрать отметку «нравится»"),
      control("favorite", () => state.value.favorited ?? post.favorited, () => state.value.favorites ?? post.favorites,
        "save", "saveFilled", "Сохранить в избранное", "Убрать из избранного"),
    ).style({ gap: 2, flexShrink: 0 })
  }

  const body = UIColumn(() => {
    if (guestFavorites()) return [EmptyState("Избранное доступно после входа",
      "Войдите, чтобы сохранять публикации и видеть их на любом устройстве.", "save",
      PrimaryButton("Войти по почте", "gallery-signin", () => openSignIn("code"), "mail")).named("gallery-favorites-guest")]
    const status = list.status.value
    if (status === "idle" || (status === "loading" && !list.items.value.length)) return [InlineLoading("Загружаем галерею…")]
    if (status === "failed") return [LoadFailed(list.error.value, "gallery-retry", () => { void list.reload() })]
    if (sort.value === "similar" && !favoritesOnly.value && !list.items.value.length && !filtered()) return [EmptyState("Пока нет похожих интерьеров",
      "Подборка появится, когда в вашем проекте будут размеры и найдутся публикации с похожей планировкой.", "gallery")]
    if (!list.items.value.length && !filtered()) return [EmptyState("Пока нет публикаций",
      "Когда кто-то опубликует план из своих пространств, он появится здесь. Начните с раздела «Пространства».", "gallery")
      .named("gallery-empty")]
    if (!list.items.value.length) return [EmptyState(favoritesOnly.value ? "В избранном пусто" : "Ничего не нашлось",
      favoritesOnly.value ? "Сохраняйте понравившиеся публикации кнопкой с закладкой." : "Измените фильтры или запрос.", "search")
      .named("gallery-no-results")]
    return [
      ErrorState(() => list.error.value),
      ...list.items.value.slice(0, 1).map(item => GalleryCard(item, true, reactionActions(item))),
      CardGrid(list.items.value.slice(1).map(item => GalleryCard(item, false, reactionActions(item)))),
      MoreButton(list, "gallery-more"),
    ]
  }).style({ gap: 24 })

  const choose = (value: "popular" | "similar" | "new", title: string, width: number) =>
    UIButton(label(title, 12, () => sort.value === value ? color.surface : muted).style({ fontWeight: "600" }))
      .named(`gallery-sort-${value}`).onClick(() => change(() => { sort.value = value; favoritesOnly.value = false }))
      .style({ width, minHeight: 34, borderRadius: 17, alignItems: "center", justifyContent: "center",
        borderWidth: 1, borderColor: () => sort.value === value ? color.primary : color.border,
        backgroundColor: () => sort.value === value ? color.primary : color.surface })
  const screen = UIScreen(TabHeader("Галерея", "galleryFilters", "open-gallery-filters", () => {
    void Router.push(galleryFiltersScreen(bounds.peek(), roomType.peek(), (value, type) => change(() => {
      bounds.value = value
      roomType.value = type
    }), favoritesOnly.peek(), () => {
      favoritesOnly.value = !favoritesOnly.peek()
      if (!guestFavorites()) void list.reload()
    }))
  }), UIScrollable(Content(960,
    UIColumn(search, UIColumn(icon("gallerySearch", muted, 24)).style({ position: "absolute", left: 12, top: 10, pointerEvents: "none" }))
      .style({ position: "relative", width: "100%" }),
    UIRow(choose("new", "Новые", 67), choose("popular", "Для вас", 75), choose("similar", "Похожие", 81)).style({ gap: 8 }),
    body,
  ).style({ pt: 12, gap: 14 })).named("gallery-scroll").style({ flexGrow: 1 }).onRefresh(() => list.reload(true)))
    .named("gallery").style({ backgroundColor: color.background, pt: "safe-top" })
  screen.onOpen(() => { void list.reload(true) })
  return screen
}

function GalleryCard(post: PublicationSummary, featured: boolean, actions: UINode) {
  const height = featured ? 230 : 172
  const failed = signal(false)
  const area = formatArea(post.area_m2)
  const open = () => openPublication(post.publication_id)
  const cover = UIColumn(
    post.cover_url ? UIImage(post.cover_url).onError(() => { failed.value = true }).style({ width: "100%", height, objectFit: "cover",
      display: () => failed.value ? "none" : "flex" }) : null,
    UIColumn(InteriorPreview(post.preview, height)).style({ display: () => !post.cover_url || failed.value ? "flex" : "none" }),
    post.area_m2 !== null ? UIColumn(label(area, 11).named(`publication-area-${post.publication_id}`)
      .style({ fontWeight: "600", textAlign: "center" }))
      .style({ position: "absolute", left: 12, top: 12, minWidth: 76, px: space.xs, height: 26, borderRadius: 13,
        alignItems: "center", justifyContent: "center", backgroundColor: color.surface }) : null,
  ).style({ position: "relative", width: "100%", height, borderRadius: 14, overflow: "hidden" })
  return UIColumn(
    UIButton(cover).named(`publication-${post.publication_id}`).onClick(open).style({ width: "100%" }),
    UIRow(
      UIButton(UIColumn(
        label(post.title, featured ? 21 : 14).style({ fontWeight: featured ? "700" : "600", lineClamp: 1 }),
        label(`${post.author.nickname} · ${roomTypeTitle[post.room_type]}`, featured ? 12 : 11, muted)
          .style({ lineClamp: 1 }),
      ).style({ gap: 2, width: "100%", pointerEvents: "none" })).onClick(open).style({ flex: 1, minWidth: 0, alignItems: "stretch" }),
      actions,
    ).style({ alignItems: "center", gap: 4 }),
  ).style({ gap: 4, padding: space.sm, pb: space.xxs, width: "100%", backgroundColor: color.surface,
    borderWidth: 1, borderColor: color.border, borderRadius: radius.card })
}

// ---- Publication --------------------------------------------------------------------------------------------

const reportReasons: [string, string][] = [["spam", "Спам или реклама"], ["offensive", "Оскорбительное содержание"],
  ["copyright", "Чужая работа"], ["other", "Другое"]]

function reportDialog(publicationId: string) {
  const reason = signal("")
  const busy = signal(false)
  const failure = signal("")
  const dialog = Dialog("report", "Пожаловаться",
    caption("Выберите причину. Жалобу получит команда MoveLogic."),
    UIColumn(reportReasons.map(([code, title]) => {
      const selected = () => reason.value === code
      return UIButton(UIRow(
        UIColumn(UIColumn().style({ width: 8, height: 8, borderRadius: 4,
          backgroundColor: () => selected() ? color.accentPressed : "transparent" }))
          .style({ width: 19, height: 19, borderRadius: 10, borderWidth: 1, flexShrink: 0,
            borderColor: () => selected() ? color.accentPressed : muted, alignItems: "center", justifyContent: "center" }),
        label(title, 14).style({ flex: 1, flexShrink: 1, fontWeight: "600" }),
      ).style({ alignItems: "center", gap: space.sm, width: "100%", pointerEvents: "none" }))
        .named(`report-reason-${code}`).onClick(() => { reason.value = code; failure.value = "" })
        .style({ minHeight: 44, px: space.sm, py: 4, borderRadius: radius.small,
          backgroundColor: () => selected() ? color.accentSoft : color.surfaceSecondary,
          $focused: { borderWidth: 1, borderColor: color.accentPressed } })
    })).style({ gap: 4 }),
    ErrorState(() => failure.value),
    UIColumn(
      PrimaryButton(() => busy.value ? "Отправляем…" : "Отправить жалобу", "report-send", () => {
        if (!reason.peek()) { failure.value = "Выберите причину."; return }
        busy.value = true
        failure.value = ""
        report(publicationId, reason.peek()).then(() => {
          dialog.hide()
          toast("Жалоба отправлена. Спасибо.")
        }, error => {
          if (needsAccount(error, "Войдите, чтобы отправить жалобу.")) dialog.hide()
          else failure.value = describeError(error)
        }).finally(() => { busy.value = false })
      }, "flag", () => busy.value),
      TextButton("Отмена", "report-cancel", () => dialog.hide()),
    ).style({ gap: space.xs }))
  dialog.show()
}

function commentRow(comment: CommentItem, remove: (comment: CommentItem) => void, parent?: CommentItem, reply?: () => void) {
  return UIRow(
    Avatar(comment.author.nickname, 28),
    UIColumn(
      UIRow(label(comment.author.nickname, 14).style({ fontWeight: "600", flexShrink: 1, lineClamp: 1 }),
        caption(formatDate(comment.created_at))).style({ gap: 4, alignItems: "center", flexWrap: "wrap" }),
      comment.reply_to_id ? caption(parent ? `Ответ для ${parent.author.nickname}` : "Ответ на комментарий") : null,
      label(comment.text, 15),
      reply ? TextButton("Ответить", `reply-comment-${comment.comment_id}`, reply).style({ alignSelf: "flex-start", px: 0, py: 0 }) : null,
    ).style({ flex: 1, minWidth: 0, gap: 4 }),
    comment.own ? UIButton(UIRow(icon("trash", color.error, 15)).style({ pointerEvents: "none" }))
      .named(`delete-comment-${comment.comment_id}`).onClick(() => remove(comment))
      .onLongPress(() => toast("Удалить комментарий"))
      .style({ width: 44, height: 44, alignItems: "center", justifyContent: "center", flexShrink: 0, borderRadius: radius.small,
        $pressed: { backgroundColor: color.errorSoft }, $focused: { borderWidth: 1, borderColor: color.error } }) : null,
  ).style({ gap: space.xs, alignItems: "flex-start", padding: space.sm, pr: space.xxs,
    borderRadius: radius.control, backgroundColor: color.surfaceSecondary })
}

export function publicationScreen(publicationId: string) {
  const detail = signal<PublicationDetail | null>(null)
  const status = signal<"loading" | "ready" | "failed">("loading")
  const error = signal("")
  const liked = signal(false), likes = signal(0)
  const favorited = signal(false), favorites = signal(0)
  const comments = signal<CommentItem[]>([])
  const sending = signal(false)
  const commentError = signal("")

  const load = async () => {
    if (!detail.peek()) status.value = "loading"
    error.value = ""
    try {
      const value = await getPublication(publicationId)
      detail.value = value
      liked.value = value.publication.liked
      likes.value = value.publication.likes
      favorited.value = value.publication.favorited
      favorites.value = value.publication.favorites
      comments.value = value.comments
      status.value = "ready"
    } catch (failure) {
      handleSessionLoss(failure)
      error.value = describeError(failure, "Не удалось открыть публикацию.")
      if (!detail.peek()) status.value = "failed"
    }
  }

  // A toggle in flight ignores further taps: two quick taps would otherwise toggle twice.
  let liking = false, saving = false
  const like = async () => {
    if (account.value === null) { signInPrompt("Войдите, чтобы ставить отметки «нравится»."); return }
    if (liking) return
    liking = true
    try {
      const result = await toggleLike(publicationId)
      liked.value = result.liked
      likes.value = result.likes
    } catch (failure) {
      if (!needsAccount(failure, "Войдите, чтобы ставить отметки «нравится».")) toast(describeError(failure))
    } finally {
      liking = false
    }
  }
  const favorite = async () => {
    if (account.value === null) { signInPrompt("Войдите, чтобы сохранять публикации в избранное."); return }
    if (saving) return
    saving = true
    try {
      const result = await toggleFavorite(publicationId)
      favorited.value = result.favorited
      favorites.value = result.favorites
      toast(result.favorited ? "Сохранено в избранном" : "Убрано из избранного")
    } catch (failure) {
      if (!needsAccount(failure, "Войдите, чтобы сохранять публикации в избранное.")) toast(describeError(failure))
    } finally {
      saving = false
    }
  }
  const send = async (field: ReturnType<typeof TextArea>, reply: Signal<CommentItem | null>) => {
    const value = field.value.trim()
    if (!value) { commentError.value = "Напишите комментарий."; return }
    if (sending.peek()) return
    sending.value = true
    commentError.value = ""
    try {
      const comment = await addComment(publicationId, value, reply.peek()?.comment_id)
      comments.value = [...comments.peek(), comment]
      field.value = ""
      reply.value = null
    } catch (failure) {
      if (!needsAccount(failure, "Войдите, чтобы оставлять комментарии.")) commentError.value = describeError(failure)
    } finally {
      sending.value = false
    }
  }
  const removeComment = async (comment: CommentItem) => {
    const sure = await confirmSheet({ id: "delete-comment", title: "Удалить комментарий?", message: "Комментарий исчезнет у всех.",
      confirm: "Удалить", destructive: true })
    if (!sure) return
    try {
      await deleteComment(comment.comment_id)
      comments.value = comments.peek().filter(item => item.comment_id !== comment.comment_id)
    } catch (failure) {
      toast(describeError(failure, "Не удалось удалить комментарий."))
    }
  }
  const withdraw = async () => {
    const sure = await confirmSheet({ id: "unpublish", title: "Снять с публикации?",
      message: "Публикация исчезнет из галереи. Ваше пространство останется.", confirm: "Снять",
      destructive: true })
    if (!sure) return
    try {
      await unpublish(publicationId)
      toast("Публикация снята")
      goBack()
    } catch (failure) {
      toast(describeError(failure, "Не удалось снять публикацию."))
    }
  }
  const view3d = async () => {
    const value = detail.peek()
    if (!value) return
    try {
      await openSceneEditor({ space_id: null, title: value.publication.title, source: value.scene, variant: null, read_only: true })
    } catch (failure) {
      toast(describeError(failure, "Не удалось открыть 3D-просмотр."))
    }
  }

  const counter = (glyph: "heart" | "save", id: string, active: () => boolean, value: () => number, run: () => void, title: string) =>
    UIButton(UIRow(icon(glyph, () => active() ? color.accent : muted, 20), label(() => String(value()), 15,
      () => active() ? color.accentPressed : muted).style({ fontWeight: "600" }).named(`${id}-count`))
      .style({ gap: 6, alignItems: "center", pointerEvents: "none" }))
      .named(id).onClick(run).onLongPress(() => toast(title))
      .style({ minHeight: 44, minWidth: 64, px: space.sm, borderRadius: radius.control, borderWidth: 1,
        borderColor: () => active() ? color.accent : color.border, backgroundColor: () => active() ? color.accentSoft : color.surface,
        justifyContent: "center", $pressed: { backgroundColor: color.accentSoft } })

  // Each part follows only its own signals, so a new comment does not rebuild the page.
  const replies = signal<CommentItem | null>(null)
  const inlineReply = signal<CommentItem | null>(null)
  const commentsBlock = (full = false) => {
    const reply = full ? replies : inlineReply
    const discussionLink = () => TextButton("Открыть обсуждение", "publication-discussion", () => {
      replies.value = null
      commentError.value = ""
      void Router.push(DetailScreen("discussion", ScreenHeader("Обсуждение", "discussion-back", () => Router.pop()),
        Content(640, label(detail.peek()?.publication.title ?? "Публикация", 22), commentsBlock(true)), true))
    }).style({ px: 0, minWidth: 0, flexShrink: 1 })
    return card(
      UIRow(label("Комментарии", 18).style({ flex: 1 }),
        UIRow(() => [Badge(String(comments.value.length))])).style({ alignItems: "center", gap: space.xs }),
      UIColumn(() => comments.value.length
        ? (full ? comments.value : comments.value.slice(-3)).map(comment => commentRow(comment,
          item => { void removeComment(item) }, comments.value.find(parent => parent.comment_id === comment.reply_to_id),
          full && account.value ? () => { reply.value = comment } : undefined))
        : [caption("Комментариев пока нет.")]).style({ gap: space.xs }),
      UIColumn(() => {
        if (account.value === null) return [caption("Комментарии доступны после входа."),
          TextButton("Войти по почте", "comment-signin", () => openSignIn("code"), "mail").style({ alignSelf: "flex-start", px: 0 }),
          full ? null : discussionLink().style({ alignSelf: "flex-start" })]
        const field = TextArea(full ? "discussion-text" : "comment-text", "Ваш комментарий", 500).style({ minHeight: 78, maxHeight: 180 })
        return [
          UIRow(caption(() => `Ответ для ${reply.value?.author.nickname ?? ""}`).style({ flex: 1, flexShrink: 1 }),
            TextButton("Отменить ответ", "comment-cancel-reply", () => { reply.value = null }).style({ px: 6, py: 0 }),
          ).style({ display: () => reply.value ? "flex" : "none", gap: 4, alignItems: "center",
            pl: space.xs, borderRadius: radius.small, backgroundColor: color.surfaceSecondary }),
          field, ErrorState(() => commentError.value),
          UIRow(full ? null : discussionLink(), UIButton(UIColumn(label(() => sending.value ? "Отправляем…" : "Отправить", 13, color.surface)
            .style({ fontWeight: "600", textAlign: "center" })).style({ minHeight: 34, px: space.sm,
            borderRadius: radius.small, backgroundColor: () => sending.value ? color.disabled : color.primary,
            alignItems: "center", justifyContent: "center", pointerEvents: "none" }))
            .named(full ? "discussion-send" : "comment-send").onClick(() => { void send(field, reply) })
            .style({ minHeight: 44, flexShrink: 0, ml: "auto", justifyContent: "center", borderRadius: radius.small,
              $pressed: { opacity: 0.75 }, $focused: { borderWidth: 1, borderColor: color.accentPressed } }),
          ).style({ alignItems: "center", gap: space.xs }),
        ]
      }).style({ gap: 6 }),
    ).named(full ? "discussion-comments" : "comments").style({ gap: space.sm })
  }

  const body = UIColumn(() => {
    const value = detail.value
    if (status.value === "loading" && !value) return [InlineLoading("Загружаем публикацию…")]
    if (!value) return [LoadFailed(error.value, "publication-retry", () => { void load() })]
    const publication = value.publication
    return [
      UIColumn(
        UIColumn(InteriorPreview(publication.preview, isWide() ? 340 : 240)).style({ width: isWide() ? "55%" : "100%" }),
        UIColumn(
          UIRow(Badge(roomTypeTitle[publication.room_type] ?? roomTypeTitle.other),
            caption(`Опубликовано ${formatDate(publication.created_at)}`)).style({ gap: space.xs, alignItems: "center", flexWrap: "wrap" }),
          label(publication.title, 24).style({ lineClamp: 3 }),
          label([formatArea(publication.area_m2), count(publication.rooms, ["комната", "комнаты", "комнат"])].join(" · "), 15, muted),
          UIButton(UIRow(Avatar(publication.author.nickname, 36),
            UIColumn(label(publication.author.nickname, 15).style({ fontWeight: "600", lineClamp: 1 }), caption("Автор"))
              .style({ flex: 1, flexShrink: 1 }),
            icon("chevronRight", muted, 20)).style({ gap: space.sm, alignItems: "center", pointerEvents: "none", width: "100%" }))
            .named("publication-author").onClick(() => openAuthor(publication.author.user_id))
            .style({ minHeight: 52, padding: space.xs, borderRadius: radius.control, $pressed: { backgroundColor: color.surfaceSecondary } }),
          UIRow(
            counter("heart", "publication-like", () => liked.value, () => likes.value, () => { void like() }, "Нравится"),
            counter("save", "publication-favorite", () => favorited.value, () => favorites.value, () => { void favorite() }, "В избранное"),
            UIRow(icon("comment", muted, 20), label(() => String(comments.value.length), 15, muted)).style({ gap: 6, alignItems: "center", px: space.xs }),
          ).style({ gap: space.xs, alignItems: "center", flexWrap: "wrap" }),
          PrimaryButton("Открыть в 3D", "publication-3d", () => { void view3d() }, "cube"),
        ).style({ flexGrow: isWide() ? 1 : 0, flexShrink: 1, flexBasis: isWide() ? 0 : "auto", gap: space.sm }),
      ).style({ gap: space.lg, flexDirection: isWide() ? "row" : "column" }),
      value.description ? card(SectionHeader("Описание"), label(value.description, 16)) : null,
      commentsBlock(),
      publication.own ? DangerButton("Снять с публикации", "publication-unpublish", () => { void withdraw() }, "trash") : null,
    ]
  }).style({ gap: space.md })

  const screen = DetailScreen("publication",
    ScreenHeader(() => detail.value?.publication.title ?? "Публикация", "publication-back", goBack,
      IconButton("Пожаловаться", "flag", "publication-report", () => reportDialog(publicationId))),
    Content(960, body))
  screen.onOpen(() => { void load() })
  return screen
}

// ---- Author -------------------------------------------------------------------------------------------------

export function authorScreen(userId: string) {
  const profile = signal<Profile | null>(null)
  const profileError = signal("")
  const list = pagedList<PublicationSummary>(after => listPublications(listQuery({ author_id: userId }, after)))
  const load = async () => {
    profileError.value = ""
    try { profile.value = await getProfile(userId) } catch (failure) { profileError.value = describeError(failure, "Профиль недоступен.") }
    void list.reload(true)
  }
  const body = UIColumn(
    UIColumn(() => {
      const value = profile.value
      if (profileError.value && !value) return [LoadFailed(profileError.value, "author-retry", () => { void load() })]
      if (!value) return [InlineLoading("Загружаем профиль…")]
      return [UIRow(Avatar(value.nickname, 64), UIColumn(
        label(value.nickname, 22).style({ lineClamp: 2 }),
        caption([count(value.publications, ["публикация", "публикации", "публикаций"]),
          `${count(value.likes_received, ["отметка", "отметки", "отметок"])} «нравится»`].join(" · ")),
        value.own ? Badge("Это вы", "accent") : null,
      ).style({ flex: 1, flexShrink: 1, gap: 4 })).style({ gap: space.md, alignItems: "center" }),
      value.bio ? label(value.bio, 16) : null]
    }).style({ gap: space.md }),
    SectionHeader("Публикации"),
    UIColumn(() => {
      const status = list.status.value
      if (status === "idle" || (status === "loading" && !list.items.value.length)) return [InlineLoading("Загружаем публикации…")]
      if (status === "failed") return [LoadFailed(list.error.value, "author-list-retry", () => { void list.reload() })]
      if (!list.items.value.length) return [caption("У автора пока нет публикаций.")]
      return [CardGrid(list.items.value.map(item => InteriorCard(item, () => openPublication(item.publication_id)))),
        MoreButton(list, "author-more")]
    }).style({ gap: space.md }),
  ).style({ gap: space.lg })
  const screen = DetailScreen("author", ScreenHeader(() => profile.value?.nickname ?? "Автор", "author-back"), Content(960, body))
  screen.onOpen(() => { void load() })
  return screen
}
