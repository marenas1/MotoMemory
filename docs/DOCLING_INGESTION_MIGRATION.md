# Docling manual ingestion migration

## Summary

MotoMemory now uses Docling with RapidOCR to ingest the GS750EX owner's manual.
The migration was motivated by the maintenance schedule: the previous
Tesseract pipeline produced useful prose but flattened tables, making it hard
to connect a task, an action, and the correct mileage column.

The new pipeline runs locally on the CPU, keeps the original PDF, and stores
page-linked text and maintenance schedule data. It uses a second image pass
for the small schedule symbols on pages 28 and 29 of the specific manual used
in the evaluation. Docling still uses OCR for this scanned PDF; it adds document
layout and table extraction to that process.

This document records the migration and its limits. The detailed experiment
is in [Docling table evaluation](./DOCLING_TABLE_EVALUATION.md); installation
and operation are covered in [Local development](./LOCAL_DEVELOPMENT.md).
Earlier OCR decision and phase handoff documents describe the state at the
time they were written.

## Why change the pipeline?

The 67-page owner's manual is a scan with no useful selectable text layer.
Text extraction is needed for search and automatic maintenance facts. The
original Poppler and Tesseract workflow could extract prose, but did not
preserve the schedule table reliably. For example, task names and action marks
on PDF page 29 were separated from their mileage headings.

Docling preserved the schedule as rows and columns and correctly extracted the
`9.4:1` compression ratio on PDF page 61, where the earlier Tesseract output
read `94:1`. It also misread some small inspection marks as digits, dashes, or
empty cells. Those errors can change which maintenance action appears due, so
table layout alone was not enough.

## What was tried

The comparison used the owner's PDF and free local processing on the available
CPU. It focused on tables and specifications; diagram recognition was a lower
priority for this project.

- The original Tesseract path and Docling with RapidOCR were run on the full
  manual. Individual runs took approximately 191 and 148 seconds,
  respectively. These runs used different processing paths and are not a
  controlled performance benchmark.
- Docling with Tesseract, EasyOCR, and different RapidOCR settings was tried
  on the schedule. None reliably recovered all the small marks.
- SmolDocling, Granite Docling, and PaddleOCR's full PP-StructureV3 table
  pipeline were also examined. They recovered some useful text but shifted,
  omitted, or misread schedule cells in the observed output.
- A crop pass used Docling's table positions to inspect individual cells. A
  simple image-shape check distinguished vertical inspection marks from
  horizontal dashes, while retaining Docling's other recognized letters.

On the 55 selected action cells used to develop the crop method, the chosen
RapidOCR configuration matched 35 before the shape pass and 55 afterward.
The battery row on the adjoining page was also recovered. **The 55-cell result
is an in-sample development result, not an independent accuracy estimate.**
It does not establish accuracy for every table, number, or page in the manual.

## What changed

### Page ingestion

- [Docling adapter](../lib/manual/docling.ts) invokes the local Docling CLI
  with RapidOCR and accurate table recognition for each PDF page. It retains
  the original page number and produces searchable text with page references.
- [Cell crop script](../scripts/manual-table-crops.py) supplies the additional
  symbol pass for PDF pages 28 and 29 **only when the PDF SHA-256 matches the
  evaluated GS750EX manual**. The method is tuned to this schedule and is not
  applied as a general rule to other PDFs.
- The ingestion worker stores page results and chunks as it proceeds. A retry
  reuses pages already processed by the current engine. If a replacement page
  fails, previously available page text and chunks are kept; the processing
  attempt is marked failed so it can be retried.
- The original PDF remains in private storage and can be opened at the cited
  PDF page. Printed page labels are retained when available.

### Maintenance schedule and reminders

The original maintenance model represented one repeating mileage interval per
task. The manual's table instead lists fixed mileage and month checkpoints,
including an initial 600-mile service. The migration stores those checkpoint
pairs with each extracted action and does not turn the first checkpoint into a
repeating 600-mile interval.

The merged drive-chain cell is imported as a repeating 600-mile cleaning and
lubrication task. The fuel-line and brake-hose replacements are represented as
24-month intervals without inventing a mileage interval. The importer skips
Markdown table rows when applying the prose interval matcher, to avoid treating
table headings and repeated merged cells as ordinary sentences.

For fixed checkpoints, the application can identify a later mileage target
from a linked service record. It does not invent checkpoints beyond those in
the extracted table. The original in-service date is unknown, so the combined
mileage/month due status cannot be fully calculated; a reached mileage target
can still be shown as due or overdue. For a time-only interval, the app can
calculate a due date from a dated record of that specific service. Without an
applicable record or date, the status remains not recorded or unknown.

Reprocessing updates maintenance definitions without deleting their IDs, so
existing linked service records are not detached. The prior general checkup
records were retained; they are not assumed to satisfy each newly imported
individual task.

### Database and older deployments

Migrations `013` through `016` add page-level schedule data, fixed checkpoints,
and month-only intervals. The last two migrations add compatibility flags for
older readers: month-only and fixed-checkpoint rules use a legacy `disabled`
status with an active compatibility flag. Updated code displays them; older
code excludes them instead of treating the first checkpoint as a repeating
interval or failing to read a month-only rule.

At migration time, the database migrations were applied and the local app was
updated. The existing read-only deployment still needed the updated app code;
until that deployment is updated it will not show the new flagged rules.

## Migration result

The uploaded PDF matched the evaluated manual. Its 67 pages were reprocessed
with `docling-rapidocr-v1` and the manual finished in the `ready` state. The
completed import contained 23 active tasks in the updated app: 14 fixed
checkpoint actions, two month-only rules, and seven other repeating-distance
tasks. The 12 existing service records remained in the database.

The local motorcycle overview, manual facts, and service-history endpoints
returned successfully after migration. Typechecking, lint, and a production
build passed. The automated test suites were not run during this migration.

## Operational notes and remaining limits

- Install the free local CPU environment before running ingestion; the exact
  commands and executable overrides are in [Local development](./LOCAL_DEVELOPMENT.md).
  The first run may download model files. The manual is processed locally.
- Run the local app in owner mode to upload or reprocess. **Reprocess manual**
  refreshes facts while reusing pages already processed with the current engine;
  it is not a forced full OCR rerun.
- The crop rules, schedule heading checks, and merged-cell handling are tied to
  the evaluated PDF. Other manuals receive Docling processing without those
  manual-specific rules and need their own evaluation before relying on them.
- Extracted data can still contain errors, including numbers, units, omitted
  content, and table relationships. The original page and source link remain
  available for inspection. The development sample does not prove complete
  accuracy across the manual.
- The fixed-checkpoint calculation does not extrapolate beyond the schedule
  table, and its month deadline remains unknown without an in-service date.
  Time-only tasks require a dated service record to produce a next due date.
