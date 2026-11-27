// Welcome to LeCodes — the whole SDK is available as globals, no imports needed.
// Run it live on a device with `lecodes dev`, or bundle it with `lecodes compile -o app.js`.

let count = 0

const counter = UIText("Taps: 0").style({ color: "#9fb0d0", fontSize: 22, marginTop: 18 })

const button = UIButton(UIText("Tap me").style({ color: "#ffffff", fontSize: 22 }))
  .style({
    backgroundColor: "#4f7cff",
    borderRadius: 14,
    paddingVertical: 16,
    paddingHorizontal: 40,
    marginTop: 24,
    alignItems: "center",
    justifyContent: "center",
    $hovered: { backgroundColor: "#6b91ff" }, // the mouse over it (desktop); $pressed is the press
  })
  .named("tap") // names make elements targetable in tests/*.flow.json (see CLAUDE.md)
  .onClick(() => {
    count++
    counter.text = "Taps: " + count
  })

const screen = UIScreen(
  UIColumn(UIText("Hello, LeCodes").style({ color: "#ffffff", fontSize: 32 }), button, counter)
    .style({ backgroundColor: "#2b3550", borderRadius: 24, padding: 40, alignItems: "center" }),
)
  .style({ backgroundColor: "#1e2230", alignItems: "center", justifyContent: "center", padding: 40 })
  .named("home") // the screen root's name is what tests' `expect: { screen: … }` reads

screen.open()
