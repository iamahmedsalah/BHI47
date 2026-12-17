import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Real controls and styles with the production API envelope. Mongo transactions
// and academic effects are exercised separately by the Control integration suite.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const web = path.join(root, 'apps/web');
const output = path.join(root, 'outputs/control-release-browser');
const requireWeb = createRequire(path.join(web, 'package.json'));
const requireApi = createRequire(path.join(root, 'apps/api/package.json'));
const { webpack } = requireWeb('next/dist/compiled/webpack/webpack');
const { chromium } = requireApi('playwright');
const messages = Object.fromEntries(await Promise.all(['ar','en'].map(async locale=>[locale,JSON.parse(await fs.readFile(path.join(web,`src/messages/${locale}.json`),'utf8'))])));
await fs.mkdir(output,{recursive:true});
const write = (name, value) => fs.writeFile(path.join(output,name),value);
await write('loader.cjs',`const ts=require(${JSON.stringify(requireWeb.resolve('typescript'))});module.exports=function(source){return ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText};`);
await write('auth.ts',`
const publisher = ['grades.publish', 'control.access', 'control.sheets.view'];
const visibility = ['grades.visibility.manage', 'control.scope.all'];
const permissionsByRole = {
  publisher,
  visibility,
  editor: ['grades.write'],
  'scoped-visibility': ['grades.visibility.manage'],
  'results-manager': [...publisher, ...visibility, 'grades.read'],
};
export const useAuth = () => {
  const role = new URLSearchParams(location.search).get('role');
  return { user: { _id: 'fixture-admin', role: role ? 'staff' : 'admin', permissions: permissionsByRole[role] ?? [] } };
};
`);
// Render the real panel outside Next while retaining observable navigation.
await write('navigation.ts',`window.__controlNavigations=[];const router={push:url=>window.__controlNavigations.push(url)};export const useSearchParams=()=>new URLSearchParams(location.search);export const useRouter=()=>router;export const useParams=()=>({locale:location.pathname.includes('/ar/')?'ar':'en'});`);
const local = relative => path.join(web, relative).replaceAll('\\', '/');
await write('api.ts', `
  export { getApiErrorDetails, getApiErrorMessage } from ${JSON.stringify(local('src/lib/api.ts'))};

  async function call(method, url, body, signal) {
    const response = await fetch(url, {
      method,
      signal,
      ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const envelope = await response.json();
    if (!response.ok) {
      throw Object.assign(new Error(envelope.message), {
        isAxiosError: true,
        response: { status: response.status, data: { statusCode: response.status, ...envelope } },
      });
    }
    return envelope;
  }

  export default {
    get: (url, config) => call('GET', url, undefined, config?.signal),
    post: (url, body) => call('POST', url, body),
    patch: (url, body) => call('PATCH', url, body),
  };
`);
await write('entry.tsx',`import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{QueryClient,QueryClientProvider}from'@tanstack/react-query';import{NextIntlClientProvider}from'next-intl';import{Toaster}from'sonner';import{GradeFormDialog}from'${local('src/features/grades/components/grade-form-dialog.tsx')}';import{ControlReleasePanel}from'${local('src/features/grades/components/control-release-panel.tsx')}';import{GradesPublishingModal}from'${local('src/features/grades/components/grades-publishing-modal.tsx')}';import Results from '${local('src/app/[locale]/dashboard/results/page.tsx')}';import ar from'${local('src/messages/ar.json')}';import en from'${local('src/messages/en.json')}';const locale=location.pathname.includes('/ar/')?'ar':'en';const view=new URLSearchParams(location.search).get('view');document.documentElement.dir=locale==='ar'?'rtl':'ltr';const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});function VisibilityFixture(){const [open,setOpen]=useState(true);return <><button onClick={()=>setOpen(true)}>Reopen visibility settings</button><ControlReleasePanel locale={locale}/><GradesPublishingModal open={open} onOpenChange={setOpen} isAr={locale==='ar'}/></>;}createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale={locale} messages={locale==='ar'?ar:en} timeZone="Africa/Cairo"><QueryClientProvider client={client}><main className="max-w-6xl mx-auto p-6"><span data-testid="fixture-ready"/>{view==='form'?<GradeFormDialog open onOpenChange={()=>{}} isEditing courses={[]} onSubmit={async()=>{}} isSubmitting={false}/>:view==='visibility'?<VisibilityFixture/>:view==='student'?<Results/>:<ControlReleasePanel locale={locale}/>}</main><Toaster/></QueryClientProvider></NextIntlClientProvider>);`);
await new Promise((resolve,reject)=>webpack({mode:'development',devtool:false,context:web,entry:path.join(output,'entry.tsx'),plugins:[new webpack.DefinePlugin({'process.env.NEXT_PUBLIC_API_URL':JSON.stringify('/api')})],output:{path:output,filename:'app.js',publicPath:'/'},module:{rules:[{test:/\.tsx?$/,exclude:/node_modules/,use:path.join(output,'loader.cjs')}]},resolve:{extensions:['.tsx','.ts','.js','.jsx'],modules:[path.join(web,'node_modules'),'node_modules'],alias:{'next/navigation':path.join(output,'navigation.ts'),'@/lib/api':path.join(output,'api.ts'),'@/providers/auth-provider':path.join(output,'auth.ts'),'@':path.join(web,'src')}}},(error,stats)=>error||stats.hasErrors()?reject(error||new Error(stats.toString({all:false,errors:true}))):resolve()));
const css=await requireWeb('postcss')([requireWeb('@tailwindcss/postcss')({base:web})]).process(await fs.readFile(path.join(web,'src/app/globals.css'),'utf8'),{from:path.join(web,'src/app/globals.css')});
await write('styles.css',css.css);
const courseId='100000000000000000000001';
const sheetId='200000000000000000000001';
const batchCourses=Array.from({length:5},(_,index)=>({
  courseId:`10000000000000000000000${index+2}`,sheetId:`20000000000000000000000${index+2}`,
  code:`SYNTH${102+index}`,level:'2',name:`Batch course ${index+1}`,nameAr:`مقرر الدفعة ${index+1}`,
}));
const primary={courseId,sheetId,code:'SYNTH101',level:'1',name:'Synthetic course',nameAr:'SYNTH101'};
const catalog=[primary,...batchCourses];
const publishedBatch=new Set();
const activationTime='2026-12-09T12:00:00Z';
let lastApproved=false;
let policy={version:0,rules:{passPercentage:50,finalMinimumPercentage:0,retake:'latest'}};
let activations=0, withdrawals=0, resets=0, resetConflict=true, active=false, stale=true;
let publishedPreviewWindowOpen=true;
let policyReads=0, historyReads=0, historyUnavailable=true;
let settings={gradesSystemOpen:false,gradesLevelBasis:'student',gradesOpenAt:'2026-11-13T08:00:00Z',gradesCloseAt:'2026-11-14T08:00:00Z',gradesPublishedLevels:['1'],gradesPublishedExamTypes:['final'],gradesVisibilityRules:[]};
const visibilityWrites=[];
let studentCloseAt;
let studentResultsRevision = 0;
let studentResultsReads = 0;
let enabledStudentTypes;
let absentComponent='midterm';
let course111=false, course111Status='present', tuitionBlocked=false, resultMode='midterm';
let emptyResults=false, missingFinal=false, zeroRecorded=false, publishedHistory=false, mixedTerms=false;
let mobileMidtermGrade;
const mobileCourseName={en:'Logistics, Procurement and International Supply Chain Management',ar:'إدارة اللوجستيات والمشتريات وسلاسل الإمداد الدولية'};
function studentResultsStatus() {
  const ended = Date.now() >= Date.parse(studentCloseAt);
  return {
    visibleExamTypes: enabledStudentTypes,
    isOpen: !tuitionBlocked && !ended,
    visibilityVersion: `${studentResultsRevision}:${tuitionBlocked}`,
    closeAt: studentCloseAt,
    reason: ended ? 'ended' : tuitionBlocked ? 'tuition_blocked' : undefined,
    studentLevel: course111 ? '3' : '1',
    isLevelPublished: !course111,
  };
}

