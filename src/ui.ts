export const ink = "#192420", muted = "#53655B", green = "#24594A", paper = "#F7F7F3", line = "#DCE4DB"

export const label = (value: string | (() => string), size = 15, color = ink) =>
  UIText(value).style({ color, fontSize: size, fontWeight: size >= 18 ? "700" : "500" })

export const button = (title: string, id: string, action: () => void, primary = false) =>
  UIButton(label(title, 15, primary ? "#FFFFFF" : green)).named(id).onClick(action)
    .style({ minHeight: 46, px: 13, py: 7, borderRadius: 11, alignItems: "center", justifyContent: "center",
      backgroundColor: primary ? green : "#E7EEE7", $pressed: { opacity: 0.75 },
      $focused: { borderWidth: 2, borderColor: "#BA854A" } })
