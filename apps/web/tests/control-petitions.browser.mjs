import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const web = path.join(root, 'apps/web');
const output = path.join(root, 'outputs/control-petitions-browser');
const requireWeb = createRequire(path.join(web, 'package.json'));
const requireApi = createRequire(path.join(root, 'apps/api/package.json'));
const { webpack } = requireWeb('next/dist/compiled/webpack/webpack');
const { chromium } = requireApi('playwright');
const local = (file) => path.join(web, file).replaceAll('\\', '/');
await fs.mkdir(output, { recursive: true });
const write = (file, source) => fs.writeFile(path.join(output, file), source);
await write('loader.cjs', `const ts=require(${JSON.stringify(requireWeb.resolve('typescript'))});module.exports=source=>ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,esModuleInterop:true}}).outputText;`);
await write('navigation.ts', `import {useSyncExternalStore} from 'react';
const subscribe=fn=>{window.addEventListener('popstate',fn);return()=>window.removeEventListener('popstate',fn);};
const replace=history.replaceState.bind(history);
history.replaceState=(...args)=>{replace(...args);window.dispatchEvent(new PopStateEvent('popstate'));};
const router={push:url=>location.assign(url),replace:url=>history.replaceState(null,'',url)};
export const useRouter=()=>router;
export const usePathname=()=>new URL(useSyncExternalStore(subscribe,()=>location.href)).pathname;
export const useSearchParams=()=>new URL(useSyncExternalStore(subscribe,()=>location.href)).searchParams;
export const useParams=()=>{const parts=usePathname().split('/');return {locale:parts[1],sheetId:parts[4]};};`);
await write('link.tsx', `export default function Link({prefetch,children,...props}){return <a {...props}>{children}</a>;}`);
await write('auth.ts', `const readOnly=new URLSearchParams(location.search).has('viewer');
export const useAuth=()=>({user:{_id:'reviewer',role:readOnly?'staff':'admin',permissions:['control.access','control.sheets.view']}});`);
await write('api.ts', `async function request(method, url, body, config) {
  const target = new URL('/fixture-api' + url, location.origin);
  target.searchParams.set('viewer', new URLSearchParams(location.search).has('viewer') ? '1' : '0');
  for(const [k,v] of Object.entries(config?.params??{})) if(v!=null) target.searchParams.set(k,String(v));
  const response = await fetch(target, {method, signal:config?.signal, ...(body ? {headers:{'content-type':'application/json'},body:JSON.stringify(body)} : {})});
  const data = await response.json();
  if(!response.ok) throw Object.assign(new Error(data.message),{statusCode:response.status});
  return {data};
}
export const apiBaseUrl = '';
export const getApiErrorMessage = error => error?.message ?? 'Error';
export const getApiErrorDetails = error => ({statusCode:error?.statusCode});
export default {get:(url,options)=>request('GET',url,undefined,options),post:(url,body)=>request('POST',url,body)};`);
await write('entry.tsx', `import {createRoot} from 'react-dom/client';
import {NextIntlClientProvider} from 'next-intl';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import Transfers from '${local('src/app/[locale]/admin/control/ic-transfers/page.tsx')}';
import Withdrawals from '${local('src/app/[locale]/admin/control/withdrawals/page.tsx')}';
import Petitions from '${local('src/app/[locale]/admin/control/petitions/page.tsx')}';
import Sheet from '${local('src/app/[locale]/admin/control/[sheetId]/page.tsx')}';
import ar from '${local('src/messages/ar.json')}';
import en from '${local('src/messages/en.json')}';
const locale=location.pathname.split('/')[1];
document.documentElement.dir=locale==='ar'?'rtl':'ltr';
const View=location.pathname.endsWith("/ic-transfers")?Transfers:location.pathname.endsWith('/withdrawals')?Withdrawals:location.pathname.endsWith('/petitions')?Petitions:Sheet;
const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale={locale} messages={locale==='ar'?ar:en} timeZone="Africa/Cairo"><QueryClientProvider client={client}><View/></QueryClientProvider></NextIntlClientProvider>);`);
await new Promise((resolve, reject) => webpack({
  mode: 'development', devtool: false, context: web,
  entry: path.join(output, 'entry.tsx'), output: { path: output, filename: 'app.js' },
  module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(output, 'loader.cjs') }] },
  resolve: { extensions: ['.tsx', '.ts', '.jsx', '.js'], modules: [path.join(web, 'node_modules'), 'node_modules'], alias: {
    'next/navigation': path.join(output, 'navigation.ts'), 'next/link': path.join(output, 'link.tsx'),
    '@/lib/api': path.join(output, 'api.ts'), '@/providers/auth-provider': path.join(output, 'auth.ts'), '@': local('src'),
  } },
}, (error, stats) => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve()));
const css = await requireWeb('postcss')([requireWeb('@tailwindcss/postcss')({ base: web })]).process(await fs.readFile(path.join(web, 'src/app/globals.css'), 'utf8'), { from: path.join(web, 'src/app/globals.css') });
await write('styles.css', css.css);

