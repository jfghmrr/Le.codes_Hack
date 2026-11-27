/** Small catalog illustrations per category, in the same neutral palette as the 3D models. */
import type { Category } from "./scene/types"

const drawings: Record<Category, string> = {
  sofa: '<rect x="20" y="23" width="80" height="34" rx="9" fill="#B9B1A5"/><rect x="13" y="43" width="94" height="25" rx="8" fill="#D6CFC4"/><path fill="none" d="M30 46V38h60v8M60 39v16" stroke="#A9A194" stroke-width="2"/><path fill="none" d="M24 67v6m72-6v6" stroke="#2B2C30" stroke-width="5"/>',
  armchair: '<rect x="36" y="20" width="48" height="38" rx="8" fill="#9A6644"/><rect x="31" y="49" width="58" height="17" rx="6" fill="#AE7652"/><path fill="none" d="M34 47v24m52-24v24M28 44h15m34 0h15" stroke="#6E4E38" stroke-width="4" stroke-linecap="round"/>',
  chair: '<rect x="44" y="14" width="32" height="30" rx="4" fill="#9B7556"/><rect x="40" y="44" width="40" height="10" rx="3" fill="#DFD9CF"/><path fill="none" d="M44 54v20m32-20v20M46 44V20m28 24V20" stroke="#7D5E45" stroke-width="4" stroke-linecap="round"/>',
  table: '<path fill="none" d="m32 41-4 23m59-23 5 23M43 46l-3 23m38-23 3 23" stroke="#7D5E45" stroke-width="6" stroke-linecap="round"/><path d="m23 36 19-12h55l-18 15H23z" fill="#AD8667"/><path d="M23 36h56l18-12v9L79 47H23z" fill="#9B7556"/>',
  desk: '<path d="M16 30h88v8H16z" fill="#C8B092"/><rect x="70" y="38" width="30" height="36" rx="2" fill="#3E3C40"/><path fill="none" d="M73 50h24m-24 12h24" stroke="#8D8F95" stroke-width="2"/><path fill="none" d="M22 38v36" stroke="#2B2C30" stroke-width="5"/>',
  bed: '<rect x="22" y="21" width="76" height="38" rx="6" fill="#B7AC9D"/><path d="M23 41h74l13 22v10H10V63z" fill="#CDC6BB"/><rect x="28" y="34" width="28" height="13" rx="5" fill="#F3F1EC"/><rect x="64" y="34" width="28" height="13" rx="5" fill="#F3F1EC"/><path d="M10 63h100v7H10z" fill="#DFD9CF"/>',
  wardrobe: '<path d="m34 17 14-7h51l-13 7z" fill="#CFCDC8"/><path d="M86 17l13-7v59l-13 7z" fill="#BDBBB6"/><rect x="34" y="17" width="52" height="59" rx="2" fill="#E3E1DC"/><path fill="none" d="M60 18v58m-5-34v8m10-8v8" stroke="#8D8F95" stroke-width="1.5"/>',
  dresser: '<rect x="22" y="28" width="76" height="38" rx="2" fill="#3E3C40"/><path fill="none" d="M24 40h72M24 53h72" stroke="#8D8F95" stroke-width="2"/><path fill="none" d="M54 34h12M54 47h12M54 60h12" stroke="#C9CBD0" stroke-width="2.5" stroke-linecap="round"/><path fill="none" d="M28 66v8m64-8v8" stroke="#2B2C30" stroke-width="4"/>',
  nightstand: '<rect x="42" y="32" width="36" height="32" rx="2" fill="#3E3C40"/><path fill="none" d="M44 48h32" stroke="#8D8F95" stroke-width="2"/><path fill="none" d="M55 40h10M55 56h10" stroke="#C9CBD0" stroke-width="2.5" stroke-linecap="round"/><path fill="none" d="M46 64v10m28-10v10" stroke="#2B2C30" stroke-width="4"/>',
  shelf: '<rect x="34" y="8" width="52" height="70" rx="1" fill="#E5DACB"/><path fill="none" d="M34 8v70m52-70v70M36 26h48M36 44h48M36 62h48" stroke="#C8B092" stroke-width="4"/><rect x="40" y="13" width="14" height="11" fill="#3E3C40"/><rect x="62" y="49" width="16" height="11" fill="#CDC6BB"/>',
  unknown: '<rect x="34" y="22" width="52" height="46" rx="4" fill="#E9EBEF" stroke="#606571" stroke-width="2" stroke-dasharray="6 5"/>',
}

export const furniturePreview = (category: Category) => UIImage(SvgSource(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 86"><ellipse cx="60" cy="77" rx="48" ry="6" fill="#202332" opacity=".08"/>${drawings[category]}</svg>`,
)).style({ width: "100%", height: 64 })
