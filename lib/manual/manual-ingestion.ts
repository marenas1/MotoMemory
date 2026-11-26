import "server-only";

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

import {
  manualRepository,
  type ManualRepository,
} from "@/lib/data/manual-repository";
import { createPageChunks } from "@/lib/manual/chunking";
import { manualStorage, type ManualObjectStorage } from "@/lib/manual/manual-storage";
import type {
  ManualDocumentRecord,
  ManualPageRecord,
  OcrAdapter,
  PageProvenance,
  PdfReader,
} from "@/lib/manual/manual-types";
import { extractManualMaintenanceFacts } from "@/lib/manual/manual-facts";
import { DoclingOcrAdapter } from "@/lib/manual/docling";
import { buildPageProvenance } from "@/lib/manual/page-provenance";
import { createLocalPdfReader } from "@/lib/manual/pdf-reader";
import { AppError } from "@/lib/server/errors";
import type { DataScope } from "@/lib/server/data-scope";

export interface ManualIngestionDependencies {
  repository: Pick<ManualRepository, "findCurrent" | "beginProcessing">;
}

export interface ManualProcessingDependencies {
  repository: Pick<
    ManualRepository,
    "findById" | "markReady" | "markFailed"
  >;
  process(document: ManualDocumentRecord): Promise<void>;
}

export interface PageIngestionDependencies {
  repository: Pick<ManualRepository, "listPages" | "savePageWithChunks"> &
    Partial<Pick<ManualRepository, "upsertManualMaintenanceFacts">>;
  storage: ManualObjectStorage;
  pdfReader: PdfReader;
  ocr: OcrAdapter;
}

export interface ManualIngestionStart {
  manual: ManualDocumentRecord;
  started: boolean;
}

export class ManualPageProcessingError extends Error {
  readonly failedPages: number[];

  constructor(failedPages: number[]) {
    super(
      `OCR failed for PDF page${failedPages.length === 1 ? "" : "s"} ${failedPages.join(", ")}. Retry processing to retry the incomplete pages.`,
    );
    this.name = "ManualPageProcessingError";
    this.failedPages = failedPages;
  }
}

