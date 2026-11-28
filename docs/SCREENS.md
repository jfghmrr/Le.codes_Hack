# MoveLogic screen inventory

See [V64.md](V64.md) for the exact approved board nodes and their current verification status.

The current visual reference is [MoveLogic_V6_4_All 1](https://www.figma.com/design/KDjd3I3q4nz9V2wTxf41kk?node-id=24-26382). Its visible design-system sheet and mobile and tablet layouts were reviewed in Figma. The Figma connector was rate-limited, so exact source vectors and node-level measurements could not be exported.

The Studio update applies the mineral palette, Inter, SVG controls and spacing across screens. It reworks sign-in and code verification, the three-tab home with assistant entry, photo and manual room creation, project and gallery card hierarchy, assistant messages and proposals, profile destinations, and the tablet editor. The app draws its room illustration and isometric thumbnails locally. Yandex sign-in remains unavailable. The in-scene move, rotation, collision and size overlays share the interactive editor instead of using a separate full screen for every tool.

The table records the earlier product inventory, verified against the original specification and the [V2 frames](https://www.figma.com/design/KDjd3I3q4nz9V2wTxf41kk?node-id=6-163) on 2026-11-27.

“State” below means the functionality is available as a state or panel of the named screen. Phone checks are pending for camera, OS permissions, gestures and performance.

| Figma | App |
| --- | --- |
| 01 / Account / Welcome | Welcome with guest, sign-in and registration entry points. |
| 02 / Account / Sign in | Email-code or password sign-in. Yandex ID requires an OAuth integration and credentials. |
| 03 / Account / Register | Registration screen using a verified email code. |
| 04 / Account / Verify | Six-digit code step within sign-in, registration and recovery. Hosted email delivery needs a live check. |
| 05 / Account / Reset | Password recovery via the verified email session and a new password. |
| 06 / Spaces / Empty | Scan or open the bundled demo when the library is empty. |
| 07 / Spaces / Projects (V2) | Project cards, search and sorting. |
| 08 / Spaces / Project | Source, variants, history, additional rooms, rescan, assistant and gallery entry points. |
| 09 / Scan / Guide | Dedicated capture guide with framing and scale guidance. |
| 10 / Scan / Camera | Full-screen native camera where supported, with a file picker fallback. |
| 11 / Scan / Review capture | Capture thumbnails, retake, remove and add before upload. |
| 12 / Scan / Processing | Queue, progress, cancel and resume on the same device. |
| 13 / Scan / Review geometry | Plan, observations, scale calibration and manual corrections. |
| 14 / Scan / Error | Processing error state with retry or return to capture. |
| 15 / Editor / 3D overview | Native 3D stage with orbit controls and editing tools. |
| 16 / Editor / Selected object (V2) | Object inspector, move, rotate, resize, lock, replace and remove. |
| 17 / Editor / 2D plan | Top-down editor mode. |
| 18 / Editor / Collision | Collision highlight and rejected placement feedback. |
| 19 / Editor / Dimensions | Dimension controls and confirmation for estimated sizes. |
| 20 / Catalog / Browse | Searchable furniture catalog, used for add and replace. |
| 21 / Catalog / Details | Furniture preview and typical dimensions with a separate placement action. |
| 22 / AI / Assistant home (V2) | Assistant entry on Home and in projects, with a guest demo. |
| 23 / AI / Compare suggestions (V2) | Dedicated comparison opens when several candidate routes pass validation. |
| 24 / Planner / Calculate | Route calculation state in the editor. |
| 25 / Planner / Steps | Verified route with step navigation and playback. |
| 26 / Planner / Blocked | Invalid or blocked plan state with reason and edit action. |
| 27 / History / Versions | Variants in the project and a room-by-room capture history. |
| 28 / History / Compare | Stored variant comparison against the baseline, with before/after plans and change counts. |
| 29 / History / Save | Variant naming and save confirmation in the editor. |
| 30 / Gallery / Community feed (V2) | Community cards with plan previews. User-selected cover images are pending. |
| 31 / Gallery / Search & filters (V2) | Search, type, area, room count, sorting and similar layouts. |
| 32 / Gallery / Other user publication (V2) | Public copy, 3D viewer, likes, favorites and report. |
| 33 / Gallery / Publish (V2) | Publication form followed by sanitized preview and explicit confirmation. |
| 34 / Gallery / Discussion (V2) | Dedicated discussion with replies linked to the parent comment. |
| 35 / Profile / My profile | Personal profile with nickname, bio and publications. Avatar upload and notification settings are pending. |
| 36 / Gallery / Other user profile (V2) | Public author profile and their posts. |
| 37 / Profile / Saved | Standalone favorites screen from the private profile. |
| 38 / Profile / Settings | Dedicated settings with account controls where available. Verified email change is pending. |
| 39 / Profile / Privacy | Dedicated explanation of private and public data, retention and unpublishing. |
| 40 / System / Offline | A connection failure in projects offers a dedicated recovery screen with retry and a local demo. |
| 41 / System / Permission | Denied camera access offers a separate screen with settings and gallery fallback. Native check pending. |
| 42 / AI / Chat conversation (V2) | Text chat, focus goals and protected furniture. |
| 43 / AI / Chat result with proposal (V2) | Before/after detail with route proof. |
| 44 / AI / Applying proposal confirmation (V2) | Separate confirmation before the proposed layout changes the draft. |
| 45 / AI / Loading and validation (V2) | Pending state in chat with cancellation and validation feedback. |
| 46 / AI / Uncertain dimensions (V2) | Dedicated review list of the dimensions that block planning. |
| Tablet / 3D editor / 1024×768 | Room and tool sidebar, centered scene and right inspector. Room switching opens the project capture history. |

The photo-based implementation can store additional room captures separately. AR/LiDAR capture, room registration into a single floor plan, and validation on measured rooms remain open. The rule-based assistant uses the Rust planner. The optional hosted model classifies goals when enabled by the LeCodes project owner and the signed-in user. It was kept disabled during local testing.
