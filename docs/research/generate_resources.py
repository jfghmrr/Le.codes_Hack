"""Render the Russian resource report from its checked-in registry.

Requires reportlab plus a Cyrillic-capable TrueType regular/bold font pair.
"""
from argparse import ArgumentParser
from html import escape
import json
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import LongTable, PageBreak, Paragraph, SimpleDocTemplate, Spacer, TableStyle

ROOT = Path(__file__).resolve().parent
INK = colors.HexColor("#262725")
QUIET = colors.HexColor("#505653")
ACCENT = colors.HexColor("#4B675F")
LINE = colors.HexColor("#DBE0D9")
PALE = colors.HexColor("#F2F4EF")
LEFT = 17 * mm
USABLE_WIDTH = A4[0] - 2 * LEFT - 12


def p(text, style="body"):
    return Paragraph(escape(text), STYLES[style])


def with_links(sources):
    content = ' &nbsp;·&nbsp; '.join(
        f'<link href="{escape(source["url"], quote=True)}" color="#34594D"><u>'
        f'{escape(source["label"])}</u></link>' for source in sources
    )
    return Paragraph(content, STYLES["link"])


def make_styles():
    def style(name, size, leading, tint=INK, bold=False, **options):
        return ParagraphStyle(name, fontName="ResearchBold" if bold else "Research",
                              fontSize=size, leading=leading, textColor=tint, **options)
    return {
        "kicker": style("kicker", 9, 13, ACCENT, True, spaceAfter=8),
        "title": style("title", 29, 34, INK, True, spaceAfter=10),
        "intro": style("intro", 12, 17, QUIET, spaceAfter=11),
        "h2": style("h2", 17, 23, INK, True, spaceBefore=15, spaceAfter=6),
        "h3": style("h3", 11, 15, INK, True, spaceBefore=9, spaceAfter=4),
        "body": style("body", 9.2, 13.4, INK, spaceAfter=7),
        "label": style("label", 8.2, 11, INK, True),
        "cell": style("cell", 8.1, 11.4),
        "fine": style("fine", 7.8, 11.3, QUIET),
        "link": style("link", 8, 11, ACCENT),
        "head": style("head", 8.4, 11.5, ACCENT, True),
    }


def draw_frame(canvas, doc):
    width, height = A4
    canvas.saveState()
    canvas.setStrokeColor(LINE)
    canvas.line(LEFT, height - 16 * mm, width - LEFT, height - 16 * mm)
    canvas.line(LEFT, 14 * mm, width - LEFT, 14 * mm)
    canvas.setFont("ResearchBold", 8)
    canvas.setFillColor(ACCENT)
    canvas.drawString(LEFT, height - 12.5 * mm, "MOVELOGIC  /  DATA & VALIDATION")
    canvas.setFont("Research", 8)
    canvas.setFillColor(QUIET)
    canvas.drawString(LEFT, 9.2 * mm, f"Проверка источников  {doc.review_date}")
    canvas.drawRightString(width - LEFT, 9.2 * mm, f"{doc.page:02d}")
    canvas.restoreState()


def table(headers, rows, fractions):
    widths = [USABLE_WIDTH * share for share in fractions]
    result = LongTable([[p(item, "head") for item in headers], *rows], colWidths=widths, repeatRows=1,
                       hAlign="LEFT")
    result.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), PALE),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#FBFCFA")]),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, LINE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 7),
        ("RIGHTPADDING", (0, 0), (-1, -1), 7),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ]))
    return result


