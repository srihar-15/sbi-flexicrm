export function duplicateRows(leads: {sourceRow:number;values:Record<string,string|null>}[]) {
 const first=new Map<string,number>();
 const duplicates:{row:number;matches:number}[]=[];
 for(const lead of leads){const key=JSON.stringify(Object.entries(lead.values).sort(([a],[b])=>a.localeCompare(b)));const prior=first.get(key);if(prior!==undefined)duplicates.push({row:lead.sourceRow,matches:prior});else first.set(key,lead.sourceRow);}
 return duplicates;
}
