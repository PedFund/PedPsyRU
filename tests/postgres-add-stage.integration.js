"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{randomBytes,randomUUID}=require("node:crypto");
const {postgresFixture}=require("./postgres-fixture.js"),{verifiedStaff}=require("./mfa-fixture.js"),{studyResearcher}=require("./study-fixture.js");
const {PostgresResearchWorkbench}=require("../dist/src/adapters/postgres/research-workbench.js");
const {PostgresParticipantRegistration}=require("../dist/src/adapters/postgres/participant-registration.js"),{ContactTokenVault}=require("../dist/src/adapters/security/contact-token-vault.js");
const {PostgresGroupInvitations}=require("../dist/src/adapters/postgres/group-invitations.js"),{PostgresStageAccess}=require("../dist/src/adapters/postgres/stage-access.js");
const {PostgresParticipantStages}=require("../dist/src/adapters/postgres/participant-stages.js"),{PostgresParticipantPassports}=require("../dist/src/adapters/postgres/participant-passports.js");
const {PostgresParticipantConsents}=require("../dist/src/adapters/postgres/participant-consents.js"),{tokenHash}=require("../dist/src/adapters/postgres/account-transaction.js");

async function activeStudy(f){
  const staff=await verifiedStaff(f),r=await studyResearcher(f,staff);
  let design=await r.studies.create(r.session.token,"Synthetic active-stage add");
  design=await r.studies.group(r.session.token,design.id,undefined,{name:"КГ",kind:"other",expected_version:design.version});
  design=await r.studies.group(r.session.token,design.id,undefined,{name:"ЭГ",kind:"other",expected_version:design.version});
  design=await r.studies.stage(r.session.token,design.id,undefined,{code:"T0",display_name:"Диагностика ДО",ordinal:0,expected_version:design.version});
  for(const g of design.groups)for(const s of design.stages)design=await r.studies.assign(r.session.token,design.id,{group_id:g.id,stage_id:s.id,release_ids:[f.seed.release_id],expected_version:design.version});
  design=await r.studies.lifecycle(r.session.token,design.id,{status:"active",expected_version:design.version});
  return {r,design};
}

async function enrolledParticipant(f,x){
  const invitations=new PostgresGroupInvitations(f.runtime),invite=await invitations.create(x.r.session.token,x.design.id,x.design.groups[0].id,{expires_at:Date.now()+86400000});
  const vault=new ContactTokenVault(randomBytes(32)),registration=new PostgresParticipantRegistration(f.runtime,vault),browser=randomBytes(32).toString("base64url"),email="stage.add@example.test",password="synthetic add-stage participant password";
  await registration.start(invite.invite_token,{email,password,contact_notice_version:"personal-data-consent-2026-11-24",accept_contact_notice:true},browser);
  const out=(await f.admin.query("SELECT o.id,o.token_envelope FROM pedpsy.contact_confirmation_outbox o JOIN pedpsy.registration_pending p ON p.id=o.pending_id WHERE p.study_id=$1 AND p.browser_hash=$2 AND p.status='pending'",[x.design.id,tokenHash(browser)])).rows[0];
  await registration.confirm(invite.invite_token,{confirmation_token:vault.open(out.id,out.token_envelope)},browser);
  const session=await registration.login({study_id:x.design.id,email,password});
  return {invitations,invite,registration,email,password,session,stages:new PostgresParticipantStages(f.runtime),access:new PostgresStageAccess(f.runtime),passports:new PostgresParticipantPassports(f.runtime),consents:new PostgresParticipantConsents(f.runtime)};
}

