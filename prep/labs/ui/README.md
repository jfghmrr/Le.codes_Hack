# Нейтральный UI-стенд

Стенд проверяет общие компоненты LeCodes и не является частью приложения MoveLogic.
Он запускается только через явную точку входа и не импортирует код основного приложения.

```bash
cd prep/labs/ui
lecodes compile --entry main.ts -o /tmp/ui-lab.js
lecodes render --entry main.ts --width 390 --height 844 --device iphone --png /tmp/ui-lab-mobile.png
lecodes render --entry main.ts --width 768 --height 1024 --device none --png /tmp/ui-lab-tablet.png
lecodes test --dir tests --entry main.ts --no-flows
```
