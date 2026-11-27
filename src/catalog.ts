/** Furniture catalog for virtual items (physical_kind "virtual"). Sizes are typical retail sizes, not measurements. */
import type { Category, Dimensions } from "./scene/types"

export type CatalogCategory = Exclude<Category, "unknown">
export type CatalogGroup = "soft" | "tables" | "bedroom" | "storage"

export type CatalogItem = {
  /** Stored as SceneObject.asset_id; matches the contract id pattern. */
  asset_id: string
  category: CatalogCategory
  name: string
  group: CatalogGroup
  dimensions: Dimensions
  keywords: string[]
}

/** Singular Russian names; also the default name of an object of that category. */
export const categoryNames: Record<Category, string> = {
  sofa: "Диван", armchair: "Кресло", chair: "Стул", table: "Стол", desk: "Письменный стол", bed: "Кровать",
  wardrobe: "Шкаф", dresser: "Комод", nightstand: "Тумба", shelf: "Стеллаж", unknown: "Предмет",
}

export const groupNames: Record<CatalogGroup, string> = {
  soft: "Мягкая мебель", tables: "Столы", bedroom: "Спальня", storage: "Хранение",
}

const item = (asset_id: string, category: CatalogCategory, name: string, group: CatalogGroup,
  width_m: number, depth_m: number, height_m: number, keywords: string[]): CatalogItem =>
  ({ asset_id, category, name, group, dimensions: { width_m, depth_m, height_m }, keywords })

export const catalog: CatalogItem[] = [
  item("sofa_3", "sofa", "Диван трёхместный", "soft", 2.1, 0.92, 0.84, ["диван", "софа"]),
  item("sofa_2", "sofa", "Диван двухместный", "soft", 1.6, 0.88, 0.82, ["диван", "софа"]),
  item("armchair", "armchair", "Кресло", "soft", 0.82, 0.84, 0.86, ["кресло"]),
  item("chair", "chair", "Стул", "soft", 0.46, 0.52, 0.86, ["стул"]),
  item("table_coffee", "table", "Журнальный стол", "tables", 1.1, 0.6, 0.42, ["стол", "журнальный"]),
  item("table_dining", "table", "Обеденный стол", "tables", 1.4, 0.8, 0.75, ["стол", "обеденный", "кухня"]),
  item("desk", "desk", "Письменный стол", "tables", 1.2, 0.6, 0.75, ["стол", "письменный", "рабочий"]),
  item("bed_double", "bed", "Кровать двуспальная", "bedroom", 1.66, 2.1, 0.95, ["кровать", "спальня"]),
  item("bed_single", "bed", "Кровать односпальная", "bedroom", 0.96, 2.04, 0.85, ["кровать", "спальня"]),
  item("nightstand", "nightstand", "Тумба прикроватная", "bedroom", 0.45, 0.4, 0.52, ["тумба", "тумбочка"]),
  item("wardrobe", "wardrobe", "Шкаф", "storage", 1.2, 0.6, 2.1, ["шкаф", "гардероб"]),
  item("dresser", "dresser", "Комод", "storage", 1.0, 0.48, 0.85, ["комод"]),
  item("shelf", "shelf", "Стеллаж", "storage", 0.8, 0.35, 1.8, ["стеллаж", "полка", "книги"]),
]

export function findCatalogItem(asset_id: string): CatalogItem | null {
  return catalog.find(entry => entry.asset_id === asset_id) ?? null
}

/** Case-insensitive search over names and keywords, optionally limited to one group. */
export function searchCatalog(query: string, group: CatalogGroup | "all"): CatalogItem[] {
  const words = query.trim().toLowerCase().replace(/ё/g, "е").split(/\s+/).filter(Boolean)
  return catalog.filter(entry => {
    if (group !== "all" && entry.group !== group) return false
    const haystack = [entry.name, ...entry.keywords].join(" ").toLowerCase().replace(/ё/g, "е")
    return words.every(word => haystack.includes(word))
  })
}
