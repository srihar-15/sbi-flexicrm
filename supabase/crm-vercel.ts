import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

// Only the private GPT Site's server proxy knows the plaintext token.
const TRUSTED_PROXY_TOKEN_SHA256 = "3d0b27f4c2870880cd6cb4435ff06217008382c0e71e751740e514a541ff291f";
const BOOTSTRAP_MANAGER_EMAIL = "dealatecorp@gmail.com";
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_IMPORT_ROWS = 2000;
const MAX_FIELDS = 200;
const MAX_PAGE_SIZE = 200;
const CALL_OUTCOMES = new Set(["Interested", "Callback", "Not answering", "Invalid", "Not interested", "Completed"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BLOCKED_CONTACT_LABEL = /\b(bank|account|ifsc|aadhaar|aadhar|pan|balance|loan|credit|debit|card|upi|swift|routing|password|pin|otp)\b/i;

type JsonObject = Record<string, unknown>;
type Staff = {
  id: string;
  site_user_id: string | null;
  email: string;
  role: "manager" | "caller";
  display_name: string;
  active: boolean;
};
type Dataset = {
  id: string;
  name: string;
  source_file_name: string;
  source_sheet: string | null;
  fields: Array<{ key: string; name: string; type?: string }>;
  row_count: number;
  import_state: string;
  caller_name_key: string | null;
  caller_phone_key: string | null;
  contact_approved_at: string | null;
};
type Lead = {
  id: string;
  dataset_id: string;
  source_row: number;
  source_sheet: string | null;
  original_values: Record<string, string | number | null>;
  status: string;
  assigned_staff_id: string | null;
  claimed_staff_id: string | null;
  next_callback: string | null;
  call_done: boolean;
  caller_remarks: string;
  caller_remarks_staff_id: string | null;
  version: number;
  updated_at: string;
};
type Context = {
  db: SupabaseClient;
  actor: Staff;
  body: JsonObject;
};

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public noChanges = true,
    public code = "REQUEST_REJECTED",
  ) { super(message); }
}

class DatabaseError extends Error {
  constructor(public code: string | null) { super("Database operation failed"); }
}

function fail(status: number, message: string, code = "REQUEST_REJECTED"): never {
  throw new HttpError(status, message, true, code);
}

function value<T>(result: { data: T | null; error: { code?: string } | null }): T {
  if (result.error) throw new DatabaseError(result.error.code ?? null);
  return result.data as T;
}

function object(raw: unknown): JsonObject {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail(400, "Send one JSON object.");
  return raw as JsonObject;
}

function string(raw: unknown, label: string, max: number, allowEmpty = false): string {
  if (typeof raw !== "string" || raw.length > max || /[\u0000-\u001f\u007f]/.test(raw)) fail(400, "Invalid " + label + ".");
  const result = raw.trim();
  if (!allowEmpty && !result) fail(400, "Provide " + label + ".");
  return result;
}

function uuid(raw: unknown, label: string): string {
  if (typeof raw !== "string" || !UUID.test(raw)) fail(400, "Invalid " + label + ".");
  return raw.toLowerCase();
}

function email(raw: unknown): string {
  const result = string(raw, "email", 320).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) fail(400, "Invalid email.");
  return result;
}

function optionalText(raw: unknown, label: string, max: number): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string" || raw.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw)) {
    fail(400, "Invalid " + label + ".");
  }
  return raw;
}

function optionalDate(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string" || raw.length > 50 || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(raw)) {
    fail(400, "Callback time must include a timezone.");
  }
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) fail(400, "Invalid callback time.");
  return parsed.toISOString();
}

function versionTime(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 80 || !Number.isFinite(Date.parse(raw))) {
    fail(400, "Refresh the lead before saving.");
  }
  return raw;
}

function int(raw: unknown, label: string, min: number, max: number): number {
  if (!Number.isSafeInteger(raw) || (raw as number) < min || (raw as number) > max) fail(400, "Invalid " + label + ".");
  return raw as number;
}