const course = { courseId: 'economics', courseCode: '211', courseName: 'Economics', courseNameAr: 'الاقتصاد', courseLevel: '1' };
const secondCourse = { courseId: 'law', courseCode: '212', courseName: 'Law', courseNameAr: 'القانون', courseLevel: '1' };
const sheetId = '100000000000000000000001';
const term = { academicYear: '2026-2027', semester: 'first', component: 'midterm' };
const components = [{ key: 'midterm', nameAr: 'الميدتيرم', nameEn: 'Midterm', max: 30, step: 1, enabled: true }];
const marks = (studentCode, currentStatus, currentScore, proposedStatus, proposedScore) => ({
  studentId: studentCode.padStart(24, '0'), studentCode, studentName: `Student ${studentCode}`,
  currentStatus, currentScore, proposedStatus, proposedScore, baselineRev: 1, decision: 'PENDING',
});
const absence = marks('271677', 'absent', 0, 'present', 11);
const similar = marks('1271677', 'present', 20, 'banned', 0);
const zero = marks('271679', 'present', 0, 'present', 12);
const requests = [];
const posts = [];
let petitions;
let staleId;
const id = (value) => String(value).padStart(24, '0');
function reset() {
  const petition = (index, items, extra = {}) => ({
    id: id(index), ...term, ...course, sheetId, reason: `Reason ${index}`, status: 'PENDING', requestedAt: '2026-12-01T08:00:00Z',
    requestedBy: { id: 'submitter', name: 'Submitter' }, counts: { total: items.length, approved: 0, rejected: 0, pending: items.length }, items, ...extra,
  });
  petitions = [petition(1, [absence]), petition(2, [similar, zero]), petition(3, [zero], secondCourse)];
  requests.length = 0;
  posts.length = 0;
  staleId = null;
}
reset();

