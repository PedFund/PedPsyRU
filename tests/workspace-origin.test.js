"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {createWorkspaceApp}=require("../dist/src/http/workspace-app.js");
const {createAccountApi}=require("../dist/src/application/account-api.js");
const {ParticipationError}=require("../dist/src/ports/errors.js");
const {csrfFor,validToken,equalText}=require("../storage/access.js");
const assets={html:"<!doctype html><title>Апробация</title>",js:"'use strict';",css:"body{}"};
const origin="http://127.0.0.1:4174",headers={host:"127.0.0.1:4174",origin};
function app(){const auth=()=>{throw new ParticipationError(401,"AUTH_REQUIRED");};
  const account=createAccountApi({access:{session:auth,check:auth,denied:async()=>{}},
    auth:{password:auth,enroll:auth,verify:auth,logout:auth},
    researchers:{accept:auth,login:auth,home:auth,logout:auth},
    researcherManagement:{list:auth,invite:auth,block:auth},
    staffManagement:{list:auth,assign:auth},
    diagnostics:{list:auth,read:auth,download:async()=>({record_count:0,protocols:[]})}},
    {forToken:csrfFor,assert:(t,c)=>{if(!validToken(t)||!equalText(c,csrfFor(t)))throw new ParticipationError(403,"CSRF_REJECTED");}});
  const participant={denied:async()=>{},login:auth,session:auth,logout:auth,form:auth,read:auth,save:auth,complete:auth,result:auth};
  return createWorkspaceApp(participant,account,origin,assets);}
const telegram={host:headers.host,origin:"null","sec-fetch-mode":"navigate","sec-fetch-site":"cross-site"};
test("in-app browser navigations (opaque Origin: null) reach the workspace",async t=>{
  const w=app();t.after(()=>w.close());
  assert.equal((await w.inject({url:"/workspace",headers})).statusCode,200);
  assert.equal((await w.inject({url:"/workspace",headers:telegram})).statusCode,200);
  // Older webviews send no Sec-Fetch headers but the opaque origin stays.
  assert.equal((await w.inject({url:"/workspace",headers:{host:headers.host,origin:"null"}})).statusCode,200);
  // A plain cross-site link click in Chrome (search results, email client).
  assert.equal((await w.inject({url:"/workspace",headers:{host:headers.host,"sec-fetch-mode":"navigate","sec-fetch-site":"cross-site"}})).statusCode,200);
  // Short invite links travel through the same navigation path.
  const j=await w.inject({url:"/j/"+"a".repeat(43),headers:telegram});assert.equal(j.statusCode,302);assert.equal(j.headers.location,"/workspace#join="+"a".repeat(43));
});
test("cross-site API access stays rejected while same-origin writes pass",async t=>{
  const w=app();t.after(()=>w.close());
  const post=h=>w.inject({method:"POST",url:"/api/v2/staff/password",headers:h,payload:{}});
  assert.equal((await post({...headers,origin:"https://evil.example"})).statusCode,403);
  assert.equal((await post({host:headers.host,origin:"null"})).statusCode,403);
  const same=await post(headers);assert.equal(same.statusCode,401);assert.equal(same.json().error,"AUTH_REQUIRED");
  assert.equal((await w.inject({url:"/workspace",headers:{host:"evil.example"}})).statusCode,403);
  assert.equal((await w.inject({url:"/workspace",headers:{host:headers.host,origin:"https://evil.example","sec-fetch-mode":"cors"}})).statusCode,403);
});