function manager(actor: Staff): void {
  if (actor.role !== "manager") fail(403, "Manager access required.");
}

function caller(actor: Staff): void {
  if (actor.role !== "caller") fail(403, "Telecaller access required.");
}

function cleanEmail(raw: string): string { return raw.trim().toLowerCase(); }

function secretKey(): string {
  let keys: Record<string, unknown> = {};
  try { keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"); } catch { /* legacy fallback below */ }
  const modern = keys && typeof keys.default === "string" ? keys.default : null;
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY");
  const selected = modern || legacy;
  if (!selected) throw new Error("Supabase secret key unavailable");
  return selected;
}

async function trustedProxy(request: Request): Promise<boolean> {
  const token = request.headers.get("x-crm-shared-secret");
  if (!token || token.length > 512) return false;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  const expected = TRUSTED_PROXY_TOKEN_SHA256.match(/../g)!.map((part) => parseInt(part, 16));
  let difference = 0;
  for (let i = 0; i < hash.length; i++) difference |= hash[i] ^ expected[i];
  return difference === 0;
}

// Supabase Auth verifies email ownership; existing Site identity bindings remain untouched.
async function resolveActor(db: SupabaseClient, _authUserId: string, verifiedEmail: string): Promise<Staff> {
  const actor = value<Staff|null>(await db.from("crm_staff").select("*").eq("email_key",verifiedEmail).maybeSingle());
  if (actor) {
    if (!actor.active || cleanEmail(actor.email)!==verifiedEmail) fail(403,"This staff account is not active.");
    return actor;
  }
  if (verifiedEmail !== BOOTSTRAP_MANAGER_EMAIL) fail(403,"Ask the manager to add your email to the CRM.");
  const existing = value<Staff[]>(await db.from("crm_staff").select("id").eq("role","manager").limit(1));
  if (existing.length) fail(403,"The manager account is already set up.");
  const created=await db.from("crm_staff").insert({email:verifiedEmail,role:"manager",display_name:"Manager",active:true}).select("*").single();
  if(created.error){
    if(created.error.code==="23505") {
      const winner=value<Staff|null>(await db.from("crm_staff").select("*").eq("email_key",verifiedEmail).maybeSingle());
      if(winner?.active && winner.role==="manager") return winner;
    }
    throw new DatabaseError(created.error.code ?? null);
  }
  return created.data as Staff;
}

function fieldDefinitions(raw: unknown): Dataset["fields"] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_FIELDS) fail(400, "Use 1 to 200 source columns.");
  const seen = new Set<string>();
  return raw.map((item) => {
    const data = object(item);
    const key = string(data.key, "column key", 100);
    // Keep the spreadsheet header exactly as supplied, including spaces.
    if (typeof data.name !== "string" || data.name.length > 250 || /[\u0000-\u001f\u007f]/.test(data.name)) {
      fail(400, "Invalid column name.");
    }
    const name = data.name;
    const type = data.type === undefined ? "text" : string(data.type, "column type", 50);
    if (seen.has(key)) fail(400, "Source column keys must be unique.");
    seen.add(key);
    return { key, name, type };
  });
}

function sourceValues(raw: unknown, fields: Dataset["fields"]): Record<string, string | null> {
  const data = object(raw);
  const keys = fields.map((field) => field.key);
  if (Object.keys(data).length !== keys.length || keys.some((key) => !Object.hasOwn(data, key))) {
    fail(400, "Enter one value for every source column.");
  }
  const result: Record<string, string | null> = {};
  let nonempty = false;
  for (const key of keys) {
    const fieldValue = data[key];
    if (fieldValue !== null && (typeof fieldValue !== "string" || fieldValue.length > 2000)) {
      fail(400, "Source values must be text or empty.");
    }
    result[key] = fieldValue as string | null;
    if (typeof fieldValue === "string" && fieldValue.trim()) nonempty = true;
  }
  if (!nonempty) fail(400, "Enter at least one source value.");
  return result;
}

