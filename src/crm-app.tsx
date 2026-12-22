"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "./supabase";
type ChatGPTUser = {displayName:string};
import { CrmImport } from "./crm-import";
import { BulkAssignment } from "./BulkAssignment";
import { ManualContacts } from "./ManualContacts";
import type { Caller, CrmUser, Dataset, ImportPayload, Lead } from "./crm-types";

const statuses = ["New", "Interested", "Callback", "Not answering", "Invalid", "Not interested", "Completed"];
type Section = "leads" | "callbacks" | "manual" | "team" | "settings";

class CrmError extends Error {
  constructor(message: string, public status: number, public noChanges: boolean) { super(message); }
}

async function crm<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const {data:sessionData}=await supabase.auth.getSession();
  if(!sessionData.session) throw new CrmError("Sign in to access the CRM.",401,true);
  const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/crm-vercel`, {
    method: "POST", cache: "no-store",
    headers: { "content-type": "application/json", "apikey": import.meta.env.VITE_SUPABASE_ANON_KEY, "Authorization": `Bearer ${sessionData.session.access_token}` },
    body: JSON.stringify({ action, ...payload }),
  });
  const data = await response.json().catch(() => ({})) as T & { message?: string; noChanges?: boolean };
  if (!response.ok) throw new CrmError(data.message || `CRM request failed (${response.status}).`, response.status, data.noChanges === true);
  return data as T;
}

function localInput(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function displayDate(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : "—";
}

function shortValue(value: string | null | undefined) { return value?.trim() || "—"; }

function leadTitle(lead: Lead, dataset: Dataset | undefined, role: CrmUser["role"] | undefined) {
  const approvedName = dataset?.callerContactFields?.nameKey;
  const keys = role === "manager" ? dataset?.fields.map(field => field.key) || [] : approvedName ? [approvedName] : [];
  const found = keys.map(key => lead.values?.[key]).find(value => typeof value === "string" && value.trim());
  return found || `Lead ${lead.sourceRow}`;
}

export function CrmApp({ viewer, onSignOut }: { viewer: ChatGPTUser; onSignOut: () => void }) {
  const [user, setUser] = useState<CrmUser | null>(null);
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [callers, setCallers] = useState<Caller[]>([]);
  const [datasetId, setDatasetId] = useState("");
  const [leads, setLeads] = useState<Lead[]>([]);
  const [callbackLeads, setCallbackLeads] = useState<Lead[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(1);
  const [section, setSection] = useState<Section>("leads");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingSelection, setPendingSelection] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All statuses");
  const [loading, setLoading] = useState(true);
  const [loadingLeads, setLoadingLeads] = useState(false);
  const [busy, setBusy] = useState(false);
  const [bulkBusy,setBulkBusy]=useState(false);
  const [queue,setQueue]=useState<"all"|"due"|"pending"|"available">("all");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [manualDue, setManualDue] = useState(0);
  const [reminderAlert, setReminderAlert] = useState(0);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | "unsupported">(() => "Notification" in window ? Notification.permission : "unsupported");
  const alertedReminders = useRef(new Set<string>());
  const [refresh, setRefresh] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualValues, setManualValues] = useState<Record<string, string>>({});
  const [manualKey, setManualKey] = useState(() => crypto.randomUUID());
  const [manualUncertain, setManualUncertain] = useState(false);
  const [manualMessage, setManualMessage] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [callerPassword, setCallerPassword] = useState("");
  const [assignCallerId, setAssignCallerId] = useState("");
  const [outcomeStatus, setOutcomeStatus] = useState("New");
  const [outcomeNotes, setOutcomeNotes] = useState("");
  const [callbackLocal, setCallbackLocal] = useState("");
  const [outcomeKey, setOutcomeKey] = useState(() => crypto.randomUUID());
  const [outcomeUncertain, setOutcomeUncertain] = useState(false);
  const [outcomePayload, setOutcomePayload] = useState<Record<string, unknown> | null>(null);
  const [outcomeMessage, setOutcomeMessage] = useState("");
  const [contactNameKey, setContactNameKey] = useState("");
  const [contactPhoneKey, setContactPhoneKey] = useState("");

  const dataset = datasets.find(item => item.id === datasetId);
  const rows = section === "callbacks" ? callbackLeads : leads;
  const selected = rows.find(item => item.id === selectedId) || leads.find(item => item.id === selectedId) || null;
  const isManager = user?.role === "manager";
  const navigationBlocked = manualOpen || importOpen || outcomeUncertain || bulkBusy;

  useEffect(() => {
    let active = true;
    async function start() {
      try {
        const identity = await crm<{ user: CrmUser }>("me");
        if (!active) return;
        setUser(identity.user);
        const [saved, team] = await Promise.all([
          crm<{ datasets: Dataset[] }>("listDatasets"),
          identity.user.role === "manager" ? crm<{ callers: Caller[] }>("listCallers") : Promise.resolve({ callers: [] }),
        ]);
        if (!active) return;
        setDatasets(saved.datasets);
        setCallers(team.callers);
        setDatasetId(saved.datasets[0]?.id || "");
      } catch (cause) { if (active) setError(cause instanceof Error ? cause.message : "Could not load the CRM."); }
      finally { if (active) setLoading(false); }
    }
    void start();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!user || user.role !== "caller") return;
    let active = true;
    let checking = false;
    const check = () => {
      if (checking) return;
      checking = true;
      void crm<{contacts: {id:string;next_callback:string|null}[]}>("listManualContacts").then(result => {
        if (!active) return;
        const due = result.contacts.filter(item => item.next_callback && Date.parse(item.next_callback) <= Date.now());
        setManualDue(due.length);
        const fresh = due.filter(item => !alertedReminders.current.has(`${item.id}:${item.next_callback}`));
        if (fresh.length) {
          fresh.forEach(item => alertedReminders.current.add(`${item.id}:${item.next_callback}`));
          setReminderAlert(current => current + fresh.length);
          if ("Notification" in window && Notification.permission === "granted") {
            try { new Notification("SBI CRM: follow-up reminder", {body: "A scheduled follow-up is due. Open the CRM to view it.", tag: "crm-manual-follow-up"}); } catch { /* In-app alert remains available. */ }
          }
        }
      }).catch(() => {}).finally(() => { checking = false; });
    };
    check();
    const timer = window.setInterval(check, 10000);
    return () => { active = false; window.clearInterval(timer); };
  }, [user?.id, section]);

  useEffect(() => {
    if (!datasetId || !user) { setLeads([]); setTotalCount(0); return; }
    let active = true;
    setLoadingLeads(true);
    void crm<{ leads: Lead[]; totalCount: number }>("listLeads", { datasetId, page, pageSize: 100 })
      .then(result => { if (active) { setLeads(result.leads); setTotalCount(result.totalCount); setError(""); } })
      .catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "Could not load leads."); })
      .finally(() => { if (active) setLoadingLeads(false); });
    return () => { active = false; };
  }, [datasetId, page, refresh, user?.id]);

  useEffect(() => {
    if (!datasetId || section !== "callbacks" || !user) return;
    let active = true;
    void crm<{ leads: Lead[] }>("callbacks", { datasetId })
      .then(result => { if (active) setCallbackLeads(result.leads); })
      .catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "Could not load callbacks."); });
    return () => { active = false; };
  }, [datasetId, section, refresh, user?.id]);

  useEffect(() => {
    if (!pendingSelection || !leads.some(item => item.id === pendingSelection)) return;
    setSelectedId(pendingSelection);
    setPendingSelection(null);
  }, [leads, pendingSelection]);

  useEffect(() => {
    if (!selected) return;
    setAssignCallerId(selected.assignedToUserId || "");
    setOutcomeStatus(selected.status || "New");
    setOutcomeNotes(selected.notes || "");
    setCallbackLocal(localInput(selected.nextCallback));
    setOutcomeKey(crypto.randomUUID());
    setOutcomePayload(null);
    setOutcomeUncertain(false);
    setOutcomeMessage("");
  }, [selectedId, selected?.updatedAt]);

  useEffect(() => {
    setContactNameKey(dataset?.callerContactFields?.nameKey || "");
    setContactPhoneKey(dataset?.callerContactFields?.phoneKey || "");
  }, [datasetId, dataset?.callerContactFields?.nameKey, dataset?.callerContactFields?.phoneKey]);

  useEffect(() => {
    if (!manualOpen || (!Object.values(manualValues).some(value => value.trim()) && !manualUncertain)) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [manualOpen, manualValues, manualUncertain]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !selectedId && !navigationBlocked) setRefresh(value => value + 1);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [selectedId, navigationBlocked]);

  const filteredRows = useMemo(() => rows.filter(lead => {
    if (statusFilter !== "All statuses" && lead.status !== statusFilter) return false;
    if (!isManager && section === "leads") {
      if (queue === "available" && lead.claimedByUserId) return false;
      if (queue === "pending" && (lead.callDone || lead.status === "Completed")) return false;
      if (queue === "due" && (lead.status === "Completed" || !lead.nextCallback || !Number.isFinite(Date.parse(lead.nextCallback)) || Date.parse(lead.nextCallback)>Date.now())) return false;
    }
    if (!search.trim()) return true;
    const terms = [lead.sourceRow, lead.status, ...Object.values(lead.values || {})].join(" ").toLowerCase();
    return terms.includes(search.trim().toLowerCase());
  }), [rows, statusFilter, search, queue, isManager, section]);

  function changeDataset(id: string) {
    if (navigationBlocked) return;
    setDatasetId(id); setPage(1); setSelectedId(null); setSearch(""); setStatusFilter("All statuses"); setQueue("all");
  }

  function changeSection(next: Section) {
    if (navigationBlocked) return;
    setSection(next); setSelectedId(null); setSearch(""); setStatusFilter("All statuses"); setQueue("all");
  }

  function refreshWorkspace() {
    if (selectedId && !window.confirm("Refresh this lead and discard any unsaved outcome edits?")) return;
    setRefresh(value => value + 1);
  }

  async function reloadDatasets(selectId?: string) {
    const result = await crm<{ datasets: Dataset[] }>("listDatasets");
    setDatasets(result.datasets);
    if (selectId) setDatasetId(selectId);
    setRefresh(value => value + 1);
  }

  function updateLead(lead: Lead) {
    setLeads(current => current.map(item => item.id === lead.id ? lead : item));
    setCallbackLeads(current => current.map(item => item.id === lead.id ? lead : item));
  }

  async function importDataset(payload: ImportPayload) {
    const result = await crm<{ dataset: Dataset }>("importDataset", payload);
    await reloadDatasets(result.dataset.id);
    setSection("leads"); setPage(1); setImportOpen(false);
    setNotice(`${result.dataset.name} was saved. Assign leads to telecallers when ready.`);
  }

  async function addLead() {
    if (!dataset || busy || !Object.values(manualValues).some(value => value.trim())) return;
    const values = Object.fromEntries(dataset.fields.map(field => [field.key, manualValues[field.key]?.trim() || null]));
    setBusy(true); setManualMessage(""); setError("");
    try {
      const result = await crm<{ lead: Lead }>("addLead", { datasetId, entryKey: manualKey, values });
      setManualValues({}); setManualKey(crypto.randomUUID()); setManualUncertain(false); setManualOpen(false);
      setPendingSelection(result.lead.id);
      let savedCount = totalCount + 1;
      try {
        const latest = await crm<{ totalCount: number }>("listLeads", { datasetId, page: 1, pageSize: 1 });
        savedCount = latest.totalCount;
      } catch { /* The lead is confirmed saved; keep the last known count for navigation. */ }
      setPage(Math.max(1, Math.ceil(savedCount / 100)));
      setRefresh(value => value + 1);
      setNotice("Lead saved. Open it and assign a telecaller.");
    } catch (cause) {
      const knownNoChanges = cause instanceof CrmError && cause.noChanges;
      setManualUncertain(!knownNoChanges);
      if (knownNoChanges) setManualKey(crypto.randomUUID());
      setManualMessage(cause instanceof Error ? cause.message : "Save result is uncertain. Retry the same values.");
    } finally { setBusy(false); }
  }

  function cancelManual() {
    if (busy) return;
    if (manualUncertain && !window.confirm("This save may already be in the database. Leave the form and lose its safe retry key? Check saved leads before adding it again.")) return;
    if (!manualUncertain && Object.values(manualValues).some(value => value.trim()) && !window.confirm("Discard this unsaved lead?")) return;
    setManualOpen(false); setManualValues({}); setManualKey(crypto.randomUUID());
    setManualMessage(manualUncertain ? "Check saved leads before entering that lead again." : ""); setManualUncertain(false);
  }

  async function inviteCaller() {
    if (!inviteEmail.trim() || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await crm("createCallerLogin", { username: inviteEmail.trim(), name: inviteName.trim(), password: callerPassword });
      const result = await crm<{ callers: Caller[] }>("listCallers");
      setCallers(result.callers); setInviteEmail(""); setInviteName(""); setCallerPassword("");
      setNotice("Telecaller login created. Share the username and password securely.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not invite telecaller."); }
    finally { setBusy(false); }
  }

  async function assignLead() {
    if (!selected || !assignCallerId || busy) return;
    setBusy(true); setError("");
    try {
      const result = await crm<{ lead: Lead }>("assignLead", { leadId: selected.id, callerId: assignCallerId, expectedUpdatedAt: selected.updatedAt });
      updateLead(result.lead); setNotice("Lead assigned. The telecaller will see it in their workspace.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Assignment was not saved. Refresh and try again."); }
    finally { setBusy(false); }
  }

  async function publishContacts() {
    if (!dataset || busy) return;
    if (contactNameKey && contactNameKey === contactPhoneKey) { setError("Choose different name and phone columns."); return; }
    if (!window.confirm("Approve the selected contact columns for telecallers on every assigned lead in this upload? Review the full columns first; all other source fields remain private.")) return;
    setBusy(true); setError("");
    try {
      await crm("publishContacts", { datasetId, nameKey: contactNameKey || null, phoneKey: contactPhoneKey || null });
      await reloadDatasets(datasetId);
      setNotice("Contact columns approved. Telecallers will receive the updated name and phone values.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save contact settings."); }
    finally { setBusy(false); }
  }

  async function claimLead() {
    if (!selected || busy) return;
    setBusy(true); setError("");
    try {
      const result = await crm<{ lead: Lead }>("claimLead", { leadId: selected.id });
      updateLead(result.lead);
      setOutcomeStatus(result.lead.status || "New"); setOutcomeNotes(result.lead.notes || ""); setCallbackLocal(localInput(result.lead.nextCallback));
      setNotice("Lead taken. You can record its outcome now.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not take this lead."); }
    finally { setBusy(false); }
  }

  async function saveOutcome() {
    if (!selected || busy) return;
    if (outcomeStatus === "New") { setError("Choose an outcome before saving the call attempt."); return; }
    let payload = outcomePayload;
    if (!payload) {
      let nextCallback: string | null = null;
      if (callbackLocal) {
        const date = new Date(callbackLocal);
        if (!Number.isFinite(date.getTime())) { setError("Enter a valid callback date and time."); return; }
        nextCallback = date.toISOString();
      }
      payload = { leadId: selected.id, status: outcomeStatus, notes: outcomeNotes, nextCallback, expectedUpdatedAt: selected.updatedAt, operationKey: outcomeKey };
      setOutcomePayload(payload);
    }
    setBusy(true); setError("");
    try {
      const result = await crm<{ lead: Lead }>("saveOutcome", payload);
      updateLead(result.lead); setNotice("Outcome and next action saved.");
      setOutcomeKey(crypto.randomUUID()); setOutcomePayload(null); setOutcomeUncertain(false); setOutcomeMessage("");
      setRefresh(value => value + 1);
    } catch (cause) {
      const knownNoChanges = cause instanceof CrmError && cause.noChanges;
      setOutcomeUncertain(!knownNoChanges);
      if (knownNoChanges) { setOutcomePayload(null); setOutcomeKey(crypto.randomUUID()); }
      setOutcomeMessage(cause instanceof Error ? cause.message : "The save result is uncertain. Retry the same outcome.");
    }
    finally { setBusy(false); }
  }

  function abandonOutcomeRetry() {
    if (!window.confirm("This outcome may already be saved. Leave its safe retry state? Check the lead after refreshing before recording another outcome.")) return;
    setOutcomePayload(null); setOutcomeKey(crypto.randomUUID()); setOutcomeUncertain(false);
    setOutcomeMessage("Check the saved lead before recording another outcome.");
  }

  if (loading) return <main className="crm-loading"><div className="brand-mark">S</div><h1>Opening SBI CRM</h1><p>Checking your account and saved leads…</p></main>;
  if (!user) return <main className="crm-loading"><div className="brand-mark">S</div><h1>CRM access unavailable</h1><p>{error || "Your signed-in account has not been added to this CRM."}</p><button className="secondary-button" onClick={onSignOut}>Switch account</button></main>;

  const loadedAssigned = leads.filter(lead => !!lead.assignedToUserId).length;
  const loadedCallbacks = leads.filter(lead => !!lead.nextCallback && lead.status !== "Completed").length;
  const contactKey = dataset?.callerContactFields?.phoneKey;
  const selectedPhone = selected && contactKey ? selected.values?.[contactKey] : null;

  return <div className="crm-shell">
    <aside className="crm-sidebar">
      <div className="crm-brand"><div className="brand-mark">S</div><div><strong>SBI CRM</strong><span>Lead workspace</span></div></div>
      <nav aria-label="CRM sections" className="side-nav">
        <button className={section === "leads" ? "active" : ""} disabled={navigationBlocked} onClick={() => changeSection("leads")}>Leads</button>
        <button className={section === "manual" ? "active" : ""} disabled={navigationBlocked} onClick={() => changeSection("manual")}>Manual leads{manualDue > 0 ? ` (${manualDue} due)` : ""}</button>
        <button className={section === "callbacks" ? "active" : ""} disabled={navigationBlocked} onClick={() => changeSection("callbacks")}>Callbacks</button>
        {isManager && <><button className={section === "team" ? "active" : ""} disabled={navigationBlocked} onClick={() => changeSection("team")}>Telecallers</button><button className={section === "settings" ? "active" : ""} disabled={navigationBlocked} onClick={() => changeSection("settings")}>Contact sharing</button></>}
      </nav>
      <div className="sidebar-foot"><span>{viewer.displayName}</span><small>{isManager ? "Admin" : "Telecaller"}</small><a href="#" onClick={event => { event.preventDefault(); if (!navigationBlocked || window.confirm("Leave this CRM form? An unconfirmed save may need to be checked first.")) onSignOut(); }}>Sign out</a></div>
    </aside>

    <main className="crm-main">
      <header className="crm-header"><div><p className="eyebrow">{isManager ? "Admin workspace" : "Telecaller workspace"}</p><h1>{section === "leads" ? "Lead workspace" : section === "callbacks" ? "Callbacks" : section === "manual" ? "Manual leads" : section === "team" ? "Telecallers" : "Contact sharing"}</h1><p>{isManager ? "Add records, assign leads, and track your team’s follow-ups." : "Manage assigned leads and your own manual contacts."}</p></div><div className="header-actions">{isManager && section === "leads" && <button className="primary-button" disabled={importOpen || manualOpen} onClick={() => setImportOpen(true)}>Import Excel or CSV</button>}{!isManager && section === "leads" && <button className="primary-button" onClick={() => changeSection("manual")}>Add a lead</button>}<button className="ghost-button refresh-button" disabled={loadingLeads || busy || navigationBlocked} onClick={refreshWorkspace}>Refresh</button></div></header>
      {!isManager && section === "manual" && <div className="reminder-settings"><span>Follow-up reminders work while this CRM page is open.</span>{notificationPermission === "default" && <button type="button" className="secondary-button" onClick={() => void Notification.requestPermission().then(setNotificationPermission)}>Enable browser notifications</button>}{notificationPermission === "granted" && <span>Browser notifications enabled</span>}{notificationPermission === "denied" && <span>Browser notifications are blocked in browser settings.</span>}{notificationPermission === "unsupported" && <span>Browser notifications are unavailable here; in-app reminders are still shown.</span>}</div>}
      {!isManager && reminderAlert > 0 && <div className="reminder-popup" role="alert"><strong>Follow-up reminder</strong><p>{reminderAlert} scheduled follow-up{reminderAlert === 1 ? " is" : "s are"} due now.</p><div className="inline-actions"><button className="primary-button" onClick={() => { setReminderAlert(0); if (section !== "manual") changeSection("manual"); }}>View manual leads</button><button className="ghost-button" onClick={() => setReminderAlert(0)}>Dismiss</button></div></div>}
      {error && <div className="notice error" role="alert"><span>{error}</span><button disabled={navigationBlocked} onClick={() => { setError(""); refreshWorkspace(); }}>Retry</button></div>}
      {notice && <div className="notice success" role="status"><span>{notice}</span><button aria-label="Dismiss notice" onClick={() => setNotice("")}>×</button></div>}
      {!isManager && manualDue > 0 && section !== "manual" && <div className="notice success" role="status"><span>{manualDue} manual lead follow-up{manualDue === 1 ? " is" : "s are"} due.</span><button onClick={() => changeSection("manual")}>View reminders</button></div>}
      {section === "manual" && <ManualContacts isManager={!!isManager} callers={callers} request={crm}/>}
      {importOpen && isManager && <CrmImport onImport={importDataset} onClose={() => setImportOpen(false)}/>}

      {section !== "manual" && <div className="dataset-bar"><label>Saved upload<select value={datasetId} disabled={navigationBlocked} onChange={event => changeDataset(event.target.value)}><option value="">Choose an upload</option>{datasets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>{dataset && <span>{dataset.rowCount ?? totalCount} saved leads · {dataset.fields.length} original columns</span>}</div>}

      {!dataset && section !== "team" && section !== "manual" && <section className="crm-panel empty-panel"><div className="empty-icon">▤</div><h2>{isManager ? "Start with your lead file" : "No assigned leads yet"}</h2><p>{isManager ? "Import an Excel or CSV file. Its original columns become the source for assignments and follow-ups." : "Ask your admin to assign leads to your account. They will appear here after your next refresh."}</p>{isManager && !importOpen && <button className="primary-button" onClick={() => setImportOpen(true)}>Import leads</button>}</section>}

      {dataset && (section === "leads" || section === "callbacks") && <>
        <div className="metric-grid"><article><span>{section === "callbacks" ? "Callback queue" : "Saved leads"}</span><strong>{section === "callbacks" ? callbackLeads.length : totalCount}</strong><small>{section === "callbacks" ? "In this upload" : "In the selected upload"}</small></article><article><span>{isManager ? "Assigned on this page" : "Taken on this page"}</span><strong>{isManager ? loadedAssigned : leads.filter(lead => lead.claimedByUserId === user.id).length}</strong><small>Of {leads.length} loaded</small></article><article><span>Callbacks on this page</span><strong>{loadedCallbacks}</strong><small>Open follow-ups</small></article></div>
        {!isManager && section === "leads" && <section className="caller-queue"><h2>Plan your next call</h2><p>These counts apply to the loaded page. Take an assigned lead before recording work.</p><div className="inline-actions"><button type="button" aria-pressed={queue==="all"} onClick={()=>setQueue("all")}>All</button><button type="button" aria-pressed={queue==="due"} onClick={()=>setQueue("due")}>{leads.filter(lead=>lead.status!=="Completed"&&lead.nextCallback&&Number.isFinite(Date.parse(lead.nextCallback))&&Date.parse(lead.nextCallback)<=Date.now()).length} callbacks due</button><button type="button" aria-pressed={queue==="pending"} onClick={()=>setQueue("pending")}>{leads.filter(lead=>!lead.callDone&&lead.status!=="Completed").length} calls pending</button><button type="button" aria-pressed={queue==="available"} onClick={()=>setQueue("available")}>{leads.filter(lead=>!lead.claimedByUserId).length} available to take</button></div></section>}
        {isManager && section === "leads" && <BulkAssignment key={`bulk-${dataset.id}-${page}`} leads={filteredRows} callers={callers} disabled={busy||navigationBlocked||loadingLeads} onBusy={setBulkBusy} assign={async(lead,callerId)=>{await crm("assignLead",{leadId:lead.id,callerId,expectedUpdatedAt:lead.updatedAt});}} onRefresh={()=>setRefresh(value=>value+1)}/>}
        {isManager && section === "leads" && <section className="manual-entry"><div><strong>Add a lead manually</strong><p>Use this upload’s column layout. The new lead starts unassigned.</p></div>{!manualOpen && <button className="secondary-button" onClick={() => setManualOpen(true)}>Add one lead</button>}{manualOpen && <div className="manual-entry-form"><div className="manual-fields">{dataset.fields.map((field, index) => <label key={field.key}>Column {index + 1}: {field.name || "(blank header)"}<input value={manualValues[field.key] || ""} maxLength={2000} disabled={busy || manualUncertain} onChange={event => setManualValues(current => ({ ...current, [field.key]: event.target.value }))}/></label>)}</div><div className="inline-actions"><button className="primary-button" disabled={busy || !Object.values(manualValues).some(value => value.trim())} onClick={() => void addLead()}>{busy ? "Saving…" : manualUncertain ? "Retry same save" : "Save lead"}</button><button className="ghost-button" disabled={busy} onClick={cancelManual}>Cancel</button></div>{manualMessage && <p className="form-message" role="status">{manualMessage}</p>}</div>}</section>}
        <div className="lead-layout"><section className="crm-panel lead-list"><div className="section-heading"><div><p className="eyebrow">{section === "callbacks" ? "Follow-up queue" : "Source records"}</p><h2>{section === "callbacks" ? "Scheduled callbacks" : isManager ? "All leads" : "My assigned leads"}</h2><p>Search and status filters apply to the loaded page.</p></div><span className="count-pill">{filteredRows.length} shown</span></div><div className="lead-toolbar"><input aria-label="Search loaded leads" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search this page"/><select aria-label="Filter by status" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}><option>All statuses</option>{statuses.map(status => <option key={status}>{status}</option>)}</select></div><div className="lead-rows">{loadingLeads ? <p className="empty-list">Loading leads…</p> : filteredRows.length ? filteredRows.map(lead => <button key={lead.id} className={`lead-row ${selectedId === lead.id ? "selected" : ""}`} disabled={outcomeUncertain || bulkBusy} onClick={() => setSelectedId(lead.id)}><div><strong>{leadTitle(lead, dataset, user.role)}</strong><small>Source row {lead.sourceRow}{isManager && lead.assignedToUserId ? ` · ${callers.find(caller => caller.id === lead.assignedToUserId)?.name || callers.find(caller => caller.id === lead.assignedToUserId)?.email || "Assigned"}` : ""}</small></div><div className="lead-row-right"><span className={`status-chip ${lead.status === "Completed" ? "completed" : ""}`}>{lead.status}</span>{lead.nextCallback && <small>{displayDate(lead.nextCallback)}</small>}</div></button>) : <p className="empty-list">{section === "callbacks" ? "No scheduled callbacks in this upload." : "No leads match this page and filter."}</p>}</div>{section === "leads" && <div className="page-controls"><button disabled={page <= 1 || loadingLeads || bulkBusy} onClick={() => { setPage(page - 1); setSelectedId(null); }}>Previous</button><span>Page {page} of {Math.max(1, Math.ceil(totalCount / 100))}</span><button disabled={page * 100 >= totalCount || loadingLeads || bulkBusy} onClick={() => { setPage(page + 1); setSelectedId(null); }}>Next</button></div>}</section>
          <section className="crm-panel lead-detail">{selected ? <><div className="section-heading"><div><p className="eyebrow">{selected.sourceSheet || dataset.sourceSheet || "Source"} · row {selected.sourceRow}</p><h2>{leadTitle(selected, dataset, user.role)}</h2></div><span className={`status-chip ${selected.status === "Completed" ? "completed" : ""}`}>{selected.status}</span></div>{!isManager && !selected.claimedByUserId && <div className="detail-callout"><strong>Assigned to you</strong><p>Take this lead before recording an outcome or follow-up.</p><button className="primary-button" disabled={busy} onClick={() => void claimLead()}>Take lead</button></div>}{!isManager && selected.claimedByUserId && selected.claimedByUserId !== user.id && <div className="detail-callout"><p>This lead is currently held by another caller. Ask your admin to review the assignment.</p></div>}{isManager && <div className="detail-control"><h3>Assign to telecaller</h3><div className="inline-actions"><select value={assignCallerId} onChange={event => setAssignCallerId(event.target.value)} aria-label="Telecaller"><option value="">Choose a telecaller</option>{callers.map(caller => <option value={caller.id} key={caller.id}>{caller.name || caller.email}</option>)}</select><button className="primary-button" disabled={busy || !assignCallerId || assignCallerId === selected.assignedToUserId} onClick={() => void assignLead()}>Save assignment</button></div><p className="subtle">Only the selected telecaller can see and take this lead.</p></div>}
            <div className="detail-values"><h3>{isManager ? "Original source values" : "Approved contact details"}</h3>{dataset.fields.filter(field => isManager || Object.prototype.hasOwnProperty.call(selected.values || {}, field.key)).map(field => <div key={field.key}><span>{field.name || field.key}</span><strong>{shortValue(selected.values?.[field.key])}</strong></div>)}{!isManager && !Object.keys(selected.values || {}).length && <p className="subtle">Your admin has not approved contact columns for this upload.</p>}</div>
            {!isManager && selected.claimedByUserId === user.id && <div className="detail-control"><h3>Outcome and next action</h3><label>Status<select disabled={outcomeUncertain} value={outcomeStatus} onChange={event => setOutcomeStatus(event.target.value)}><option value="New" disabled>Choose an outcome</option>{statuses.filter(status => status !== "New").map(status => <option key={status}>{status}</option>)}</select></label><label>Callback date and time<input type="datetime-local" disabled={outcomeUncertain} value={callbackLocal} onChange={event => setCallbackLocal(event.target.value)}/></label><label>Notes<textarea disabled={outcomeUncertain} value={outcomeNotes} maxLength={2000} onChange={event => setOutcomeNotes(event.target.value)} placeholder="Outcome and next action only"/></label><button className="primary-button" disabled={busy} onClick={() => void saveOutcome()}>{outcomeUncertain ? "Retry same save" : "Save outcome"}</button>{outcomeMessage && <p className="form-message" role="status">{outcomeMessage}</p>}{outcomeUncertain && <button className="ghost-button" disabled={busy} onClick={abandonOutcomeRetry}>Leave retry after checking</button>}</div>}
            {isManager && selected.notes && <div className="detail-control"><h3>Latest notes</h3><p>{selected.notes}</p></div>}{selectedPhone && <p className="subtle">Phone: {selectedPhone}</p>}</> : <div className="detail-placeholder"><div className="empty-icon">▣</div><h2>Select a lead</h2><p>Open a record to {isManager ? "assign it and review its original values" : "take it and save the call outcome"}.</p></div>}</section></div>
      </>}

      {isManager && section === "team" && <section className="crm-panel management-panel"><div className="section-heading"><div><p className="eyebrow">Team access</p><h2>Telecallers</h2><p>Create a separate username and password for each telecaller.</p></div></div><div className="management-form"><label>Username<input value={inviteEmail} onChange={event => setInviteEmail(event.target.value)} placeholder="tharani" autoComplete="off"/></label><label>Password<input type="password" value={callerPassword} onChange={event => setCallerPassword(event.target.value)} placeholder="At least 10 characters" autoComplete="new-password"/></label><label>Display name<input value={inviteName} onChange={event => setInviteName(event.target.value)} placeholder="Optional"/></label><button className="primary-button" disabled={busy || !inviteEmail.trim() || callerPassword.length < 10} onClick={() => void inviteCaller()}>Add telecaller</button></div><div className="team-list">{callers.length ? callers.map(caller => <div key={caller.id}><div className="person-avatar">{(caller.name || caller.email).slice(0, 1).toUpperCase()}</div><div><strong>{caller.name || caller.email}</strong><small>{caller.email.endsWith("@staff.sbi-crm.invalid") ? caller.email.split("@")[0] : caller.email}</small></div><span className="status-chip">Telecaller</span></div>) : <p className="empty-list">No telecallers invited yet.</p>}</div></section>}

      {dataset && isManager && section === "settings" && <section className="crm-panel management-panel"><div className="section-heading"><div><p className="eyebrow">Data access</p><h2>Approve contact columns</h2><p>Telecallers see only assigned leads and the name and phone columns you explicitly approve here.</p></div></div><div className="detail-callout"><strong>Review before sharing</strong><p>Approval applies to every lead in this upload. Choose only columns containing safe contact details. Other original values stay in the admin workspace.</p></div><div className="management-form"><label>Contact name<select value={contactNameKey} onChange={event => setContactNameKey(event.target.value)}><option value="">Do not share</option>{dataset.fields.map((field, index) => <option key={field.key} value={field.key}>Column {index + 1}: {field.name || "(blank header)"}</option>)}</select></label><label>Phone number<select value={contactPhoneKey} onChange={event => setContactPhoneKey(event.target.value)}><option value="">Do not share</option>{dataset.fields.map((field, index) => <option key={field.key} value={field.key}>Column {index + 1}: {field.name || "(blank header)"}</option>)}</select></label><button className="primary-button" disabled={busy} onClick={() => void publishContacts()}>Save contact access</button></div>{(contactNameKey || contactPhoneKey) && <div className="contact-preview"><h3>Selected column preview</h3><p>First three leads on this loaded page. Approval applies to every lead in the upload.</p><div className="table-scroll"><table><thead><tr><th>Source row</th><th>Contact name</th><th>Phone</th></tr></thead><tbody>{leads.slice(0, 3).map(lead => <tr key={lead.id}><td>{lead.sourceRow}</td><td>{contactNameKey ? shortValue(lead.values[contactNameKey]) : "Hidden"}</td><td>{contactPhoneKey ? shortValue(lead.values[contactPhoneKey]) : "Hidden"}</td></tr>)}</tbody></table></div></div>}<p className="subtle">Current sharing: {dataset.callerContactFields?.nameKey || dataset.callerContactFields?.phoneKey ? "approved columns saved" : "none"}.</p></section>}
    </main>
  </div>;
}
