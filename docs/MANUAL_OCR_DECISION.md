# Manual OCR decision

## Decision

MotoMemory keeps Tesseract as the production OCR engine. PaddleOCR was tested
as a local, CPU-only alternative, but it was not accurate or fast enough to
replace the existing ingestion path safely.

The application must continue to treat OCR as evidence, not as an authority.
Safety-critical specifications, ratios, units, wiring labels, and diagram
relationships require review against the original PDF page.

## What we evaluated

The source manual was the 67-page `GS750EX_Owners_Manual.pdf`. The PDF and raw
benchmark output remain outside Git. We evaluated 18 visually verified pages
covering prose, maintenance tables, numeric specifications, component views,
wiring/routing diagrams, and absent-term controls.

The comparison was entirely local and ran with network access blocked for the
Paddle process. No OpenAI API, API key, hosted OCR service, or paid inference
was used. The temporary benchmark harness, private dataset, model cache, and
raw reports were intentionally removed after the decision.

## Results

| Engine | Normalized term recall | Literal term recall | Forbidden-term hits | Mean page time |
| --- | ---: | ---: | ---: | ---: |
| Tesseract | 64/81 (79.0%) | 58/81 (71.6%) | 1/24 | 0.92 s |
| PaddleOCR | 57/81 (70.4%) | 58/81 (71.6%) | 0/24 | 16.51 s |

PaddleOCR recovered more visible characters from one wiring page, but both
engines correctly recovered only 1 of 5 tested wiring labels. PaddleOCR also
lost table and unit structure and was approximately 18 times slower on the
available CPU.

The most important safety finding was a Tesseract numeric error: the printed
ratio `9.4:1` was collapsed to `94:1`. PaddleOCR preserved that ratio in the
same test, but it introduced other omissions. This means neither engine can be
trusted to publish mechanical values without source-page verification.

## Why we did not switch

The tested PaddleOCR path was the lightweight text detector/recognizer, not a
full layout-aware document parser. PP-StructureV3 was not installed or claimed
as a result because its additional layout, table, and chart models were not
part of the pinned offline test environment. Introducing it would be a new
experiment, not an evidence-backed production change.

Keeping Tesseract preserves the faster, already-integrated workflow while the
manual viewer remains the authoritative visual source. PaddleOCR can be
revisited later as a research tool for selected diagram pages, but there is no
automatic hybrid in production today.

## Project and résumé framing

This work demonstrates a privacy-first document-ingestion evaluation: two
local OCR engines were compared on manually grounded cases, safety-critical
errors were recorded, and the production decision followed measured recall,
latency, and human review rather than model marketing claims. It also keeps
the deployed MotoMemory application free of per-request AI costs.

The final repository validation passed lint, typechecking, 136 unit tests, 58
integration tests, offline-cache checks, and the existing production tests.