function datasetView(dataset: Dataset, actor: Staff, label?: number): JsonObject {
  const isManager = actor.role === "manager";
  const approved = !!dataset.contact_approved_at;
  const keys = approved ? [dataset.caller_name_key, dataset.caller_phone_key].filter(Boolean) : [];
  const fields = isManager ? dataset.fields : dataset.fields.filter((field) => keys.includes(field.key));
  return {
    id: dataset.id,
    name: isManager ? dataset.name : "Assigned leads" + (label ? " " + label : ""),
    sourceFileName: isManager ? dataset.source_file_name : "",
    sourceSheet: isManager ? dataset.source_sheet : null,
    rowCount: dataset.row_count,
    fields,
    callerContactFields: {
      nameKey: approved ? dataset.caller_name_key : null,
      phoneKey: approved ? dataset.caller_phone_key : null,
    },
  };
}

function leadView(lead: Lead, dataset: Dataset, actor: Staff): JsonObject {
  let values: Record<string, string | number | null> = {};
  if (actor.role === "manager") values = lead.original_values ?? {};
  else if (dataset.contact_approved_at) {
    for (const key of [dataset.caller_name_key, dataset.caller_phone_key]) {
      if (key && Object.hasOwn(lead.original_values ?? {}, key)) values[key] = lead.original_values[key];
    }
  }
  const notes = actor.role === "manager" || (lead.claimed_staff_id === actor.id && lead.caller_remarks_staff_id === actor.id)
    ? lead.caller_remarks ?? "" : "";
  return {
    id: lead.id,
    datasetId: lead.dataset_id,
    sourceRow: lead.source_row,
    sourceSheet: actor.role === "manager" ? lead.source_sheet : null,
    values,
    status: lead.status,
    assignedToUserId: lead.assigned_staff_id,
    claimedByUserId: lead.claimed_staff_id,
    nextCallback: lead.next_callback,
    callDone: lead.call_done === true,
    notes,
    updatedAt: lead.updated_at,
    version: lead.version,
  };
}

async function datasetFor(db: SupabaseClient, id: string): Promise<Dataset> {
  const row = value<Dataset | null>(await db.from("crm_datasets").select("*").eq("id", id).eq("import_state", "complete").maybeSingle());
  if (!row) fail(404, "Saved file not found.");
  return row;
}

async function leadFor(db: SupabaseClient, id: string): Promise<Lead> {
  const row = value<Lead | null>(await db.from("crm_leads").select("*").eq("id", id).maybeSingle());
  if (!row) fail(404, "Lead not found.");
  return row;
}

