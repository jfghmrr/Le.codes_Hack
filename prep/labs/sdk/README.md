# LeCodes SDK Lab

Нейтральный учебный проект для проверки LeCodes SDK 2.14.3. Он не является частью
MoveLogic и не импортируется конкурсным приложением.

Проверяемые возможности:

- выбор локального изображения через `openFilePicker`;
- ветвление по `CameraView.supported` без имитации камеры;
- HTTPS `fetch` через тестовую fixture;
- типизированный RPC в `lab.server.ts`;
- `Scene`, примитивы `Mesh`, трансформации `Node` и HUD;
- пошаговый flow для основного и ошибочного сетевого сценария.

Команды запускаются из этого каталога:

```bash
lecodes compile --entry main.ts -o /tmp/lecodes-sdk-lab.js
lecodes test --entry main.ts --no-flows
lecodes render --entry main.ts --png /tmp/lecodes-sdk-lab-phone.png --width 390 --height 844
lecodes render --entry main.ts --png /tmp/lecodes-sdk-lab-tablet.png --width 768 --height 1024
lecodes render --entry main.ts --script tests/scene-map.render.json --out-dir /tmp/lecodes-sdk-lab-map
```

`lecodes render/test` проверяют структуру UI и записанную 3D-сцену. Они не доказывают
работу камеры, ARKit/ARCore или нативного GPU-рендера; это проверяется отдельно на
физическом iOS/Android-устройстве.
