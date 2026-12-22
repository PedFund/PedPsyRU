"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{randomBytes}=require("node:crypto");
const {postgresFixture}=require("./postgres-fixture.js"),{verifiedStaff}=require("./mfa-fixture.js"),{studyResearcher}=require("./study-fixture.js");
const {PostgresResearchWorkbench}=require("../dist/src/adapters/postgres/research-workbench.js");
const {PostgresParticipantRegistration}=require("../dist/src/adapters/postgres/participant-registration.js"),{ContactTokenVault}=require("../dist/src/adapters/security/contact-token-vault.js");
const {PostgresGroupInvitations}=require("../dist/src/adapters/postgres/group-invitations.js"),{PostgresStageAccess}=require("../dist/src/adapters/postgres/stage-access.js");
const {PostgresParticipantStages}=require("../dist/src/adapters/postgres/participant-stages.js"),{PostgresParticipantPassports}=require("../dist/src/adapters/postgres/participant-passports.js");
const {PostgresParticipantConsents}=require("../dist/src/adapters/postgres/participant-consents.js"),{tokenHash}=require("../dist/src/adapters/postgres/account-transaction.js");

async function setup(f){
  const staff=await verifiedStaff(f),r=await studyResearcher(f,staff);
  let design=await r.studies.create(r.session.token,"Synthetic retire progress");
  design=await r.studies.group(r.session.token,design.id,undefined,{name:"ЭГ",kind:"other",expected_version:design.version});
  const stage=design.stages.find(s=>s.code==="T0");
  for(const g of design.groups)design=await r.studies.assign(r.session.token,design.id,{group_id:g.id,stage_id:stage.id,release_ids:[f.seed.release_id],expected_version:design.version});
  design=await r.studies.lifecycle(r.session.token,design.id,{status:"active",expected_version:design.version});
  const invitations=new PostgresGroupInvitations(f.runtime),invite=await invitations.create(r.session.token,design.id,design.groups[0].id,{expires_at:Date.now()+86400000});
  const vault=new ContactTokenVault(randomBytes(32)),registration=new PostgresParticipantRegistration(f.runtime,vault),browser=randomBytes(32).toString("base64url"),email="retire@example.test",password="synthetic retire participant password";
  await registration.start(invite.invite_token,{email,password,contact_notice_version:"personal-data-consent-2026-11-24",accept_contact_notice:true},browser);
  const out=(await f.admin.query("SELECT o.id,o.token_envelope FROM pedpsy.contact_confirmation_outbox o JOIN pedpsy.registration_pending p ON p.id=o.pending_id WHERE p.study_id=$1 AND p.browser_hash=$2 AND p.status='pending'",[design.id,tokenHash(browser)])).rows[0];
  await registration.confirm(invite.invite_token,{confirmation_token:vault.open(out.id,out.token_envelope)},browser);
  const session=await registration.login({study_id:design.id,email,password});
  return {r,design,stage,stages:new PostgresParticipantStages(f.runtime),access:new PostgresStageAccess(f.runtime),passports:new PostgresParticipantPassports(f.runtime),consents:new PostgresParticipantConsents(f.runtime),session,wb:new PostgresResearchWorkbench(f.runtime)};
}

test("PostgreSQL retire + progress: own stages carry completed/total; retire hides a live stage and keeps data",async t=>{
  const f=await postgresFixture({runtimePoolSize:3});t.after(()=>f.close());
  const x=await setup(f),study=x.design.id,source=x.stage.id,group=x.design.groups[0].id;
  await x.access.open(x.r.session.token,study,group,source,{expected_revision:0});
  const draft=await x.passports.read(x.session.token),saved=await x.passports.save(x.session.token,{schema_version:draft.schema_version,expected_revision:draft.revision,values:{sex:"female",age:30}});
  await x.passports.complete(x.session.token,{schema_version:saved.schema_version,expected_revision:saved.revision});
  await x.consents.accept(x.session.token,{purpose:"study_participation",document_version:"informed-consent-2026-11-24",expected_policy_revision:0,accept:true});
  const before=await x.stages.read(x.session.token);
  assert.equal(before.stages.length,1);assert.equal(before.stages[0].code,"T0");
  assert.equal(before.stages[0].completed,0);assert.equal(before.stages[0].total,1);assert.deepEqual(before.stages[0].assignment_ids.length,1);
  const beforeAssign=(await f.admin.query("SELECT id,status FROM pedpsy.assignments WHERE study_id=$1 AND stage_id=$2 ORDER BY id",[study,source])).rows;
  // Retire the live stage.
  const after=await x.wb.change(x.r.session.token,study,x.design.version,"retire_stage",{stage_id:source});
  assert.equal(after.stages.find(s=>s.id===source).status,"closed");
  // The per-group access list reflects the closed stage, no longer openable.
  const list=await x.access.list(x.r.session.token,study,group);
  assert.equal(list.find(s=>s.stage_id===source).status,"closed");
  // The participant no longer discovers the stage.
  assert.deepEqual((await x.stages.read(x.session.token)).stages,[]);
  // Assignments and any history are preserved (nothing deleted by retire).
  assert.deepEqual((await f.admin.query("SELECT id,status FROM pedpsy.assignments WHERE study_id=$1 AND stage_id=$2 ORDER BY id",[study,source])).rows,beforeAssign);
  // Re-retiring an already-closed stage fails closed.
  await assert.rejects(x.wb.change(x.r.session.token,study,after.version,"retire_stage",{stage_id:source}),e=>e.code==="P0002"||String(e.message).includes("NOT_AVAILABLE"));
});