async function handle(context: Context): Promise<JsonObject> {
  const { db, actor, body } = context;
  const action = string(body.action, "action", 40);

  if (action === "me") {
    return { user: { id: actor.id, email: actor.email, name: actor.display_name, role: actor.role } };
  }

  if (action === "listManualContacts") {
    let query = db.from("crm_manual_contacts").select("id,owner_id,contact_name,phone,status,next_callback,created_at,updated_at").order("created_at", {ascending:false}).limit(500);
    if (actor.role === "caller") query = query.eq("owner_id", actor.id);
    return {contacts: value<unknown[]>(await query)};
  }

  if (action === "saveManualContact") {
    caller(actor);
    const id = uuid(body.id, "contact ID");
    const contact_name = optionalText(body.name, "contact name", 120).trim();
    const phone = string(body.phone, "phone number", 30).trim();
    if (!/^[+0-9 ()-]{5,30}$/.test(phone) || phone.replace(/\D/g, "").length < 5) fail(400, "Enter a valid phone number.");
    const status = string(body.status, "interest", 30);
    if (status !== "Interested" && status !== "Not interested") fail(400, "Choose interested or not interested.");
    const next_callback = optionalDate(body.nextCallback);
    const existing = value<Record<string, unknown> | null>(await db.from("crm_manual_contacts").select("*").eq("id", id).maybeSingle());
    if (existing) {
      if (existing.owner_id !== actor.id) fail(404, "Contact not found.");
      if (!body.expectedUpdatedAt) {
        if (existing.contact_name !== contact_name || existing.phone !== phone || existing.status !== status || (existing.next_callback ? new Date(String(existing.next_callback)).toISOString() : null) !== next_callback) fail(409, "This save key is already used. Refresh the contact list.");
        return {contact: existing};
      }
      const updated_at = new Date().toISOString();
      const result = value<Record<string, unknown> | null>(await db.from("crm_manual_contacts").update({contact_name,phone,status,next_callback,updated_at}).eq("id",id).eq("owner_id",actor.id).eq("updated_at",versionTime(body.expectedUpdatedAt)).select("*").maybeSingle());
      if (!result) fail(409, "Contact changed. Refresh before saving.");
      return {contact:result};
    }
    if (body.expectedUpdatedAt) fail(404, "Contact not found.");
    const inserted = await db.from("crm_manual_contacts").insert({id,owner_id:actor.id,contact_name,phone,status,next_callback}).select("*").single();
    if (inserted.error?.code === "23505") fail(409, "This save is already being processed. Refresh the contact list.");
    return {contact:value(inserted)};
  }

  if (action === "listCallers") {
    manager(actor);
    const rows = value<Staff[]>(await db.from("crm_staff").select("id,email,display_name,site_user_id,active,role")
      .eq("role", "caller").eq("active", true).order("display_name").limit(500));
    return { callers: rows.map((row) => ({ id: row.id, email: row.email, name: row.display_name, connected: !!row.site_user_id })) };
  }

  if (action === "createCallerLogin") {
    manager(actor);
    const username = string(body.username, "username", 40).toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username)) fail(400, "Use 3–40 letters, numbers, dots, underscores or hyphens for the username.");
    const password = string(body.password, "password", 128);
    if (password.length < 10) fail(400, "Use a password of at least 10 characters.");
    const name = body.name ? string(body.name, "caller name", 120) : username;
    const callerEmail = `${username}@staff.sbi-crm.invalid`;
    const existing = value<Staff | null>(await db.from("crm_staff").select("*").eq("email_key", callerEmail).maybeSingle());
    if (existing) fail(409, "This username is already in use.");
    const created = await db.auth.admin.createUser({ email: callerEmail, password, email_confirm: true });
    if (created.error || !created.data.user) fail(409, "This username is unavailable or the password was rejected.");
    const inserted = await db.from("crm_staff").insert({email: callerEmail, role:"caller", display_name:name, active:true, invited_by:actor.id}).select("*").single();
    if (inserted.error) {
      await db.auth.admin.deleteUser(created.data.user.id);
      throw new DatabaseError(inserted.error.code ?? null);
    }
    const row = inserted.data as Staff;
    return {caller:{id:row.id,email:row.email,name:row.display_name,connected:true}};
  }

  if (action === "inviteCaller") {
    manager(actor);
    const callerEmail = email(body.email);
    const name = body.name === undefined || body.name === null || body.name === ""
      ? callerEmail.split("@")[0].slice(0, 120)
      : string(body.name, "caller name", 120);
    if (callerEmail === BOOTSTRAP_MANAGER_EMAIL) fail(409, "The manager email cannot be added as a caller.");
    const existing = value<Staff | null>(await db.from("crm_staff").select("*").eq("email_key", callerEmail).maybeSingle());
    if (existing) {
      if (existing.role !== "caller" || !existing.active) fail(409, "This email belongs to another staff account.");
      return { caller: { id: existing.id, email: existing.email, name: existing.display_name, connected: !!existing.site_user_id } };
    }
    const inserted = await db.from("crm_staff").insert({
      email: callerEmail, role: "caller", display_name: name, active: true, invited_by: actor.id,
    }).select("*").single();
    if (inserted.error?.code === "23505") fail(409, "A staff account already uses this email.");
    const row = value<Staff>(inserted);
    return { caller: { id: row.id, email: row.email, name: row.display_name, connected: false } };
  }

  if (action === "listDatasets") {
    let datasetIds: string[] | null = null;
    if (actor.role === "caller") {
      datasetIds = value<string[]>(await db.rpc("crm_caller_dataset_ids", { p_caller_id: actor.id }));
      if (!datasetIds.length) return { datasets: [] };
    }
    let query = db.from("crm_datasets").select("*").eq("import_state", "complete").order("imported_at", { ascending: false }).limit(200);
    if (datasetIds) query = query.in("id", datasetIds.slice(0, 200));
    const rows = value<Dataset[]>(await query);
    return { datasets: rows.map((row, index) => datasetView(row, actor, index + 1)) };
  }

  if (action === "importDataset") {
    manager(actor);
    const importKey = uuid(body.importKey, "import key");
    const name = string(body.name, "file name", 250);
    const sourceFileName = string(body.sourceFileName, "source filename", 250);
    const sourceSheet = body.sourceSheet === undefined || body.sourceSheet === null ? null : string(body.sourceSheet, "source sheet", 250);
    const fields = fieldDefinitions(body.fields);
    if (!Array.isArray(body.leads) || body.leads.length < 1 || body.leads.length > MAX_IMPORT_ROWS) {
      fail(400, "Import 1 to 2,000 rows at a time.");
    }
    const seenRows = new Set<number>();
    const leads = body.leads.map((raw) => {
      const item = object(raw);
      const sourceRow = int(item.sourceRow, "source row", 1, 2147483000);
      if (seenRows.has(sourceRow)) fail(400, "Source rows must be unique.");
      seenRows.add(sourceRow);
      return {
        sourceRow,
        sourceSheet: item.sourceSheet === undefined || item.sourceSheet === null ? sourceSheet : string(item.sourceSheet, "row sheet", 250),
        values: sourceValues(item.values, fields),
      };
    });
    const result = value<{ datasetId: string; rowCount: number; replayed: boolean }>(
      await db.rpc("crm_import_dataset", {
        p_manager_id: actor.id, p_import_key: importKey, p_name: name,
        p_source_file_name: sourceFileName, p_source_sheet: sourceSheet,
        p_fields: fields, p_import_summary: null, p_leads: leads,
      }),
    );
    const dataset = await datasetFor(db, result.datasetId);
    return { dataset: datasetView(dataset, actor), replayed: result.replayed };
  }

  if (action === "addLead") {
    manager(actor);
    const dataset = await datasetFor(db, uuid(body.datasetId, "dataset ID"));
    const entryKey = uuid(body.entryKey, "entry key");
    const values = sourceValues(body.values, dataset.fields);
    const result = value<{ leadId: string; replayed: boolean }>(
      await db.rpc("crm_add_lead", {
        p_manager_id: actor.id, p_dataset_id: dataset.id,
        p_entry_key: entryKey, p_values: values,
      }),
    );
    const lead = await leadFor(db, result.leadId);
    return { lead: leadView(lead, dataset, actor), replayed: result.replayed };
  }

  if (action === "publishContacts") {
    manager(actor);
    const dataset = await datasetFor(db, uuid(body.datasetId, "dataset ID"));
    const allowedKeys = new Set(dataset.fields.map((field) => field.key));
    const key = (raw: unknown, label: string): string | null => {
      if (raw === null || raw === undefined || raw === "") return null;
      const selected = string(raw, label, 100);
      if (!allowedKeys.has(selected)) fail(400, "Choose a saved source column.");
      const field = dataset.fields.find((item) => item.key === selected)!;
      if (BLOCKED_CONTACT_LABEL.test(field.name)) fail(400, "This column cannot be published as contact information.");
      return selected;
    };
    const nameKey = key(body.nameKey, "name column");
    const phoneKey = key(body.phoneKey, "phone column");
    if (nameKey && phoneKey && nameKey === phoneKey) fail(400, "Choose separate name and phone columns.");
    const approved = nameKey || phoneKey ? new Date().toISOString() : null;
    const changed = value<Dataset>(
      await db.from("crm_datasets").update({
        caller_name_key: nameKey, caller_phone_key: phoneKey,
        contact_approved_by: approved ? actor.id : null,
        contact_approved_at: approved,
      }).eq("id", dataset.id).select("*").single(),
    );
    return { dataset: datasetView(changed, actor) };
  }

  if (action === "listLeads") {
    const dataset = await datasetFor(db, uuid(body.datasetId, "dataset ID"));
    const page = body.page === undefined ? 1 : int(body.page, "page", 1, 1000000);
    const pageSize = body.pageSize === undefined ? 100 : int(body.pageSize, "page size", 1, MAX_PAGE_SIZE);
    const start = (page - 1) * pageSize;
    if (!Number.isSafeInteger(start) || start > 10000000) fail(400, "Page is too large.");
    let query = db.from("crm_leads").select("*", { count: "exact" }).eq("dataset_id", dataset.id)
      .order("source_row", { ascending: true }).order("id", { ascending: true }).range(start, start + pageSize - 1);
    if (actor.role === "caller") query = query.eq("assigned_staff_id", actor.id);
    const response = await query;
    const rows = value<Lead[]>(response);
    const totalCount = response.count ?? 0;
    return { leads: rows.map((row) => leadView(row, dataset, actor)), totalCount, page, pageSize, hasMore: start + rows.length < totalCount };
  }

  if (action === "assignLead") {
    manager(actor);
    const lead = await leadFor(db, uuid(body.leadId, "lead ID"));
    const dataset = await datasetFor(db, lead.dataset_id);
    if (lead.updated_at !== versionTime(body.expectedUpdatedAt)) fail(409, "Lead changed. Refresh before assigning.");
    const callerId = uuid(body.callerId, "telecaller ID");
    const assignee = value<Staff | null>(
      await db.from("crm_staff").select("*").eq("id", callerId).eq("role", "caller").eq("active", true).maybeSingle(),
    );
    if (!assignee) fail(400, "Choose an active telecaller.");
    value<number>(await db.rpc("crm_assign_lead", {
      p_lead_id: lead.id, p_manager_id: actor.id,
      p_caller_id: callerId, p_expected_version: lead.version,
    }));
    return { lead: leadView(await leadFor(db, lead.id), dataset, actor) };
  }

  if (action === "claimLead") {
    caller(actor);
    const lead = await leadFor(db, uuid(body.leadId, "lead ID"));
    const dataset = await datasetFor(db, lead.dataset_id);
    if (lead.assigned_staff_id !== actor.id) fail(403, "This lead is not assigned to you.");
    value<number>(await db.rpc("crm_claim_lead", {
      p_lead_id: lead.id, p_caller_id: actor.id, p_expected_version: lead.version,
    }));
    return { lead: leadView(await leadFor(db, lead.id), dataset, actor) };
  }

  if (action === "saveOutcome") {
    caller(actor);
    const lead = await leadFor(db, uuid(body.leadId, "lead ID"));
    const dataset = await datasetFor(db, lead.dataset_id);
    if (lead.assigned_staff_id !== actor.id || lead.claimed_staff_id !== actor.id) {
      fail(403, "Take your assigned lead before recording an outcome.");
    }
    const operationKey = uuid(body.operationKey, "save key");
    const status = string(body.status, "outcome", 40);
    if (!CALL_OUTCOMES.has(status)) fail(400, "Choose a call outcome.");
    const notes = optionalText(body.notes, "remarks", 2000);
    const nextCallback = optionalDate(body.nextCallback);
    const savedAttempt = value<Array<{ operation_key: string }>>(
      await db.from("crm_call_attempts").select("operation_key").eq("lead_id", lead.id).eq("operation_key", operationKey).limit(1),
    );
    if (!savedAttempt.length && lead.updated_at !== versionTime(body.expectedUpdatedAt)) {
      fail(409, "Lead changed. Refresh before saving.");
    }
    value<number>(await db.rpc("crm_record_call", {
      p_lead_id: lead.id, p_caller_id: actor.id, p_expected_version: lead.version,
      p_operation_key: operationKey, p_outcome: status,
      p_notes: notes, p_next_callback: nextCallback,
    }));
    return { lead: leadView(await leadFor(db, lead.id), dataset, actor), replayed: !!savedAttempt.length };
  }

  if (action === "callbacks") {
    const dataset = await datasetFor(db, uuid(body.datasetId, "dataset ID"));
    const now = new Date().toISOString();
    let query = db.from("crm_leads").select("*").eq("dataset_id", dataset.id).not("next_callback", "is", null)
      .lte("next_callback", now).neq("status", "Completed")
      .order("next_callback", { ascending: true }).limit(200);
    if (actor.role === "caller") query = query.eq("assigned_staff_id", actor.id);
    const rows = value<Lead[]>(await query);
    return { leads: rows.map((row) => leadView(row, dataset, actor)) };
  }

  fail(400, "Unknown CRM action.");
}