test("PostgreSQL add_stage: additive next stage in an ACTIVE study copies methods and never touches passports/consents/bindings",async t=>{
  const f=await postgresFixture({runtimePoolSize:3});t.after(()=>f.close());
  const x=await activeStudy(f),p=await enrolledParticipant(f,x),wb=new PostgresResearchWorkbench(f.runtime);
  const study=x.design.id,source=x.design.stages[0].id;
  // Participant completes passport and explicit study consent, then the stage is opened.
  await x.access.open(x.r.session.token,study,x.design.groups[0].id,source,{expected_revision:0});
  const draft=await p.passports.read(p.session.token),saved=await p.passports.save(p.session.token,{schema_version:draft.schema_version,expected_revision:draft.revision,values:{sex:"female",age:30}});
  await p.passports.complete(p.session.token,{schema_version:saved.schema_version,expected_revision:saved.revision});
  await p.consents.accept(p.session.token,{purpose:"study_participation",document_version:"informed-consent-2026-11-24",expected_policy_revision:0,accept:true});
  const beforeRead=await p.stages.read(p.session.token);
  assert.equal(beforeRead.passport_completed,true);assert.equal(beforeRead.required_consents_accepted,true);assert.deepEqual(beforeRead.stages.map(s=>s.code),["T0"]);

  // Baseline of the design and identity/consent domain.
  const beforeStages=(await f.admin.query("SELECT code,ordinal,status,based_on_stage_id FROM pedpsy.research_stages WHERE study_id=$1 ORDER BY ordinal",[study])).rows;
  const beforeAssign=(await f.admin.query("SELECT group_id,release_id,status FROM pedpsy.assignments WHERE study_id=$1 AND stage_id=$2 ORDER BY group_id",[study,source])).rows;
  const passportCount=(await f.admin.query("SELECT count(*) n FROM pedpsy.participant_passports WHERE study_id=$1",[study])).rows[0].n;
  const consentCount=(await f.admin.query("SELECT count(*) n FROM pedpsy.participant_consent_acceptances WHERE study_id=$1",[study])).rows[0].n;
  const bindingCount=(await f.admin.query("SELECT count(*) n FROM pedpsy.participant_group_bindings WHERE study_id=$1",[study])).rows[0].n;
  const schemaVersion=(await f.admin.query("SELECT schema_version FROM pedpsy.study_passport_schemas WHERE study_id=$1",[study])).rows[0].schema_version;
  const participationVersion=(await f.admin.query("SELECT participation_version FROM pedpsy.study_consent_policies WHERE study_id=$1",[study])).rows[0].participation_version;

  // Add the next stage to the active study.
  const after=await wb.change(x.r.session.token,study,x.design.version,"add_stage",{source_stage_id:source,display_name:"Диагностика ПОСЛЕ"});

  // New stage with the next ordinal and code, based on the source, plus a display name.
  assert.equal(after.version,x.design.version+1);
  const newStage=after.stages.find(s=>s.ordinal===1);
  assert.ok(newStage,"next stage must exist");assert.equal(newStage.code,"T1");assert.equal(newStage.display_name,"Диагностика ПОСЛЕ");assert.equal(newStage.based_on_stage_id,source);assert.equal(newStage.status,"active");
  // Source stage is untouched.
  assert.deepEqual((await f.admin.query("SELECT code,ordinal,status,based_on_stage_id FROM pedpsy.research_stages WHERE study_id=$1 AND id=$2",[study,source])).rows[0],beforeStages[0]);
  // Assignments copied: same release_id per group, source rows untouched.
  assert.deepEqual((await f.admin.query("SELECT group_id,release_id,status FROM pedpsy.assignments WHERE study_id=$1 AND stage_id=$2 ORDER BY group_id",[study,newStage.id])).rows,beforeAssign);
  assert.deepEqual((await f.admin.query("SELECT group_id,release_id,status FROM pedpsy.assignments WHERE study_id=$1 AND stage_id=$2 ORDER BY group_id",[study,source])).rows,beforeAssign);
  // The new stage is NOT opened for any group.
  assert.equal((await f.admin.query("SELECT count(*) n FROM pedpsy.group_stage_access WHERE study_id=$1 AND stage_id=$2",[study,newStage.id])).rows[0].n,"0");

  // Identity and consent domain is completely unchanged: no re-fill, no re-consent.
  assert.equal((await f.admin.query("SELECT count(*) n FROM pedpsy.participant_passports WHERE study_id=$1",[study])).rows[0].n,passportCount);
  assert.equal((await f.admin.query("SELECT count(*) n FROM pedpsy.participant_consent_acceptances WHERE study_id=$1",[study])).rows[0].n,consentCount);
  assert.equal((await f.admin.query("SELECT count(*) n FROM pedpsy.participant_group_bindings WHERE study_id=$1",[study])).rows[0].n,bindingCount);
  assert.equal((await f.admin.query("SELECT schema_version FROM pedpsy.study_passport_schemas WHERE study_id=$1",[study])).rows[0].schema_version,schemaVersion);
  assert.equal((await f.admin.query("SELECT participation_version FROM pedpsy.study_consent_policies WHERE study_id=$1",[study])).rows[0].participation_version,participationVersion);

  // Participant discovery still requires manual opening; passport and consent remain valid.
  const afterRead=await p.stages.read(p.session.token);
  assert.equal(afterRead.passport_completed,true);assert.equal(afterRead.required_consents_accepted,true);assert.deepEqual(afterRead.stages.map(s=>s.code),["T0"]);
  // Opening the new stage reveals it without any re-consent or passport change.
  await x.access.open(x.r.session.token,study,x.design.groups[0].id,newStage.id,{expected_revision:0});
  const openedRead=await p.stages.read(p.session.token);
  assert.deepEqual(openedRead.stages.map(s=>s.code),["T0","T1"]);
  assert.equal(openedRead.passport_completed,true);assert.equal(openedRead.required_consents_accepted,true);

  // Closed study still refuses additive changes (CAS first, then DESIGN_FROZEN).
  const closed=await x.r.studies.lifecycle(x.r.session.token,study,{status:"closed",expected_version:after.version});
  await assert.rejects(wb.change(x.r.session.token,study,closed.version,"add_stage",{source_stage_id:source}),e=>e.code==="P0001"||String(e.message).includes("DESIGN_FROZEN"));
});
