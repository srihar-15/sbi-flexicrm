import {useState,useRef} from 'react';
import type {Caller,Lead} from './crm-types';
import {assignSequentially} from './bulk-utils';
type Props={leads:Lead[];callers:Caller[];disabled:boolean;onBusy:(value:boolean)=>void;assign:(lead:Lead,callerId:string)=>Promise<void>;onRefresh:()=>void};
export function BulkAssignment({leads,callers,disabled,onBusy,assign,onRefresh}:Props){
 const [selected,setSelected]=useState<string[]>([]),[callerId,setCallerId]=useState(''),[working,setWorking]=useState(false),[message,setMessage]=useState('');
 const lock=useRef(false);const eligible=leads.filter(lead=>!lead.assignedToUserId);const chosen=eligible.filter(lead=>selected.includes(lead.id));const caller=callers.find(item=>item.id===callerId);
 async function save(){
  if(lock.current||disabled||!caller||!chosen.length)return;
  if(!window.confirm(`Assign ${chosen.length} unassigned leads on this page to ${caller.name||caller.email}? Existing assignments will not be selected.`))return;
  lock.current=true;setWorking(true);onBusy(true);setMessage('');let confirmed=0;
  try { const result=await assignSequentially(chosen,lead=>assign(lead,caller.id)); confirmed=result.confirmed; setMessage(result.complete ? `${confirmed} leads assigned to ${caller.name||caller.email}.` : `${confirmed} assignments confirmed. The next assignment could not be confirmed; remaining leads were not attempted. Refresh and check saved assignments before trying again.`); }
  finally {setSelected([]);onRefresh();setWorking(false);onBusy(false);lock.current=false;}
 }
 return <details className="bulk-panel"><summary>Assign leads to a telecaller <span>{eligible.length} unassigned on this page</span></summary><p>Select from the filtered leads on this page. Each assignment saves separately; a failure stops the remaining batch.</p><fieldset disabled={disabled||working}><label>Telecaller<select value={callerId} onChange={e=>setCallerId(e.target.value)}><option value="">Choose a telecaller</option>{callers.map(c=><option key={c.id} value={c.id}>{c.name||c.email}</option>)}</select></label><div className="inline-actions"><button type="button" className="secondary-button" onClick={()=>setSelected(eligible.map(lead=>lead.id))}>Select {eligible.length} unassigned</button><button type="button" className="ghost-button" onClick={()=>setSelected([])}>Clear</button><strong>{chosen.length} selected</strong></div><div className="bulk-list">{eligible.map(lead=><label key={lead.id}><input type="checkbox" checked={selected.includes(lead.id)} onChange={event=>setSelected(current=>event.target.checked?[...current,lead.id]:current.filter(id=>id!==lead.id))}/><span>Row {lead.sourceRow} · {String(Object.values(lead.values)[0]||'Lead')}</span></label>)}</div>{!eligible.length&&<p>No unassigned leads in the current filtered page.</p>}{!callers.length&&<p>Add a telecaller first.</p>}<button className="primary-button" type="button" disabled={!caller||!chosen.length} onClick={()=>void save()}>{working?'Assigning…':`Assign ${chosen.length} selected`}</button></fieldset>{message&&<p role="status">{message}</p>}</details>;
}