Deno.serve(async (request: Request): Promise<Response> => {
  const cors = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
  if (request.method === "OPTIONS") return new Response(null,{status:204,headers:cors});
  const handleRequest=async (): Promise<Response> => {
  if (request.method !== "POST") return Response.json({ message: "POST required.", noChanges: true }, { status: 405 });
  const authHeader=request.headers.get("authorization") || "";
  if (!authHeader.startsWith("Bearer ")) return Response.json({message:"Sign in required.",noChanges:true},{status:401});
  const token=authHeader.slice(7);
  const length = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    return Response.json({ message: "Request exceeds the 4 MiB limit.", noChanges: true }, { status: 413 });
  }
  let action = "unknown";
  try {
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > MAX_BODY_BYTES) fail(413, "Request exceeds the 4 MiB limit.");
    const body = object(JSON.parse(new TextDecoder().decode(bytes)));
    action = string(body.action, "action", 40);
    const url = Deno.env.get("SUPABASE_URL");
    if (!url) throw new Error("Supabase URL unavailable");
    const db = createClient(url, secretKey(), { auth: { persistSession: false, autoRefreshToken: false } });
    const authResult=await db.auth.getUser(token);
    const verified=authResult.data.user;
    if (authResult.error || !verified || !verified.email || !verified.email_confirmed_at) fail(401,"Verified sign-in required.");
    const actor = await resolveActor(db, verified.id, email(verified.email));
    return Response.json(await handle({ db, actor, body }), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof HttpError) {
      return Response.json({ message: error.message, code: error.code, noChanges: error.noChanges }, { status: error.status });
    }
    if (error instanceof SyntaxError) {
      return Response.json({ message: "Invalid JSON request.", noChanges: true }, { status: 400 });
    }
    if (error instanceof DatabaseError) {
      console.error("CRM database action failed", action, error.code ?? "unknown");
      if (error.code === "23505") return Response.json({ message: "A matching record already exists.", noChanges: true }, { status: 409 });
      if (error.code === "P0001") return Response.json({ message: "Record changed. Refresh before retrying.", noChanges: true }, { status: 409 });
      if (error.code === "22023") return Response.json({ message: "Invalid or conflicting record data.", noChanges: true }, { status: 400 });
      if (error.code === "42501") return Response.json({ message: "Not allowed for this staff account.", noChanges: true }, { status: 403 });
    } else console.error("CRM action failed", action, error instanceof Error ? error.name : "unknown");
    return Response.json({ message: "Database result is uncertain. Keep the same save key and values before retrying.", noChanges: false }, { status: 503 });
  }
  };
  const result=await handleRequest();
  const headers=new Headers(result.headers);
  for (const [key,value] of Object.entries(cors)) headers.set(key,value);
  return new Response(result.body,{status:result.status,headers});
});
