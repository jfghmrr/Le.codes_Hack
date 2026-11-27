import type { Furniture } from "./room"

const drawings: Record<Furniture["category"], string> = {
  sofa: '<rect x="20" y="23" width="80" height="34" rx="9" fill="#AAA091"/><rect x="13" y="43" width="94" height="25" rx="8" fill="#CEC4B5"/><path d="M30 46V38h60v8M60 39v16" stroke="#A59B8E" stroke-width="2"/><path d="M24 67v6m72-6v6" stroke="#6A574B" stroke-width="5"/>',
  chair: '<rect x="36" y="20" width="48" height="38" rx="8" fill="#A97052"/><rect x="31" y="49" width="58" height="17" rx="6" fill="#BC8460"/><path d="M34 47v24m52-24v24M28 44h15m34 0h15" stroke="#684936" stroke-width="4" stroke-linecap="round"/>',
  table: '<path d="m32 41-4 23m59-23 5 23M43 46l-3 23m38-23 3 23" stroke="#674B3D" stroke-width="6" stroke-linecap="round"/><path d="m23 36 19-12h55l-18 15H23z" fill="#A58367"/><path d="M23 36h56l18-12v9L79 47H23z" fill="#89684F"/>',
  wardrobe: '<path d="m34 21 14-7h51l-13 7z" fill="#7B7B81"/><path d="M86 21l13-7v55l-13 7z" fill="#4B4B53"/><rect x="34" y="21" width="52" height="55" rx="2" fill="#62626C"/><path d="M60 22v54m-5-32v7m10-7v7" stroke="#B1AFB4" stroke-width="1.5"/>',
  bed: '<rect x="22" y="21" width="76" height="38" rx="6" fill="#788697"/><path d="M23 41h74l13 22v10H10V63z" fill="#9AA9BB"/><rect x="28" y="34" width="28" height="13" rx="5" fill="#EFF0ED"/><rect x="64" y="34" width="28" height="13" rx="5" fill="#EFF0ED"/><path d="M10 63h100v7H10z" fill="#B9C6D4"/>',
}

export const furniturePreview = (category: Furniture["category"]) => UIImage(SvgSource(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 86"><ellipse cx="60" cy="75" rx="48" ry="6" fill="#202332" opacity=".08"/>${drawings[category]}</svg>`,
)).style({ width: "100%", height: 73 })