const transfers=[], opened=[];
const icCase=(n,state)=>({studentId:id(45),studentCode:'202610',name:'Salma',courseId:id(n),courseCode:'IC-'+n,courseLevel:String(n),courseName:'Course '+n,state,source:{academicYear:'2024-2025',semester:'first',fingerprint:'a'.repeat(64),finalId:id(n+40),marks:[{component:'coursework',grade:17,maxGrade:20,status:'present'},{component:'midterm',grade:25,maxGrade:30,status:'present'}]}});
let yearFailure = 0;
let resumeYearLoad;
const withdrawal = { ...course, ...term, requestId: id(80), id: 'request-1', studentId: id(81),
  studentCode:'12345',name:'Student A', nameAr:'طالب تجريبي', requester:'Rana', requesterAr:'رنا', creditHours:3,
  state:'pending',reason:'Transferred',requestedAt:'2026-10-01T10:00:00Z',expectedVersion:'v1',markVersion:'m1' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (!url.pathname.startsWith('/fixture-api/')) {
    const asset = url.pathname === '/app.js' ? 'app.js' : url.pathname === '/styles.css' ? 'styles.css' : null;
    res.setHeader('content-type', asset === 'app.js' ? 'text/javascript' : asset ? 'text/css' : 'text/html');
    return res.end(asset ? await fs.readFile(path.join(output, asset)) : '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"><div id="root"></div><script src="/app.js"></script>');
  }
  const route = url.pathname.slice('/fixture-api'.length);
  const params = url.searchParams;
  const json = (data, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (route === '/admin/control/ic-transfers') return json(params.get('after')?{items:[icCase(2,'ready'),icCase(3,'registration')],next:null}:{items:[icCase(1,'ready')],next:'next'});
  if (route === '/admin/control/sheets' && req.method==='POST') {
    const chunks=[];for await(const c of req)chunks.push(c);
    const body=JSON.parse(Buffer.concat(chunks)); opened.push(body.courseId);
    return json({sheet:{id:body.courseId}});
  }
  if (route.endsWith('/carry-ic')) {
    const chunks=[];for await(const c of req)chunks.push(c);
    transfers.push(JSON.parse(Buffer.concat(chunks)).sourceFinalId);
    return transfers.length===1?json({}):json({message:'Sheet locked'},409);
  }
  if (route === '/admin/academic-years/options') {
    if (yearFailure) return json({ message: 'Unavailable' }, yearFailure);
    if (resumeYearLoad) await resumeYearLoad;
  }
  if (route.endsWith('/withdrawal-requests')) {
    const group = { ...course, courseId:id(82), total:1, pending:Number(withdrawal.state==='pending') };
    return json({items:[withdrawal], groups:[group], total:1, counts:{all:1,mine:0,pending:group.pending},limit:25});
  }
  if (route.endsWith('/withdrawal-requests/request-1/decision')) {
    let body = '';
    for await (const chunk of req) body+=chunk;
    const request=JSON.parse(body);
    if(request.decision==='approve' && request.expectedVersion==='v1' && request.markVersion==='m1') {
      Object.assign(withdrawal,{state:'approved',reviewer:'Nour',rejectionReason:undefined,decidedAt:'2026-10-02T10:00:00Z'});
      return json({success:true});
    }
    if(request.decision!=='reject'||request.rejectionReason!=='Missing document')return json({message:'Invalid decision'},400);
    Object.assign(withdrawal,{state:'rejected',reviewer:'Nour',reviewerAr:'نور',rejectionReason:request.rejectionReason,decidedAt:'2026-10-02T10:00:00Z'});
    return json({success:true});
  }
  if (route === '/admin/academic-years/options') return json({ items: [term.academicYear], currentYear: term.academicYear, currentSemester: 'first' });
  if (route === '/admin/control/me') return json({ canApprovePetitions: params.get('viewer') !== '1', canView: true });
  if (route.endsWith('/petitions/summary')) return json({ pendingForApprovalCount: petitions.filter(({ status }) => status === 'PENDING').length });
  if (route.endsWith('/petitions/groups')) return json([course, secondCourse].map((entry) => ({ ...entry, total: petitions.filter((p) => p.courseId === entry.courseId).length, pending: petitions.filter((p) => p.courseId === entry.courseId && p.status === 'PENDING').length })));
  if (route.endsWith('/petitions')) {
    requests.push(Object.fromEntries(params));
    const items = petitions.filter((p) => (!params.has('courseId') || p.courseId === params.get('courseId')) && (!params.has('status') || p.status === params.get('status')));
    const page = Number(params.get('page')) || 1;
    // Force pagination during bulk preparation, even when the list fits on screen.
    const limit = params.get('limit') === '100' ? 1 : 20;
    return json({ items: items.slice((page - 1) * limit, page * limit), page, total: items.length, totalPages: Math.ceil(items.length / limit) });
  }
  const decision = route.match(/\/petitions\/([^/]+)\/decide$/);
  if (decision) {
    const payload = JSON.parse(await new Promise((resolve) => { let body = ''; req.on('data', (chunk) => { body += chunk; }); req.on('end', () => resolve(body)); }));
    posts.push({ id: decision[1], ...payload });
    if (decision[1] === staleId) return json({ message: 'Grade changed after submission' }, 409);
    const petition = petitions.find(({ id }) => id === decision[1]);
    petition.status = payload.items[0].decision;
    petition.counts = { ...petition.counts, pending: 0, approved: petition.status === 'APPROVED' ? payload.items.length : 0, rejected: petition.status === 'REJECTED' ? payload.items.length : 0 };
    return json(petition);
  }
  const item = route.match(/\/petitions\/([a-f0-9]{24})$/);
  if (item) return json(petitions.find(({ id }) => id === item[1]));
  if (route.endsWith('/workbook')) return json({ revision: 0, componentVersions: {}, componentStates: {}, scheme: { version: 1, components }, rows: [absence, similar, zero].map((entry) => ({ ...entry, name: entry.studentName, notRegistered: false, components: {}, result: { total: null, totalMax: 100, complete: false } })) });
  if (route.includes('/sheets/')) return json({ sheet: { id: sheetId, slug: '211-midterm-2026-2027-first', ...term, revision: 0, workflowState: 'APPROVED' }, course: { id: course.courseId, code: '211', name: 'Economics' }, rules: components[0], capabilities: {} });
  return json({});
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const list = (locale = 'en', suffix = '') => `${base}/${locale}/admin/control/petitions${suffix}`;
  const withdrawals = base+'/ar/admin/control/withdrawals';
  await page.setViewportSize({width:1280,height:880});
  await page.goto(base+'/ar/admin/control/ic-transfers');
  await page.getByRole('button',{name:/تحديد كل الجاهزين.*2/}).click();
  await page.getByRole('button',{name:'مراجعة الترحيل'}).click();
  const preview=page.getByRole('dialog');
  assert.equal(await preview.getByText('17 / 20',{exact:true}).count(),2);
  assert.equal(opened.length,0);
  await preview.getByRole('button',{name:/تأكيد الترحيل/}).click();
  await preview.getByText('Sheet locked',{exact:true}).waitFor();
  assert.deepEqual(opened,[id(1),id(2)]);
  assert.deepEqual(transfers,[id(41),id(42)]);
  await page.setViewportSize({width:380,height:820});
  await page.goto(base+'/en/admin/control/ic-transfers');
  await page.getByRole('button',{name:/Select all ready.*2/}).waitFor();
  await page.getByPlaceholder('Search student, course or code').fill('IC-1');
  await page.getByRole('button',{name:/Select all ready.*1/}).waitFor();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  console.log('IC queue passed: multi-course review, pages, blocked registration, partial success, search and mobile.');
  yearFailure = 503;
  await page.setViewportSize({width:1280,height:880});
  await page.goto(withdrawals);
  const retry = page.getByRole('button',{name:'إعادة المحاولة',exact:true});
  await retry.waitFor();
  const rect = await retry.boundingBox();
  assert(Math.abs(rect.x+rect.width/2-640)<8);
  yearFailure = 0;
  let resolveYears;
  resumeYearLoad = new Promise(resolve => { resolveYears = resolve; });
  await retry.click();
  const busy = page.getByRole('button', {name: /جارٍ إعادة المحاولة/});
  await busy.waitFor();
  assert(await busy.isDisabled());
  resolveYears();
  resumeYearLoad = undefined;
  await retry.waitFor({state:'hidden'});
  await page.getByRole('button',{name:/211 · الاقتصاد/}).click();
  await page.waitForURL(/courseId=/);
  await page.getByRole('link',{name:'الاقتصاد'}).first().click();
  await page.getByText('رنا',{exact:true}).waitFor();
  await page.getByRole('button',{name:'رفض الطلب',exact:true}).click();
  const confirm=page.getByRole('button',{name:'تأكيد',exact:true});
  assert(await confirm.isDisabled());
  await page.getByRole('textbox',{name:'سبب الرفض'}).fill('Missing document');
  await confirm.click();
  await page.getByText('نور',{exact:true}).waitFor();
  await page.getByRole('link',{name:'العودة إلى الطلبات'}).click();
  await page.waitForURL(/courseId=/);
  await page.setViewportSize({width:375,height:820});
  yearFailure = 403;
  await page.goto(base+'/en/admin/control/withdrawals');
  await page.getByText(/permission to view this information/).waitFor();
  assert.equal(await page.getByRole('button',{name:'Retry',exact:true}).count(),0);
  yearFailure = 0;
  await page.getByRole('button',{name:'Withdrawal actions 12345'}).first().click();
  assert.equal(await page.getByText('Open course sheet',{exact:true}).count(),0);
  await page.getByText('View request & decision',{exact:true}).click();
  await page.getByText('Nour',{exact:true}).waitFor();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.equal(await page.getByRole('button',{name:'Approve withdrawal'}).count(),0);
  withdrawal.state='pending';
  await page.reload();
  await page.getByRole('button',{name:'Approve withdrawal',exact:true}).click();
  await page.getByRole('button',{name:'Confirm',exact:true}).click();
  await page.getByText('Approved by',{exact:true}).waitFor();
  assert.equal(await page.getByRole('link',{name:'Open course sheet'}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Reject request',exact:true}).count(),0);
  console.log('Withdrawals passed: localized retry, grouping, navigation, rejection and decision history.');
  await page.setViewportSize({width:1280,height:820});
  await page.goto(list('ar'));
  const absentChange = page.getByRole('group', { name: 'من غائب إلى 11' });
  await absentChange.waitFor();
  assert.equal(await absentChange.locator('svg').evaluate((node) => getComputedStyle(node).rotate), '180deg');
  await page.getByRole('group', { name: 'من 20 إلى محروم' }).waitFor();
  await page.getByRole('row').filter({ hasText: 'Reason 2' }).getByRole('group', { name: 'من 0 إلى 12' }).waitFor();

  const filtered = '?courseId=economics&courseLevel=1';
  await page.goto(list('en', filtered));
  const firstRow = page.getByRole('row').filter({ hasText: 'Reason 1' });
  await firstRow.getByRole('button', { name: 'Petition actions' }).click();
  await page.getByRole('option', { name: 'Open Course Control Sheet' }).click();
  await page.waitForURL(/\/211-midterm-2026-2027-first\?search=271677&studentCode=271677$/);
  await page.getByText('271677', { exact: true }).waitFor();
  assert.equal(await page.getByText('1271677', { exact: true }).count(), 0);

  await page.goto(list('en', filtered));
  await page.getByRole('group', { name: 'From Absent to 11' }).waitFor();
  await page.getByRole('row').filter({ hasText: 'Reason 2' }).getByRole('button', { name: 'Petition actions' }).click();
  await page.getByRole('option', { name: 'Open Course Control Sheet' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /1271677/ }).click();
  await page.waitForURL(/search=1271677&studentCode=1271677$/);

  const openBulk = async (name) => {
    await page.getByRole('button', { name, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    return dialog;
  };
  await page.goto(list('en', filtered));
  await page.getByRole('row').filter({ hasText: 'Reason 1' }).getByRole('checkbox').check();
  const selected = await openBulk('Approve selected');
  await selected.getByText('Approve 1 petition covering 1 student grade change.', { exact: true }).waitFor();
  assert.equal(posts.length, 0);
  await selected.getByRole('button', { name: 'Confirm approval', exact: true }).click();
  await selected.getByText(/Saved 1 of 1 petitions/).waitFor();
  assert.deepEqual(posts.map((post) => post.id), [id(1)]);
  assert.equal(petitions[1].status, 'PENDING');

  reset();
  staleId = id(2);
  await page.goto(list('en', filtered));
  const all = await openBulk('Approve all');
  await all.getByText('Approve 2 petitions covering 3 student grade changes.', { exact: true }).waitFor();
  assert(requests.some((query) => query.page === '2' && query.limit === '100' && query.courseId === 'economics'));
  petitions.unshift({ ...petitions[0], id: id(4), reason: 'Arrived after confirmation' });
  await all.getByRole('button', { name: 'Confirm approval', exact: true }).click();
  await all.getByText(/Saved 1 of 2 petitions/).waitFor();
  await all.getByText('Grade changed after submission', { exact: true }).waitFor();
  assert.deepEqual(posts.map((entry) => entry.id), [id(1), id(2)]);
  assert.equal(petitions.find((entry) => entry.id === id(4)).status, 'PENDING');
  assert.equal(petitions.find((entry) => entry.id === id(3)).status, 'PENDING');

  reset();
  await page.goto(list('en', filtered));
  await page.getByRole('row').filter({ hasText: 'Reason 1' }).getByRole('checkbox').check();
  await page.getByRole('button', { name: /^212 · Law/ }).click();
  await page.getByRole('button', { name: 'Approve selected', exact: true }).waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: /^211 · Economics/ }).click();
  const reject = await openBulk('Reject all');
  await reject.getByText('Reject 2 petitions covering 3 student grade changes.', { exact: true }).waitFor();
  await reject.getByRole('button', { name: 'Confirm rejection', exact: true }).click();
  await reject.getByText(/Saved 2 of 2 petitions/).waitFor();
  assert(posts.every((entry) => entry.items.every((item) => item.decision === 'REJECTED')));
  assert.equal(petitions[2].status, 'PENDING');

  await page.goto(list('en', `${filtered}&viewer=1`));
  await page.getByRole('group', { name: 'From Absent to 11' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Approve all', exact: true }).count(), 0);
  assert.equal(await page.getByRole('checkbox').count(), 0);
  console.log('Petitions passed: RTL and LTR grade changes, exact student deep links, selection, pagination, conflict and read-only permissions.');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