def render_content(registry):
    yield p("ТЕХНИЧЕСКИЙ АУДИТ  /  28 НОЯБРЯ 2026", "kicker")
    yield p("Ресурсы CV и проверка MoveLogic", "title")
    yield p("Что подтверждают тесты, какие ресурсы пригодны по условиям использования и что необходимо измерить в реальных комнатах.", "intro")
    yield p("Критический риск: геометрически допустимый путь в неполной модели может пересекать предмет, которого приложение не увидело. Самое важное улучшение для MoveLogic — явно учитывать непроверенные зоны и проверять препятствия перед расчётом, сохраняя честную пространственную неопределённость.")
    yield p("Метрики модели читаются отдельно. На COCO проверена сегментация 4 классов, на синтетике — геометрия с эталонными масками, на staging — стабильность и скорость заданных профилей. Независимых измеренных комнат пока 0. Реальная метрическая точность остаётся неизвестной.")
    yield p("Профиль для испытаний: RF-DETR Seg Medium 0.35 на GPU с существующим Depth Anything V2 Metric Indoor Small, Seg Nano как CPU fallback. Расширенные категории остаются выключенными. Второй детектор и обучение отложены до проверяемого дефицита качества.")
    yield p("01  /  Подтверждённые пробелы и ограничения", "h2")
    rows = []
    for gap in registry["gaps"]:
        findings = [p(gap["issue"], "label"), p(gap["observed"], "cell"), p(gap["evidence"], "fine")]
        next_step = [p(gap["impact"], "cell"), p(gap["next"], "cell"), p("Приёмка: " + gap["gate"], "label")]
        rows.append([[p(gap["id"], "label"), p(gap["severity"] + " · " + gap["status"], "fine")], findings, next_step])
    yield table(["ID / статус", "Наблюдение и источник", "Последствие и проверка"], rows, [0.14, 0.43, 0.43])

    yield p("02  /  Сопоставимые результаты", "h2")
    yield p("Числа взяты из артефактов ветки CV. Этот проход сверил файлы и протоколы. Инференс на RTX, длительные прогоны staging, COCO и синтетика повторно не запускались.")
    yield table(["Метрика", "Исходно", "Кандидат", "Выборка и ограничение"],
                [[p(value, "cell") for value in row] for row in registry["benchmark"]],
                [0.22, 0.17, 0.17, 0.44])
    yield p("Отклонённые варианты", "h3")
    yield p("RF-DETR Seg Large не дал убедительного прироста к Medium на validation. Прогоны FP16/BF16 показали изменение выходов и не выбраны для основного профиля. Grounding DINO Tiny проиграл OWLv2 в текущем тесте. Недоказанные категории cabinet, dresser, bookcase, wardrobe и nightstand остаются выключенными.")

    yield p("03  /  Проверенный реестр", "h2")
    yield p("Ссылки кликабельны. Прямой URL указывает на закреплённый файл в реестре проекта. Во время подготовки этого отчёта большие файлы не скачивались. SHA-256 в машиночитаемом реестре — из существующего models.json, а не новая проверка файла. Если ресурсная оценка в карточке отсутствует, VRAM и время на MoveLogic неизвестны.")
    for category in ("Модели", "Датасеты", "Инструменты"):
        yield Spacer(1, 9)
        rows = []
        for item in (item for item in registry["resources"] if item["type"] == category):
            license_lines = [p(f'{label}: {item["license"][key]}', "cell") for key, label in
                             (("code", "Код"), ("weights", "Веса"), ("data", "Данные"),
                              ("commercial_and_redistribution", "Условия")) if item["license"][key]]
            license_lines.append(p(item["access"], "fine"))
            details = [p(item["data_or_io"], "cell"), p(item["applicability"], "cell")]
            if item["hardware"]:
                details.append(p(item["hardware"], "fine"))
            direct = next((entry for entry in item.get("pinned_files", [])
                           if Path(entry["path"]).suffix in {".pt", ".pth", ".safetensors"}), None)
            paths = item["sources"].copy()
            if direct:
                details.append(p(f'{Path(direct["path"]).name} · {direct["bytes"]:,} байт'.replace(",", " "), "fine"))
                paths.append({"label": "Закреплённый файл", "url": direct["url"]})
            details.append(with_links(paths))
            identity = [p(item["id"] + "  " + item["name"], "label"), p(item["author"], "fine"),
                        p(item["version"], "fine"), p(item["decision"], "cell"),
                        p(" · ".join(item["gap_ids"]), "fine")]
            rows.append([identity, license_lines, details])
        yield table([category + " / решение", "Лицензия и доступ", "Применение и первичные ссылки"],
                    rows, [0.23, 0.32, 0.45])

    yield PageBreak()
    yield p("04  /  Как проверить кандидат", "h2")
    yield p("Приоритет 1. Зафиксировать frames/ground truth: минимум пять помещений, независимые замеры, данных о согласии достаточно для evaluation. Одни и те же приватные RGB файлы и их SHA-256 на CPU/GPU. Отделить здания между validation и test. Метаданные depth/pose, полученные прибором для разметки, использовать только как эталон.")
    yield p("Приоритет 2. В отдельной локальной среде или staging загрузить только M01/M02/M05 из ai-engine/models.json. В deploy/README.md заданы MOVELOGIC_MODEL_DIR и python -I ai-engine/fetch_models.py --only <model>. Проверить закреплённые файлы тем же fetch_models.py --check с --only <model>. Это команды репозитория, в этом проходе загрузка не запускалась.")
    yield p("Приоритет 3. Создать независимый private DATA_ROOT и валидировать bench/real_manifest.py. Запускать bench/real_bench.py run на том же split с зафиксированным subset и MOVELOGIC_SEG_MODEL. Хранить raw и calibrated результаты отдельно. Метрики доверия: доля пропущенных препятствий, ложных маршрутов, coverage, ошибки размеров/центра/yaw, ручные исправления и время; дополнительно p95, fallback и ресурсы.")
    yield p("Критерии. Безусловный GO требует успешного негативного набора по препятствиям и проёмам, совместимости v2, прохождения реального iPhone и подтверждённого fallback. Измеренная точность публикуется отдельно и только со знаменателем. COCO RSS/latency или валидный JSON сами по себе выпуск не подтверждают.")
    yield p("05  /  Источники чисел и версии", "h2")
    provenance = registry["provenance"]
    yield p("Исходная ревизия из CV модельной карты: " + provenance["baseline_ref"] + ".")
    yield p("База интеграции: " + provenance["integration_base"] + ". Источник существующих CV доказательств: " + provenance["candidate"] + ".")
    for path in provenance["repository_sources"]:
        link = "https://github.com/jfghmrr/Le.codes_Hack/blob/" + provenance["candidate"] + "/" + path
        yield with_links([{"label": path, "url": link}])
        yield Spacer(1, 3)
    yield p("Внешние статьи, карточки, лицензии и файлы привязаны к ID в сравнительных таблицах. Дата чтения и ограничения проверки есть в resources.json.", "fine")


