# MoveLogic contest verification

The Product track requires an independently usable primary scenario, a LeStore link and a screen recording. Deadline: 29 November 2026, 19:59 Moscow time. Use the team project `d31kfe9p`. Keep the release and final submission behind the owner's approval.

## Real iPhone

1. Record the candidate Git SHA, iPhone model, iOS and Viewer version before launch. The team project's address and server secret have been set. For local device QA on a shared network, run `lecodes dev --entry main.ts --host <Mac LAN address>` in the candidate worktree with the matching keys in its ignored `.env`. Check that Safari can reach the dev URL, then scan its QR inside LeCodes Viewer. This uses a local backend for LeCodes server functions. A standalone JS compile has no LeCodes backend.
2. Start as a guest. Tap «Новая комната» and choose photos. Allow camera access, take a frame, then add two overlapping views. For the gallery case, use the original JPEGs from an unoccupied room. Verify the review shows the frames and at least one visible item of supported furniture.
3. Enter a tape-measured wall length, correct a category or size if needed, then save the scene. Press «Как переставить» before reviewing geometry and verify the app asks for confirmation. Confirm the room and each blocking item individually in the editor, comparing its size and initial position with the room. Check that the uncertainty indicators remain visible. Orbit and zoom with no furniture selected, switch to 2D and select furniture. A camera gesture should leave furniture in place.
4. Try an obstructed target, then choose a valid position. Request a route, step through the result, compare old and new layouts, and save. Reopen the saved project and confirm that the original and the variant remain distinct. Open «Карта проходов» in the comparison. A room without marked openings should show that opening data is missing.
5. In a separate attempt, deny camera permission and use the gallery recovery path. Turn off Wi‑Fi and cellular data before another upload, then reconnect and retry without choosing the photos again. Record the device and Viewer version, what succeeded, and the first unexpected screen. Ask a second person to run steps 2–4 without guidance and record where they hesitate.

## Recording for the jury

| Approx. time | Show |
|---|---|
| 0:00–0:18 | Guest entry. Load photos of the real room and keep the actual processing stages visible. |
| 0:18–0:35 | Review contours, enter one measured length, and explicitly check the room and the obstacle footprints. |
| 0:35–0:55 | Change the layout in 2D or 3D. Show a real placement obstruction and pick a free target. |
| 0:55–1:15 | Calculate the route, then play the computed move. |
| 1:15–1:35 | Open the before/after comparison and the access map. Save and reopen the variant. |

If time allows, show a separate assistant request such as «Освободи центр комнаты, оставь шкаф на месте». Open the verified proposal and apply it only after showing the preview. The built-in labelled demo room is the fallback for explaining the editor. Use a saved variant from a rehearsal for the comparison if the live room needs to be reshot.

## Submission fields

- **Project and team:** MoveLogic, AIst. Copy the actual member list from the contest account.
- **Description:** «MoveLogic помогает примерить новую расстановку мебели по фотографиям комнаты и проверить, как перенести предметы с учётом стен и препятствий».
- **Launch:** guest entry or the contest-specific test account if required. Record the release link and scan its QR on a real iPhone once the owner approves publication.
- **Services:** LeCodes UI, camera and gallery, interactive 3D, authentication and project storage. The team's Rust and Python service at `https://lecodes.lumnex.ru` processes photos and plans moves.
- **Provenance:** see [prep/provenance.md](../prep/provenance.md). The contest version includes the v2 CV pipeline, editable reconstruction review, vetted route playback, persistent variants, assistant flow and before/after metrics.
- **Recording:** attach the completed screen recording after the actual iPhone run. The older browser checks and the native desktop render establish local behaviour only.
- **Evidence:** see [DEMO_METRICS.md](DEMO_METRICS.md) for separately labelled COCO, synthetic geometry and staging results. Real-room accuracy is unknown until measured rooms are evaluated.