function studentResults() {
  if (emptyResults) return [];
  if(course111 && resultMode!=='midterm'){
    const common={courseCode:'111',courseName:'Synthetic course 111',courseNameEn:'Synthetic course 111',academicYear:'2026-2027',semester:'first',academicLevel:'1',isPublished:true};
    const final={...common,_id:'final-111',examType:'final',grade:course111Status==='present'?48:0,maxGrade:60,status:course111Status,officialResult:{official:course111Status!=='incomplete',total:course111Status==='present'?80:32,totalMax:100,passed:course111Status==='present',percentage:course111Status==='present'?80:32,gradePoints:course111Status==='present'?3.3:0,letterGrade:course111Status==='banned'?'FX':course111Status==='incomplete'?'IC':course111Status==='present'?'B+':'F'}};
    if(missingFinal){final.grade=null;final.officialResult={...final.officialResult,total:null,percentage:null,gradePoints:null};}
    if(zeroRecorded){final.grade=0;final.officialResult={...final.officialResult,total:0,percentage:0,passed:false,gradePoints:0,letterGrade:'F'};}
    if(publishedHistory)final.historicalImport=true;
    const marks=resultMode==='both'?[{...common,_id:'midterm-111',examType:'midterm',grade:15,maxGrade:20,status:'present'},final]:[final];
    if(mixedTerms)marks.push({...common,_id:'new-midterm',courseCode:'NEW101',academicYear:'2027-2028',examType:'midterm',grade:10,maxGrade:20,status:'present'});
    return marks;
  }
  if(course111){
    const common={examType:'midterm',maxGrade:20,academicYear:'2026-2027',semester:'first',academicLevel:'1',isPublished:true};
    const mobileSample=mobileMidtermGrade!==undefined;
    const marks=[{...common,_id:'course111-midterm',courseCode:'111',courseName:'Synthetic course 111',courseNameAr:mobileSample?mobileCourseName.ar:'مقرر تجريبي 111',courseNameEn:mobileSample?mobileCourseName.en:'Synthetic course 111',grade:course111Status==='present'?(mobileSample?mobileMidtermGrade:5):0,status:course111Status}];
    if(mobileSample){
      for(const [code,name,nameAr,grade] of [
        ['112','Principles of Microeconomics','مبادئ الاقتصاد الجزئي',14],
        ['113','Cost Accounting','مبادئ محاسبة التكاليف',12],
        ['114','Principles of Marketing','مبادئ التسويق',16],
        ['115','Commercial Law','القانون التجاري',10],
      ])marks.push({...common,_id:`course${code}-midterm`,courseCode:code,courseName:name,courseNameEn:name,courseNameAr:nameAr,grade,status:'present'});
    }
    return marks;
  }
  return [{_id:'synthetic-midterm',courseCode:'SYNTH101',courseName:'Synthetic course',courseNameEn:'Synthetic course',courseNameAr:'Synthetic course',examType:'midterm',grade:absentComponent==='midterm'?0:15,maxGrade:20,status:absentComponent==='midterm'?'absent':'present',academicYear:'2026-2027',semester:'first',academicLevel:'1',isPublished:true},{_id:'synthetic-final',courseCode:'SYNTH101',courseName:'Synthetic course',examType:'final',grade:absentComponent==='final'?0:55,maxGrade:60,status:absentComponent==='final'?'absent':'present',academicYear:'2026-2027',semester:'first',academicLevel:'1',isPublished:true}];
}

