"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{randomBytes}=require("node:crypto");
const {postgresFixture}=require("./postgres-fixture.js"),{verifiedStaff}=require("./mfa-fixture.js"),{studyResearcher}=require("./study-fixture.js");
const {PostgresParticipantRegistration}=require("../dist/src/adapters/postgres/participant-registration.js"),{ContactTokenVault}=require("../dist/src/adapters/security/contact-token-vault.js");
const {PostgresGroupInvitations}=require("../dist/src/adapters/postgres/group-invitations.js"),{PostgresStageAccess}=require("../dist/src/adapters/postgres/stage-access.js");
const {PostgresParticipantStages}=require("../dist/src/adapters/postgres/participant-stages.js"),{PostgresParticipantPassports}=require("../dist/src/adapters/postgres/participant-passports.js");
const {PostgresParticipantConsents}=require("../dist/src/adapters/postgres/participant-consents.js"),{tokenHash}=require("../dist/src/adapters/postgres/account-transaction.js");

async function setup(f){
  const staff=await verifiedStaff(f),r=await studyResearcher(f,staff);
  let design=await r.studies.create(r.session.token,"Synthetic stage progress");
  design=await r.studies.group(r.session.token,design.id,undefined,{name:"ЭГ",kind:"other",expected_version:design.version});
  const stage=design.stages.find(s=>s.code==="T0");
  for(const g of design.groups)design=await r.studies.assign(r.session.token,design.id,{group_id:g.id,stage_id:stage.id,release_ids:[f.seed.release_id],expected_version:design.version});
  design=await r.studies.lifecycle(r.session.token,design.id,{status:"active",expected_version:design.version});
  const invitations=new PostgresGroupInvitations(f.runtime),invite=await invitations.create(r.session.token,design.id,design.groups[0].id,{expires_at:Date.now()+86400000});
  const vault=new ContactTokenVault(randomBytes(32)),registration=new PostgresParticipantRegistration(f.runtime,vault),browser=randomBytes(32).toString("base64url"),email="progress@example.test",password="synthetic progress participant password";
  await registration.start(invite.invite_token,{email,password,contact_notice_version:"personal-data-consent-2026-11-24",accept_contact_notice:true},browser);
  const out=(await f.admin.query("SELECT o.id,o.token_envelope FROM pedpsy.contact_confirmation_outbox o JOIN pedpsy.registration_pending p ON p.id=o.pending_id WHERE p.study_id=$1 AND p.browser_hash=$2 AND p.status='pending'",[design.id,tokenHash(browser)])).rows[0];
  await registration.confirm(invite.invite_token,{confirmation_token:vault.open(out.id,out.token_envelope)},browser);
  const session=await registration.login({study_id:design.id,email,password});
  return {r,design,stage,stages:new PostgresParticipantStages(f.runtime),access:new PostgresStageAccess(f.runtime),passports:new PostgresParticipantPassports(f.runtime),consents:new PostgresParticipantConsents(f.runtime),session};
}

test("PostgreSQL stage progress: own stages report completed/total without fabricating attempts",async t=>{
  const f=await postgresFixture({runtimePoolSize:3});t.after(()=>f.close());
  const x=await setup(f),study=x.design.id,source=x.stage.id,group=x.design.groups[0].id;
  await x.access.open(x.r.session.token,study,group,source,{expected_revision:0});
  const draft=await x.passports.read(x.session.token),saved=await x.passports.save(x.session.token,{schema_version:draft.schema_version,expected_revision:draft.revision,values:{sex:"female",age:30}});
  await x.passports.complete(x.session.token,{schema_version:saved.schema_version,expected_revision:saved.revision});
  await x.consents.accept(x.session.token,{purpose:"study_participation",document_version:"informed-consent-2026-11-24",expected_policy_revision:0,accept:true});
  const read=await x.stages.read(x.session.token);
  assert.equal(read.stages.length,1);assert.equal(read.stages[0].code,"T0");
  assert.equal(read.stages[0].completed,0);assert.equal(read.stages[0].total,1);assert.equal(read.stages[0].assignment_ids.length,1);
  // Discovery is read-only: reading never creates attempts/enrollments.
  assert.equal((await f.admin.query("SELECT count(*) n FROM pedpsy.attempts WHERE study_id=$1",[study])).rows[0].n,"0");
  assert.equal((await f.admin.query("SELECT count(*) n FROM pedpsy.stage_enrollments WHERE study_id=$1",[study])).rows[0].n,"0");
  // Idempotent: a second read yields the same progress.
  assert.deepEqual(await x.stages.read(x.session.token),read);
});
