import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Real React workbook, project controls, translations and CSS. Transport is a
// synthetic fixture; the separate Mongo integration suite checks persistence.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const web = path.join(root, 'apps/web'), output = path.join(root, 'outputs/control-browser');
const requireWeb = createRequire(path.join(web, 'package.json'));
const requireApi = createRequire(path.join(root, 'apps/api/package.json'));
const { webpack } = requireWeb('next/dist/compiled/webpack/webpack');
const { chromium } = requireApi('playwright');
await fs.mkdir(output, { recursive: true });
const write = (name, source) => fs.writeFile(path.join(output, name), source);
await write('loader.cjs', `const ts=require(${JSON.stringify(requireWeb.resolve('typescript'))});module.exports=source=>ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,esModuleInterop:true}}).outputText;`);
await write('navigation.ts', `import {useSyncExternalStore} from 'react';const subscribe=fn=>{window.addEventListener('popstate',fn);return()=>window.removeEventListener('popstate',fn);};const nativeReplace=history.replaceState.bind(history);history.replaceState=(...args)=>{nativeReplace(...args);window.dispatchEvent(new PopStateEvent('popstate'));};const router={push:url=>{location.href=url;},replace:url=>{window.__serverNavigations=(window.__serverNavigations||0)+1;history.replaceState(null,'',url);window.dispatchEvent(new PopStateEvent('popstate'));}};export const useRouter=()=>router;export const usePathname=()=>location.pathname;export const useSearchParams=()=>new URLSearchParams(useSyncExternalStore(subscribe,()=>location.search));`);
await write('api.ts', `const call=async(method,url,body,config)=>{const target=new URL(url,location.origin);for(const [k,v] of Object.entries(config?.params??{}))target.searchParams.set(k,String(v));const r=await fetch(target,{method,...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});if(!r.ok){const error=await r.json();throw Object.assign(new Error(error.message),error);}return config?.responseType==='blob'?r.blob():{success:true,data:await r.json(),timestamp:new Date().toISOString()};};export const getApiErrorDetails=e=>({code:e.code,message:e.message,statusCode:e.statusCode,details:e.details});export const getApiErrorMessage=e=>e.message;export default {get:(u,c)=>call('GET',u,null,c),post:(u,b)=>call('POST',u,b),patch:(u,b)=>call('PATCH',u,b),put:(u,b)=>call('PUT',u,b)};`);
await fs.appendFile(path.join(output, 'api.ts'), '\nexport const apiBaseUrl = "";\n');
const bulkCourses = [
  ['one', '111', 'Innovative Thinking', 'التفكير الابتكاري', 'APPROVED'],
  ['two', '112', 'Economics', 'الاقتصاد', 'IN_REVIEW'],
  ['three', '113', 'Management', 'الإدارة', 'IN_REVIEW'],
  ['four', '114', 'Accounting', 'المحاسبة', 'IN_REVIEW'],
].map(([courseId, code, name, nameAr, workflowState]) => ({
  courseId, code, name, nameAr,
  components: [{ key: 'midterm', sheetId: 'bulk-' + courseId, workflowState }],
}));
await write('entry.tsx', `import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {NextIntlClientProvider} from 'next-intl';import {QueryClient,QueryClientProvider,useQuery} from '@tanstack/react-query';import {Toaster} from 'sonner';import {ControlBulkSubmitDialog} from '${path.join(web, 'src/features/control/components/control-bulk-submit-dialog.tsx').replaceAll('\\','/')}';import {ControlWorkbookGrid} from '${path.join(web, 'src/features/control/components/control-workbook-grid.tsx').replaceAll('\\','/')}';import {controlKeys,controlSheetOptions,lockControlSheet,unlockControlSheet} from '${path.join(web,'src/features/control/api.ts').replaceAll('\\','/')}';import ar from '${path.join(web,'src/messages/ar.json').replaceAll('\\','/')}';import en from '${path.join(web,'src/messages/en.json').replaceAll('\\','/')}';const locale=location.pathname.split('/')[1];const id=location.pathname.split('/').at(-1);const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});function App(){const [search,setSearch]=useState('');const [show,setShow]=useState(true);const {data,refetch}=useQuery(controlSheetOptions(id,'fixture-user',client));const isUnlocker=new URLSearchParams(location.search).has('unlocker');async function toggleLock(){if(data.sheet.locked){await unlockControlSheet(id);await refetch();}else{client.setQueryData(controlKeys.sheet(id),await lockControlSheet(id));}}return data?<main className="p-6"><h1 className="text-2xl mb-5">{locale==='ar'?'دفتر درجات الكنترول':'Control grade workbook'}</h1><button onClick={()=>setShow(!show)}>Toggle fixture editor</button>{show&&<ControlWorkbookGrid backAction={{id:'back',label:locale==='ar'?'العودة لقائمة الكشوف':'Back to Sheets',icon:<span>←</span>,shortcut:true,onSelect:()=>{}}} principalId="fixture-user" sheetDetails={{...data,capabilities:{...data.capabilities,canUnlock:isUnlocker&&data.sheet.locked}}} locale={locale} search={search} onSearchChange={setSearch} onOpenScheme={()=>{}} onOpenSheetAudit={()=>{}} onOpenRowAudit={()=>{}} onLockToggleRequest={toggleLock}/>}</main>:null}document.documentElement.dir=locale==='ar'?'rtl':'ltr';createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale={locale} messages={locale==='ar'?ar:en} timeZone="Africa/Cairo"><QueryClientProvider client={client}>{id==='bulk-fixture'?<ControlBulkSubmitDialog locale={locale} action="SUBMIT_APPROVAL" component="midterm" courses={${JSON.stringify(bulkCourses)}} onClose={()=>{}}/>:<App/>}<Toaster/></QueryClientProvider></NextIntlClientProvider>);`);
await new Promise((resolve, reject) => webpack({ mode: 'development', devtool: false, context: web,
  entry: path.join(output, 'entry.tsx'), output: { path: output, filename: 'app.js', publicPath: '/' },
  module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(output, 'loader.cjs') }] },
  resolve: { extensions: ['.tsx','.ts','.jsx','.js'], modules: [path.join(web,'node_modules'),'node_modules'], alias: { 'next/navigation': path.join(output,'navigation.ts'), '@/lib/api': path.join(output,'api.ts'), '@': path.join(web,'src') } },
}, (error, stats) => error || stats.hasErrors() ? reject(error || new Error(stats.toString({all:false,errors:true}))) : resolve()));
const css = await requireWeb('postcss')([requireWeb('@tailwindcss/postcss')({base:web})]).process(await fs.readFile(path.join(web,'src/app/globals.css'),'utf8'),{from:path.join(web,'src/app/globals.css')});
await write('styles.css',css.css);
const ids = { midterm: '100000000000000000000001', coursework: '100000000000000000000002', final: '100000000000000000000003' };
const components = Object.entries(ids).map(([key])=>({key,nameAr:{midterm:'الميدتيرم',coursework:'أعمال السنة',final:'النهائي'}[key],nameEn:key,max:key==='final'?60:20,step:0.5,enabled:true}));
const downloadRequests=[];
let denySave = false, writes = 0, schemeVersion = 1, reviewEditor = false, graceAllowed = false, graceReceipt = null;
const states = Object.fromEntries(Object.keys(ids).map(k=>[k,{revision:0,workflowState:'DRAFT'}]));
const rows = Array.from({length:3001},(_,i)=>({studentId:(i+1).toString(16).padStart(24,'0'), studentCode:String(260001+i), name:`Synthetic Student ${i+1}`,nameAr:`طالب تجريبي ${i+1}`,notRegistered:false,components:{},result:{total:null,totalMax:100,complete:false}}));
let partialFixture = false, onlyHeldCandidates = false, numericFaculty = false;
const partialRequests = [];
const detail = key => {
  const state = states[key];
  const partialPhase = state.partialCycle?.phase;
  return {
    sheet: {id:ids[key],academicYear:'2026-2027',semester:'first',component:key,locked:false,grace:key==='midterm'?graceReceipt:null,...state},
    course: {id:'300000000000000000000001',code:'CS101',name:'Synthetic course'},
    rules: components.find(c=>c.key===key),
    capabilities: {
      canPreviewCoursework:key==='coursework',
      canApplyCoursework:key==='coursework',
      canGrace:graceAllowed,canManagePassThreshold:!numericFaculty,canSubmitApproval:true,canReturn:true,
      canEdit:!state.locked&&(state.workflowState==='DRAFT'||(state.workflowState==='IN_REVIEW'&&reviewEditor)||partialPhase==='EDITING'),
      canEditReview:reviewEditor,canApprove:true,canSubmit:true,canReview:true,canImport:true,canExport:true,
      canManageSchemes:true,canViewAudit:true,canManageStates:bulkSpecialStatesAllowed,canLock:true,canUnlock:true,numericOnly:numericFaculty,
      canReopen:state.directReturn===true,
      canOpenPartial:partialFixture&&state.workflowState==='APPROVED',
      canSubmitPartial:partialPhase==='EDITING',
      canSubmitPartialApproval:partialPhase==='IN_REVIEW',
      canApprovePartial:partialPhase==='PENDING_APPROVAL',
    },
  };
};
rows[0].tuition={isBlocked:true,status:'unpaid'};
rows[1].tuition={isBlocked:false,status:'paid'};
for(const [index,midterm,final] of [[200,19,31],[201,18,30]]) {
  for(const [component,score] of Object.entries({midterm,final}))
    rows[index].components[component]={studentId:rows[index].studentId,score,status:'present',rev:1,isPublished:false};
}
let workbookReads=0;
let checkpointEnabled=false;
let bulkSpecialStatesAllowed=true;
const checkpoints=new Map();
const bulkStates = new Map();
const bulkPosts = [];
const bulkSummary = { rosterSize: 10, enteredCount: 6, missingCount: 4, deferredCount: 0, invalidCount: 0, excludedCount: 2 };
const liveStreams = new Map();
const server = http.createServer(async (req,res)=>{
  try {
    const url=new URL(req.url,'http://localhost');
    if (url.pathname === '/realtime/events') {
      if (!req.headers.cookie?.includes('control-live-fixture=1')) {
        res.statusCode = 204;
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      liveStreams.set(res, url.searchParams.get('scopes'));
      res.on('close', () => liveStreams.delete(res));
      res.write('event: ready\ndata: {}\n\n');
      return;
    }
    const bulkSheet = url.pathname.match(/^\/admin\/control\/sheets\/(bulk-\w+)(?:\/review)?$/)?.[1];
    if (bulkSheet) {
      res.setHeader('Content-Type', 'application/json');
      const sheet = bulkStates.get(bulkSheet) ?? { revision: 2, workflowState: 'IN_REVIEW', locked: false };
      if (req.method === 'GET') return res.end(JSON.stringify({ sheet, capabilities: { canSubmitApproval: true } }));
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(request.action, 'SUBMIT_APPROVAL');
      assert.equal(request.expectedRevision, sheet.revision);
      bulkPosts.push({ id: bulkSheet, allowMissing: request.allowMissing });
      if (bulkSheet === 'bulk-two' && !request.allowMissing) {
        res.statusCode = 409;
        return res.end(JSON.stringify({ code: 'RESULT_INCOMPLETE', statusCode: 409, details: bulkSummary }));
      }
      bulkStates.set(bulkSheet, { ...sheet, workflowState: 'PENDING_APPROVAL', revision: 3 });
      if (bulkSheet === 'bulk-four') return res.destroy();
      return res.end(JSON.stringify({ reviewSummary: bulkSheet === 'bulk-two' ? bulkSummary : undefined }));
    }
    if(url.pathname.startsWith('/admin/control/')) {
      if(url.pathname.endsWith('/template')||url.pathname.endsWith('/report')){downloadRequests.push({path:url.pathname,...Object.fromEntries(url.searchParams)});res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');return res.end(Buffer.from('synthetic workbook; real XLSX tested at API'));}
      res.setHeader('Content-Type','application/json');
      const key=Object.keys(ids).find(k=>url.pathname.includes(ids[k])) || 'midterm';
      if(url.pathname.endsWith('/coursework/settings') && req.method==='GET')
        return res.end(JSON.stringify({enabled:true,eligible:true,lowIc:false,version:1,passPercentage:50,finalMinimumPercentage:0,midtermReviewBelow:10,lowIcRange:[7,8]}));
      if (/\/coursework\/(preview|runs\/fixture)$/.test(url.pathname)) {
        const previewRows = [rows[0], rows[1], rows[3000]].map((row,index) => ({
          studentId:row.studentId,studentCode:row.studentCode,name:row.name,nameAr:row.nameAr,
          previous:null,midterm:{grade:16,status:'present'},
          final:index===0?{grade:17,status:'present'}:undefined,
          result:['change','unentered','ineligible'][index],
          calculation:index===0?{
            score:17,base:16,passingBoost:1,upgrade:0,total:50,letterGrade:'D',
            explanation:{
              baseSource:'midterm',initialTotal:49,totalMaximum:100,courseworkMaximum:20,markStep:1,
              boost:{reason:'applied',threshold:50},upgrade:{reason:'grade_gap',required:10,targetGrade:'D+'},
            },
          }:undefined,
        }));
        const query=url.searchParams.get('search');
        const filter=url.searchParams.get('status');
        const visible=previewRows.filter((row) =>
          (!query || query==='undefined' || row.studentCode.includes(query)) &&
          (!filter || filter==='undefined' || row.result===filter)
        );
        return res.end(JSON.stringify({runId:'fixture',state:'preview',counts:{change:1,unentered:1,ineligible:1},applied:0,stale:0,settingsVersion:1,page:0,pages:1,total:3,filteredCount:visible.length,totalBatches:1,processedBatches:0,staleIds:[],rows:visible}));
      }
      const versions = () => Object.entries(states).map(([component, value]) => ({
        key: component, sheetId: ids[component], revision: value.revision,
        workflowState: value.workflowState, locked: Boolean(value.locked), partialPhase: value.partialCycle?.phase,
      }));
      if(url.pathname.endsWith('/workbook')) {workbookReads++;return res.end(JSON.stringify({revision:states[key].revision,componentVersions:versions(),componentStates:Object.fromEntries(Object.entries(states).map(([k,v])=>[k,v.workflowState])),scheme:{version:schemeVersion,components,courseworkAttendanceMax:5,courseworkQuizzesMax:15},rows}));}
      if(url.pathname.endsWith('/checkpoint') && req.method==='GET') return res.end(JSON.stringify(checkpoints.get(key) ?? null));
      if(url.pathname.endsWith('/grace/status') && req.method==='GET') return res.end(JSON.stringify({revision:states[key].revision,locked:false,workflowState:states[key].workflowState,activeGrace:graceReceipt,gracedCount:graceReceipt?3:0,eligibleNewCount:0,manuallyModifiedCount:0,legacyGrace:false}));
      if(url.pathname.endsWith('/status')) return res.end(JSON.stringify({ components: versions() }));
      if(partialFixture && url.pathname.endsWith('/partial/candidates')) {
        const candidates = rows.slice(0, onlyHeldCandidates ? 1 : 4).map((row, index) => ({
          studentId:row.studentId,studentCode:row.studentCode,name:row.name,nameAr:row.nameAr,
          currentStatus:index===1?'absent':null,reasonKind:index===1?'absent':'unentered',
          tuitionBlocked:index===0,
        }));
        return res.end(JSON.stringify({sheetId:ids[key],revision:states[key].revision,component:key,candidates}));
      }
      if(req.method==='GET') return res.end(JSON.stringify(detail(key)));
      const chunks=[];for await(const chunk of req) chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString());
      if(partialFixture && url.pathname.endsWith('/partial/sync-eligibility'))
        return res.end(JSON.stringify({changed:false,sheetRevision:states[key].revision}));
      if(partialFixture && url.pathname.endsWith('/partial/open')) {
        assert.deepEqual(body.studentIds,rows.slice(1, 4).map((row) => row.studentId));
        states[key] = {workflowState:'PARTIAL_OPEN',revision:states[key].revision+1,partialCycle:{
          cycleId:'partial-fixture',phase:'EDITING',revision:0,
          allowedStudentIds:body.studentIds,deferredStudentIds:[rows[0].studentId],
        }};
        return res.end(JSON.stringify(detail(key)));
      }
      if(partialFixture && /\/partial\/(submit|submit-approval|approve)$/.test(url.pathname)) {
        const action = url.pathname.split('/').at(-1);
        const state = states[key];
        assert.equal(body.expectedPartialRevision,state.partialCycle.revision);
        assert.equal(body.allowMissing,true);
        partialRequests.push(action);
        state.revision++;
        if (action==='approve') {
          state.workflowState='APPROVED';
          state.partialCycle=null;
        } else {
          state.partialCycle.phase=action==='submit'?'IN_REVIEW':'PENDING_APPROVAL';
          state.partialCycle.revision++;
        }
        return res.end(JSON.stringify(detail(key)));
      }
      if(url.pathname.endsWith('/checkpoint') && req.method==='PUT') {
        const {expectedActorId,...checkpoint}=body;
        assert.equal(expectedActorId,'fixture-user');
        if(checkpointEnabled) checkpoints.set(key,checkpoint);
        return res.end(JSON.stringify({saved:true}));
      }
      if(url.pathname.endsWith('/grace/preview')) {
        assert.equal(graceAllowed,true);assert.equal(key,'midterm');
        if(body.mode==='reset') return res.end(JSON.stringify({mode:'reset',digest:'b'.repeat(64),revision:states[key].revision,amount:0,max:20,counts:{registered:3001,changed:3,capped:0,atMaximum:0,absentOrBanned:2,held:0,unentered:0,other:2996},modeStats:{alreadyGraced:0,manuallyModified:0,excludedNew:0,totalGracedAfter:0},sample:[{studentCode:rows[0].studentCode,originalGrade:0,before:5,added:-5,after:0},{studentCode:rows[1].studentCode,originalGrade:1,before:6,added:-5,after:1},{studentCode:rows[2].studentCode,originalGrade:18,before:20,added:-2,after:18}]}));
        assert.equal(body.amount,5);
        return res.end(JSON.stringify({mode:'initial',digest:'a'.repeat(64),revision:states[key].revision,amount:5,max:20,counts:{registered:3001,changed:3,capped:1,atMaximum:1,absentOrBanned:2,held:0,unentered:0,other:2995},modeStats:{alreadyGraced:0,manuallyModified:0,excludedNew:0,totalGracedAfter:3},sample:[{studentCode:rows[0].studentCode,originalGrade:0,before:0,added:5,after:5},{studentCode:rows[1].studentCode,originalGrade:1,before:1,added:5,after:6},{studentCode:rows[2].studentCode,originalGrade:18,before:18,added:2,after:20}]}));
      }
      if(url.pathname.endsWith('/grace')) {
        assert.equal(graceAllowed,true);assert.equal(key,'midterm');assert.equal(body.expectedRevision,states[key].revision);assert.ok(body.operationId);
        if(body.mode==='reset'){assert.equal(body.digest,'b'.repeat(64));graceReceipt=null;[0,1,18].forEach((score,i)=>rows[i].components.midterm={...rows[i].components.midterm,score,grace:null,rev:rows[i].components.midterm.rev+1});states[key].revision++;return res.end(JSON.stringify({reset:true,amount:0}));}
        assert.equal(body.digest,'a'.repeat(64));graceReceipt={operationId:body.operationId,amount:5,actorId:'fixture-user',changed:3,capped:1,appliedAt:new Date().toISOString()};[5,6,20].forEach((score,i)=>{const orig=[0,1,18][i];rows[i].components.midterm={...rows[i].components.midterm,score,grace:{originalGrade:orig,appliedAmount:5,actualAdded:score-orig,appliedRev:rows[i].components.midterm.rev+1},rev:rows[i].components.midterm.rev+1};});states[key].revision++;return res.end(JSON.stringify(graceReceipt));
      }
      if(url.pathname.endsWith('/lock') || url.pathname.endsWith('/unlock')) {
        states[key].locked = url.pathname.endsWith('/lock');
        states[key].revision++;
        return res.end(JSON.stringify(detail(key)));
      }
      if(url.pathname.endsWith('/entries')) {
        if(!detail(key).capabilities.canEdit){res.statusCode=409;return res.end(JSON.stringify({code:'SHEET_LOCKED',message:'Sheet is locked and cannot be edited'}));}
        if(body.expectedSchemeVersion!==schemeVersion){res.statusCode=409;return res.end(JSON.stringify({code:'SCHEME_CHANGED',message:'Synthetic scheme changed'}));}
        if(denySave){res.statusCode=503;return res.end(JSON.stringify({message:'Synthetic save failure'}));}
        writes++;
        const results = body.changes.map((change) => {
          const row = rows.find((entry) => entry.studentId === change.studentId);
          const current = row.components[key];
          const rev = current?.rev ?? 0;
          const identity = { studentId: row.studentId, opId: change.opId };
          if (rev !== change.expectedRev) return { ...identity, result: 'conflict', current };
          const entry = { studentId: row.studentId, score: change.score, status: change.status ?? (change.score == null ? null : 'present'), rev: rev + 1, isPublished: false, attendanceMark: change.attendanceMark, quizzesMark: change.quizzesMark };
          row.components[key] = entry;
          return { ...identity, result: 'ok', entry };
        });
        const ok = results.filter((result) => result.result === 'ok').length;
        const previousRevision = states[key].revision;
        if (ok) {
          states[key].revision++;
          const scope = `control-sheet:${ids[key]}`;
          for (const [stream, subscribed] of liveStreams) {
            if (subscribed === scope)
              stream.write(`event: change\ndata: ${JSON.stringify({ scopes: [scope] })}\n\n`);
          }
        }
        return res.end(JSON.stringify({results,summary:{ok,invalid:0,conflict:results.length-ok,forbidden:0},previousRevision,revision:states[key].revision}));
      }
      if(url.pathname.endsWith('/review')) {
        assert.equal(body.reason,undefined,'workflow does not send a reason');
        assert.equal(body.allowMissing,true,'blank entries require explicit confirmation');
        const state = states[key];
        assert.equal(body.expectedRevision,state.revision,'workflow must use the current sheet revision after autosave');
        state.revision++;
        state.workflowState = {
          SUBMIT:'IN_REVIEW', SUBMIT_APPROVAL:'PENDING_APPROVAL', APPROVE:'APPROVED',
          RETURN:body.returnTo, REOPEN:'DRAFT',
        }[body.action];
        return res.end(JSON.stringify(detail(key)));
      }
      if(url.pathname.endsWith('/pass-threshold') && req.method==='PATCH') {states[key].passThreshold=body.passThreshold;return res.end(JSON.stringify(detail(key)));}
      if(url.pathname==='/admin/control/sheets') return res.end(JSON.stringify(detail(body.component)));
    }
    if(/\.(js|css)$/.test(url.pathname)) {res.setHeader('Content-Type',url.pathname.endsWith('.js')?'text/javascript':'text/css');return res.end(await fs.readFile(path.join(output,path.basename(url.pathname))));}
    res.setHeader('Content-Type','text/html');res.end('<!doctype html><html class="dark"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"><body><div id="root"></div><script src="/app.js"></script></body></html>');
  } catch(error){res.statusCode=500;res.end(JSON.stringify({message:error.message}));}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base=`http://127.0.0.1:${server.address().port}`;

async function assertBulkSheetSubmission(browser) {
  for (const locale of ['ar', 'en']) {
    const ar = locale === 'ar';
    const label = (english, arabic) => ar ? arabic : english;
    const pane = await browser.newPage({ viewport: { width: 390, height: 844 } });
    bulkStates.clear();
    bulkPosts.length = 0;
    try {
      await pane.goto(`${base}/${locale}/admin/control/bulk-fixture`);
      const dialog = pane.getByRole('dialog');
      const approved = dialog.getByRole('listitem').filter({ hasText: label('Innovative Thinking', 'التفكير الابتكاري') });
      await approved.getByText(label('Skipped', 'تم التخطي'), { exact: true }).waitFor();
      await approved.getByText(label('The sheet is already approved.', 'الكشف معتمد بالفعل.')).waitFor();
      await dialog.getByRole('button', { name: label('Send for approval (3)', 'إرسال للاعتماد (3)') }).click();
      const missing = dialog.getByRole('listitem').filter({ hasText: label('Economics', 'الاقتصاد') });
      await missing.getByText(label('Unentered: 4', 'غير مرصود: 4')).waitFor();
      await dialog.getByText(label('The sheet has already reached the requested stage.', 'الكشف وصل بالفعل للمرحلة المطلوبة.')).waitFor();
      const retry = dialog.getByRole('button', { name: label('Retry failed sheets (1)', 'إعادة محاولة المتعثر (1)') });
      await retry.waitFor();
      await dialog.getByText(label('Unentered marks stay blank and can be recorded later.', 'تظل الخانات غير المرصودة فارغة ويمكن استكمالها لاحقًا.')).click();
      assert.equal(await dialog.getByRole('checkbox').isChecked(), true);
      await retry.click();
      await missing.getByText(label('Sent', 'تم الإرسال'), { exact: true }).waitFor();
      await missing.getByText(label('Marks outside roster: 2', 'درجات خارج الكشف: 2')).waitFor();
      assert.deepEqual(bulkPosts, [
        { id: 'bulk-two', allowMissing: false },
        { id: 'bulk-three', allowMissing: false },
        { id: 'bulk-four', allowMissing: false },
        { id: 'bulk-two', allowMissing: true },
      ]);
      const box = await dialog.boundingBox();
      assert.ok(box && box.width <= 390);
    } finally {
      await pane.close();
    }
  }
}

async function assertPassRateLayout(page, rate) {
  await rate.waitFor({state:'visible'});
  const toolbar = await page.getByTestId('control-workbook-toolbar').boundingBox();
  const card = await rate.boundingBox();
  assert.ok(toolbar && card, 'The pass rate and workbook toolbar must be visible');
  assert.ok(Math.abs(card.x - toolbar.x) <= 1, `Pass rate must start at the physical left of the toolbar (card x=${card.x}, toolbar x=${toolbar.x})`);
  assert.ok(card.width < 350, `Pass rate card must stay compact (width=${card.width})`);
}
async function assertHelpNotePresentation(browser, phone, locale, reviewReason) {
  const { common, control } = JSON.parse(await fs.readFile(path.join(web, 'src/messages', `${locale}.json`), 'utf8'));
  const names = [control.entryHelpTitle, control.freezeHelpTitle, control.visibilityHelpTitle];
  const locate = (page) => {
    const section = page.locator('[data-control-help-notes]');
    const toolbar = page.getByTestId('control-workbook-toolbar');
    const review = toolbar.locator('[data-control-review-note]');
    const note = review.getByText(reviewReason, { exact: true });
    const reviewPanel = page.getByRole('dialog', { name: control.reviewNote, exact: true });
    const triggers = names.map((name) => section.getByRole('button', { name, exact: true }));
    const panels = names.map((name) => page.getByRole('dialog', { name, exact: true }));
    return { section, toolbar, review, note, reviewPanel, triggers, panels };
  };
  const setTheme = (page, theme) => page.evaluate((value) => {
    document.documentElement.classList.remove('dark');
    document.documentElement.dataset.theme = value;
  }, theme);

  await phone.setViewportSize({ width: 390, height: 844 });
  const mobile = locate(phone);
  await mobile.note.waitFor();
  const mobileSection = await mobile.section.boundingBox();
  const mobileBoxes = await Promise.all(mobile.triggers.map((trigger) => trigger.boundingBox()));
  assert.ok(mobileBoxes.every((box) => box.height >= 44 && Math.abs(box.width - mobileSection.width) <= 1));
  assert.ok(mobileBoxes[1].y > mobileBoxes[0].y && mobileBoxes[2].y > mobileBoxes[1].y);
  const mobileReview = await mobile.review.boundingBox();
  const mobileToolbar = await mobile.toolbar.boundingBox();
  assert.ok(Math.abs(mobileReview.width - mobileToolbar.width) <= 1);
  const toolbarPosition = () => mobile.toolbar.evaluate((element) => element.getBoundingClientRect().top + window.scrollY);
  const initialPosition = await toolbarPosition();
  for (const theme of ['light', 'dark']) {
    await setTheme(phone, theme);
    await mobile.triggers[0].tap();
    assert.equal(await mobile.triggers[0].getAttribute('aria-expanded'), 'true');
    const panel = mobile.panels[0];
    await panel.getByText(control.entryHelpBody, { exact: true }).waitFor();
    assert.equal(await panel.getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
    const panelBox = await panel.boundingBox();
    assert.ok(panelBox.x >= 0 && panelBox.x + panelBox.width <= 391);
    assert.ok(Math.abs(await toolbarPosition() - initialPosition) <= 1, 'Opening help leaves the toolbar in place');
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.equal(await panel.getByRole('button', { name: common.close, exact: true }).count(), 0);
    if (theme === 'light') await mobile.triggers[0].tap();
    else await phone.touchscreen.tap(1, 1);
    await panel.waitFor({ state: 'hidden' });
    assert.equal(await mobile.triggers[0].getAttribute('aria-expanded'), 'false');

    await mobile.review.tap();
    await mobile.reviewPanel.getByText(reviewReason, { exact: true }).waitFor();
    await mobile.reviewPanel.getByRole('button', { name: common.close, exact: true }).tap();
    await mobile.reviewPanel.waitFor({ state: 'hidden' });
    assert.ok(Math.abs(await toolbarPosition() - initialPosition) <= 1);
  }

  const desktop = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  try {
    await desktop.goto(`${base}/${locale}/admin/control/${ids.midterm}`);
    const wide = locate(desktop);
    await wide.note.waitFor();
    const search = wide.toolbar.getByRole('textbox', { name: control.search, exact: true });
    const missing = wide.toolbar.getByRole('button', { name: control.missing, exact: true });
    const [review, toolbar, searchBox, missingBox] = await Promise.all([
      wide.review.boundingBox(),
      wide.toolbar.boundingBox(),
      search.boundingBox(),
      missing.boundingBox(),
    ]);
    const center = ({ y, height }) => y + height / 2;
    assert.ok(Math.abs(center(review) - center(searchBox)) <= 1);
    assert.ok(Math.abs(center(review) - center(missingBox)) <= 1);
    const edge = locale === 'ar' ? review.x - toolbar.x : toolbar.x + toolbar.width - review.x - review.width;
    assert.ok(Math.abs(edge) <= 1, 'The review note sits at the end of the filter row');
    assert.equal(await wide.review.locator('svg').count(), 1);
    assert.ok(await wide.note.evaluate((element) =>
      element.scrollWidth > element.clientWidth &&
      getComputedStyle(element).textOverflow === 'ellipsis' &&
      element.clientHeight <= parseFloat(getComputedStyle(element).lineHeight)
    ));
    const boxes = await Promise.all(wide.triggers.map((trigger) => trigger.boundingBox()));
    assert.ok(boxes.every((box) => box.y === boxes[0].y));
    assert.equal(boxes[0].x > boxes[1].x, locale === 'ar');
    const readPaint = (button) => button.evaluate(async (node) => {
      await Promise.all(node.getAnimations().map((animation) => animation.finished));
      const { backgroundColor, borderColor, color } = getComputedStyle(node);
      return { backgroundColor, borderColor, color };
    });
    const backgroundsByTheme = new Set();
    for (const theme of ['light', 'dark']) {
      await desktop.mouse.move(0, 0);
      await setTheme(desktop, theme);
      backgroundsByTheme.add((await readPaint(wide.triggers[0])).backgroundColor);
      const backgrounds = new Set();
      for (const trigger of wide.triggers) {
        const resting = await readPaint(trigger);
        backgrounds.add(resting.backgroundColor);
        await trigger.hover();
        const hovered = await readPaint(trigger);
        assert.notEqual(hovered.backgroundColor, resting.backgroundColor);
        assert.equal(hovered.color, resting.color);
        assert.equal(hovered.borderColor, resting.borderColor);
      }
      assert.equal(backgrounds.size, wide.triggers.length);
      await wide.triggers[0].focus();
      await desktop.keyboard.press('Tab');
      assert.ok(await wide.triggers[1].evaluate((node) => node.matches(':focus-visible')));
      await desktop.keyboard.press('Enter');
      await wide.panels[1].getByRole('note').waitFor();
      assert.equal(await wide.triggers[1].getAttribute('aria-expanded'), 'true');
      await desktop.keyboard.press('Escape');
      await wide.panels[1].waitFor({ state: 'hidden' });
      assert.equal(await wide.triggers[1].getAttribute('aria-expanded'), 'false');
      // Radix restores focus asynchronously after the popover unmounts.
      await wide.triggers[1].and(desktop.locator(':focus')).waitFor({ timeout: 5_000 });
    }
    assert.equal(backgroundsByTheme.size, 2);
    await wide.review.hover();
    await wide.reviewPanel.getByText(reviewReason, { exact: true }).waitFor();
    await wide.reviewPanel.hover();
    assert.equal(await wide.reviewPanel.isVisible(), true);
    assert.equal((await wide.toolbar.boundingBox()).height, toolbar.height);
    await desktop.mouse.move(0, 0);
    await wide.reviewPanel.waitFor({ state: 'hidden' });
    await wide.review.press('Enter');
    await wide.reviewPanel.getByText(reviewReason, { exact: true }).waitFor();
    await desktop.keyboard.press('Escape');
    await wide.reviewPanel.waitFor({ state: 'hidden' });
    await wide.triggers[0].click();
    await wide.panels[0].waitFor();
    await desktop.mouse.click(1, 1);
    await wide.panels[0].waitFor({ state: 'hidden' });
  } finally {
    await desktop.close();
  }
}

async function assertResponsiveSheetActions(browser) {
  const reviewReason = ('Review the previous calculation for CS101 and compare the marks against the source workbook. ').repeat(5).trim();
  for (const locale of ['ar', 'en']) {
    states.midterm.reviewReason = reviewReason;
    const ar = locale === 'ar';
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    try {
      await page.goto(`${base}/${locale}/admin/control/${ids.midterm}`);
      const actions = page.locator('[data-admin-action-group]');
      const tools = actions.getByRole('button', { name: ar ? 'أدوات الصفحة' : 'Page tools', exact: true });
      const back = actions.getByRole('button', { name: ar ? 'العودة لقائمة الكشوف' : 'Back to Sheets', exact: true });
      const report = ar ? 'تقرير الكنترول' : 'Control reports';
      await tools.waitFor();
      assert.equal((await back.boundingBox()).width, 44);
      const [tabs, toolbar] = await Promise.all([
        page.locator('[data-admin-tab-strip]').boundingBox(),
        actions.boundingBox(),
      ]);
      assert.ok(tabs.y + tabs.height <= toolbar.y, 'Sheet tools follow the component tabs');
      const primary = page.locator('button[data-control-primary]');
      const lock = page.getByRole('button', { name: ar ? 'قفل الكشف' : 'Lock sheet', exact: true });
      for (const width of [320, 360, 390, 430]) {
        await page.setViewportSize({ width, height: 844 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        const [primaryBox, lockBox] = await Promise.all([primary.boundingBox(), lock.boundingBox()]);
        assert.ok(primaryBox?.width >= width - 100 && primaryBox.height >= 44);
        assert.ok(lockBox?.height >= 44 && lockBox.y >= primaryBox.y + primaryBox.height);
      }
      await assertHelpNotePresentation(browser, page, locale, reviewReason);
      await tools.press('Enter');
      const item = page.getByRole('menuitem', { name: report, exact: true });
      await item.waitFor();
      await item.press('Enter');
      await page.getByRole('dialog').waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await page.setViewportSize({ width: 1280, height: 900 });
      assert.equal(await back.locator('span').last().innerText(), ar ? 'العودة لقائمة الكشوف' : 'Back to Sheets');
      assert.equal(await tools.isVisible(), false);
      await actions.getByRole('button', { name: report, exact: true }).waitFor();

      states.midterm.reviewReason = ar ? null : '   ';
      await page.reload();
      const emptyReview = page.locator('[data-control-review-note]');
      await emptyReview.getByText(ar ? 'لا توجد ملاحظات' : 'No notes', { exact: true }).waitFor();
      assert.equal(await emptyReview.evaluate((note) => note.tagName), 'DIV');
    } finally {
      await page.close();
    }
  }
  delete states.midterm.reviewReason;
}

async function assertAdministrativeLock(browser) {
  const reviewer = await browser.newPage({viewport:{width:1200,height:850}});
  const registrar = await browser.newPage({viewport:{width:1200,height:850}});
  const url = `${base}/en/admin/control/${ids.midterm}`;
  const initialState = { ...states.midterm };
  const initialMark = rows[2].components.midterm;
  try {
    await reviewer.goto(url + '?unlocker=1');
    await registrar.goto(url);
    const mark = registrar.getByRole('textbox', {name:'260003 Midterm',exact:true});
    await mark.waitFor();
    await reviewer.getByRole('button', {name:'Lock sheet',exact:true}).click();
    const title = 'Sheet locked by administration';
    await reviewer.getByRole('status').getByText(title,{exact:true}).waitFor();
    const writesBefore = writes;
    await mark.fill('12');
    await registrar.getByRole('status').getByText(title,{exact:true}).waitFor({timeout:9_000});
    assert.equal(writes,writesBefore,'Locked grade entry must not persist');
    assert.equal(await registrar.getByRole('button',{name:'Unlock grade sheet',exact:true}).count(),0);
    const blurred = registrar.locator('div[inert]', {has:registrar.locator('tbody')});
    assert.ok((await blurred.evaluate(el=>getComputedStyle(el).filter)).includes('blur'));
    assert.equal(await blurred.getAttribute('aria-hidden'),'true');
    const toolbar = registrar.getByTestId('control-workbook-toolbar');
    assert.equal(await toolbar.evaluate(element => {
      for (let parent = element; parent; parent = parent.parentElement) {
        if (getComputedStyle(parent).filter !== 'none') return true;
      }
      return false;
    }), false, 'The toolbar stays sharp while the grade table is blurred');
    const lockStatus = registrar.getByRole('status').filter({hasText:title});
    assert.match(await lockStatus.getByText('Locked',{exact:true}).getAttribute('class'), /rounded-squircle/);
    await registrar.setViewportSize({width:390,height:844});
    const header = lockStatus.getByRole('heading', {name:title});
    const [tableBounds, headerBounds] = await Promise.all([blurred.boundingBox(), header.boundingBox()]);
    assert.ok(tableBounds && headerBounds);
    assert.ok(headerBounds.x >= tableBounds.x && headerBounds.x + headerBounds.width <= tableBounds.x + tableBounds.width);
    assert.ok(headerBounds.y >= tableBounds.y && headerBounds.y + headerBounds.height <= tableBounds.y + tableBounds.height);

    const beforeUnlock = workbookReads;
    await reviewer.getByRole('button',{name:'Unlock grade sheet',exact:true}).click();
    await reviewer.getByText(title,{exact:true}).waitFor({state:'hidden'});
    await registrar.bringToFront();
    await registrar.getByText(title,{exact:true}).waitFor({state:'hidden',timeout:20_000});
    await mark.waitFor();
    assert.equal(await mark.inputValue(),'12','The rejected draft survives the lock');
    assert.ok(workbookReads>=beforeUnlock+2,'Both sessions refresh workbook data before resuming');
    assert.equal(rows[2].components.midterm, initialMark, 'Reopening does not auto-save a paused draft');
    await registrar.getByRole('button', {name: /retry sav/i}).click();
    await registrar.waitForFunction(async () => {
      const res = await fetch(location.pathname.slice(3).replace('/control/','/control/sheets/') + '/workbook');
      const workbook = await res.json();
      return workbook.rows?.[2].components.midterm?.score === 12;
    });
  } finally {
    await reviewer.close();
    await registrar.close();
    states.midterm = initialState;
    if (initialMark) rows[2].components.midterm = initialMark;
    else delete rows[2].components.midterm;
  }
}

async function assertPartialWorkflow(browser) {
  const page = await browser.newPage();
  const originalState = states.midterm;
  const originalMark = rows[1].components.midterm;
  partialFixture = true;
  states.midterm = {revision:2,workflowState:'APPROVED'};
  rows[1].components.midterm = {studentId:rows[1].studentId,score:0,status:'absent',rev:1,isApproved:true,isPublished:true};
  try {
    await page.goto(base + '/en/admin/control/' + ids.midterm);
    await page.getByRole('button',{name:'Open Selective Entry',exact:true}).click();
    const selection = page.getByRole('dialog',{name:'Open Partial Entry'});
    await selection.getByText('Absent',{exact:true}).waitFor();
    assert.equal(await selection.getByRole('button',{name:'Open partial entry',exact:true}).isDisabled(),true);
    await selection.getByRole('button',{name:'Cancel',exact:true}).click();
    onlyHeldCandidates = true;
    // A fresh client simulates opening with just a tuition-held candidate.
    await page.reload();
    await page.getByRole('button',{name:'Open Selective Entry',exact:true}).click();
    const holdNote = selection.getByText("Clear a student's tuition hold and select them to open the cycle.",{exact:true});
    await holdNote.waitFor();
    const openCycle = selection.getByRole('button',{name:'Open partial entry',exact:true});
    assert.equal(await openCycle.isDisabled(),true);
    const noteBox = await holdNote.boundingBox();
    const openBox = await openCycle.boundingBox();
    assert.ok(noteBox && openBox && noteBox.y >= openBox.y + openBox.height, 'tuition note sits below the action buttons');
    onlyHeldCandidates = false;
    await page.reload();
    await page.getByRole('button',{name:'Open Selective Entry',exact:true}).click();
    await selection.getByText('Absent',{exact:true}).waitFor();
    await selection.getByRole('checkbox',{name:/260002/}).check();
    const selectResults = selection.getByRole('checkbox',{name:'Select eligible search results (3)'});
    assert.equal(await selectResults.getAttribute('aria-checked'),'mixed');
    await selectResults.check();
    assert.equal(await selection.locator('dd[aria-live=polite]').innerText(),'3');
    await selection.getByRole('button',{name:'Open partial entry',exact:true}).click();
    await selection.waitFor({state:'hidden'});
    numericFaculty = true;
    await page.reload();
    const partialRate = page.getByRole('group',{name:'Midterm pass rate',exact:true});
    await partialRate.waitFor();
    await page.getByText('Absent:',{exact:true}).waitFor();
    assert.equal(await partialRate.getByRole('button').count(),0);
    numericFaculty = false;
    await page.reload();
    const absentStatus = page.getByRole('button',{name:'260002 Component status',exact:true});
    await absentStatus.waitFor();
    assert.equal(await absentStatus.isEnabled(),true);
    assert.equal(await page.getByRole('textbox',{name:'260001 Midterm',exact:true}).isEnabled(),false);
    for (const title of ['Send Partial Marks for Review', 'Send Partial Marks for Approval', 'Approve Partial Marks']) {
      if (title === 'Approve Partial Marks')
        await page.getByText('Partial entry open · Awaiting Approval',{exact:true}).waitFor();
      await page.getByRole('button',{name:title,exact:true}).click();
      const dialog = page.getByRole('dialog',{name:title,exact:true});
      await dialog.getByText('New marks entered for 0 of 4 students. Without a new mark: 4.',{exact:true}).waitFor();
      await dialog.getByText('1 of these students have a tuition hold. Entry stays locked until the hold is lifted.',{exact:true}).waitFor();
      const confirm = dialog.getByRole('button',{name:'Confirm',exact:true});
      assert.equal(await confirm.isEnabled(),false);
      await dialog.getByRole('checkbox',{name:'Continue and leave unentered marks as they are'}).check();
      await confirm.click();
      await dialog.waitFor({state:'hidden'});
    }
    assert.deepEqual(partialRequests,['submit','submit-approval','approve']);
  } finally {
    await page.close();
    states.midterm = originalState;
    if (originalMark) rows[1].components.midterm = originalMark;
    else delete rows[1].components.midterm;
    partialFixture = false;
    onlyHeldCandidates = false;
    numericFaculty = false;
  }
}

async function assertReturnDestination(browser) {
  const page = await browser.newPage();
  const originalState = states.midterm;
  const url = base + '/en/admin/control/' + ids.midterm;
  try {
    states.midterm = { revision: 2, workflowState: 'PENDING_APPROVAL' };
    await page.goto(url);
    await page.getByRole('button', { name: 'Return for correction', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Return for correction', exact: true });
    await dialog.getByText(/goes back one step to the Control reviewer/).waitFor();
    assert.equal(await dialog.getByRole('group', { name: 'Return destination' }).count(), 0);
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.getByRole('button', { name: 'Return to instructor', exact: true }).click();
    await dialog.getByText(/goes back to the instructor/).waitFor();
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.getByRole('button', { name: 'Submit for review', exact: true }).waitFor();
    assert.equal(states.midterm.workflowState, 'RETURNED');

    states.midterm = { revision: 5, workflowState: 'PENDING_APPROVAL', directReturn: true };
    await page.reload();
    await page.getByRole('button', { name: 'Return for correction', exact: true }).click();
    const destinations = dialog.getByRole('group', { name: 'Return destination' });
    assert.equal(await destinations.getByRole('button', { name: 'Return to Control' }).getAttribute('aria-pressed'), 'true');
    await destinations.getByRole('button', { name: 'Return to instructor' }).click();
    await dialog.getByText(/goes back to the instructor/).waitFor();
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.getByRole('button', { name: 'Submit for review', exact: true }).waitFor();
    assert.equal(states.midterm.workflowState, 'RETURNED');
  } finally {
    await page.close();
    states.midterm = originalState;
  }
}

async function assertLiveWorkbook(browser) {
  const editor = await browser.newPage();
  const other = await browser.newPage();
  const url = `${base}/en/admin/control/${ids.midterm}`;
  const savedStates = structuredClone(states);
  const originals = rows.slice(1, 5).map((row) => structuredClone(row.components));
  await editor.context().addCookies([{ name: 'control-live-fixture', value: '1', url: base }]);
  await editor.addInitScript(() => {
    window.controlSheetEvents = [];
    const BrowserEventSource = window.EventSource;
    window.EventSource = class extends BrowserEventSource {
      constructor(...args) {
        super(...args);
        this.addEventListener('change', (event) => window.controlSheetEvents.push(JSON.parse(event.data)));
      }
    };
  });
  const editorMark = (page, code, component = 'Midterm') =>
    page.getByRole('textbox', { name: `${code} ${component}`, exact: true });
  const updateStage = (page, workflowState) => page.evaluate(
    async ({ sheetId, workflowState }) => {
      const path = `/admin/control/sheets/${sheetId}`;
      const detail = await (await fetch(path)).json();
      const response = await fetch(`${path}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: workflowState, expectedRevision: detail.sheet.revision, allowMissing: true }),
      });
      if (!response.ok) throw new Error(await response.text());
    }, { sheetId: ids.midterm, workflowState },
  );
  try {
    await editor.bringToFront();
    const isSheetStatus = (response) => response.url().endsWith(`${ids.midterm}/status`);
    const initialStatus = editor.waitForResponse(isSheetStatus);
    await editor.goto(url);
    const baselineStatus = await (await initialStatus).json();
    await editorMark(editor, '260002').waitFor();

    // Observe one complete polling interval on the editor before either session writes.
    const unchangedWorkbookRequests = [];
    const recordWorkbookRequest = (request) => {
      if (request.url().endsWith(`${ids.midterm}/workbook`))
        unchangedWorkbookRequests.push(request);
    };
    editor.on('request', recordWorkbookRequest);
    try {
      for (let poll = 0; poll < 2; poll++) {
        const status = await editor.waitForResponse(isSheetStatus, { timeout: 15_000 });
        assert.deepEqual(await status.json(), baselineStatus);
      }
      assert.equal(unchangedWorkbookRequests.length, 0, 'An unchanged status poll does not fetch the workbook');
    } finally {
      editor.off('request', recordWorkbookRequest);
    }

    await other.goto(url);
    await editorMark(editor, '260002').fill('11');
    await editor.getByRole('status').getByText(/All changes saved/).waitFor();
    const receivedCount = await editor.evaluate(() => window.controlSheetEvents.length);
    await editorMark(other, '260003').fill('13');
    await editor.bringToFront();
    await editor.waitForFunction(({ count, sheet }) =>
      window.controlSheetEvents.slice(count).some(({ scopes }) => scopes.includes(`control-sheet:${sheet}`)),
    { count: receivedCount, sheet: ids.midterm });
    await editor.waitForFunction(() => document.querySelector('[aria-label="260003 Midterm"]')?.value === '13', undefined, { timeout: 10_000 });
    assert.equal(rows[1].components.midterm.score, 11);
    assert.equal(rows[2].components.midterm.score, 13);

    await other.goto(`${base}/en/admin/control/${ids.final}`);
    await other.bringToFront();
    const expectedFinalRevision = states.final.revision + 1;
    const savedFinal = other.waitForResponse((response) =>
      response.url().endsWith(`${ids.final}/entries`) && response.request().method() === 'PATCH',
    );
    await editorMark(other, '260003', 'Final').fill('35');
    const finalSave = await savedFinal;
    assert.equal(finalSave.ok(), true);
    assert.equal((await finalSave.json()).summary.ok, 1);
    const observedFinalRevision = editor.waitForResponse(async (response) => {
      if (!isSheetStatus(response) || !response.ok()) return false;
      const status = await response.json();
      return status.components.some(({ key, revision }) => key === 'final' && revision === expectedFinalRevision);
    }, { timeout: 20_000 });
    await editor.bringToFront();
    await observedFinalRevision;
    await editor.waitForFunction(() => document.querySelector('[aria-label="260003 Final"]')?.value === '35', undefined, { timeout: 10_000 });

    await other.goto(url);
    denySave = true;
    await editorMark(editor, '260004').fill('14');
    await editor.getByRole('status').getByText(/Save failed/).waitFor();
    denySave = false;
    await editorMark(other, '260004').fill('15');
    await other.getByRole('status').getByText(/All changes saved/).waitFor();
    await editor.bringToFront();
    const contested = editor.getByRole('row').filter({ hasText: '260004' });
    await contested.getByText('Saved mark', { exact: true }).waitFor({ timeout: 9_000 });
    await contested.getByText('Your draft', { exact: true }).waitFor();
    assert.equal(await editorMark(editor, '260004').inputValue(), '14');
    assert.equal(rows[3].components.midterm.score, 15);
    await contested.getByRole('button', { name: /discard/i }).click();

    denySave = true;
    await editorMark(editor, '260005').fill('16');
    await editor.getByRole('status').getByText(/Save failed/).waitFor();
    await updateStage(other, 'SUBMIT');
    await updateStage(other, 'SUBMIT_APPROVAL');
    await updateStage(other, 'APPROVE');
    denySave = false;
    await editor.getByRole('status').getByText(/Approved.*Save failed/).waitFor({ timeout: 9_000 });
    assert.equal(await editorMark(editor, '260005').inputValue(), '16');
    assert.equal(await editorMark(editor, '260005').isEditable(), false);
    assert.equal(rows[4].components.midterm, undefined);
    await editor.getByText(/Your draft is still here/).waitFor();
  } finally {
    denySave = false;
    await Promise.all([editor.close(), other.close()]);
    Object.assign(states, savedStates);
    originals.forEach((value, index) => { rows[index + 1].components = value; });
  }
}

async function assertCourseworkRulesDiagram(browser) {
  for (const locale of ['en', 'ar']) {
    const ar = locale === 'ar';
    const pane = await browser.newPage({
      viewport: { width: ar ? 390 : 1280, height: 900 },
      hasTouch: ar,
    });
    try {
      if (!ar) {
        await pane.route('**/coursework/settings', (route) =>
          route.fulfill({ json: { enabled: true, lowIc: false, version: 1 } }),
        );
        await pane.route(/\/coursework\/(preview|runs\/fixture)(\?|$)/, async (route) => {
          const response = await route.fetch();
          const run = await response.json();
          delete run.settingsVersion;
          delete run.total;
          delete run.filteredCount;
          delete run.totalBatches;
          await route.fulfill({ response, json: run });
        });
      }
      await pane.goto(`${base}/${locale}/admin/control/${ids.coursework}`);
      const feature = ar ? 'احتساب أعمال السنة تلقائيًا' : 'Automatic coursework calculation';
      if (ar) {
        await pane.getByRole('button', { name: 'أدوات الصفحة', exact: true }).click();
        await pane.getByRole('menuitem', { name: feature, exact: true }).click();
      } else {
        await pane.getByRole('button', { name: feature, exact: true }).click();
      }
      const dialog = pane.getByRole('dialog', { name: feature, exact: true });
      const ruleName = ar ? 'مخطط قواعد احتساب أعمال السنة' : 'Coursework rules flowchart';
      const ruleTrigger = dialog.getByRole('button', { name: ruleName, exact: true });
      await ruleTrigger.click();
      const ruleDetails = pane.getByRole('dialog', { name: ruleName, exact: true });
      const nodes = ruleDetails.locator('svg g[data-coursework-rule]');
      await nodes.last().waitFor();
      assert.equal(await nodes.count(), 11, 'Mermaid rendered all 11 interactive rule nodes');
      assert.equal(await ruleDetails.locator('svg .coursework-node-shape').count(), 11, 'All rule nodes use the rounded path');
      assert.ok(await ruleDetails.locator('svg path[marker-end^="url(#coursework-chevron-"]').count(), 'The flow uses chevron arrows');
      const info = ruleDetails.locator('[id^="coursework-rule-details-"]');
      if (ar) {
        const ic = nodes.filter({hasText:'BR-10'});
        await ic.evaluate((node) => node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
        await ic.tap();
        await info.getByText(/الحالة تحتاج مراجعة يدوية/).waitFor();
        assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      } else {
        await nodes.filter({hasText:'BR-03'}).hover();
        await info.getByText(/up to 3 marks/).waitFor();
        await pane.mouse.move(0, 0);
        const retry = nodes.filter({hasText:'BR-08'});
        await retry.focus();
        await info.getByText(/boosts and upgrades do not stack/).waitFor();
        await retry.press('Enter');
        await ruleTrigger.focus();
        await info.getByText(/boosts and upgrades do not stack/).waitFor();
      }
      await pane.screenshot({ path: path.join(output, `coursework-rules-${locale}.png`) });
      await ruleTrigger.click();
      await ruleDetails.waitFor({ state: 'hidden' });
      assert.equal(await dialog.getByRole('checkbox').count(), 0, 'The workbook has no activation checkboxes');
      const response = pane.waitForResponse((reply) => reply.url().endsWith('/coursework/preview'));
      await dialog.getByRole('button', {name:ar?'معاينة الحساب':'Preview calculation',exact:true}).click();
      assert.equal((await response).status(), 200);
      try {
        await dialog.getByText(ar?'درجات مقترحة':'Proposed marks', {exact:true}).waitFor();
      } catch (error) {
        throw new Error(`Coursework preview failed to display: ${await dialog.innerText()}`, { cause:error });
      }
      const search=dialog.getByRole('searchbox');
      await search.fill(rows[3000].studentCode);
      await dialog.getByRole('row').filter({hasText:rows[3000].studentCode}).waitFor();
      await dialog.getByRole('row').filter({hasText:rows[0].studentCode}).waitFor({state:'hidden'});
      const ineligible=dialog.getByText(ar?'غير مؤهل للرصد':'Ineligible for entry', {exact:true});
      assert.match(await ineligible.getAttribute('class'), /border-red-500/);
      assert.equal(await dialog.getByRole('button', {name:ar?/حفظ.*درجة كمسودة/:/Save 1 mark as draft/}).isEnabled(), true, 'Filtering keeps the full preview save action');
      await search.fill('');
      await dialog.getByRole('row').filter({hasText:rows[0].studentCode}).waitFor();
      const status=dialog.getByRole('combobox', {name:ar?'فلتر الحالة':'Filter by status'});
      await status.click();
      await pane.getByRole('option', {name:ar?'غير مؤهل للرصد':'Ineligible for entry',exact:true}).click();
      await dialog.getByRole('row').filter({hasText:rows[0].studentCode}).waitFor({state:'hidden'});
      await status.click();
      await pane.getByRole('option', {name:ar?'كل الحالات':'All statuses',exact:true}).click();
      const detailsName=ar?'تفاصيل الاحتساب':'Calculation details';
      const details=dialog.getByRole('button', {name:detailsName,exact:true});
      if (ar) await details.tap();
      else await details.hover();
      const breakdown=pane.getByRole('dialog', {name:detailsName,exact:true});
      await breakdown.getByText(ar?/اتضافت أصغر زيادة/:/smallest allowed boost/).waitFor();
      await breakdown.getByText(ar?/يحتاج (?:10|١٠) درجة/:/needs 10 marks/).waitFor();
      assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await pane.screenshot({ path: path.join(output, `coursework-preview-${locale}.png`) });
      if (!ar) {
        await details.click();
        await pane.mouse.move(0, 0);
        await breakdown.waitFor();
        await pane.keyboard.press('Escape');
        await breakdown.waitFor({state:'hidden'});
        assert.equal(await dialog.isVisible(), true, 'Escape closes the breakdown and keeps the coursework dialog open');
      }
    } finally {
      await pane.close();
    }
  }
}

async function assertCourseworkPreviewWithDisabledComponent(browser) {
  const pane = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await pane.route('**/coursework/settings', (route) =>
      route.fulfill({ json: {
        enabled: true, eligible: false, disabledComponents: ['final'], lowIc: false, version: 1,
      } }),
    );
    await pane.route(/\/coursework\/(preview|runs\/fixture)(\?|$)/, async (route) => {
      const response = await route.fetch();
      const run = await response.json();
      run.counts = { scheme: run.total };
      run.rows = run.rows.map((row) => ({ ...row, calculation: undefined, result: 'scheme' }));
      await route.fulfill({ response, json: run });
    });
    await pane.goto(`${base}/en/admin/control/${ids.coursework}`, {waitUntil:'domcontentloaded',timeout:60000});
    await pane.getByRole('button', { name: 'Automatic coursework calculation', exact: true }).click();
    const dialog = pane.getByRole('dialog');
    await dialog.getByText(/Disabled in the grading scheme: Final/).waitFor();
    await dialog.getByRole('button', { name: 'Preview calculation', exact: true }).click();
    await dialog.getByRole('row').filter({ hasText: rows[0].studentCode }).getByText('Review grading scheme').waitFor();
    assert.equal(await dialog.getByRole('button', { name: /as draft/ }).count(), 0);
  } finally {
    await pane.close();
  }
}

let browser,page;
try {
  browser=await chromium.launch({headless:true});
  if (process.argv.includes('--coursework-rules-only')) {
    await assertCourseworkRulesDiagram(browser);
    await assertCourseworkPreviewWithDisabledComponent(browser);
    console.log('Coursework preview passed with current settings, legacy settings and a disabled component. All 11 Mermaid nodes verified.');
  } else {
  if (!process.argv.includes('--lock-only')) {
    await assertResponsiveSheetActions(browser);
    console.log('Control worksheet actions passed in Arabic and English at mobile and desktop widths.');
  }
  if (!process.argv.includes('--toolbar-only')) {
  await assertAdministrativeLock(browser);
  console.log('Control lock passed: separate sessions, inert blurred grades, scoped unlock, rejected draft restored.');
  if (!process.argv.includes('--lock-only')) {
    await assertPartialWorkflow(browser);
    await assertReturnDestination(browser);
    await assertLiveWorkbook(browser);
    console.log('Live Control status passed: independent edits, shared-cell conflict, sibling revision, and a draft during approval.');
  }
  if (!process.argv.includes('--lock-only')) {
  page=await browser.newPage({viewport:{width:1500,height:950}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  let finishWorkbookLoad;
  const workbookGate = new Promise(resolve => { finishWorkbookLoad = resolve; });
  await page.route('**/workbook', async route => {
    await workbookGate;
    await route.continue();
  }, { times: 1 });
  await page.goto(`${base}/en/admin/control/${ids.midterm}`);
  await page.getByRole('status').getByText('Loading grade workbook…', {exact:true}).waitFor({state:'visible'});
  finishWorkbookLoad();
  const mark=page.getByRole('textbox',{name:'260001 Midterm',exact:true});await mark.waitFor();
  const midtermRate=page.getByRole('group',{name:'Midterm pass rate',exact:true});
  const finalRate=page.getByRole('group',{name:'Final pass rate',exact:true});
  assert.equal(await finalRate.count(),0,'only the selected midterm rate is displayed');
  // Both present marks (18 and 19) pass. Unentered rows do not count.
  await midtermRate.getByText('100.00%',{exact:true}).waitFor();
  await assertPassRateLayout(page, midtermRate);
  const heldRow=page.locator('tbody tr').filter({hasText:'260001'});
  await heldRow.getByRole('cell',{name:'Blocked',exact:true}).waitFor();
  assert.equal(await mark.isDisabled(),true,'financial hold locks grade inputs');
  assert.equal(await heldRow.getByRole('button',{name:'260001 Component status',exact:true}).count(),0,'financial hold displays a read-only status');
  assert.equal(await heldRow.getAttribute('data-tuition-blocked'),'true');
  assert.equal(await page.locator('tbody tr').filter({hasText:'260002'}).getAttribute('data-tuition-blocked'),null);
  assert.ok(await heldRow.locator('td').evaluateAll(cells=>cells.every(cell=>getComputedStyle(cell).backgroundColor!=='rgba(0, 0, 0, 0)')));
  rows[0].tuition={isBlocked:false,status:'paid'};
  rows[1].tuition={isBlocked:true,status:'unpaid'};
  await page.reload();await mark.waitFor();
  assert.equal(await mark.isEnabled(),true,'lifting financial hold restores entry');
  await mark.press('Enter');
  assert.equal(await page.getByRole('textbox',{name:'260003 Midterm',exact:true}).evaluate(el=>document.activeElement===el),true,'Enter skips a tuition-held row');
  await page.getByRole('textbox',{name:'260003 Midterm',exact:true}).press('ArrowUp');
  assert.equal(await mark.evaluate(el=>document.activeElement===el),true,'ArrowUp skips a tuition-held row');
  rows[1].tuition={isBlocked:false,status:'paid'};
  await page.reload();await mark.waitFor();
  assert.equal(await page.getByRole('button',{name:'Export missing marks',exact:true}).count(),0);
  await page.getByRole('button',{name:'Templates',exact:true}).click();
  const templates=page.getByRole('dialog');
  await templates.getByRole('button',{name:'Entry component',exact:true}).click();
  await page.getByRole('option',{name:'final',exact:true}).click();
  const templateDownload=page.waitForEvent('download');await templates.getByRole('button',{name:'Download Excel',exact:true}).click();assert.equal((await templateDownload).suggestedFilename(),'control-CS101-final-workbook.xlsx');
  assert.equal(downloadRequests.at(-1).component,'final');assert.equal(downloadRequests.at(-1).mode,'workbook');
  await templates.getByRole('button',{name:'Download Excel',exact:true,disabled:false}).waitFor();
  await templates.getByRole('progressbar',{name:'Download complete',exact:true}).waitFor();
  assert.equal(await templates.getByRole('progressbar',{name:'Download complete',exact:true}).getAttribute('aria-valuenow'),'100');
  await page.keyboard.press('Escape');
  await templates.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'Control reports',exact:true}).click();
  const reports=page.getByRole('dialog');
  const courseReportDownload=page.waitForEvent('download');await reports.getByRole('button',{name:'Download Excel',exact:true}).click();assert.equal((await courseReportDownload).suggestedFilename(),'control-CS101-course-2026-2027-first.xlsx');
  await reports.getByRole('button',{name:'Download Excel',exact:true,disabled:false}).waitFor();
  await reports.getByRole('button',{name:'Report type',exact:true}).click();
  await page.getByRole('option',{name:'Consolidated report (Round table)',exact:true}).click();
  await reports.getByRole('button',{name:'Level',exact:true}).click();await page.getByRole('option',{name:'Level 2',exact:true}).click();
  const reportDownload=page.waitForEvent('download');await reports.getByRole('button',{name:'Download Excel',exact:true}).click();assert.equal((await reportDownload).suggestedFilename(),'control-round-table-2026-2027-first-2.xlsx');
  assert.equal(downloadRequests.at(-1).type,'round-table');assert.equal(downloadRequests.at(-1).level,'2');assert.equal(downloadRequests.at(-1).semester,'first');
  await reports.getByRole('button',{name:'Download Excel',exact:true,disabled:false}).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('columnheader').count(),9);
  const optionalReason=page.getByRole('textbox',{name:'Reason (optional for exam statuses and excuses)',exact:true});
  assert.equal(await optionalReason.inputValue(),'');
  await page.getByRole('button',{name:'260001 Component status',exact:true}).click();
  const midtermStatusMenu=page.getByRole('listbox');
  const bannedMidterm=midtermStatusMenu.getByRole('option',{name:'Banned',exact:true});
  // Radix mounts its portaled options after the trigger click; count() does not wait.
  await bannedMidterm.waitFor({state:'visible'});
  assert.equal(await bannedMidterm.count(),1);
  assert.equal(await midtermStatusMenu.getByRole('option',{name:'Incomplete',exact:true}).count(),0);
  assert.equal(await midtermStatusMenu.getByRole('option',{name:'Withdrawn',exact:true}).count(),0);
  await midtermStatusMenu.getByRole('option',{name:'Excused',exact:true}).click();
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  assert.equal(rows[0].components.midterm.status,'excused');
  assert.equal(rows[0].components.midterm.score,null);
  await page.getByRole('button',{name:'260001 Component status',exact:true}).click();
  await bannedMidterm.click();
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  await page.getByRole('status').filter({hasText:/All changes saved/}).locator('svg[aria-hidden="true"]').waitFor();
  assert.equal(rows[0].components.midterm.status,'banned');
  assert.equal(rows[0].components.midterm.score,null);
  await midtermRate.getByText('66.67%',{exact:true}).waitFor();
  assert.equal(await optionalReason.inputValue(),'');
  await page.getByRole('button',{name:'260001 Component status',exact:true}).click();
  await page.getByRole('option',{name:'Absent',exact:true}).click();
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  assert.equal(rows[0].components.midterm.status,'absent');
  await midtermRate.getByText('100.00%',{exact:true}).waitFor();
  await mark.fill('');
  assert.equal(await mark.inputValue(), '0', 'deleting the displayed zero does not unset an explicit absence');
  assert.equal(rows[0].components.midterm.status,'absent');
  await page.goto(`${base}/en/admin/control/${ids.final}`);
  await page.getByRole('textbox',{name:'260001 Final',exact:true}).waitFor();
  assert.equal(await midtermRate.count(),0,'midterm rate is hidden on the final tab');
  // A final mark of 30 passes just like 31.
  await finalRate.getByText('100.00%',{exact:true}).waitFor();
  await assertPassRateLayout(page, finalRate);
  for(const state of ['Banned','Incomplete']) {
    await page.getByRole('button',{name:'260001 Component status',exact:true}).click();
    const finalOption = page.getByRole('option',{name:state,exact:true});
    await finalOption.waitFor();
    assert.equal(await page.getByRole('option',{name:'Excused',exact:true}).count(),0);
    await page.getByRole('option',{name:'Withdrawn',exact:true}).waitFor();
    await finalOption.click();
    await page.getByRole('status').getByText(/All changes saved/).waitFor();
    assert.equal(await optionalReason.inputValue(),'');
    assert.equal(rows[0].components.final.status,{Banned:'banned',Incomplete:'incomplete'}[state]);
    assert.equal(rows[0].components.final.score,null);
  }
  await page.goto(`${base}/en/admin/control/${ids.midterm}`);
  await mark.waitFor();
  assert.equal(await page.locator('tbody tr').count(),100);
  await page.getByRole('table').evaluate(table=>table.parentElement.scrollTop=table.parentElement.scrollHeight);
  await page.getByRole('button',{name:'Next',exact:true}).click();
  await page.getByRole('textbox',{name:'260101 Midterm',exact:true}).waitFor();
  await midtermRate.getByText('100.00%',{exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('table').parentElement.scrollTop===0);
  await page.getByRole('table').evaluate(table=>table.parentElement.scrollTop=table.parentElement.scrollHeight);
  await page.getByRole('button',{name:'Previous',exact:true}).click();
  await mark.waitFor();
  await page.waitForFunction(()=>document.querySelector('table').parentElement.scrollTop===0);
  const readsBeforeSave=workbookReads;await mark.fill('17.5');await page.getByRole('status').getByText(/All changes saved/).waitFor();assert.equal(rows[0].components.midterm.score,17.5);await page.waitForLoadState('networkidle');assert.equal(workbookReads,readsBeforeSave,'autosave must patch acknowledged rows instead of downloading the whole roster');
  await midtermRate.getByText('66.67%',{exact:true}).waitFor();
  await mark.fill('19');await page.getByRole('status').getByText(/All changes saved/).waitFor();
  await midtermRate.getByText('100.00%',{exact:true}).waitFor();
  await mark.fill('18');await page.getByRole('status').getByText(/All changes saved/).waitFor();
  await midtermRate.getByText('100.00%',{exact:true}).waitFor();
  assert.equal(workbookReads,readsBeforeSave,'pass rates update from acknowledged saves without refetching the workbook');
  await mark.press('Enter');assert.equal(await page.getByRole('textbox',{name:'260002 Midterm',exact:true}).evaluate(el=>document.activeElement===el),true);
  denySave=true;await mark.fill('16');await page.getByText('Synthetic save failure').waitFor();assert.equal(await mark.inputValue(),'16');await page.getByRole('button',{name:'Toggle fixture editor',exact:true}).click();await page.getByRole('button',{name:'Toggle fixture editor',exact:true}).click();await page.getByText('Your unsaved draft was restored. Review the current marks and scheme, then retry saving.',{exact:true}).waitFor();assert.equal(await mark.inputValue(),'16');denySave=false;
  await page.getByRole('button',{name:'Retry save',exact:true}).click();await page.getByRole('status').getByText(/All changes saved/).waitFor();assert.equal(rows[0].components.midterm.score,16);
  schemeVersion=2;await mark.fill('15');await page.getByRole('button',{name:'Refresh scheme; keep my draft',exact:true}).waitFor();assert.equal(await mark.inputValue(),'15');
  await page.getByRole('button',{name:'Refresh scheme; keep my draft',exact:true}).click();await page.getByRole('button',{name:'Retry save',exact:true}).click();await page.getByRole('status').getByText(/All changes saved/).waitFor();assert.equal(rows[0].components.midterm.score,15);
  const status = page.getByRole('button',{name:'260001 Component status',exact:true});
  const recordedRevision = rows[0].components.midterm.rev;
  await mark.fill('');
  await status.getByText('Not entered',{exact:true}).waitFor();
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  assert.equal(rows[0].components.midterm.score,null);
  assert.equal(rows[0].components.midterm.status,null);
  assert.equal(rows[0].components.midterm.rev,recordedRevision+1);
  await mark.fill('0');
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  assert.equal(rows[0].components.midterm.score,0);
  assert.equal(rows[0].components.midterm.status,'present');
  await mark.fill('15');
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  const beforeClearing = rows[0].components.midterm.rev;
  await status.click();
  await page.getByRole('option',{name:'Not entered',exact:true}).click();
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  assert.equal(await mark.inputValue(), '');
  assert.equal(await status.innerText(), 'Not entered');
  assert.equal(rows[0].components.midterm.status, null);
  assert.equal(rows[0].components.midterm.score, null);
  assert.equal(rows[0].components.midterm.rev, beforeClearing + 1);
  await page.getByRole('button',{name:'Undo last save',exact:true}).click();
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  assert.equal(rows[0].components.midterm.score,15);
  await page.getByRole('button',{name:'Coursework',exact:true}).click();await page.waitForURL(`**/${ids.coursework}`);
  assert.equal(await midtermRate.count()+await finalRate.count(),0,'exam pass rates are hidden on coursework');
  const coursework = page.getByRole('textbox',{name:'260001 Coursework',exact:true});
  await coursework.waitFor();
  assert.equal(await status.count(),0, 'coursework has no exam-status control');
  assert.equal(await page.getByRole('columnheader',{name:/Attendance contribution|Quiz contribution/}).count(),0);
  await coursework.fill('17');
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  assert.equal(rows[0].components.coursework.score,17);
  await coursework.press('Enter');
  const nextCoursework = page.getByRole('textbox',{name:'260002 Coursework',exact:true});
  assert.equal(await nextCoursework.evaluate(el=>el===document.activeElement),true);
  await coursework.fill('');
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  assert.equal(rows[0].components.coursework.score,null);
  await page.getByRole('button',{name:'Undo last save',exact:true}).click();
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  assert.equal(rows[0].components.coursework.score,17);
  checkpoints.set('coursework', {
    studentId: rows[149].studentId, field: 'attendance', sort: 'code',
    descending: false, filter: 'all', onlyMissing: false, search: '',
  });
  await page.reload();
  const resumedCoursework = page.getByRole('textbox',{name:'260150 Coursework',exact:true});
  await resumedCoursework.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '260150 Coursework');
  checkpoints.delete('coursework');
  numericFaculty = true;
  for (const component of ['midterm','final']) {
    const originalGrade = rows[0].components[component];
    const originalAbsence = rows[2].components[component];
    delete rows[0].components[component];
    rows[1].tuition = {isBlocked:true,status:'unpaid'};
    rows[2].components[component] = {studentId:rows[2].studentId,score:null,status:'absent',rev:1,isPublished:false};
    await page.goto(base + '/en/admin/control/' + ids[component]);
    const facultyMark = page.getByRole('textbox',{name:'260001 ' + (component === 'midterm' ? 'Midterm' : 'Final'),exact:true});
    await facultyMark.waitFor();
    const rate = component === 'midterm' ? midtermRate : finalRate;
    await rate.waitFor();
    await page.getByText('Present:',{exact:true}).waitFor();
    await page.getByText('Banned:',{exact:true}).waitFor();
    await page.getByText('Absent:',{exact:true}).waitFor();
    assert.equal(await rate.getByRole('button',{name:'Edit pass mark threshold',exact:true}).count(),0);
    await page.getByRole('columnheader',{name:/Component status/}).waitFor();
    assert.equal(await status.count(),0);
    const facultyRow = page.getByRole('row').filter({hasText:'260001'});
    await facultyRow.getByRole('cell',{name:'Not entered',exact:true}).waitFor();
    await page.getByRole('row').filter({hasText:'260002'}).getByRole('cell',{name:'Blocked',exact:true}).waitFor();
    await page.getByRole('row').filter({hasText:'260003'}).getByRole('cell',{name:'Absent',exact:true}).waitFor();
    assert.equal(await page.getByRole('textbox',{name:'260003 ' + (component === 'midterm' ? 'Midterm' : 'Final'),exact:true}).inputValue(),'');
    const enteredMarks = rows.map((row) => row.components[component]);
    const total = enteredMarks.filter((mark) => mark?.status === 'present' || mark?.status === 'banned').length;
    const passed = enteredMarks.filter((mark) => mark?.status === 'present' && mark.score >= (component === 'midterm' ? 18 : 30)).length;
    await facultyMark.fill('0');
    await rate.getByText(`(${passed}/${total + 1})`,{exact:true}).waitFor();
    await facultyRow.getByRole('cell',{name:'Present',exact:true}).waitFor();
    await page.getByRole('status').getByText(/All changes saved/).waitFor();
    assert.equal(rows[0].components[component].score,0);
    await facultyMark.fill('');
    await rate.getByText(`(${passed}/${total})`,{exact:true}).waitFor();
    await facultyRow.getByRole('cell',{name:'Not entered',exact:true}).waitFor();
    await page.getByRole('status').getByText(/All changes saved/).waitFor();
    assert.equal(rows[0].components[component].score,null);
    if (originalGrade) rows[0].components[component] = originalGrade;
    else delete rows[0].components[component];
    if (originalAbsence) rows[2].components[component] = originalAbsence;
    else delete rows[2].components[component];
    rows[1].tuition = {isBlocked:false,status:'paid'};
  }
  numericFaculty = false;
  await page.goto(base + '/en/admin/control/' + ids.coursework);
  await coursework.waitFor();
  await page.getByRole('button',{name:'Toggle fixture editor',exact:true}).evaluate(el=>{el.style.display='none';});
  await page.screenshot({path:path.join(output,'english-workbook.png'),fullPage:true});
  rows[0].tuition={isBlocked:true,status:'unpaid'};
  await page.goto(`${base}/ar/admin/control/${ids.midterm}`);await page.getByRole('textbox',{name:'260001 الميدتيرم',exact:true}).waitFor();
  assert.equal(await page.locator('html').getAttribute('dir'),'rtl');await page.getByText('محجوب',{exact:true}).waitFor();await page.getByRole('button',{name:'Toggle fixture editor',exact:true}).evaluate(el=>{el.style.display='none';});await page.screenshot({path:path.join(output,'arabic-workbook.png'),fullPage:true});
  const messages=JSON.parse(await fs.readFile(path.join(web,'src/messages/ar.json'),'utf8')).control;
  const arabicRate=page.getByRole('group',{name:'نسبة نجاح '+messages.midterm,exact:true});
  await assertPassRateLayout(page, arabicRate);
  await page.getByRole('button',{name:messages.SUBMIT,exact:true}).click();
  const arabicReview=page.getByRole('dialog');
  await arabicReview.getByText('مراجعة الكشف قبل المتابعة',{exact:true}).waitFor();
  await arabicReview.getByText(messages.reviewExplanation,{exact:true}).waitFor();
  assert.doesNotMatch(await arabicReview.innerText(),/\?{2,}|\uFFFD/,'Arabic review text must not contain corrupted characters');
  await page.screenshot({path:path.join(output,'arabic-review-dialog.png'),fullPage:true});
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'نماذج',exact:true}).click();
  await page.getByRole('heading',{name:'نماذج الرصد',exact:true}).waitFor();
  await page.screenshot({path:path.join(output,'arabic-templates.png'),fullPage:true});
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:390,height:844});
  const tools = page.getByRole('button',{name:'أدوات الصفحة',exact:true});
  await tools.press('Enter');
  await page.getByRole('menuitem',{name:'تقرير الكنترول',exact:true}).click();
  await page.getByRole('heading',{name:'تقرير الكنترول',exact:true}).waitFor();
  await page.screenshot({path:path.join(output,'arabic-reports-mobile.png'),fullPage:true});
  const reportAction=await page.getByRole('dialog').getByRole('button',{name:'تنزيل Excel',exact:true}).boundingBox();
  assert.ok(reportAction && reportAction.y+reportAction.height<=844,'report download stays accessible on mobile');
  await page.keyboard.press('Escape');await page.setViewportSize({width:1500,height:950});
  await page.getByRole('textbox',{name:messages.search,exact:true}).fill('263001');
  await page.getByRole('textbox',{name:'263001 '+messages.midterm,exact:true}).waitFor();
  assert.equal(await page.locator('tbody tr').count(),1);
  const arabicPercent = await page.evaluate(() => new Intl.NumberFormat('ar', {
    style:'percent', minimumFractionDigits:2, maximumFractionDigits:2,
  }).format(2/3));
  await arabicRate.getByText(arabicPercent,{exact:true}).waitFor();
  await page.getByRole('textbox',{name:messages.search,exact:true}).fill('');
  await page.setViewportSize({width:390,height:844});
  await assertPassRateLayout(page, arabicRate);
  for (const width of [320, 360, 390, 430, 768]) {
    await page.setViewportSize({width,height:844});
    const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(pageWidth <= width + 1, `Workbook fits the page at ${width}px (actual width: ${pageWidth}px)`);
  }
  await page.setViewportSize({width:320,height:844});
  const grid = page.locator('[data-control-workbook-viewport]');
  const scroll = await grid.evaluate((node) => {
    node.scrollLeft = -(node.scrollWidth - node.clientWidth);
    const frame = node.getBoundingClientRect();
    const identity = node.querySelector('tbody [data-workbook-identity="name"]').getBoundingClientRect();
    const result = { moved: node.scrollLeft < 0, pinned: identity.left >= frame.left && identity.right <= frame.right };
    node.scrollLeft = 0;
    return result;
  });
  assert.deepEqual(scroll, { moved:true, pinned:true }, 'The grade grid scrolls internally and keeps the student name visible');
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:path.join(output,'arabic-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1280,height:900});
  for(const row of rows)if(!row.components.midterm)row.components.midterm={studentId:row.studentId,score:10,status:'present',rev:1,isPublished:false};
  rows[1].tuition={isBlocked:true,status:'unpaid'};
  rows[0].tuition={isBlocked:false,status:'paid'};
  delete rows[1].components.midterm;
  delete rows[2].components.midterm;
  await page.goto(`${base}/en/admin/control/${ids.midterm}`);
  const freshMark=page.getByRole('textbox',{name:'260001 Midterm',exact:true});
  await freshMark.fill('14.5');await page.getByRole('status').getByText(/All changes saved/).waitFor();
  await page.getByRole('button',{name:'Submit for review',exact:true}).click();
  const workflowDialog=page.getByRole('dialog');
  assert.doesNotMatch(await workflowDialog.innerText(),/\?{2,}|\uFFFD/,'English review text must not contain corrupted characters');
  await workflowDialog.getByText('There are 2 students without marks.',{exact:false}).waitFor();
  assert.equal(await workflowDialog.getByRole('textbox').count(),0,'workflow does not ask for reasons');
  assert.equal(await workflowDialog.getByRole('button',{name:'Confirm',exact:true}).isEnabled(),true,'explicit confirmation permits blank entries without a reason');
  const reviewResponse=page.waitForResponse(response=>response.url().endsWith('/review')&&response.request().method()==='POST');
  await workflowDialog.getByRole('button',{name:'Confirm',exact:true}).click();
  assert.equal((await reviewResponse).status(),200);
  await page.waitForLoadState('networkidle');
  assert.equal(states.midterm.workflowState,'IN_REVIEW');
  assert.equal(await freshMark.getAttribute('readonly'),'');
  assert.equal(await page.getByRole('button',{name:'Approve sheet',exact:true}).count(),0);
  reviewEditor=true;
  await page.reload();
  const controlMark=page.getByRole('textbox',{name:'260001 Midterm',exact:true});
  await controlMark.waitFor();
  await controlMark.fill('16');
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  assert.equal(rows[0].components.midterm.score,16);
  await page.getByRole('button',{name:'Send for approval',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Confirm',exact:true}).click();
  await page.getByRole('status').getByText(/Awaiting approval/).waitFor();
  assert.equal(states.midterm.workflowState,'PENDING_APPROVAL');
  assert.equal(await controlMark.getAttribute('readonly'),'');
  await page.getByRole('button',{name:'Approve sheet',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Confirm',exact:true}).click();
  await page.getByRole('status').getByText(/Approved/).waitFor();
  assert.equal(states.midterm.workflowState,'APPROVED');
  assert.equal(await page.evaluate(()=>window.__serverNavigations||0),0,'client grid filters must not trigger server navigations');assert.deepEqual(errors,[]);assert.ok(writes>=3);
  assert.equal(await page.getByRole('button',{name:'Grace marks',exact:true}).count(),0,'permission required to display grace action');
  graceAllowed=true;states.midterm.workflowState='IN_REVIEW';
  [0,1,18].forEach((score,i)=>{rows[i].tuition={isBlocked:false,status:'paid'};rows[i].components.midterm={studentId:rows[i].studentId,score,status:'present',rev:1,isPublished:false};});
  await page.goto(`${base}/en/admin/control/${ids.final}`);
  await page.getByRole('textbox',{name:'260001 Final',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Grace marks',exact:true}).count(),0,'grace never appears on finals');
  await page.goto(`${base}/en/admin/control/${ids.midterm}`);
  await page.getByRole('button',{name:'Grace marks',exact:true}).click();
  const grace=page.getByRole('dialog');
  await grace.getByRole('spinbutton',{name:'Grace marks',exact:true}).fill('5');
  await grace.getByRole('button',{name:'Preview grace marks',exact:true}).click();
  await grace.getByText('Capped at maximum',{exact:true}).waitFor();
  assert.equal(await grace.getByRole('row').count(),4);
  await grace.getByRole('button',{name:'Confirm grace marks',exact:true}).click();
  await grace.getByText('Grace marks applied and recorded in the audit log.',{exact:true}).waitFor();
  await grace.getByRole('button',{name:'Close grace marks',exact:true}).click();
  await page.getByRole('button',{name:'Grace marks (+5)',exact:true}).click();
  await grace.getByRole('button',{name:/Reset to original \(0\)/}).click();
  await grace.getByRole('button',{name:'Preview reset to original',exact:true}).click();
  await grace.getByRole('button',{name:'Confirm reset to original grades',exact:true}).click();
  await grace.getByText('Grace marks reset and original grades restored in the audit log.',{exact:true}).waitFor();
  await grace.getByRole('button',{name:'Close grace marks',exact:true}).click();
  await page.getByRole('button',{name:'Grace marks',exact:true}).waitFor();
  checkpointEnabled=true;
  states.midterm.workflowState='DRAFT';
  const sheetUrl=`${base}/en/admin/control/${ids.midterm}`;
  await page.goto(sheetUrl);
  await page.getByRole('button',{name:'Next',exact:true}).click();
  const checkpointResponse=page.waitForResponse(response=>response.url().endsWith('/checkpoint')&&response.request().method()==='PUT'&&response.ok());
  await page.getByRole('textbox',{name:'260150 Midterm',exact:true}).focus();
  await checkpointResponse;
  assert.equal(checkpoints.get('midterm').studentId,rows[149].studentId);
  // Change the row's position while retaining the same student identity.
  rows[149].studentCode='999999';
  await page.close();
  page=await browser.newPage({viewport:{width:1500,height:950}});
  await page.goto(sheetUrl);
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='999999 Midterm');
  assert.equal(new URL(page.url()).searchParams.get('page'),'31');
  const resetResponse=page.waitForResponse(response=>response.url().endsWith('/checkpoint')&&response.request().method()==='PUT'&&response.ok());
  const gradeWritesBeforeReset=writes;
  await page.getByRole('button',{name:'Start from first page',exact:true}).click();
  await resetResponse;
  assert.equal(checkpoints.get('midterm').studentId,null);
  assert.equal(writes,gradeWritesBeforeReset);
  await page.goto(sheetUrl);
  await page.getByRole('textbox',{name:'260001 Midterm',exact:true}).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('page'),null);
  const activeMidtermRate=page.getByRole('group',{name:'Midterm pass rate',exact:true});
  await activeMidtermRate.getByRole('button',{name:'Edit pass mark threshold',exact:true}).click();
  const thresholdDialog=page.getByRole('dialog');
  await thresholdDialog.getByRole('spinbutton').fill('10');
  const thresholdResponse=page.waitForResponse(response=>response.url().endsWith('/pass-threshold')&&response.request().method()==='PATCH');
  await thresholdDialog.getByRole('button',{name:'Save Threshold',exact:true}).click();
  assert.equal((await thresholdResponse).status(),200);
  assert.equal(states.midterm.passThreshold,10);
  await thresholdDialog.waitFor({state:'hidden'});
  await activeMidtermRate.waitFor({state:'visible'});
  checkpointEnabled = false;
  bulkSpecialStatesAllowed = false;
  rows[0].tuition = {isBlocked:false,status:'paid'};
  rows[1].tuition = {isBlocked:true,status:'unpaid'};
  rows[0].components.midterm = {...rows[0].components.midterm, status:'present', score:15};
  rows[1].components.midterm = {...rows[1].components.midterm, status:'present', score:12};
  delete rows[2].components.midterm;
  await page.goto(sheetUrl);
  const checkbox = (code) => page.getByRole('row').filter({hasText:code}).getByRole('checkbox');
  for (const code of ['260003', '260001', '260002']) await checkbox(code).check();
  const bulkToolbar = page.getByRole('group', {name:'Selected student actions'});
  const changeStatus = bulkToolbar.getByRole('button', {name:'Change selected midterm statuses'});
  await bulkToolbar.waitFor();
  assert.equal(await changeStatus.count(),0,'users without status permission see no bulk status control');
  bulkSpecialStatesAllowed = true;
  await page.goto(sheetUrl);
  for (const code of ['260003', '260001', '260002']) await checkbox(code).check();
  await changeStatus.click();
  await page.getByRole('menuitem', {name:'Absent', exact:true}).click();
  const bulkDialog = page.getByRole('dialog', {name:'Change selected midterm statuses'});
  await bulkDialog.getByText('To update: 2 · Skipped: 1', {exact:true}).waitFor();
  await bulkDialog.getByText('Existing marks to remove: 1', {exact:true}).waitFor();
  const beforeCancel = writes;
  await bulkDialog.getByRole('button', {name:'Cancel', exact:true}).click();
  assert.equal(writes, beforeCancel);
  await changeStatus.click();
  await page.getByRole('menuitem', {name:'Present', exact:true}).click();
  await bulkDialog.getByText('To update: 0 · Skipped: 3', {exact:true}).waitFor();
  assert.equal(await bulkDialog.getByRole('button', {name:'Confirm', exact:true}).isDisabled(), true);
  await bulkDialog.getByRole('button', {name:'Cancel', exact:true}).click();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await bulkToolbar.getByRole('button', {name:'Copy selected', exact:true}).click();
  const copiedRows = await page.evaluate(async () => (await navigator.clipboard.readText()).split(/\r?\n/));
  assert.deepEqual(copiedRows, ['260001\t15', '260002\t12', '260003\t']);
  await bulkToolbar.getByRole('button', {name:'Fill from first selected row', exact:true}).click();
  const fillDialog = page.getByRole('dialog', {name:'Fill from first selected row'});
  await fillDialog.getByText('To update: 1 · Skipped: 1', {exact:true}).waitFor();
  await fillDialog.getByRole('button', {name:'Confirm', exact:true}).click();
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  assert.equal(rows[2].components.midterm.score, 15);
  await changeStatus.click();
  await page.getByRole('menuitem', {name:'Absent', exact:true}).click();
  await bulkDialog.getByRole('button', {name:'Confirm', exact:true}).click();
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  assert.equal(rows[0].components.midterm.status, 'absent');
  assert.equal(rows[0].components.midterm.score, null);
  assert.equal(rows[2].components.midterm.status, 'absent');
  assert.equal(rows[1].components.midterm.score, 12);
  const clear = bulkToolbar.getByRole('button', {name:'Clear marks', exact:true});
  await clear.click();
  const clearDialog = page.getByRole('dialog', {name:'Clear marks'});
  await clearDialog.getByRole('button', {name:'Confirm', exact:true}).click();
  await page.getByRole('status').getByText(/All changes saved/).waitFor();
  assert.equal(rows[0].components.midterm.status, null);
  assert.equal(rows[2].components.midterm.status, null);
  assert.equal(rows[1].components.midterm.score, 12);
  const selectAll = page.getByRole('checkbox', {name:'Select visible students', exact:true});
  await selectAll.uncheck();
  await selectAll.check();
  assert.equal(await page.locator('tbody [role=checkbox][aria-checked=true]').count(), 100);
  await page.getByRole('button', {name:'Next', exact:true}).click();
  await bulkToolbar.waitFor({state:'hidden'});
  await page.setViewportSize({width:390,height:844});
  await page.goto(`${base}/ar/admin/control/${ids.midterm}`);
  await checkbox('260001').check();
  const arabicBulk = page.getByRole('group', {name:'إجراءات الطلاب المحددين'});
  const arabicChangeStatus = arabicBulk.getByRole('button', {name:'تغيير حالة الميدترم للمحددين'});
  assert.equal(await arabicChangeStatus.innerText(), '');
  await arabicChangeStatus.click();
  await page.getByRole('menuitem', {name:'غائب', exact:true}).waitFor();
  await assertBulkSheetSubmission(browser);
  await assertCourseworkRulesDiagram(browser);
  console.log('Control browser acceptance passed: 3001-student paginated/searchable bilingual real grid, all grade columns, autosave/retry, keyboard navigation, single-mark coursework, desktop/mobile screenshots. API persistence is covered separately.');
  }
  }
  }
} catch(error) { if(page) await page.screenshot({path:path.join(output,'failure.png'),fullPage:true});throw error; }
finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
