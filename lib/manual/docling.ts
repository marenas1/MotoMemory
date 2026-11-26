import "server-only";

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

import type { ManualTableScheduleRow, OcrAdapter, OcrContext, OcrResult, PdfPageImage } from "@/lib/manual/manual-types";

const execFileAsync = promisify(execFile);
const manualHash = "24f49796bab2c3de18f3bcf794ebc7255e6d1328d573d2e647cbe7538d2b93a3";
const cropReport = z.object({
  pdf_sha256: z.string(),
  pdf_page: z.number(),
  column_headings: z.array(z.string()),
  month_headings: z.array(z.string()),
  rows: z.array(z.object({
    label: z.string(),
    cells: z.array(z.object({ column: z.number().int().nonnegative(), candidate: z.string(), shape: z.string().nullable() })),
  })),
});

function scheduleRows(report: z.infer<typeof cropReport>): ManualTableScheduleRow[] {
  const miles = report.column_headings.map((value) => Number(value.replaceAll(",", "")));
  const months = report.month_headings.map(Number);
  if (miles.join(",") !== "600,4000,7500,11000,15000" || months.join(",") !== "2,12,24,36,48") {
    throw new Error("The manual schedule headings could not be read reliably.");
  }
  const actions = { I: "inspect", C: "clean", R: "replace", T: "tighten", A: "adjust" } as const;
  const output: ManualTableScheduleRow[] = [];
  for (const row of report.rows) {
    if (row.cells.length !== miles.length) continue;
    const name = row.label.replace(/^[\s*"“”]+/, "").trim();
    if (!name) throw new Error("The manual schedule contains an empty task name.");
    for (const code of Object.keys(actions) as (keyof typeof actions)[]) {
      const checkpoints = row.cells.flatMap((cell, index) => cell.candidate === code
        ? [{ miles: miles[index], months: months[index] }] : []);
      if (checkpoints.length) output.push({ name, action: actions[code], checkpoints });
    }
    if (row.cells.some((cell) => cell.candidate !== "-" && !(cell.candidate in actions))) {
      throw new Error(`The schedule symbols for ${name} could not be read reliably.`);
    }
  }
  if (!output.length) throw new Error("No schedule actions were extracted from the expected table.");
  return output;
}

function refineSchedule(markdown: string, report: z.infer<typeof cropReport>): string {
  const rows = new Map(report.rows.map((row) => [row.label.trim(), row]));
  const matched = new Set<string>();
  const result = markdown.split("\n").map((line) => {
    if (!line.startsWith("|")) return line;
    const parts = line.split("|");
    const label = parts[1]?.trim();
    const row = label ? rows.get(label) : undefined;
    if (!row) return line;
    for (const cell of row.cells) {
      const index = cell.column + 1;
      if (index >= parts.length - 1) throw new Error("The schedule table columns could not be matched.");
      if (cell.shape && (cell.candidate === "I" || cell.candidate === "-")) {
        parts[index] = ` ${cell.candidate} `;
      }
    }
    matched.add(label!);
    return parts.join("|");
  });
  if (matched.size !== rows.size) throw new Error("The schedule rows could not be matched to their source page.");
  return result.join("\n");
}

export class DoclingOcrAdapter implements OcrAdapter {
  readonly name = "docling-rapidocr-v1";

  async recognize(image: PdfPageImage, context: OcrContext): Promise<OcrResult> {
    if (!context.pdfPath || context.pageNumber !== image.pageNumber) {
      throw new Error("Docling requires the source PDF and matching page number.");
    }
    const directory = await mkdtemp(path.join(tmpdir(), "motomemory-docling-"));
    const executable = process.env.MOTOMEMORY_DOCLING_COMMAND || path.join(homedir(), ".local", "share", "motomemory", "docling", "bin", "docling");
    const python = process.env.MOTOMEMORY_DOCLING_PYTHON || path.join(homedir(), ".local", "share", "motomemory", "docling", "bin", "python");
    const page = context.pageNumber;
    try {
      await execFileAsync(executable, [
        "convert", context.pdfPath, "--page-range", `${page}-${page}`,
        "--to", "md", "--to", "json", "--output", directory,
        "--image-export-mode", "placeholder", "--ocr-engine", "rapidocr",
        "--ocr-lang", "iso:en", "--ocr-option", "scale=6",
        "--table-mode", "accurate", "--fail-on", "partial", "--no-progress",
      ], { timeout: 240_000, maxBuffer: 4 * 1024 * 1024 });
      const basename = path.parse(context.pdfPath).name;
      const markdownPath = path.join(directory, `${basename}.md`);
      let text = await readFile(markdownPath, "utf8");
      let tableSchedule: ManualTableScheduleRow[] | undefined;
      if (context.manualSha256 === manualHash && (page === 28 || page === 29)) {
        const output = path.join(directory, "cells.json");
        await execFileAsync(python, [path.join(process.cwd(), "scripts", "manual-table-crops.py"),
          context.pdfPath, path.join(directory, `${basename}.json`), "--page", String(page),
          "--output", output, "--shape-only"], { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
        const report = cropReport.parse(JSON.parse(await readFile(output, "utf8")));
        if (report.pdf_sha256 !== context.manualSha256 || report.pdf_page !== page) {
          throw new Error("The schedule evidence does not match the source PDF page.");
        }
        text = refineSchedule(text, report);
        tableSchedule = scheduleRows(report);
      }
      return { pageNumber: page, text, engine: this.name, tableSchedule };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
