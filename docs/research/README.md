# CV research package

The [Russian report](MoveLogic_CV_Resources.pdf) presents CV gaps, separately scoped benchmarks, model/data rights and a validation protocol. [resources.json](resources.json) is its machine-readable source. The report cites existing branch artifacts and adds source verification, without rerunning their GPU workloads. Checkpoints, datasets, photos, licenses requiring private acceptance, and unpublished evidence are excluded.

Generate with ReportLab 4.5.1 and Cyrillic-capable TrueType fonts. For example, on macOS:

```sh
python docs/research/generate_resources.py \
  --regular-font '/System/Library/Fonts/Supplemental/Arial.ttf' \
  --bold-font '/System/Library/Fonts/Supplemental/Arial Bold.ttf'
pdftoppm -r 120 -png docs/research/MoveLogic_CV_Resources.pdf /tmp/movelogic-report
pdftotext -layout docs/research/MoveLogic_CV_Resources.pdf /tmp/movelogic-report.txt
```

The PDF uses embedded subsets of the supplied fonts. DejaVu Sans or Noto Sans TrueType font pairs may be used when Arial is unavailable. The renderer keeps PDF metadata reproducible when the same renderer and font files are used. The bench result files and checkpoint manifest are referenced by immutable Git commit.
