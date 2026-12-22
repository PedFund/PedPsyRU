import type {PassportField} from "./passport-schema.js";
import type {StudyDesign} from "./studies.js";
export type WorkbenchAction = "initialize"|"group"|"stage"|"add_stage"|"retire_stage"|"stage_name"|"delete_stage"|"assign"|"copy_assignments"|"schema"|"remind";
export interface WorkbenchSchema {schema_version:number;fields:readonly PassportField[];frozen:boolean;study_version:number;study_id:string}
export interface WorkbenchDesign extends StudyDesign {group_notes:Record<string,string>;stage_notes:Record<string,string>;profile_schemas:Record<string,WorkbenchSchema>}
// Pseudonymous progress projection: no contact email ever leaves PostgreSQL.
export interface ProgressRow {participant_id:string;group_id:string;stage_id:string;status:"not_started"|"in_progress"|"completed"}
export interface WorkbenchProgress {openings:{group_id:string;stage_id:string}[];rows:ProgressRow[];reminders:{participant_id:string;stage_id:string;created_at:number}[]}
export interface MethodProgressRow {release_id:string;method_id:string;completed:number}
export interface MethodAnalyticsLevel {code:string;label:string;value:string;count:number|null}
export interface MethodAnalyticsMeasure {code:string;label:string;n:number;mean:number|null;min?:number|null;max?:number|null}
export interface MethodAnalyticsRow {release_id:string;method_id:string;method_version_id:string;completed:number;levels:MethodAnalyticsLevel[];measures:MethodAnalyticsMeasure[]}
export interface WorkbenchMethodAnalytics {registered:number;completed_any:number;completed_all:number;rows:MethodAnalyticsRow[]}
export interface ParticipantPassportValue {value:string;label:string;count:number|null}
export interface ParticipantPassportField {key:string;label:string;kind:string;values:ParticipantPassportValue[]}
export interface ParticipantPassportStats {total:number;average_age:number|null;fields:ParticipantPassportField[];age_buckets:{label:string;count:number|null}[]}
export interface WorkbenchMethodProgress {registered:number;completed_any:number;rows:MethodProgressRow[]}
export interface ResultExportProfileField {key:string;label:string;kind:string;options?:readonly {value:string;label:string}[]}
export interface ResultExportProfile {schema_version:number;status:string;fields:readonly ResultExportProfileField[];values:Readonly<Record<string,unknown>>}
export interface ResultExportConsent {purpose:string;document_version:string;accepted_at_ms:number}
export interface ResultExportMeasure {code?:string;label?:string;value:unknown}
export interface ResultExportClassification {code?:string;label?:string;value:unknown}
export interface ResultExportResponse {item_id:string;ordinal:number;value:string;label:string}
export interface ResultExportResult {release_id:string;method_id:string;method_title:string;method_version_id:string;attempt_id:string;completed_at:string;measures:readonly ResultExportMeasure[];classifications:readonly ResultExportClassification[];responses:readonly ResultExportResponse[]}
export interface ResultExportParticipant {participant_id:string;profile:ResultExportProfile|null;consents:readonly ResultExportConsent[];results:readonly ResultExportResult[]}
export interface ResearchResultsExport {study_id:string;participants:readonly ResultExportParticipant[]}
export interface ResearchWorkbench {
  read(token:string,study:string):Promise<WorkbenchDesign>;
  change(token:string,study:string,version:number,action:WorkbenchAction,input:Record<string,unknown>):Promise<WorkbenchDesign|{queued:number;mode:"synthetic"}>;
  progress(token:string,study:string):Promise<WorkbenchProgress>;
  methodProgress(token:string,study:string):Promise<WorkbenchMethodProgress>;
  methodAnalytics(token:string,study:string,group?:string,stage?:string):Promise<WorkbenchMethodAnalytics>;
  participantStats(token:string,study:string):Promise<ParticipantPassportStats>;
  exportResults(token:string,study:string):Promise<ResearchResultsExport>;
}
export interface ProfileSnapshot {study_id:string;schema_version:number;revision:number;status:"not_started"|"draft"|"completed";fields:readonly PassportField[];values:Readonly<Record<string,string|number>>}
export interface ParticipantProfiles {
  read(token:string):Promise<ProfileSnapshot>;
  change(token:string,action:"restart"|"save"|"complete",input:{schema_version:number;expected_revision:number;values?:Readonly<Record<string,string|number>>}):Promise<ProfileSnapshot>;
}
