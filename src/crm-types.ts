export type Role = "manager" | "caller";
export type CrmUser = { id: string; email: string; name?: string; role: Role };
export type Caller = { id: string; email: string; name?: string };
export type FieldDefinition = { key: string; name: string; type?: "text" | "number" | "date" | "phone" };
export type Dataset = {
  id: string;
  name: string;
  sourceFileName?: string;
  sourceSheet?: string;
  rowCount?: number;
  fields: FieldDefinition[];
  callerContactFields?: { nameKey: string | null; phoneKey: string | null };
};
export type Lead = {
  id: string;
  datasetId: string;
  sourceRow: number;
  sourceSheet?: string;
  values: Record<string, string | null>;
  status: string;
  assignedToUserId: string | null;
  claimedByUserId: string | null;
  nextCallback: string | null;
  notes: string;
  callDone: boolean;
  updatedAt: string;
};
export type ImportPayload = {
  action: "importDataset";
  importKey: string;
  name: string;
  sourceFileName: string;
  sourceSheet: string;
  fields: FieldDefinition[];
  leads: { sourceRow: number; values: Record<string, string | null> }[];
};