const server=http.createServer(async(req,res)=>{
  try {
    const url=new URL(req.url,'http://localhost');
    const send=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(status===200?{success:true,data,timestamp:new Date().toISOString()}:data));};
    if (url.pathname === '/students/me/results-window') return send(studentResultsStatus());
    if (url.pathname === '/students/me/results-page') {
      studentResultsReads++;
      const status = studentResultsStatus();
      return send({
        status,
        results: status.isOpen ? studentResults() : [],
        academic: status.isOpen ? {
          level: status.studentLevel,
          gpa: publishedHistory ? 2.5 : 0,
          completedCreditHours: publishedHistory ? 3 : 0,
          academicWarnings: 2,
        } : null,
      });
    }
    if(url.pathname==='/admin/academic-years/options')return send({items:['2026-2027','2025-2026'],currentYear:'2026-2027',currentSemester:'first'});
    if(url.pathname==='/admin/control/courses')return send({items:catalog.map(course=>({
      ...course,rosterCount:1,components:['coursework','midterm','final'].map(key=>({key,sheetId:course.sheetId,
        slug:`${course.code.toLowerCase()}-${key}`,workflowState:course.code==='SYNTH106'&&!lastApproved?'DRAFT':'APPROVED',
        releaseActive:key==='final'&&(course===primary?active:publishedBatch.has(course.courseId)),entered:1,
      })),
    }))});
    if(url.pathname.startsWith('/admin/grades/')){
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):{};
      if(url.pathname.endsWith('/control-course/reset')){assert.equal(body.courseCode,'SYNTH101');assert.equal(body.confirmation,'SYNTH101');assert.equal(body.academicYear,'2026-2027');assert.equal(body.semester,'first');assert.equal(body.reason,'Synthetic cleanup');if(resetConflict){resetConflict=false;return send({code:'CONTROL_RESET_BUSY',message:'Reset processing is busy. Retry shortly.'},409);}resets++;active=false;return send({cleared:3});}
      if(url.pathname.endsWith('/settings')){if(req.method==='PATCH'){visibilityWrites.push(body);settings={...settings,...body};}return send(settings);}
      if(url.pathname.includes('/control-policy/')){if(req.method==='PATCH'){policy={version:policy.version+1,rules:{passPercentage:body.passPercentage,finalMinimumPercentage:body.finalMinimumPercentage,retake:body.retake}};}else{policyReads++;}return send(policy);}
      if(url.pathname.endsWith('/release-preview')){
        const selected=body.courseIds.map(id=>catalog.find(course=>course.courseId===id));
        assert.ok(selected.every(Boolean));
        const blocked=selected.filter(course=>course.code==='SYNTH106'&&!lastApproved);
        const ready=selected.filter(course=>!blocked.includes(course));
        return send({sheets:ready.map(course=>{
          const isActive=course===primary?active:publishedBatch.has(course.courseId);
          const wasWithdrawn=course===primary&&!active&&withdrawals>0;
          const state=isActive?'unchanged':wasWithdrawn?'withdrawn':'first';
          return {
            courseId:course.courseId,sheetId:course.sheetId,courseCode:course.code,component:body.examType,students:1,
            publication:{
              state,baseline:isActive?'active:release-1':wasWithdrawn?'withdrawn:release-1':'none',
              previous:isActive||wasWithdrawn?{id:'release-1'}:null,
              lastActivatedAt:isActive||wasWithdrawn?activationTime:null,
              changes:{added:state==='first'?1:0,changed:0,removed:0},
            },
          };
        }),blocked:blocked.map(course=>({courseId:course.courseId,courseCode:course.code,reason:'unapproved'})),
        releaseDigests:Object.fromEntries(ready.map(course=>[course.sheetId,stale?'old-digest':'new-digest']))});
      }
      if(url.pathname.endsWith('/release-preview/student')){
        const readyIds=body.courseIds;
        assert.ok(readyIds.length>0);
        if(readyIds.includes(courseId)) assert.equal(body.releaseDigests[sheetId],'new-digest');
        else assert.deepEqual(readyIds,batchCourses.slice(0,4).map(course=>course.courseId));
        if(body.studentCode!=='260001')return send({message:'Student is not in this release'},404);
        return send({student:{name:'Synthetic Student',nameAr:'طالب تجريبي',code:'260001'},status:{isOpen:true,studentLevel:'1',isLevelPublished:true},
          simulatedWindow:true,academic:{level:'1',gpa:3.3,completedCreditHours:3},grades:[
            {_id:'preview-final',courseCode:'SYNTH101',courseName:'Synthetic course',examType:'final',grade:48,maxGrade:60,
              status:'present',academicYear:'2026-2027',semester:'first',academicLevel:'1',isPublished:true,
              officialResult:{official:true,total:80,totalMax:100,passed:true,gradePoints:3.3,letterGrade:'B+'}},
          ]});
      }
      if(url.pathname.endsWith('/published/student-preview')){
        assert.deepEqual(Object.keys(body).sort(),['academicYear','semester','studentCode']);
        assert.equal(body.studentCode,'260001');
        return send({
          student:{name:'Synthetic Student',nameAr:'طالب تجريبي',code:'260001'},
          status:{isOpen:publishedPreviewWindowOpen,reason:publishedPreviewWindowOpen?undefined:'ended',studentLevel:'1',isLevelPublished:true,visibleExamTypes:['midterm']},
          simulatedWindow:false,academic:{level:'2'},scoped:false,
          grades:active&&publishedPreviewWindowOpen?[{
            _id:'live-midterm',courseCode:'SYNTH101',courseName:'Synthetic course',examType:'midterm',grade:13,maxGrade:30,
            status:'present',academicYear:'2026-2027',semester:'first',academicLevel:'1',isPublished:true,
          }]:[],
        });
      }
      if(url.pathname.endsWith('/publish')){
        if(body.isPublished&&stale){stale=false;return send({message:'Release preview changed; preview again'},409);}
        if(body.isPublished){
          const targets=catalog.filter(course=>body.courseIds.includes(course.courseId));
          assert.equal(targets.length,body.courseIds.length);
          assert.equal(Object.keys(body.releaseDigests).length,targets.length);
          assert.equal(Object.keys(body.releaseBaselines).length,targets.length);
          for(const course of targets){
            assert.equal(body.releaseDigests[course.sheetId],'new-digest');
            assert.equal(body.releaseBaselines[course.sheetId],course===primary&&withdrawals>0?'withdrawn:release-1':'none');
            assert.ok(course.code!=='SYNTH106'||lastApproved);
            if(course===primary)active=true;else publishedBatch.add(course.courseId);
          }
          activations++;
          return send({count:1,published:targets.map(course=>({
            courseId:course.courseId,courseCode:course.code,releaseId:'release-1',
            activatedAt:activationTime,publishedBy:'Test publisher',
          }))});
        }else{withdrawals++;active=false;}
        return send({count:1});
      }
      if(url.pathname.includes('/control-release-history/')){
        historyReads++;
        if(historyUnavailable){historyUnavailable=false;return send({message:'Unable to load release history'},503);}
        return send({releases:active?[{_id:'release-1',createdAt:'2026-11-06T12:00:00Z',digest:'new-digest',
          activatedAt:activationTime,publishedBy:{en:'Test publisher',ar:'موظف النشر'}}]:[],activeReleaseId:active?'release-1':null,pendingJobs:0});
      }
    }
    if(url.pathname.endsWith('.js')||url.pathname.endsWith('.css')){res.setHeader('Content-Type',url.pathname.endsWith('.js')?'text/javascript':'text/css');return res.end(await fs.readFile(path.join(output,path.basename(url.pathname))));}
    res.setHeader('Content-Type','text/html');res.end('<!doctype html><html class="dark"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"><body><div id="root"></div><script src="/app.js"></script></body></html>');
  }catch(error){res.writeHead(500);res.end(JSON.stringify({message:error.message}));}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base=`http://127.0.0.1:${server.address().port}`;