class StableCanvas(Canvas):
    """Keep generated bytes stable when the fonts and ReportLab version match."""
    def __init__(self, *args, **kwargs):
        kwargs["invariant"] = True
        super().__init__(*args, **kwargs)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--registry", type=Path, default=ROOT / "resources.json")
    parser.add_argument("--out", type=Path, default=ROOT / "MoveLogic_CV_Resources.pdf")
    parser.add_argument("--regular-font", required=True, type=Path)
    parser.add_argument("--bold-font", required=True, type=Path)
    args = parser.parse_args()
    registry = json.loads(args.registry.read_text())
    for name, path in (("Research", args.regular_font), ("ResearchBold", args.bold_font)):
        pdfmetrics.registerFont(TTFont(name, str(path)))
    global STYLES
    STYLES = make_styles()
    document = SimpleDocTemplate(str(args.out), pagesize=A4, leftMargin=LEFT, rightMargin=LEFT,
                                 topMargin=20 * mm, bottomMargin=19 * mm,
                                 title="MoveLogic — ресурсы CV и проверка", author="MoveLogic")
    document.review_date = registry["review_date"]
    document.build(list(render_content(registry)), onFirstPage=draw_frame, onLaterPages=draw_frame,
                   canvasmaker=StableCanvas)


if __name__ == "__main__":
    main()
