import { startScreen } from "./src/home"
import { applyTheme } from "./src/ui"

applyTheme()
Router.init(startScreen())
