# Docling table evaluation

The initial decision below records the earlier experiment. The subsequent
manual-specific crop experiment was adopted for ingestion of the exact GS750EX
manual identified by SHA-256. The application preserves the PDF and page
provenance, and stores the extracted fixed mileage/month checkpoints separately
from repeating mileage intervals. Time-based due status remains unknown while
the original in-service date is unavailable.

Decision: do not replace the production ingestion path yet. Docling's table
layout is useful, but this configuration misreads maintenance actions and has
not established page-aware integration with the existing ingestion workflow.

## Setup

The private 67-page GS750EX owner's manual was processed locally on CPU using
Docling 2.153.0, its standard PDF pipeline and RapidOCR. Tesseract 5.3.4 was
run with the existing 300 DPI rendering and `--psm 3`. The full-manual runs
took 148 and 191 seconds respectively; these are single runs and include
different initialization and processing paths. Docling reported an empty OCR
result on at least one page. These times are not a controlled performance test.

The following checks compare the output with the original scanned pages. PDF
page numbers are one-based; printed page numbers appear in parentheses.

| Source | Ground truth | Docling observation | Tesseract observation |
| --- | --- | --- | --- |
| PDF 28 (27), battery row | Inspect at 4,000, 7,500, 11,000 and 15,000 miles | Inspection marks appear as `1`; 15,000-mile cell is empty | Row and marks are not reliably represented |
| PDF 29 (28), drive chain row | Inspect at all five listed intervals | First cell is a dash; most other marks are `1` | Row is separated from its interval marks |
| PDF 29 (28), spark plugs | Dash, clean, replace, clean, replace across the five intervals | Action sequence is retained, with a non-ASCII dash | Row is separated from its interval marks |
| PDF 29 (28), engine oil and filter | Replace at all five listed intervals | Five `R` cells retained | Replacement marks are separated from the row |
| PDF 61 (60), compression ratio | 9.4:1 | 9.4:1 | 94:1 |

Docling also repeats merged-cell notes across interval columns. The inspection
mark errors are substantive: replacing an `I` with a dash or an empty cell
can suppress an action. The selected examples are diagnostic, not an accuracy
rate for the manual. The full Markdown export embedded images and did not
expose PDF page numbers; a structured export with page provenance must be
evaluated before any integration. The PDF and raw extraction output are not
included in this repository.

## Follow-up: Tesseract and provenance

On PDF page 29, Docling's Tesseract CLI OCR configuration (`eng`) performed
worse than RapidOCR: it read the 4,000-mile column as 4,900 and garbled
several actions and row names. Tesseract reported an orientation detection
failure for one image region. This is one configuration and one page, not a
general ranking of the engines.

Docling's JSON export of the original PDF, restricted to pages 28–29, reported
page numbers 28 and 29 for the corresponding tables. This establishes a
promising provenance path for these tables; it does not verify all pages or
the application's citation integration.

## OCR settings experiment

On the same machine and Docling version, we compared selected action cells on
PDF page 29 against the scan. The sample contains 55 cells: the five mileage
columns for valve clearance, spark plugs, oil and filter, carburetor idle,
clutch, drive chain, brake, tire, steering, front fork, and chassis fasteners.
For this diagnostic score, `1` was accepted as `I` (inspect) and visually
equivalent dashes were normalized. Empty cells and other symbols were counted
as errors. This normalization assumes a schedule context and is not a safe
general OCR rule.

| Configuration | Correct cells |
| --- | ---: |
| RapidOCR default, accurate tables | 42/55 |
| RapidOCR English, scale 3, accurate tables | 42/55 |
| RapidOCR English, scale 6, accurate tables | 35/55 |
| RapidOCR full-page mode, scale 4, accurate tables | 34/55 |

The default, English scale 6 and full-page scale 4 outputs were also combined
by majority vote after the same normalization: 38/55 cells were correct and
seven had no majority. The configuration outputs have correlated errors, so
voting did not solve the problem. These scores cover selected cells on one
page, not overall manual quality. The earlier PDF page 28 inspection found
missing battery inspection marks in the default output; the scale 6 output
recovered the last mark but misread several page 29 marks. Further work should
test a different recognition approach on these small cells and evaluate on
other pages before choosing a configuration.