let browser,page;
const errors=[];
try{
  browser=await chromium.launch({headless:true});
  page=await browser.newPage({viewport:{width:1440,height:950}});
  page.on('pageerror',e=>{errors.push(e.message);console.error('Control release browser runtime error:',e.message);});
  const select=async(label,value)=>{await page.getByRole('button',{name:label,exact:true}).click();await page.getByRole('option',{name:value,exact:true}).click();};
  const assertFinalResult = async (scope, locale) => {
    const table = scope.getByRole('table');
    const row = table.getByRole('row').filter({ hasText: '48 / 60' });
    await table.getByRole('columnheader', { name: locale === 'ar' ? 'التقدير والحالة' : 'Grade & Status', exact: true }).waitFor();
    await row.getByText('48 / 60', { exact: true }).waitFor();
    await row.getByText('B+', { exact: true }).waitFor();
    await row.getByText('3.3', { exact: true }).waitFor();
    assert.equal(await row.getByText(/80(?:\.0)?%|80\s*\/\s*100/).count(), 0, 'course totals stay private');
    assert.equal(await scope.getByText(locale === 'ar' ? 'المجموع الكلي' : 'Total Score', { exact: true }).count(), 0);
    await assertFits(table.locator('..'));
  };
  const assertFits=async(scope)=>assert.ok(await scope.evaluate(node=>node.scrollWidth<=node.clientWidth+2),'result content fits without horizontal scrolling');
  const assertCompactMidterm=async(table,locale)=>{
    const headerNames=locale==='ar'?['المقرر','الميدترم']:['Course','Midterm'];
    for(const name of headerNames)await table.getByRole('columnheader',{name,exact:true}).waitFor();
    assert.equal(await table.getByRole('columnheader').count(),2);
    await assertFits(table);
  };
  const chooseCourse=(scope,labels,code='SYNTH101')=>scope.getByRole('checkbox',{name:`${labels.batch.selectCourse} ${code}`,exact:true}).check();
  const confirmPublication=(labels)=>page.getByRole('alertdialog').getByRole('button',{name:labels.batch.confirm,exact:true}).click();
  const showTool=async(scope,labels,tool)=>{
    await scope.getByRole('button',{name:labels.tools}).click();
    await page.getByRole('menuitem',{name:tool,exact:true}).click();
    await scope.getByRole('button',{name:`${labels.tools} ${tool}`,exact:true}).waitFor();
  };
  const en=messages.en.controlRelease;
  await page.goto(`${base}/en/admin/grades?releaseCourse=${courseId}&releaseComponent=midterm&releaseYear=2026-2027&releaseSemester=first`);
  await page.getByRole('button',{name:en.component,exact:true}).filter({hasText:en.midterm}).waitFor();
  await page.getByText('Midterm', {exact:false}).first().waitFor();
  await page.goto(`${base}/en/admin/grades`);
  await chooseCourse(page,en);
  const courseList=page.getByTestId('release-course-list');
  const publicationActions=page.getByTestId('release-publication-actions');
  const listBox=await courseList.boundingBox();
  const courseCard=await courseList.getByRole('listitem').filter({hasText:'SYNTH101'}).boundingBox();
  assert.ok(listBox && courseCard && courseCard.width<listBox.width/2,'Short course cards should fit their content');
  await courseList.getByRole('listitem').filter({hasText:'SYNTH101'}).getByText(en.batch.approved,{exact:true}).waitFor();
  const previewButton=await publicationActions.getByRole('button',{name:en.preview,exact:true}).boundingBox();
  const publishButton=await publicationActions.getByRole('button',{name:en.activate,exact:true}).boundingBox();
  assert.ok(previewButton && publishButton && previewButton.y>=listBox.y+listBox.height && Math.abs(previewButton.y-publishButton.y)<=2,'Publication buttons sit side by side beneath the course list');
  await page.getByRole('button',{name:en.openSheet,exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.__controlNavigations),['/en/admin/control/synth101-final']);
  assert.equal(await page.getByRole('button',{name:en.activate,exact:true}).isEnabled(),false);
  assert.equal(policyReads,0);
  assert.equal(historyReads,0);
  await showTool(page,en,en.policy);
  await page.getByLabel(en.pass,{exact:true}).fill('55');
  await page.getByRole('button',{name:en.savePolicy,exact:true}).click();
  await page.getByText(en.saved,{exact:true}).waitFor();assert.equal(policy.rules.passPercentage,55);
  await page.getByRole('button',{name:en.publicationTool,exact:true}).click();
  await page.getByRole('button',{name:en.preview,exact:true}).click();
  await page.getByRole('button',{name:en.activate,exact:true}).click();
  await confirmPublication(en);
  await page.getByText(en.publicationDetails.recheck,{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:en.activate,exact:true}).isEnabled(),false);
  await page.getByRole('button',{name:en.preview,exact:true}).click();
  await page.getByRole('status').getByText(en.publicationDetails.state.first,{exact:true}).waitFor();
  await page.getByRole('button',{name:en.studentPreview.title,exact:true}).click();
  const studentPreview=page.getByRole('dialog',{name:en.studentPreview.title});
  await studentPreview.getByLabel(en.studentPreview.studentCode).fill('260002');
  await studentPreview.getByRole('button',{name:en.studentPreview.show}).click();
  await studentPreview.getByRole('alert').getByText('Student is not in this release').waitFor();
  await studentPreview.getByLabel(en.studentPreview.studentCode).fill('260001');
  await studentPreview.getByRole('button',{name:en.studentPreview.show}).click();
  await studentPreview.getByText('3.30 / 4.00',{exact:true}).waitFor();
  await studentPreview.getByText(en.studentPreview.simulatedWindow,{exact:true}).waitFor();
  assert.equal(await studentPreview.getByRole('button',{name:'Print certificate',exact:true}).count(),0);
  assert.equal(activations,0,'previewing a student must not publish grades');
  await studentPreview.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:en.activate,exact:true}).click();
  await confirmPublication(en);
  await page.getByText(en.activated,{exact:true}).waitFor();assert.equal(activations,1);
  const receipt=page.getByRole('status').filter({hasText:en.publicationDetails.receipt});
  await receipt.getByText(/Published by Test publisher/).waitFor();
  assert.equal(await receipt.getByRole('button',{name:en.publicationDetails.viewHistory,exact:true}).isEnabled(),true);
  await page.goto(`${base}/en/admin/grades`);
  assert.equal(await page.getByRole('button',{name:en.studentPreview.title,exact:true}).count(),0);
  await page.getByRole('button',{name:en.tools}).click();
  await page.getByRole('menuitem',{name:en.studentPreview.publishedTitle,exact:true}).click();
  const publishedPreview=page.getByRole('dialog',{name:en.studentPreview.publishedTitle});
  await publishedPreview.getByLabel(en.studentPreview.studentCode).fill('260001');
  const previewResponse=Promise.withResolvers();
  await page.route('**/admin/grades/published/student-preview',async route=>{
    await previewResponse.promise;
    await route.continue();
  },{times:1});
  const showPublishedPreview=publishedPreview.getByRole('button',{name:en.studentPreview.show});
  await showPublishedPreview.click();
  const loading=publishedPreview.getByRole('status').filter({hasText:en.studentPreview.loading});
  try{
    await loading.waitFor({state:'visible'});
    await loading.locator('svg[aria-hidden="true"]').waitFor({state:'visible'});
    assert.equal(await showPublishedPreview.isDisabled(),true);
  }finally{
    previewResponse.resolve();
  }
  await publishedPreview.getByRole('table').getByText('13 / 30',{exact:true}).waitFor();
  await loading.waitFor({state:'hidden'});
  assert.equal(await publishedPreview.getByText(en.studentPreview.simulatedWindow,{exact:true}).count(),0);
  const publishedMobileButton=publishedPreview.getByRole('button',{name:en.studentPreview.mobileLayout,exact:true});
  await publishedMobileButton.click();
  const publishedTable=publishedPreview.getByRole('table');
  await publishedTable.getByText('13 / 30',{exact:true}).waitFor();
  assert.equal(await publishedMobileButton.getAttribute('aria-pressed'),'true');
  await assertCompactMidterm(publishedTable,'en');
  await publishedPreview.screenshot({path:path.join(output,'admin-en-student-midterm-mobile-preview.png')});
  const nextLevel=publishedPreview.getByRole('tab',{name:/^Level 2/});
  await nextLevel.click();
  await publishedPreview.getByText('No published results for this level',{exact:true}).waitFor();
  await publishedPreview.getByRole('button',{name:en.studentPreview.currentLayout,exact:true}).click();
  assert.equal(await nextLevel.getAttribute('aria-selected'),'true');
  await publishedPreview.getByRole('tab',{name:/^Level 1/}).click();
  await publishedPreview.getByRole('table').getByText('13 / 30',{exact:true}).waitFor();
  publishedPreviewWindowOpen=false;
  await publishedPreview.getByRole('button',{name:en.studentPreview.show}).click();
  await publishedPreview.getByRole('table').getByText('13 / 30',{exact:true}).waitFor({state:'hidden'});
  publishedPreviewWindowOpen=true;
  await publishedPreview.getByRole('button',{name:'Close',exact:true}).click();
  await chooseCourse(page,en);
  await showTool(page,en,en.history);
  await page.getByRole('alert').getByText('Unable to load release history',{exact:true}).waitFor();
  await page.getByRole('button',{name:en.retryTool,exact:true}).click();
  await page.getByText(en.active,{exact:true}).waitFor();
  await page.getByText('Test publisher',{exact:true}).waitFor();
  await page.locator('main > section').screenshot({path:path.join(output,'english-release.png')});
  await showTool(page,en,en.withdrawTool);
  await page.getByRole('button',{name:en.withdraw,exact:true}).click();assert.equal(withdrawals,0);await page.getByRole('button',{name:en.confirmWithdraw,exact:true}).click();await page.getByText(en.withdrawn,{exact:true}).waitFor();assert.equal(withdrawals,1);
  const ar=messages.ar.controlRelease;
  await page.goto(`${base}/ar/admin/grades`);await chooseCourse(page,ar);
  await page.getByRole('button',{name:ar.openSheet,exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.__controlNavigations),['/ar/admin/control/synth101-final']);
  await page.getByRole('button',{name:ar.preview,exact:true}).click();await page.getByRole('status').getByText(ar.windowNote,{exact:true}).waitFor();
  assert.equal(await page.locator('html').getAttribute('dir'),'rtl');
  const geometry=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,section:document.querySelector('section').getBoundingClientRect().toJSON(),main:document.querySelector('main').getBoundingClientRect().toJSON()}));
  await fs.writeFile(path.join(output,'geometry.json'),JSON.stringify(geometry));
  await page.locator('main > section').screenshot({path:path.join(output,'arabic-release.png')});
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(output,'arabic-mobile.png'),fullPage:true});
  for(const section of [courseList,publicationActions]){
    assert.ok(await section.evaluate(node=>node.scrollWidth<=node.clientWidth+2),'Course cards and publication buttons must wrap within the mobile viewport');
  }
  await page.getByRole('button',{name:ar.studentPreview.title,exact:true}).click();
  const arPreview=page.getByRole('dialog',{name:ar.studentPreview.title});
  await arPreview.getByLabel(ar.studentPreview.studentCode).fill('260001');
  await arPreview.getByRole('button',{name:ar.studentPreview.show}).click();
  await arPreview.getByText('3.30 / 4.00',{exact:true}).waitFor();
  assert.equal(await arPreview.getAttribute('dir'),'rtl');
  assert.ok(await arPreview.evaluate(node=>node.scrollWidth<=node.clientWidth+2),'student preview must fit mobile width');
  for(const width of [390,320]){
    await page.setViewportSize({width,height:844});
    await assertFinalResult(arPreview,'ar');
    await assertFits(arPreview);
  }
  await page.setViewportSize({width:1440,height:950});
  await arPreview.getByRole('table').getByText('48 / 60',{exact:true}).waitFor();
  await arPreview.getByRole('button',{name:ar.studentPreview.mobileLayout,exact:true}).click();
  await assertFinalResult(arPreview,'ar');
  await arPreview.screenshot({path:path.join(output,'admin-ar-student-mobile-preview.png')});
  await arPreview.getByRole('button',{name:'Close',exact:true}).click();
  await select(ar.component,ar.midterm);
  assert.equal(await page.getByRole('button',{name:ar.activate,exact:true}).isEnabled(),false,'changing component must invalidate the preview');
  for(const locale of ['en','ar']){
    const ar=locale==='ar';
    const text=(en,arabic)=>ar?arabic:en;
    settings={gradesSystemOpen:false,gradesLevelBasis:'student',gradesOpenAt:'2025-11-13T08:00:00Z',gradesCloseAt:'2025-11-14T08:00:00Z',gradesPublishedLevels:['1'],gradesPublishedExamTypes:['final'],gradesVisibilityRules:[]};
    await page.setViewportSize({width:1440,height:1100});
    await page.goto(`${base}/${locale}/admin/grades?view=visibility`);
    const dialog=page.getByRole('dialog',{name:text('Results visibility and publication','إتاحة النتائج ونشرها'),exact:true});
    const general=dialog.getByRole('tab',{name:text('General visibility','الإتاحة العامة'),exact:true});
    const schedule=dialog.getByRole('tab',{name:text('Schedule','الجدولة'),exact:true});
    const scope=dialog.getByRole('tab',{name:text('Viewing scope','نطاق العرض'),exact:true});
    const overrides=dialog.getByRole('tab',{name:text('Overrides','الاستثناءات'),exact:true});
    const releases=dialog.getByRole('tab',{name:text('Control releases','إصدارات الكنترول'),exact:true});
    const opening=dialog.getByRole('button',{name:text('Opening time','موعد الفتح'),exact:true});
    await dialog.getByText(text('Master switch is off: all results are hidden','المفتاح العام مغلق، وجميع النتائج محجوبة'),{exact:true}).waitFor();
    assert.equal(await general.getAttribute('aria-selected'),'true');
    await general.focus();
    await page.keyboard.press(ar?'ArrowLeft':'ArrowRight');
    await page.waitForFunction(id=>document.activeElement?.id===id,await schedule.getAttribute('id'));
    await page.keyboard.press('Enter');
    assert.equal(await schedule.getAttribute('aria-selected'),'true');
    await dialog.screenshot({path:path.join(output,`visibility-${locale}-schedule-desktop.png`)});
    await opening.click();
    await page.getByRole('button',{name:'HH',exact:true}).click();
    await page.getByRole('option',{name:'11',exact:true}).click();
    await page.getByRole('button',{name:text('Done','تم'),exact:true}).click();
    assert.match(await opening.innerText(),/11:00/);
    const writesBeforeTabSwitch=visibilityWrites.length;
    await scope.click();
    await dialog.screenshot({path:path.join(output,`visibility-${locale}-scope-desktop.png`)});
    const courseworkHelpName=text('Coursework and instructor quizzes','أعمال السنة والكويزات');
    await dialog.getByRole('button',{name:courseworkHelpName,exact:true}).click();
    const courseworkHelp=page.getByRole('dialog',{name:courseworkHelpName,exact:true});
    await courseworkHelp.getByText(text('Choose midterm or final visibility. Coursework is always hidden from students and counts toward the official total. Instructors control quiz visibility.','اختر إظهار الميدترم أو النهائي. أعمال السنة مخفية عن الطالب دائمًا وتُحتسب في المجموع الرسمي. إتاحة الكويزات من اختصاص دكتور المقرر.'),{exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await courseworkHelp.waitFor({state:'hidden'});
    assert.ok(await dialog.evaluate(node=>node.getBoundingClientRect().width<=768),'desktop visibility modal should be at most 768px wide');
    assert.equal(await dialog.getByRole('button',{name:new RegExp(ar?'^(الاختبارات القصيرة|العملي|الشفوي|أعمال السنة) —':'^(Quizzes|Practical|Oral|Coursework) —')}).count(),0);
    assert.equal(visibilityWrites.length,writesBeforeTabSwitch,'changing tabs must not save settings');
    await general.click();
    await dialog.getByRole('button',{name:text('Open results viewing','فتح عرض النتائج'),exact:true}).click();
    await dialog.getByRole('button',{name:text('Hide all results','حجب كل النتائج'),exact:true}).waitFor();
    assert.equal(settings.gradesSystemOpen,true);
    await dialog.getByText(text('The viewing window has ended','انتهت نافذة عرض النتائج'),{exact:true}).waitFor();
    await schedule.click();
    assert.match(await opening.innerText(),/11:00/,'unsaved schedule must survive tab changes and unrelated settings writes');
    await Promise.all([
      page.waitForResponse(response=>response.url().endsWith('/grades/settings')&&response.request().method()==='PATCH'),
      dialog.getByRole('button',{name:text('Save schedule','حفظ المواعيد'),exact:true}).click(),
    ]);
    assert.equal(settings.gradesOpenAt,'2025-11-13T09:00:00.000Z');
    assert.equal(settings.gradesCloseAt,'2025-11-14T08:00:00.000Z');
    await opening.click();
    await page.getByRole('button',{name:text('Set to Now','تعيين الآن'),exact:true}).click();
    await page.getByRole('button',{name:text('Done','تم'),exact:true}).click();
    const writesBeforeInvalidSchedule=visibilityWrites.length;
    await dialog.getByRole('button',{name:text('Save schedule','حفظ المواعيد'),exact:true}).click();
    await dialog.getByText(text('Enter valid Cairo times; closing must follow opening','أدخل مواعيد صحيحة بتوقيت القاهرة، والإغلاق بعد الفتح'),{exact:true}).waitFor();
    assert.equal(visibilityWrites.length,writesBeforeInvalidSchedule);
    await scope.click();
    await dialog.getByRole('button',{name:text('Level visibility basis','أساس إتاحة المستوى'),exact:true}).click();
    await page.getByRole('option',{name:text('By course level','حسب مستوى المقرر'),exact:true}).click();
    const levelHelpName=text('Level visibility example','مثال على إتاحة المستويات');
    await dialog.getByRole('button',{name:levelHelpName,exact:true}).click();
    const levelHelp=page.getByRole('dialog',{name:levelHelpName,exact:true});
    await levelHelp.getByText(text('Example: Level 1 course 111 can appear for an enrolled Level 3 student when Level 1 is allowed.','مثال: المقرر 111 من المستوى الأول يظهر لأي طالب مسجّل به عند إتاحة المستوى الأول، حتى لو مستواه الحالي الثالث.'),{exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await levelHelp.waitFor({state:'hidden'});
    assert.equal(settings.gradesLevelBasis,'course');
    await dialog.getByRole('button',{name:text('Midterm — Hidden','الميدترم — محجوب'),exact:true}).click();
    await dialog.getByRole('button',{name:text('Midterm — Visible','الميدترم — متاح'),exact:true}).waitFor();
    assert.ok(settings.gradesPublishedExamTypes.includes('midterm'));
    await dialog.getByRole('button',{name:text('Midterm — Visible','الميدترم — متاح'),exact:true}).click();
    await dialog.getByRole('button',{name:text('Midterm — Hidden','الميدترم — محجوب'),exact:true}).waitFor();
    await overrides.click();
    await dialog.screenshot({path:path.join(output,`visibility-${locale}-overrides-desktop.png`)});
    await dialog.getByRole('textbox',{name:text('Course code','كود المقرر'),exact:true}).fill('synth101');
    await dialog.getByRole('textbox',{name:text('Student code','كود الطالب'),exact:true}).fill('260001');
    await dialog.getByRole('button',{name:text('Show matching results','إظهار المطابق'),exact:true}).click();
    await dialog.getByRole('button',{name:text('Remove override 1','حذف الاستثناء 1'),exact:true}).waitFor();
    assert.deepEqual(settings.gradesVisibilityRules,[{courseCode:'SYNTH101',studentCode:'260001',examType:'midterm',isVisible:true}]);
    await schedule.click();
    await dialog.getByRole('button',{name:text('Clear schedule','إلغاء المواعيد'),exact:true}).click();
    await dialog.getByText(text('Viewing window is open for allowed levels, components and overrides','نافذة العرض مفتوحة حسب نطاق العرض والاستثناءات'),{exact:true}).waitFor();
    assert.equal(settings.gradesOpenAt,null);assert.equal(settings.gradesCloseAt,null);
    assert.equal(activations,1,'visibility settings must not approve or activate Control drafts');
    await general.click();
    await dialog.screenshot({path:path.join(output,`visibility-${locale}-desktop.png`)});
    await page.setViewportSize({width:390,height:844});
    assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+2),'visibility controls must fit mobile width');
    await dialog.screenshot({path:path.join(output,`visibility-${locale}-mobile.png`)});
    await releases.click();
    const releaseLabels=messages[locale].controlRelease;
    await chooseCourse(dialog,releaseLabels);
    await showTool(dialog,releaseLabels,releaseLabels.history);
    await dialog.getByRole('heading',{name:releaseLabels.history,exact:true}).waitFor();
    await general.click();
    await releases.click();
    await dialog.getByRole('heading',{name:releaseLabels.history,exact:true}).waitFor();
    assert.ok(await dialog.getByRole('tabpanel').evaluate(node=>node.scrollWidth<=node.clientWidth+2),'embedded releases must fit mobile width');
    await dialog.screenshot({path:path.join(output,`visibility-${locale}-release-mobile.png`)});
    await schedule.click();
    await opening.click();
    await page.getByRole('button',{name:text('Set to Now','تعيين الآن'),exact:true}).click();
    await page.getByRole('button',{name:text('Done','تم'),exact:true}).click();
    assert.notEqual((await opening.innerText()).trim(),text('Choose opening time','اختر موعد الفتح'));
    await dialog.getByRole('button',{name:text('Close','إغلاق'),exact:true}).last().click();
    await dialog.waitFor({state:'hidden'});
    await page.getByRole('button',{name:'Reopen visibility settings',exact:true}).click();
    await general.waitFor();
    assert.equal(await general.getAttribute('aria-selected'),'true');
    await schedule.click();
    assert.equal((await opening.innerText()).trim(),text('Choose opening time','اختر موعد الفتح'));
  }
  await page.goto(`${base}/en/admin/grades?view=visibility&role=editor`);
  await page.getByTestId('fixture-ready').waitFor({state:'attached'});
  assert.equal(await page.getByRole('dialog').count(),0,'grade editing alone must not grant visibility management');
  await page.goto(`${base}/en/admin/grades?view=visibility&role=scoped-visibility`);
  await page.getByTestId('fixture-ready').waitFor({state:'attached'});
  assert.equal(await page.getByRole('dialog').count(),0,'visibility settings require institute-wide scope');
  await page.goto(`${base}/en/admin/grades?view=visibility&role=visibility`);
  await page.getByRole('dialog').waitFor();
  assert.equal(await page.getByRole('button',{name:en.activate,exact:true}).count(),0,'visibility permission must not grant publication');
  assert.equal(await page.getByRole('tab',{name:'Control releases',exact:true}).count(),0);
  await page.goto(`${base}/en/admin/grades?view=visibility&role=results-manager`);
  await page.getByRole('tab',{name:'Control releases',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:en.tools,exact:true}).click();
  await page.getByRole('menuitem',{name:en.history,exact:true}).waitFor();
  assert.equal(await page.getByRole('menuitem',{name:en.policy,exact:true}).count(),0,'policy remains admin-only');
  studentCloseAt=new Date(Date.now()+8000).toISOString();
  await page.setViewportSize({width:1440,height:1100});
  await page.goto(`${base}/en/dashboard/results?view=student`);
  const studentRow=page.getByRole('row').filter({hasText:'SYNTH101'});
  await studentRow.waitFor();
  await studentRow.getByText('Absent',{exact:true}).first().waitFor();
  await studentRow.getByText('55 / 60',{exact:true}).waitFor();
  await page.getByText('Results Inquiry Window Closed',{exact:true}).waitFor();
  assert.equal(await page.getByText('SYNTH101',{exact:true}).count(),0,'an already-open student page must hide cached results at the closing deadline');
  const readsBeforeReopen = studentResultsReads;
  studentCloseAt = new Date(Date.now() + 120_000).toISOString();
  await page.goto(`${base}/en/dashboard/results?view=student`);
  await studentRow.getByText('55 / 60', { exact: true }).waitFor();
  assert.equal(studentResultsReads, readsBeforeReopen + 1);

  absentComponent = 'final';
  studentResultsRevision++;
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await studentRow.getByText('15 / 20', { exact: true }).waitFor();
  await studentRow.getByText('Absent', { exact: true }).first().waitFor();
  assert.equal(studentResultsReads, readsBeforeReopen + 2, 'a new publication revision reloads the results once');
  course111=true;studentCloseAt=new Date(Date.now()+180000).toISOString();
  for(const locale of ['ar','en']){
    for(const status of ['present','absent','banned']){
      course111Status=status;
      await page.goto(`${base}/${locale}/dashboard/results?view=student`);
      const row=page.getByRole('row').filter({hasText:'111'});
      await row.first().waitFor();
      if(status==='present')await row.getByText('5 / 20',{exact:true}).waitFor();
      else await row.getByText(messages[locale].control.states[status],{exact:true}).first().waitFor();
      assert.equal(await page.getByText(locale==='ar'?'عرض النتائج غير متاح لمستواك الحالي':'Results hidden for your current level',{exact:true}).count(),0);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      await page.evaluate(()=>Promise.all(document.getAnimations().filter(animation=>animation.effect?.getTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{}))));
      await page.screenshot({path:path.join(output,`course111-${locale}-${status}.png`),fullPage:true});
    }
  }
  for(const locale of ['ar','en']){
    tuitionBlocked=true;studentCloseAt=new Date(Date.now()+120000).toISOString();
    await page.goto(`${base}/${locale}/dashboard/results?view=student`);
    await page.getByText(locale==='en'?'Results withheld due to unpaid tuition fees':'النتيجة محجوبة بسبب عدم سداد المصروفات الدراسية',{exact:true}).waitFor();
    assert.equal(await page.getByRole('row').filter({hasText:'111'}).count(),0);
    tuitionBlocked=false;
    await page.goto(`${base}/${locale}/dashboard/results?view=student`);
    await page.getByRole('row').filter({hasText:'111'}).first().waitFor();
  }
  tuitionBlocked=false;course111=true;studentCloseAt=new Date(Date.now()+120000).toISOString();
  for(const locale of ['en','ar']){
    for(const mode of ['midterm','final','both']){
      resultMode=mode;enabledStudentTypes=mode==='both'?['midterm','final']:[mode];course111Status='present';
      await page.goto(`${base}/${locale}/dashboard/results?view=student`);
      await page.getByRole('row').filter({hasText:'111'}).first().waitFor();
      const headers=await page.getByRole('columnheader').allTextContents();
      if(mode==='midterm'){const row=page.getByRole('row').filter({hasText:'111'});assert.equal(await row.getByText(/^(A\+?|B\+?|C\+?|D\+?|F|FX|IC)$/).count(),0,'midterm must not display a letter grade');}
      assert.equal(headers.some(value=>/Coursework|أعمال السنة/.test(value)),false);
      assert.equal(headers.some(value=>/Midterm Exam/.test(value)),locale==='en'&&mode!=='final');
      assert.equal(headers.some(value=>/Final Exam/.test(value)),locale==='en'&&mode!=='midterm');
      if(mode!=='midterm')await assertFinalResult(page,locale);
      const academicWarnings=page.getByText(locale==='en'?'Academic warnings':'عدد الإنذارات الأكاديمية',{exact:true});
      if(mode==='midterm')assert.equal(await academicWarnings.count(),0,'midterm-only results must not display official academic summary cards');
      else await academicWarnings.waitFor();
      assert.equal(await page.getByText('Level Performance',{exact:true}).count(),0);
      await page.evaluate(()=>Promise.all(document.getAnimations().filter(animation=>animation.effect?.getTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{}))));
      await page.screenshot({path:path.join(output,`student-${locale}-${mode}.png`),fullPage:true});
      for(const width of [320,390]){
        await page.setViewportSize({width,height:844});
        if(mode==='midterm'){
          const table=page.getByRole('table');
          await table.getByRole('cell',{name:'5 / 20',exact:true}).waitFor();
          await assertCompactMidterm(table,locale);
        }else{
          await assertFinalResult(page,locale);
          const table = page.getByRole('table');
          assert.equal(await table.getByRole('row').count(),2);
          assert.equal(await table.getByText('15 / 20',{exact:true}).count(),mode==='both'?1:0);
        }
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
        await page.screenshot({path:path.join(output,`student-${locale}-${mode}-${width}.png`),fullPage:true});
      }
      await page.setViewportSize({width:1440,height:1100});
    }
    resultMode='both';
    for(const status of ['absent','banned','incomplete']){
      course111Status=status;
      await page.goto(`${base}/${locale}/dashboard/results?view=student`);
      const row=page.getByRole('row').filter({hasText:'111'});
      await row.getByText('15 / 20',{exact:true}).waitFor();
      await row.getByText(messages[locale].control.states[status],{exact:true}).first().waitFor();
      assert.equal(await row.getByText('32.0%',{exact:true}).count(),0);
      if(status==='absent')await row.getByText('F',{exact:true}).waitFor();
      if(status==='banned')await row.getByText('FX',{exact:true}).waitFor();
      if(status==='incomplete')await row.getByText('IC',{exact:true}).waitFor();
      const academicWarnings=page.getByText(locale==='en'?'Academic warnings':'عدد الإنذارات الأكاديمية',{exact:true});
      if(status==='incomplete')assert.equal(await academicWarnings.count(),0,'an incomplete result must not display official academic summary cards');
      else await academicWarnings.waitFor();
    }
  }
  for(const locale of ['en','ar']){
    resultMode='midterm';enabledStudentTypes=['midterm'];studentCloseAt=new Date(Date.now()+120000).toISOString();
    await page.setViewportSize({width:320,height:844});
    for(const [status,grade] of [['present',0],['present',null],['absent',0],['banned',0]]){
      course111Status=status;mobileMidtermGrade=grade;
      await page.goto(`${base}/${locale}/dashboard/results?view=student`);
      const table=page.getByRole('table');
      const row=table.getByRole('row').filter({hasText:mobileCourseName[locale]});
      const value=status==='present'?(grade===null?'—':'0 / 20'):messages[locale].control.states[status];
      await row.getByRole('cell',{name:value,exact:true}).waitFor();
      assert.equal(await row.getByRole('cell').count(),2);
      assert.equal(await table.getByRole('row').count(),6);
      const titleSize=await row.getByText(mobileCourseName[locale],{exact:true}).evaluate(node=>getComputedStyle(node).fontSize);
      assert.equal(titleSize,'12px');
      await assertCompactMidterm(table,locale);
      for(const cell of await row.getByRole('cell').all())await assertFits(cell);
      if(status==='present'&&grade===0)await page.screenshot({path:path.join(output,`student-${locale}-long-title-320.png`),fullPage:true});
    }
  }
  await page.setViewportSize({width:1440,height:1100});
  mobileMidtermGrade=undefined;
  resultMode='midterm';enabledStudentTypes=['midterm','final'];course111Status='present';
  await page.goto(base+'/en/dashboard/results?view=student');
  await page.getByRole('row').filter({hasText:'111'}).getByText('5 / 20',{exact:true}).waitFor();
  assert.equal(await page.getByRole('columnheader').filter({hasText:'Final Exam'}).count(),0);
  assert.equal(await page.getByRole('row').filter({hasText:'111'}).getByText('48 / 60',{exact:true}).count(),0);
  for(const locale of ['ar','en']){
    const url=`${base}/${locale}/dashboard/results?view=student`;
    const gpa=page.getByText(locale==='ar'?'المعدل التراكمي':'Cumulative GPA',{exact:true}).locator('../..');
    const credits=page.getByText(locale==='ar'?'الساعات المكتملة':'Completed Credits',{exact:true}).locator('../..');
    studentCloseAt=new Date(Date.now()+180000).toISOString();
    emptyResults=true;
    await page.goto(url);
    await page.getByRole('heading',{name:messages[locale].studentPortal.results,exact:true}).waitFor();
    assert.equal(await gpa.count(),0);
    assert.equal(await credits.count(),0);
    assert.equal(await page.getByRole('button',{name:locale==='ar'?'طباعة الشهادة':'Print certificate',exact:true}).count(),0);
    emptyResults=false;
    missingFinal=true;
    resultMode='both';
    await page.goto(url);
    const row=page.getByRole('row').filter({hasText:'111'});
    await row.getByText('15 / 20',{exact:true}).waitFor();
    assert.equal(await gpa.count(),0);
    assert.equal(await credits.count(),0);
    assert.equal((await row.getByRole('cell').nth(2).innerText()).trim(),'—');
    const [certificate]=await Promise.all([
      page.waitForEvent('popup'),
      page.getByRole('button',{name:locale==='ar'?'طباعة الشهادة':'Print certificate',exact:true}).click(),
    ]);
    await certificate.locator('.results-table').waitFor();
    assert.equal(await certificate.locator('.summary-band').count(),0);
    await certificate.close();
    missingFinal=false;
    zeroRecorded=true;
    await page.goto(url);
    await row.getByText('0 / 60',{exact:true}).waitFor();
    await row.getByText('F',{exact:true}).waitFor();
    assert.equal(await row.getByText('0.0%',{exact:true}).count(),0);
    await gpa.getByText('0.00 / 4.00',{exact:true}).waitFor();
    await credits.getByText('0',{exact:true}).waitFor();
    zeroRecorded=false;
    publishedHistory=true;
    await page.goto(url);
    await row.getByText('48 / 60',{exact:true}).waitFor();
    await gpa.getByText('2.50 / 4.00',{exact:true}).waitFor();
    await credits.getByText('3',{exact:true}).waitFor();
    mixedTerms=true;
    await page.goto(url);
    const midtermTerm=page.getByRole('region',{name:/2027-2028/});
    await midtermTerm.getByRole('table').getByText('10 / 20',{exact:true}).waitFor();
    assert.equal(await midtermTerm.locator('dl:visible').count(),0);
    const officialTerm=page.getByRole('region',{name:/2026-2027/});
    await officialTerm.getByText('2.50 / 4.00',{exact:true}).waitFor();
    assert.equal(await gpa.count(),1);
    mixedTerms=false;
    publishedHistory=false;
  }
  for(const locale of ['ar','en']){
    await page.goto(base+'/'+locale+'/admin/grades?view=form');
    await page.getByRole('dialog').waitFor();
    await page.getByRole('button',{name:messages[locale].grades.form.status,exact:true}).click();
    for(const status of ['present','absent','banned','excused','withheld','incomplete']){
      await page.getByRole('option',{name:messages[locale].grades.form.statusValues[status],exact:true}).waitFor();
    }
    assert.equal(await page.getByText(/grades\.form\.statusValues/).count(),0);
    await page.screenshot({path:path.join(output,'grade-edit-'+locale+'.png'),fullPage:true});
  }
  await page.goto(base+'/en/admin/grades?role=publisher');
  await chooseCourse(page,en);
  assert.equal(await page.getByRole('button',{name:'Reset Control for course SYNTH101',exact:true}).count(),0);
  await page.goto(base+'/en/admin/grades');
  await chooseCourse(page,en);
  await page.getByRole('button',{name:'Reset Control for course SYNTH101',exact:true}).click();
  const resetDialog=page.getByRole('dialog');
  assert.equal(await resetDialog.getByRole('button',{name:'Confirm reset',exact:true}).isEnabled(),false);
  await resetDialog.getByLabel('Type the course code to confirm').fill('SYNTH101');
  await resetDialog.getByLabel('Reset reason').fill('Synthetic cleanup');
  await resetDialog.getByRole('button',{name:'Confirm reset',exact:true}).click();
  await resetDialog.getByRole('alert').getByText(/No course data was reset\. Wait for processing to finish, then retry/).waitFor();assert.equal(resets,0);
  await resetDialog.getByRole('button',{name:'Confirm reset',exact:true}).click();
  await resetDialog.waitFor({state:'hidden'});assert.equal(resets,1);
  await page.goto(`${base}/en/admin/grades`);
  await select(en.batch.level,'Level 2');
  await page.getByRole('checkbox',{name:en.batch.selectVisible,exact:true}).check();
  assert.equal(await page.getByRole('checkbox',{name:`${en.batch.selectCourse} SYNTH101`,exact:true}).count(),0);
  await page.getByRole('textbox',{name:en.batch.search}).fill('SYNTH102');
  await page.getByText('Selected courses (5)',{exact:true}).waitFor();
  await page.getByRole('button',{name:en.preview,exact:true}).click();
  await page.getByRole('heading',{name:'Courses requiring review (1)',exact:true}).waitFor();
  await page.getByText(/SYNTH106.*Approval is incomplete/).waitFor();
  await page.getByRole('button',{name:en.studentPreview.title,exact:true}).click();
  const batchStudentPreview=page.getByRole('dialog',{name:en.studentPreview.title});
  await batchStudentPreview.getByLabel(en.studentPreview.studentCode).fill('260001');
  await batchStudentPreview.getByRole('button',{name:en.studentPreview.show}).click();
  await batchStudentPreview.getByText('3.30 / 4.00',{exact:true}).waitFor();
  await batchStudentPreview.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Publish ready courses (4)',exact:true}).click();
  const batchConfirmation=page.getByRole('alertdialog');
  assert.equal(await batchConfirmation.getByRole('listitem').count(),4);
  await batchConfirmation.screenshot({path:path.join(output,'batch-confirmation.png')});
  await confirmPublication(en);
  await page.getByText('Selected courses (1)',{exact:true}).waitFor();
  assert.equal(publishedBatch.size,4);
  assert.ok(!publishedBatch.has(batchCourses[4].courseId));
  lastApproved=true;
  await page.getByRole('textbox',{name:en.batch.search}).clear();
  await page.getByRole('button',{name:en.preview,exact:true}).click();
  await page.getByRole('button',{name:en.activate,exact:true}).click();
  await confirmPublication(en);
  await page.getByText('Selected courses (0)',{exact:true}).waitFor();
  assert.equal(publishedBatch.size,5);
  await page.setViewportSize({width:390,height:844});
  const arRelease=messages.ar.controlRelease;
  await page.goto(`${base}/ar/admin/grades?releaseCourse=${batchCourses[0].courseId}&releaseYear=2026-2027`);
  await page.getByRole('button',{name:arRelease.preview,exact:true}).click();
  await page.getByText(arRelease.publicationDetails.state.unchanged,{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:arRelease.activate,exact:true}).isEnabled(),false);
  await page.goto(`${base}/ar/admin/grades?releaseCourse=${courseId}&releaseYear=2026-2027`);
  await page.getByRole('button',{name:arRelease.preview,exact:true}).click();
  await page.getByText(arRelease.publicationDetails.state.withdrawn,{exact:true}).waitFor();
  await page.getByRole('button',{name:arRelease.publicationDetails.republish,exact:true}).click();
  await page.getByRole('alertdialog').getByText(arRelease.publicationDetails.state.withdrawn,{exact:false}).waitFor();
  await page.screenshot({path:path.join(output,'publication-reactivation-ar-mobile.png')});
  assert.deepEqual(errors,[]);
  console.log('Control release browser acceptance passed: real API envelopes, scoped course selection, policy editing, stale preview recovery, activation, withdrawal, history, Arabic/English desktop/mobile.');
}catch(error){if(page){await page.screenshot({path:path.join(output,'failure.png'),fullPage:true});await write('failure-dom.html',await page.content());}await write('runtime-errors.json',JSON.stringify(errors));if(errors.length)throw new AggregateError([error],`Control release runtime errors: ${errors.join('; ')}`);throw error;}
finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
