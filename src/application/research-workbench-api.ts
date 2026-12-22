import type {ResearchWorkbench,WorkbenchAction,ParticipantProfiles} from "../ports/research-workbench.js";
import {studyObject,studyId,studyText,studyVersion,stageDisplayName} from "./study-api.js";
import {passportAdditionalFields} from "./passport-schema-api.js";
import {passportScalars} from "../ports/passport-values.js";
import {ParticipationError} from "../ports/errors.js";
import {presentationMeasureBounds,presentationMeasureLabel} from "./result-presentation.js";
function invalid():never{throw new ParticipationError(400,"INVALID_STUDY_INPUT");}
function optionalId(value:unknown){return value===null?null:studyId(value);}
function note(value:unknown){if(typeof value!=="string"||value.length>500||/[\u0000-\u001f\u007f]/.test(value))invalid();return value.trim();}
export function workbenchInput(action:WorkbenchAction,input:unknown):{version:number;data:Record<string,unknown>}{
  const namedStage=action==="stage"&&Boolean(input&&typeof input==="object"&&!Array.isArray(input)&&Object.hasOwn(input,"display_name"));
  const keys={initialize:[],group:["id","name","kind","note"],stage:["id","code","note",...(namedStage?["display_name"]:[])],add_stage:["source_stage_id","display_name"],retire_stage:["stage_id"],stage_name:["id","display_name"],assign:["all","group_id","stage_id","release_ids"],copy_assignments:["stage_id"],delete_stage:["stage_id"],schema:["all","group_id","schema_version","basic_fields","fields"],remind:["group_id","stage_id","request_id"]}[action];
  const b=studyObject(input,["expected_version",...keys]);const version=studyVersion(b.expected_version);let data:Record<string,unknown>={};
  if(action==="group"){if(!["control","experimental","other"].includes(String(b.kind)))invalid();data={id:optionalId(b.id),name:studyText(b.name,100),kind:b.kind,note:note(b.note)};}
  if(action==="stage"){if(typeof b.code!=="string"||!/^T(?:0|[1-4]?\d)$/.test(b.code))invalid();data={id:optionalId(b.id),code:b.code,note:note(b.note),...(namedStage?{display_name:stageDisplayName(b.display_name)}:{})};}
  if(action==="add_stage")data={source_stage_id:optionalId(b.source_stage_id),display_name:stageDisplayName(b.display_name)};
  if(action==="retire_stage")data={stage_id:studyId(b.stage_id)};
  if(action==="stage_name")data={id:studyId(b.id),display_name:stageDisplayName(b.display_name)};
  if(action==="assign"){
    if(typeof b.all!=="boolean"||!Array.isArray(b.release_ids)||b.release_ids.length>30||new Set(b.release_ids).size!==b.release_ids.length)invalid();
    data={all:b.all,group_id:b.all?null:studyId(b.group_id),stage_id:b.all?null:studyId(b.stage_id),release_ids:b.release_ids.map(studyId)};
  }
  if(action==="copy_assignments")data={stage_id:studyId(b.stage_id)};
  if(action==="delete_stage")data={stage_id:studyId(b.stage_id)};
  if(action==="schema"){
    const allowed=["sex","age","city","organization","education"],basic=b.basic_fields;
    if(typeof b.all!=="boolean"||!Array.isArray(basic)||basic.length>allowed.length||
      new Set(basic).size!==basic.length||basic.some(key=>typeof key!=="string"||!allowed.includes(key))||
      !Number.isInteger(b.schema_version)||Number(b.schema_version)<1||Number(b.schema_version)>100)invalid();
    data={all:b.all,group_id:b.all?null:studyId(b.group_id),schema_version:b.schema_version,
      basic_fields:allowed.filter(key=>basic.includes(key)),fields:passportAdditionalFields(b.fields)};
  }
  if(action==="remind")data={group_id:studyId(b.group_id),stage_id:studyId(b.stage_id),request_id:studyId(b.request_id)};
  return {version,data};
}
export function createResearchWorkbenchApi(store:ResearchWorkbench,csrf:{assert(token:string,value:string):void}){return {
  read:(token:string,id:string)=>store.read(token,studyId(id)),
  progress:(token:string,id:string)=>store.progress(token,studyId(id)),
  methodProgress:(token:string,id:string)=>store.methodProgress(token,studyId(id)),
  methodAnalytics:async(token:string,id:string,group?:string,stage?:string)=>{const data=await store.methodAnalytics(token,studyId(id),group,stage);return {...data,rows:data.rows.map(row=>({...row,measures:row.measures.map(measure=>{const bounds=presentationMeasureBounds(row.method_version_id,measure.code),label=presentationMeasureLabel(row.method_version_id,measure.code);return {...measure,...(bounds??{}),...(label?{label}:{})};})}))};},
  participantStats:(token:string,id:string)=>store.participantStats(token,studyId(id)),
  exportResults:(token:string,id:string)=>store.exportResults(token,studyId(id)),
  change:(token:string,id:string,action:WorkbenchAction,input:unknown,proof:string)=>{csrf.assert(token,proof);const b=workbenchInput(action,input);return store.change(token,studyId(id),b.version,action,b.data);}
};}
export function createParticipantProfileApi(store:ParticipantProfiles,csrf:{assert(token:string,value:string):void}){return {
  read:(token:string)=>store.read(token),
  change:(token:string,action:"restart"|"save"|"complete",input:unknown,proof:string)=>{
    csrf.assert(token,proof);const b=studyObject(input,["schema_version","expected_revision",...(action==="save"?["values"]:[])]);
    if(!Number.isInteger(b.schema_version)||Number(b.schema_version)<1||Number(b.schema_version)>100)invalid();
    return store.change(token,action,{schema_version:Number(b.schema_version),expected_revision:studyVersion(b.expected_revision),...(action==="save"?{values:passportScalars(b.values)}:{})});
  }
};}
