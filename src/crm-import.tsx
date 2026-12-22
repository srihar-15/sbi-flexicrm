"use client";

import { useEffect, useRef, useState } from "react";
import {duplicateRows} from "./import-utils";
import type { FieldDefinition, ImportPayload } from "./crm-types";

type Preview = { fields: FieldDefinition[]; leads: ImportPayload["leads"]; skipped: number };
type Props = { onImport: (payload: ImportPayload) => Promise<void>; onClose: () => void };

function fieldType(name: string): FieldDefinition["type"] {
  if (/(phone|mobile|contact)/i.test(name)) return "phone";
  if (/(date|time)/i.test(name)) return "date";
  if (/(amount|count|serial|pin)/i.test(name)) return "number";
  return "text";
}

export function CrmImport({ onImport, onClose }: Props) {
  const bytes = useRef<ArrayBuffer | null>(null);
  const [fileName, setFileName] = useState("");
  const [name, setName] = useState("");
  const [sheets, setSheets] = useState<string[]>([]);
  const [sheet, setSheet] = useState("");
  const [headerRow, setHeaderRow] = useState(1);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [importKey, setImportKey] = useState(() => crypto.randomUUID());
  const [uncertain, setUncertain] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!preview && !uncertain) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [preview, uncertain]);

  async function chooseFile(file: File | undefined) {
    if (!file || busy || uncertain) return;
    setMessage(""); setPreview(null);
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) { setMessage("Choose an XLSX, XLS or CSV file."); return; }
    if (file.size > 5 * 1024 * 1024) { setMessage("Choose a file smaller than 5 MB."); return; }
    setBusy(true);
    try {
      const buffer = await file.arrayBuffer();
      const XLSX = await import("xlsx");
      const book = XLSX.read(buffer, { type: "array", bookSheets: true });
      if (!book.SheetNames.length) throw new Error("The file has no worksheet.");
      bytes.current = buffer;
      setFileName(file.name);
      setName(file.name.replace(/\.[^.]+$/, ""));
      setSheets(book.SheetNames);
      setSheet(book.SheetNames[0]);
      setHeaderRow(1);
      setImportKey(crypto.randomUUID());
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not read this file."); }
    finally { setBusy(false); }
  }

  async function review() {
    if (!bytes.current || !sheet || !Number.isInteger(headerRow) || headerRow < 1) return;
    setBusy(true); setMessage("");
    try {
      const XLSX = await import("xlsx");
      const book = XLSX.read(bytes.current, { type: "array", raw: true });
      const worksheet = book.Sheets[sheet];
      if (!worksheet) throw new Error("Choose an available worksheet.");
      const allRows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1, raw: false, defval: null, blankrows: true, range: 0 });
      const rows = allRows.slice(headerRow - 1);
      if (rows.length < 2) throw new Error("Choose a header row with lead rows below it.");
      const width = Math.max(0, ...rows.map(row => row.length));
      if (!width || width > 200) throw new Error("Use a file with 1–200 columns.");
      const fields: FieldDefinition[] = Array.from({ length: width }, (_, index) => {
        const label = String(rows[0]?.[index] ?? "");
        return { key: `column_${index + 1}`, name: label, type: fieldType(label) };
      });
      let skipped = 0;
      const leads = rows.slice(1).flatMap((row, index) => {
        if (!row.some(value => value !== null && String(value).trim() !== "")) { skipped++; return []; }
        return [{ sourceRow: headerRow + index + 1, values: Object.fromEntries(fields.map((field, column) => [field.key, row[column] == null ? null : String(row[column])])) }];
      });
      if (!leads.length) throw new Error("No nonblank lead rows were found.");
      if (leads.length > 2000) throw new Error("This first release accepts up to 2,000 leads per upload. Split the file into smaller uploads.");
      setPreview({ fields, leads, skipped });
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not review this worksheet."); }
    finally { setBusy(false); }
  }

  async function save() {
    if (!preview || !name.trim() || busy || duplicateRows(preview.leads).length) return;
    const payload: ImportPayload = { action: "importDataset", importKey, name: name.trim(), sourceFileName: fileName, sourceSheet: sheet, fields: preview.fields, leads: preview.leads };
    if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > 4 * 1024 * 1024) {
      setMessage("The parsed upload exceeds 4 MiB. Split the file into smaller uploads."); return;
    }
    setBusy(true); setMessage("");
    try { await onImport(payload); }
    catch (error) {
      const knownNoChanges = (error as { noChanges?: boolean })?.noChanges === true;
      setUncertain(!knownNoChanges);
      if (knownNoChanges) setImportKey(crypto.randomUUID());
      setMessage(error instanceof Error ? error.message : "The import result is uncertain. Retry the same save.");
    } finally { setBusy(false); }
  }

  function close() {
    if (busy) return;
    if (uncertain && !window.confirm("The import may have reached the database. Close this preview and lose its safe retry key? Check saved uploads before importing it again.")) return;
    onClose();
  }

  return <section className="crm-panel import-panel" aria-label="Import leads">
    <div className="section-heading"><div><p className="eyebrow">Admin input</p><h2>Import leads</h2><p>Keep every source column and value. Review the worksheet before saving to the database.</p></div><button className="ghost-button" type="button" onClick={close} disabled={busy}>Close</button></div>
    <div className="import-grid">
      <label>Excel or CSV file<input type="file" accept=".xlsx,.xls,.csv" disabled={busy || uncertain} onChange={event => { void chooseFile(event.target.files?.[0]); event.target.value = ""; }}/></label>
      <label>Upload name<input value={name} maxLength={250} disabled={busy || uncertain} onChange={event => setName(event.target.value)} placeholder="For example, December leads"/></label>
      <label>Worksheet<select value={sheet} disabled={!sheets.length || busy || uncertain} onChange={event => { setSheet(event.target.value); setPreview(null); }}>{sheets.map(item => <option key={item}>{item}</option>)}</select></label>
      <label>Header row<input type="number" min={1} max={20000} value={headerRow} disabled={!sheets.length || busy || uncertain} onChange={event => { setHeaderRow(Number(event.target.value)); setPreview(null); }}/></label>
    </div>
    <div className="inline-actions"><button className="secondary-button" type="button" disabled={!fileName || busy || uncertain} onClick={() => void review()}>Review rows</button><span className="subtle">Up to 2,000 leads and 200 columns per upload.</span></div>
    {preview && <div className="import-preview"><div className="preview-stats"><strong>{preview.leads.length} leads ready</strong><span>{preview.fields.length} original columns</span><span>{preview.skipped} blank rows skipped</span></div><div className="table-scroll"><table><thead><tr><th>Row</th>{preview.fields.slice(0, 5).map(field => <th key={field.key}>{field.name || "(blank header)"}</th>)}</tr></thead><tbody>{preview.leads.slice(0, 5).map(lead => <tr key={lead.sourceRow}><td>{lead.sourceRow}</td>{preview.fields.slice(0, 5).map(field => <td key={field.key}>{lead.values[field.key] ?? ""}</td>)}</tr>)}</tbody></table></div><p className="subtle">Preview shows the first five rows and columns. The save includes every reviewed row and column. Existing saved records are checked by the server when you save.</p>{duplicateRows(preview.leads).length > 0 && <p role="alert">{duplicateRows(preview.leads).length} duplicate rows found in this file. Correct the workbook and select it again before saving. {duplicateRows(preview.leads).slice(0,5).map(item=>`Row ${item.row} matches row ${item.matches}.`).join(" ")}</p>}<button className="primary-button" type="button" disabled={busy || !name.trim() || duplicateRows(preview.leads).length>0} onClick={() => void save()}>{busy ? "Saving…" : uncertain ? "Retry same save" : `Save ${preview.leads.length} leads`}</button></div>}
    {message && <p className="form-message" role="status">{message}</p>}
  </section>;
}
