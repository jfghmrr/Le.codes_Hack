import type { GalleryBounds, RoomType } from "./server/types"
import { Content, DetailScreen, ErrorState, Field, FilterChip, PrimaryButton, ScreenHeader, SecondaryButton, TextField,
  caption, card, label, roomTypeTitle, roomTypes, space } from "./ui"

export function galleryFiltersScreen(initial: GalleryBounds, initialType: RoomType | null,
  apply: (bounds: GalleryBounds, roomType: RoomType | null) => void, favorites = false, toggleFavorites?: () => void) {
  const type = signal(initialType), error = signal("")
  const input = (id: string, placeholder: string, value: number | undefined) =>
    TextField(id, placeholder, { value: value?.toString(), maxLength: 8 }).style({ type: "decimal" })
  const min = input("gallery-min-area", "От", initial.min_area), max = input("gallery-max-area", "До", initial.max_area)
  const rooms = input("gallery-room-count", "Любое", initial.rooms)
  const read = (field: UIInput) => field.value.trim() ? Number(field.value.trim().replace(",", ".")) : undefined
  const close = () => Router.pop()
  const confirm = () => {
    const low = read(min), high = read(max), n = read(rooms)
    if ([low, high].some(value => value !== undefined && (!Number.isFinite(value) || value <= 0 || value > 10000)) ||
      (low !== undefined && high !== undefined && low > high)) { error.value = "Укажите площадь до 10 000 м². Минимум должен быть меньше максимума."; return }
    if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > 30)) { error.value = "Укажите от 1 до 30 комнат."; return }
    apply({ min_area: low, max_area: high, rooms: n }, type.peek())
    close()
  }
  return DetailScreen("gallery-filters", ScreenHeader("Фильтры галереи", "gallery-filters-back", close), Content(580,
    card(label("Тип комнаты", 20), UIRow(FilterChip("Все", "filters-type-all", () => type.value === null, () => { type.value = null }),
      ...roomTypes.map(value => FilterChip(roomTypeTitle[value], `filters-type-${value}`, () => type.value === value,
        () => { type.value = value }))).style({ flexWrap: "wrap", gap: space.xs })),
    card(label("Размер пространства", 20), caption("Можно заполнить только нижнюю или верхнюю границу."),
      UIRow(UIColumn(Field("Площадь от, м²", min)).style({ flex: 1 }), UIColumn(Field("Площадь до, м²", max)).style({ flex: 1 }))
        .style({ gap: space.sm }), Field("Число комнат", rooms)),
    ErrorState(() => error.value),
    PrimaryButton("Применить фильтры", "gallery-filters-apply", confirm, "check"),
    SecondaryButton("Сбросить", "gallery-filters-reset", () => { apply({}, null); close() }, "refresh"),
    toggleFavorites ? SecondaryButton(favorites ? "Все публикации" : "Избранное", "gallery-favorites", () => {
      toggleFavorites(); close()
    }, "save") : null,
  ), true)
}