async function withTemporaryPdf<T>(
  bytes: Uint8Array,
  operation: (pdfPath: string) => Promise<T>,
): Promise<T> {
  const temporaryDirectory = await mkdtemp(
    path.join(tmpdir(), "motomemory-manual-ingestion-"),
  );
  const pdfPath = path.join(temporaryDirectory, "manual.pdf");

  try {
    await writeFile(pdfPath, bytes);
    return await operation(pdfPath);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

function pageFailureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.trim().slice(0, 2_000) || "The page could not be OCR'd.";
}

function isAvailablePage(page: ManualPageRecord): boolean {
  return page.extractionStatus === "available";
}

async function processStoredManual(
  document: ManualDocumentRecord,
  scope: DataScope,
  dependencies: PageIngestionDependencies,
): Promise<void> {
  const storedObject = await dependencies.storage.get(document.storageKey);

  await withTemporaryPdf(storedObject.bytes, async (pdfPath) => {
    const sourcePageCount = await dependencies.pdfReader.getPageCount(pdfPath);
    if (sourcePageCount !== document.pageCount) {
      throw new Error(
        `The stored PDF reports ${sourcePageCount} pages, but the manual metadata reports ${document.pageCount}.`,
      );
    }

    const existingPages = new Map(
      (await dependencies.repository.listPages(scope, document.id)).map((page) => [
        page.pageNumber,
        page,
      ]),
    );
    const failedPages: number[] = [];

    for (let pageNumber = 1; pageNumber <= document.pageCount; pageNumber += 1) {
      const existingPage = existingPages.get(pageNumber);
      if (existingPage && isAvailablePage(existingPage) && existingPage.ocrEngine === dependencies.ocr.name) {
        continue;
      }

      try {
        const image = await dependencies.pdfReader.renderPage(pdfPath, pageNumber);
        if (image.pageNumber !== pageNumber) {
          throw new Error(
            `The PDF renderer returned page ${image.pageNumber} while processing page ${pageNumber}.`,
          );
        }

        const ocrResult = await dependencies.ocr.recognize(image, {
          pageNumber,
          pdfPath,
          manualSha256: document.sha256,
        });
        if (ocrResult.pageNumber !== pageNumber) {
          throw new Error(
            `The OCR adapter returned page ${ocrResult.pageNumber} while processing page ${pageNumber}.`,
          );
        }

        const provenance: PageProvenance = buildPageProvenance(
          pageNumber,
          ocrResult.text,
        );
        const hasSearchableText = Boolean(provenance.extractedText.trim());

        await dependencies.repository.savePageWithChunks(
          scope,
          document.id,
          {
            pageNumber,
            printedPageLabel: provenance.printedPageLabel,
            extractedText: provenance.extractedText,
            extractionStatus: "available",
            errorMessage: hasSearchableText
              ? null
              : "No searchable text detected on this page.",
            ocrEngine: ocrResult.engine,
            tableSchedule: ocrResult.tableSchedule ?? null,
          },
          hasSearchableText
            ? createPageChunks(provenance, `${ocrResult.engine}:v1`)
            : [],
        );
      } catch (error) {
        failedPages.push(pageNumber);
        // Preserve the previous source and search evidence if a replacement
        // processor fails. A retry can try the new engine again.
        if (existingPage && isAvailablePage(existingPage)) continue;
        await dependencies.repository.savePageWithChunks(
          scope,
          document.id,
          {
            pageNumber,
            printedPageLabel: null,
            extractedText: null,
            extractionStatus: "failed",
            errorMessage: pageFailureMessage(error),
            ocrEngine: null,
          },
          [],
        );
      }
    }

    if (failedPages.length === 0 && dependencies.repository.upsertManualMaintenanceFacts) {
      const pages = await dependencies.repository.listPages(scope, document.id);
      const facts = extractManualMaintenanceFacts(
        document.id,
        document.motorcycleId,
        pages,
      ).filter((fact) =>
        fact.name.length <= 80 &&
        /^(?:adjust|change|check|clean|inspect|install|lubricate|maintain|refill|remove|repair|replace|service|tighten)\b/i.test(fact.name),
      );
      const scheduleFacts = pages.flatMap((page) => (page.tableSchedule ?? []).map((row) => ({
        name: `${row.action[0].toUpperCase()}${row.action.slice(1)} ${row.name}`,
        intervalValue: row.checkpoints[0].miles,
        intervalUnit: "mi" as const,
        intervalMiles: row.checkpoints[0].miles,
        notes: "Scheduled mileage and month checkpoints; whichever comes first.",
        sourceManualId: document.id,
        sourcePageStart: page.pageNumber,
        sourcePageEnd: page.pageNumber,
        sourcePrintedPageLabel: page.printedPageLabel,
        rawOcrContext: page.extractedText?.split("\n").find((line) =>
          line.startsWith("|") && line.toLowerCase().includes(row.name.toLowerCase()),
        ) ?? `${row.name}: ${row.action}; ${row.checkpoints.map((point) => `${point.miles} miles / ${point.months} months`).join(", ")}`,
        scheduleCheckpoints: row.checkpoints,
      })));
      // This merged table cell is a repeating distance interval, not one of
      // the absolute schedule checkpoints. Restrict it to the verified PDF.
      const chainPage = document.sha256 === "24f49796bab2c3de18f3bcf794ebc7255e6d1328d573d2e647cbe7538d2b93a3"
        ? pages.find((page) => page.pageNumber === 29) : undefined;
      const chainLine = chainPage?.extractedText?.split("\n").find((line) =>
        /^\|\s*drive chain\s*\|/i.test(line) && /clean and lubricate every\s+600\s+miles/i.test(line),
      );
      if (chainPage && !chainLine) throw new Error("The drive chain maintenance interval could not be read.");
      const mergedFacts = chainLine && chainPage ? [{
        name: "Clean and lubricate drive chain", intervalValue: 600,
        intervalUnit: "mi" as const, intervalMiles: 600,
        notes: "Repeating interval from the manual maintenance schedule.",
        sourceManualId: document.id, sourcePageStart: 29, sourcePageEnd: 29,
        sourcePrintedPageLabel: chainPage.printedPageLabel, rawOcrContext: chainLine,
      }] : [];
      const timeFacts = chainPage ? ["Fuel line", "Brake hose"].map((name) => {
        const line = chainPage.extractedText?.split("\n").find((candidate) => {
          const label = candidate.split("|")[1]?.replace(/^[\s*"“”]+/, "").trim();
          return label?.toLowerCase() === name.toLowerCase() && /replace every two years/i.test(candidate);
        });
        if (!line) throw new Error(`The ${name.toLowerCase()} time interval could not be read.`);
        return {
          name: `Replace ${name}`, intervalValue: 24, intervalUnit: "months" as const,
          intervalMiles: null, notes: "Replace every two years.",
          sourceManualId: document.id, sourcePageStart: 29, sourcePageEnd: 29,
          sourcePrintedPageLabel: chainPage.printedPageLabel, rawOcrContext: line,
        };
      }) : [];
      const taskKey = (name: string) => name.toLowerCase().replace(/^change\b/, "replace").replace(/\s+/g, " ").trim();
      const scheduleNames = new Set([...scheduleFacts, ...mergedFacts, ...timeFacts].map((fact) => taskKey(fact.name)));
      await dependencies.repository.upsertManualMaintenanceFacts(
        scope,
        document.id,
        [...scheduleFacts, ...mergedFacts, ...timeFacts, ...facts.filter((fact) => !scheduleNames.has(taskKey(fact.name)))],
      );
    }

    if (failedPages.length > 0) {
      throw new ManualPageProcessingError(failedPages);
    }
  });
}

export async function processManualPages(
  document: ManualDocumentRecord,
  scope: DataScope,
  dependencies: PageIngestionDependencies,
): Promise<void> {
  await processStoredManual(document, scope, dependencies);
}

export async function startManualIngestion(
  scope: DataScope,
  dependencies: ManualIngestionDependencies,
): Promise<ManualIngestionStart> {
  const currentDocument = await dependencies.repository.findCurrent(scope);
  if (!currentDocument) {
    throw new AppError(
      "MANUAL_NOT_FOUND",
      "No manual is uploaded for the GS750.",
      404,
    );
  }

  if (currentDocument.status === "processing") {
    return { manual: currentDocument, started: false };
  }

  const processingDocument = await dependencies.repository.beginProcessing(
    scope,
    currentDocument.id,
  );
  if (!processingDocument) {
    throw new AppError(
      "MANUAL_NOT_FOUND",
      "The manual disappeared before processing could start.",
      404,
    );
  }

  return {
    manual: processingDocument,
    started: processingDocument.status === "processing",
  };
}

export function startConfiguredManualIngestion(
  scope: DataScope,
): Promise<ManualIngestionStart> {
  return startManualIngestion(scope, {
    repository: manualRepository,
  });
}

export async function runManualIngestion(
  scope: DataScope,
  documentId: string,
  dependencies: ManualProcessingDependencies,
): Promise<ManualDocumentRecord> {
  const document = await dependencies.repository.findById(scope, documentId);
  if (!document) {
    throw new AppError(
      "MANUAL_NOT_FOUND",
      "The manual was not found for processing.",
      404,
    );
  }

  if (document.status === "ready") {
    return document;
  }

  if (document.status !== "processing") {
    throw new AppError(
      "MANUAL_PROCESSING",
      "The manual must be in processing state before completion can be recorded.",
      409,
    );
  }

  try {
    await dependencies.process(document);
    const readyDocument = await dependencies.repository.markReady(scope, documentId);
    if (!readyDocument) {
      throw new AppError(
        "MANUAL_PROCESSING",
        "The manual disappeared before readiness could be recorded.",
      );
    }
    return readyDocument;
  } catch (error) {
    const failureMessage =
      error instanceof Error ? error.message : "Manual processing failed.";
    const failedDocument = await dependencies.repository.markFailed(
      scope,
      documentId,
      failureMessage,
    );
    if (!failedDocument) {
      throw new AppError(
        "MANUAL_PROCESSING",
        "Manual processing failed and its failure state could not be recorded.",
      );
    }
    return failedDocument;
  }
}

const defaultPageIngestionDependencies: PageIngestionDependencies = {
  repository: manualRepository,
  storage: manualStorage,
  pdfReader: createLocalPdfReader(),
  ocr: new DoclingOcrAdapter(),
};

const configuredJobs = new Map<string, Promise<ManualDocumentRecord>>();

export function runConfiguredManualIngestion(
  scope: DataScope,
  documentId: string,
): Promise<ManualDocumentRecord> {
  return runManualIngestion(scope, documentId, {
    repository: manualRepository,
      process: (document) =>
        processManualPages(document, scope, defaultPageIngestionDependencies),
  });
}

/**
 * Keeps one in-process worker per manual. The database page ledger remains
 * the source of truth, so a later request can resume the same manual after a
 * process restart or a failed page attempt.
 */
export function enqueueConfiguredManualIngestion(
  scope: DataScope,
  documentId: string,
): Promise<ManualDocumentRecord> {
  const existingJob = configuredJobs.get(documentId);
  if (existingJob) {
    return existingJob;
  }

  const job = runConfiguredManualIngestion(scope, documentId).finally(() => {
    configuredJobs.delete(documentId);
  });
  configuredJobs.set(documentId, job);
  return job;
}
