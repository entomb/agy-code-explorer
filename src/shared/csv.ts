import { getFileExtension } from "./preview.js"

export type CsvDelimiter = "," | "\t" | ";" | "|"

export interface ParsedCsvTable {
  delimiter: CsvDelimiter
  rows: string[][]
  columnCount: number
}

const CANDIDATE_DELIMITERS: readonly CsvDelimiter[] = [",", ";", "\t", "|"]

function countUnquotedDelimiters(line: string, delimiter: CsvDelimiter): number {
  let count = 0
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (!inQuotes && ch === delimiter) {
      count++
    }
  }
  return count
}

/**
 * Infers the most likely field delimiter for a delimited text file.
 * `.tsv` always selects tab; `.csv` defaults to comma unless comma is absent
 * and another delimiter produces consistent multi-column rows.
 */
export function detectDelimiter(content: string, filePath?: string): CsvDelimiter {
  if (filePath && getFileExtension(filePath) === ".tsv") {
    return "\t"
  }

  const stripped = content.startsWith("\uFEFF") ? content.slice(1) : content
  const sampleLines = stripped
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .filter(line => line.trim().length > 0)
    .slice(0, 10)

  if (sampleLines.length === 0) return ","

  const commaCounts = sampleLines.map(l => countUnquotedDelimiters(l, ","))
  if (commaCounts.some(c => c > 0)) {
    return ","
  }

  let bestDelimiter: CsvDelimiter = ","
  let bestScore = 0
  for (const delim of CANDIDATE_DELIMITERS) {
    if (delim === ",") continue
    const counts = sampleLines.map(l => countUnquotedDelimiters(l, delim))
    const positive = counts.filter(c => c > 0)
    if (positive.length === 0) continue

    // Favor delimiters that appear consistently across every sampled line.
    const first = counts[0] ?? 0
    const consistent = first > 0 && counts.every(c => c === first)
    const total = positive.reduce((sum, n) => sum + n, 0)
    const score = total + (consistent ? 1000 : 0)
    if (score > bestScore) {
      bestScore = score
      bestDelimiter = delim
    }
  }

  return bestDelimiter
}

/**
 * RFC-4180 compliant delimited text parser.
 * Strips UTF-8 BOM, supports quoted cells, escaped `""`, embedded newlines,
 * and pads jagged rows to the widest column count.
 */
export function parseDelimitedText(content: string, delimiter: CsvDelimiter): ParsedCsvTable {
  const input = content.startsWith("\uFEFF") ? content.slice(1) : content
  if (input.length === 0) {
    return { delimiter, rows: [], columnCount: 0 }
  }

  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let inQuotes = false

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ""
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") {
        i++
      }
      row.push(cell)
      rows.push(row)
      row = []
      cell = ""
    } else {
      cell += ch
    }
  }

  // Push trailing row unless input ended right after a newline.
  if (row.length > 0 || cell.length > 0) {
    row.push(cell)
    rows.push(row)
  }

  // Drop a single trailing empty line artifact when the file ends with blank lines.
  while (rows.length > 0) {
    const last = rows[rows.length - 1]
    if (last && last.length === 1 && last[0] === "") {
      rows.pop()
    } else {
      break
    }
  }

  let columnCount = 0
  for (const r of rows) {
    if (r.length > columnCount) columnCount = r.length
  }

  // Normalize jagged rows so table sorting and rendering can index every column safely.
  for (const r of rows) {
    while (r.length < columnCount) {
      r.push("")
    }
  }

  return { delimiter, rows, columnCount }
}