The next experiment should evaluate other OCR and table configurations against
independently transcribed table cells, including inspection marks, merged
cells, numeric values, units and PDF page references.

## Further free local alternatives

All runs below used CPU and PDF page 29. They are diagnostic runs, not full
manual evaluations. No tested alternative is a demonstrated replacement yet.

- Docling with EasyOCR omitted most schedule symbols, including all valve
  clearance marks and most oil replacement marks. It also dropped an interval
  heading and garbled several row names.
- Docling's SmolDocling 256M vision pipeline produced a table but shifted the
  spark plug actions between columns and omitted several brake, tire, steering
  and chain marks. Generation took about 58 seconds on CPU for the page, after
  model loading. The output is not comparable by the earlier 55-cell script
  because the table columns and rows were shifted.
- PaddleOCR PP-StructureV3, using the server OCR models and table structure
  pipeline, recovered some brake and tire marks that Docling missed. However,
  it garbled mileage headings and merged or shifted multiple table rows. A
  300-DPI image input did not fix these issues and lost additional rows. The
  CLI produced Markdown and JSON before failing during optional Word export
  because `python-docx` was absent; these are partial runs, not end-to-end
  successful conversions. CPU execution required disabling MKL-DNN due to a
  runtime error in this environment.
- Granite Docling 258M recovered the visible inspection marks on PDF page 29
  but shifted the spark plug and fork actions into the wrong columns, omitted
  the chain cleaning note, and detached the chassis fastener actions from the
  row label. On PDF page 28 it added marks to the air cleaner row that are not
  present in the source. Its JSON retained the correct page 28 provenance.
  Generation took approximately 59 and 72 seconds for pages 29 and 28,
  respectively, on CPU. A PDF page 61 specification run was interrupted after
  more than three minutes without output, so its specification accuracy is
  unmeasured. No accuracy score is claimed for this configuration.

Further comparisons should include a stronger local document vision model or
a specialized cell recognizer, and should score multiple manually transcribed
pages, numeric specifications, page mapping, resource use and full conversion
success. The 55-cell sample remains useful for screening, but a method must
also handle the rest of the document without tailored assumptions about this
one schedule.

## Experimental cell crops

`scripts/manual-table-crops.py` is an offline research tool. It reads Docling
JSON and the original PDF, infers cell centers from numeric headers and row
labels, renders page crops, and records Docling's text alongside Tesseract
results and a simple connected-component shape classification. For cells that
Docling reads as an inspection mark, dash, or blank, the experimental
candidate uses a sufficiently vertical or horizontal component when present.
Other letters are retained from Docling. The script only writes a JSON report;
it does not write maintenance facts or change application ingestion.

On PDF page 29, with the English RapidOCR scale 6 output above, the shape
candidate matched 55/55 of the previously listed development cells, compared
with 35/55 for that configuration before the shape pass. This is an in-sample
result: the approach and crop geometry were developed on these same cells.
It is not an independent accuracy estimate. The adjoining page 28 battery row
was also correctly represented after normalization: dash followed by four
inspections. Other rows, merged cells, page layouts, and other manuals have not
been validated. Tesseract itself usually returned empty strings on the small
isolated crops, so the improvement came from shape classification, not OCR.

Run the experiment with an existing Docling structured JSON export, Poppler,
Tesseract, and a Python environment containing Pillow, NumPy and OpenCV:

```sh
python scripts/manual-table-crops.py /path/to/manual.pdf /path/to/docling.json \
  --page 29 --output /tmp/manual-table-candidates.json
```

The code assumes a table with numeric column headers and horizontally aligned
rows. The meaning of `1`, vertical marks, dashes and empty cells varies by
document; guessing based on this one table can produce false maintenance
actions. Validate independent, manually transcribed table and non-table pages
and confirm merged-cell handling before connecting this to production facts.
The application's current fact extractor consumes prose-like text and its
interval model does not directly represent all schedule columns or the
whichever-comes-first mileage/month condition.
Do not automatically promote extracted schedule cells to maintenance facts
until the actual output and citation mapping meet the application's needs.
