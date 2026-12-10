import React, { useEffect, useMemo, useState } from "react"
import { ArrowDown, ArrowUp, ArrowUpDown, Search, X } from "lucide-react"
import { detectDelimiter, parseDelimitedText, type CsvDelimiter } from "../../shared/csv.js"

interface CsvPreviewProps {
  content: string
  filePath: string
  onCopy?: (message: string) => void
}

interface IndexedRow {
  rowNum: number
  cells: string[]
}

const ROW_PAGE_SIZE = 500

const DELIMITER_OPTIONS: ReadonlyArray<{ value: CsvDelimiter; label: string }> = [
  { value: ",", label: "Comma (,)" },
  { value: "\t", label: "Tab (\\t)" },
  { value: ";", label: "Semicolon (;)" },
  { value: "|", label: "Pipe (|)" },
]

function compareCellValues(a: string, b: string): number {
  const ta = a.trim()
  const tb = b.trim()
  if (ta === tb) return 0
  if (ta === "") return 1
  if (tb === "") return -1

  const na = Number(ta)
  const nb = Number(tb)
  if (Number.isFinite(na) && Number.isFinite(nb)) {
    return na - nb
  }
  return ta.localeCompare(tb, undefined, { numeric: true, sensitivity: "base" })
}

export const CsvPreview: React.FC<CsvPreviewProps> = React.memo(({ content, filePath, onCopy }) => {
  const [delimiter, setDelimiter] = useState<CsvDelimiter>(() => detectDelimiter(content, filePath))
  const [hasHeader, setHasHeader] = useState(true)
  const [filter, setFilter] = useState("")
  const [sortCol, setSortCol] = useState<number | null>(null)
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc")
  const [visibleCount, setVisibleCount] = useState(ROW_PAGE_SIZE)

  // Reset parser options and view state when switching to a different CSV/TSV file.
  useEffect(() => {
    setDelimiter(detectDelimiter(content, filePath))
    setHasHeader(true)
    setFilter("")
    setSortCol(null)
    setSortDir("asc")
    setVisibleCount(ROW_PAGE_SIZE)
  }, [content, filePath])

  const parsed = useMemo(() => parseDelimitedText(content, delimiter), [content, delimiter])

  const { headers, dataRows } = useMemo(() => {
    if (parsed.rows.length === 0) {
      return { headers: [] as string[], dataRows: [] as IndexedRow[] }
    }
    if (hasHeader) {
      const firstRow = parsed.rows[0] ?? []
      const hdrs = Array.from({ length: parsed.columnCount }, (_, i) => firstRow[i] || `Col ${i + 1}`)
      const body = parsed.rows.slice(1).map((cells, idx) => ({ rowNum: idx + 1, cells }))
      return { headers: hdrs, dataRows: body }
    }
    const hdrs = Array.from({ length: parsed.columnCount }, (_, i) => `Col ${i + 1}`)
    const body = parsed.rows.map((cells, idx) => ({ rowNum: idx + 1, cells }))
    return { headers: hdrs, dataRows: body }
  }, [hasHeader, parsed])

  const filteredRows = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return dataRows
    return dataRows.filter(row => row.cells.some(cell => cell.toLowerCase().includes(q)))
  }, [dataRows, filter])

  const sortedRows = useMemo(() => {
    if (sortCol === null) return filteredRows
    const col = sortCol
    const factor = sortDir === "asc" ? 1 : -1
    return [...filteredRows].sort((a, b) => factor * compareCellValues(a.cells[col] ?? "", b.cells[col] ?? ""))
  }, [filteredRows, sortCol, sortDir])

  const handleSort = (colIdx: number) => {
    if (sortCol !== colIdx) {
      setSortCol(colIdx)
      setSortDir("asc")
    } else if (sortDir === "asc") {
      setSortDir("desc")
    } else {
      setSortCol(null)
    }
  }

  const handleCellClick = (val: string) => {
    if (!val) return
    void navigator.clipboard
      .writeText(val)
      .then(() => onCopy?.("Copied cell value"))
      .catch(() => undefined)
  }

  if (!content.trim() || parsed.rows.length === 0) {
    return <div className="empty-state">Table file is empty.</div>
  }

  const displayedRows = sortedRows.slice(0, visibleCount)
  const remaining = sortedRows.length - displayedRows.length

  return (
    <div className="csv-preview">
      <div className="csv-toolbar">
        <div className="csv-toolbar-left">
          <span className="csv-stats-pill">
            {filter.trim()
              ? `${sortedRows.length.toLocaleString()} / ${dataRows.length.toLocaleString()} rows`
              : `${dataRows.length.toLocaleString()} rows`}{" "}
            × {parsed.columnCount} cols
          </span>

          <select
            className="select-ctrl csv-delim-select"
            aria-label="Field delimiter"
            value={delimiter}
            onChange={e => {
              setDelimiter(e.target.value as CsvDelimiter)
              setSortCol(null)
            }}
          >
            {DELIMITER_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            className={`btn-chip btn-chip-xs ${hasHeader ? "active" : ""}`}
            onClick={() => setHasHeader(v => !v)}
            title="Toggle whether the first row is treated as column headers"
          >
            Header row
          </button>

          {sortCol !== null && (
            <button
              type="button"
              className="btn-chip btn-chip-xs"
              onClick={() => setSortCol(null)}
              title="Reset column sort"
            >
              <X size={11} />
              <span>Clear sort</span>
            </button>
          )}
        </div>

        <div className="csv-filter-box">
          <Search size={12} className="search-icon" />
          <input
            type="text"
            value={filter}
            onChange={e => {
              setFilter(e.target.value)
              setVisibleCount(ROW_PAGE_SIZE)
            }}
            placeholder="Filter rows..."
            aria-label="Filter table rows"
          />
          {filter && (
            <button
              type="button"
              className="icon-btn-tiny"
              onClick={() => {
                setFilter("")
                setVisibleCount(ROW_PAGE_SIZE)
              }}
              title="Clear filter"
            >
              <X size={11} />
            </button>
          )}
        </div>
      </div>

      <div className="csv-table-wrap">
        <table className="csv-table">
          <thead>
            <tr>
              <th className="csv-rownum-col">#</th>
              {headers.map((hdr, idx) => {
                const isSorted = sortCol === idx
                return (
                  <th key={idx} scope="col" aria-label={hdr}>
                    <button
                      type="button"
                      className={`csv-sort-btn ${isSorted ? "sorted" : ""}`}
                      onClick={() => handleSort(idx)}
                      title={`Sort by ${hdr}`}
                      aria-label={`Sort by ${hdr}`}
                    >
                      <span className="csv-hdr-text">{hdr}</span>
                      <span className="csv-sort-icon">
                        {isSorted ? (
                          sortDir === "asc" ? (
                            <ArrowUp size={11} />
                          ) : (
                            <ArrowDown size={11} />
                          )
                        ) : (
                          <ArrowUpDown size={11} />
                        )}
                      </span>
                    </button>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {displayedRows.length === 0 ? (
              <tr>
                <td colSpan={parsed.columnCount + 1} className="csv-empty-row">
                  No rows match “{filter}”.
                </td>
              </tr>
            ) : (
              displayedRows.map(row => (
                <tr key={row.rowNum}>
                  <td className="csv-rownum-col">{row.rowNum}</td>
                  {row.cells.map((val, colIdx) => (
                    <td
                      key={colIdx}
                      className="csv-cell"
                      title={val.length > 40 ? `${val}\n(Click to copy)` : val ? "Click to copy" : undefined}
                      onClick={() => handleCellClick(val)}
                    >
                      {val}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {remaining > 0 && (
        <div className="csv-pager">
          <span>
            Showing {displayedRows.length.toLocaleString()} of {sortedRows.length.toLocaleString()} rows
          </span>
          <div className="csv-pager-btns">
            <button
              type="button"
              className="btn-chip btn-chip-xs"
              onClick={() => setVisibleCount(n => n + ROW_PAGE_SIZE)}
            >
              Show {Math.min(ROW_PAGE_SIZE, remaining).toLocaleString()} more
            </button>
            <button type="button" className="btn-chip btn-chip-xs" onClick={() => setVisibleCount(sortedRows.length)}>
              Show all ({sortedRows.length.toLocaleString()})
            </button>
          </div>
        </div>
      )}
    </div>
  )
})
