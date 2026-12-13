import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const web = path.join(root, 'apps/web');
const output = path.join(root, 'outputs/portal-regressions');
const requireWeb = createRequire(path.join(web, 'package.json'));
const { chromium } = createRequire(path.join(root, 'apps/api/package.json'))('playwright');
const { webpack } = requireWeb('next/dist/compiled/webpack/webpack');
await fs.mkdir(output, { recursive: true });
const write = (name, source) => fs.writeFile(path.join(output, name), source);
await write('loader.cjs', `const ts=require(${JSON.stringify(requireWeb.resolve('typescript'))});module.exports=source=>ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,esModuleInterop:true}}).outputText;`);
await write('navigation.ts', `export const useParams=()=>({locale:location.pathname.split('/')[1]});export const usePathname=()=>location.pathname;export const useSearchParams=()=>new URLSearchParams(location.search);const router={push:()=>{},replace:url=>setTimeout(()=>history.replaceState(null,'',url),500)};export const useRouter=()=>router;`);
await write('auth.ts', `
  const params = new URLSearchParams(location.search);
  export const useAuth = () => ({ user: {
    _id: 'synthetic', role: params.get('role') || 'student', name: 'Synthetic',
    mustChangePassword: false, permissions: [
      ...(params.has('delete') ? ['attendance.delete'] : []),
      ...(location.pathname.endsWith('/students') ? ['students.read'] : []),
      ...(params.has('tuition') ? ['tuition.read'] : []),
      ...(location.pathname.endsWith('/control') ? ['control.access', 'control.sheets.view'] : []),
      ...(params.has('levelOne') ? ['registration.level_one.register'] : []),
    ],
  } });
`);
await write('image.tsx', `import React from 'react';export default function Image({fill,priority,unoptimized,...props}){return <img {...props}/>;}`);
await write('dynamic.tsx', `import React from 'react';export default function dynamic(load){const Component=React.lazy(async()=>{const result=await load();return {default:result.default??result};});return props=><React.Suspense fallback={null}><Component {...props}/></React.Suspense>;}`);
await write('link.tsx', `import React from 'react';export default function Link({children,...props}){return <a {...props}>{children}</a>;}`);
await write('api.ts', `
  import { AxiosError } from 'axios';
  const request = async ({ url, params, method, data }) => {
    const query = new URLSearchParams(params);
    if (url.startsWith('/admin/control')) query.set('fixtureApproval', new URLSearchParams(location.search).get('approval') ?? '');
    const response = await fetch('/fixture' + url + (query.size ? '?' + query : ''), {
      method, ...(data ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {}),
    });
    const body = await response.json();
    if (!response.ok && url.endsWith('/qr')) throw new AxiosError(body.message, undefined, undefined, undefined, { status: response.status });
    return body;
  };
  export const apiBaseUrl = '';
  export const getApiErrorMessage = e => e.message || 'Error';
  export const getApiErrorDetails = e => e;
  export default { request, get: (url, config) => request({ url, ...config }),
    post: (url, data) => request({ url, data, method: 'POST' }),
    patch: (url, data) => request({ url, data, method: 'PATCH' }),
    delete: (url, config) => request({ url, ...config, method: 'DELETE' }) };
`);
await write('api-client.ts', `import api from './api';export const apiGet=async(url,config)=>(await api.get(url,config)).data;export const apiPost=async(url,body)=>{const response=await fetch('/fixture'+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw new Error(result.message);return result.data};export const apiPatch=apiPost;export const apiDelete=apiPost;`);
await write('entry.tsx', `
  import React from 'react';import {createRoot} from 'react-dom/client';import {NextIntlClientProvider} from 'next-intl';
  import Attendance from '@/app/[locale]/admin/attendance/page';
  import Control from '@/app/[locale]/admin/control/page';
  import Students from '@/app/[locale]/admin/students/page';
  import Courses from '@/app/[locale]/dashboard/courses/page';
  import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
  import Dashboard from '@/app/[locale]/dashboard/page';import Quizzes from '@/app/[locale]/dashboard/quizzes/page';
  import {MaterialUploadProvider} from '@/features/courses/material-upload-provider';
  import {FilterBar} from '@/components/ui/filter-bar';import {PasswordRequirementDialog} from '@/features/students/components/password-requirement-dialog';
  import {useTableState} from '@/hooks/use-table-state';
  import ar from '@/messages/ar.json';import en from '@/messages/en.json';
  const locale=location.pathname.split('/')[1];document.documentElement.dir=locale==='ar'?'rtl':'ltr';
  const client=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:60000}}});window.client=client;
  function App(){const [view,setView]=React.useState('search');window.view=setView;const {search,setSearch}=useTableState({defaultFilters:{}});const [,tick]=React.useState(0);
    React.useEffect(()=>{const t=setInterval(()=>tick(n=>n+1),30);return()=>clearInterval(t)},[]);
    return <>{view==='search'?<><FilterBar search={search} onSearchChange={setSearch} searchPlaceholder="Search fixture"/><button onClick={()=>setSearch('external')}>External reset</button><output>{search}</output></>:view==='home'?<Dashboard/>:view==='quizzes'?<Quizzes/>:<PasswordRequirementDialog summary={{totalStudents:8020,mustChangeCount:83,allEnabled:false,anyEnabled:true}} isAr={locale==='ar'} busy={false} onClose={()=>{}} onSave={async enabled=>{window.saved=enabled}}/>}</>;
  }
  const content = location.pathname.endsWith('/control') ? <Control/> : location.pathname.endsWith('/students') ? <Students/> : location.pathname.endsWith('/attendance') ? <Attendance/> : location.pathname.endsWith('/courses') ? <Courses/> : <App/>;
  createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale={locale} messages={locale==='ar'?ar:en} timeZone="Africa/Cairo"><QueryClientProvider client={client}><MaterialUploadProvider locale={locale}>{location.pathname.endsWith('/admin/students')?<div data-admin-shell=""><main data-admin-content="" className="p-3">{content}</main></div>:content}</MaterialUploadProvider></QueryClientProvider></NextIntlClientProvider>);
`);
await new Promise((resolve, reject) => webpack({
  mode: 'development', devtool: false, context: web,
  entry: path.join(output, 'entry.tsx'), output: { path: output, filename: 'app.js', publicPath: '/' },
  resolve: { extensions: ['.tsx', '.ts', '.js'], modules: [path.join(web, 'node_modules'), 'node_modules'], alias: {
    'next/navigation': path.join(output, 'navigation.ts'), 'next/image': path.join(output, 'image.tsx'), 'next/dynamic': path.join(output, 'dynamic.tsx'), 'next/link': path.join(output, 'link.tsx'),
    '@/lib/api': path.join(output, 'api.ts'), '@/lib/api-client': path.join(output, 'api-client.ts'), '@/providers/auth-provider': path.join(output, 'auth.ts'), '@': path.join(web, 'src'),
  } },
  module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(output, 'loader.cjs') }] },
}, (error, stats) => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve()));
const cssPath = path.join(web, 'src/app/globals.css');
const css = await requireWeb('postcss')([requireWeb('@tailwindcss/postcss')({ base: web })])
  .process(await fs.readFile(cssPath, 'utf8'), { from: cssPath });
await write('courses.css', css.css);
const fixtureCourse = { _id:'course-fixture', code:'413', name:'Applied economics and statistical research methods', nameAr:'مبادئ الاقتصاد التطبيقي وطرق البحث الإحصائي', level:'3', creditHours:3, syllabusPdfUrl:'/fixture/syllabus', isRegistered:true };
let catalogVisible = true;
let hasApprovedCourses = true;
let studentBlocked = false;
const quiz = { _id:'quiz-fixture', title:'Portal fixture quiz', courseId:'course-fixture', courseCode:'TEST', courseName:'Synthetic course', durationMinutes:10, totalMarks:10, passingMarks:5, questionsCount:1, isOpen:true, isEnded:false, isSubmitted:false };
let requiredCodes = ['20260001', '20260002'];
const studentUpdates = [];
const attendanceSession = {
  _id: 'session-fixture', courseCode: 'TEST', courseName: 'Synthetic course', level: '3',
  sessionType: 'section', academicPosition: 'instructor', createdByName: 'مختار زاهر',
  createdByNameAr: 'م. مختار زاهر', createdByNameEn: 'TA. Mokhtar Zaher',
  startsAt: '2026-10-02T19:40:00Z', status: 'CLOSED',
};
const attendanceRecord = {
  _id: 'record-fixture', studentName: 'Synthetic attendee', studentCode: '20260001',
  method: 'manual', status: 'present', checkedInAt: attendanceSession.startsAt,
};
let attendanceRecords = [];
let attendanceSessionAvailable = true;
let attendanceRecordReads = 0;
let attendanceSessionStatus = 'CLOSED';
let attendanceQrReads = 0;
let attendanceClosesBeforeQr = false;
const attendanceDeletes = [];
const levelOneStudent = {
  _id: 'first-year-fixture', studentCode: '26090001', fullName: 'Synthetic learner',
  fullNameAr: 'طالب تجريبي', level: '1', academicYear: '2026-2027',
  enrollmentStatus: 'active', nationalId: '00000000000000',
  seatNumber: '4122',
  registrationSummary: { academicYear: '2026-2027', semester: 'first', status: 'not_registered' },
};
const tuitionStudent = { ...levelOneStudent, tuitionFeesStatus: 'unpaid', isBlocked: true, blockReason: 'Fixture arrears' };
const tuitionChanges = [];
const registrations = [];
const registrationOptions = [];
const controlCourses = ['PENDING_APPROVAL', 'APPROVED', 'PENDING_APPROVAL', 'PENDING_APPROVAL'].map((workflowState, index) => ({
  courseId: String(index + 1).padStart(24, '0'),
  code: String(111 + index),
  name: `Control fixture course ${index + 1}`,
  nameAr: `مقرر تجريبي ${index + 1}`,
  level: '1',
  rosterCount: 50,
  components: ['midterm', 'final'].map((key) => ({
    key, sheetId: `${key}-${index}`, workflowState, locked: index === 2, entered: 48, published: 0,
  })),
}));
const approvalPreviews = [];
const approvalWrites = [];
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/attendance/sessions/session-fixture/live') {
    res.writeHead(204).end();
    return;
  }
  if (url.pathname.startsWith('/fixture')) {
    const endpoint = url.pathname.slice('/fixture'.length);
    let data = {};
    if (endpoint === '/students/me/quizzes') data = [quiz];
    else if (endpoint === '/students/me/course-quizzes') data = [];
    else if (endpoint === '/students/me/profile') data = { studentCode:'TEST',fullName:'Synthetic',level:'1',isBlocked:studentBlocked };
    else if (endpoint === '/portal-settings') data = { syllabiVisible:catalogVisible, registrationVisible:true };
    else if (endpoint === '/students/me/attendance-history') data = { summary: { totalSessions: 0, presentCount: 0, lateCount: 0, attendanceRate: 0 } };
    else if (endpoint === '/attendance/student/live-sessions') data = { sessions: [] };
    else if (endpoint === '/attendance/my-classes') data = [];
    else if (endpoint === '/admin/control/me') {
      const approval = url.searchParams.get('fixtureApproval');
      data = { canView: true, canApprove: approval === 'midterm', canApproveFinal: approval === 'final' };
    } else if (endpoint === '/admin/control/courses/status') {
      data = {
        courseIds: controlCourses.map(({ courseId }) => courseId),
        items: controlCourses.flatMap(({ courseId, components }) =>
          components.map((sheet) => ({ ...sheet, courseId, slug: null })),
        ),
      };
    } else if (endpoint === '/admin/control/courses') {
      data = { items: controlCourses };
    } else if (endpoint.startsWith('/admin/control/sheets/bulk-approve')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body);
      if (endpoint.endsWith('/preview')) {
        approvalPreviews.push(payload);
        data = { rows: controlCourses.filter((course) => payload.courseIds.includes(course.courseId)).map((course) => {
          const component = payload.components[0];
          const sheet = course.components.find((entry) => entry.key === component);
          const reason = sheet.locked ? 'SHEET_LOCKED'
            : sheet.workflowState === 'APPROVED' ? 'ALREADY_APPROVED'
              : !payload.allowMissing ? 'RESULT_INCOMPLETE' : undefined;
          return { courseId: course.courseId, component, ...(reason ? { reason } : { sheetId: sheet.sheetId, expectedRevision: 7 }) };
        }) };
      } else {
        approvalWrites.push(payload);
        data = { results: payload.sheets.map(({ sheetId }) => {
          if (sheetId === 'midterm-3') return { sheetId, approved: false, reason: 'STALE_REVISION' };
          const sheet = controlCourses.flatMap((course) => course.components).find((entry) => entry.sheetId === sheetId);
          sheet.workflowState = 'APPROVED';
          return { sheetId, approved: true };
        }) };
      }
    }
    else if (endpoint === '/attendance/sessions') {
      const stats = { totalCheckedIn: attendanceRecords.length, presentCount: attendanceRecords.length, lateCount: 0 };
      const total = Number(attendanceSessionAvailable);
      const status = attendanceSessionStatus;
      data = {
        sessions: attendanceSessionAvailable ? [{ ...attendanceSession, status, expiresAt: new Date(Date.now() + 600_000).toISOString(), qrRotationSeconds: 60, stats }] : [],
        kpi: { ...stats, totalSessions: total, activeSessions: status === 'OPEN' ? total : 0 },
        total, page: 1, limit: 20, totalPages: total, filters: { levels: [], courses: [] },
      };
    } else if (endpoint === '/attendance/sessions/session-fixture/qr') {
      attendanceQrReads++;
      if (attendanceClosesBeforeQr) {
        attendanceSessionStatus = 'CLOSED';
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ message: 'Session closed' }));
        return;
      }
      data = { token: 'fixture-token', manualCode: '123456', checkInUrl: '/ar/attendance/check-in', rotationSeconds: 60, remainingSeconds: 60, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    } else if (endpoint === '/attendance/sessions/session-fixture' && req.method === 'DELETE') {
      attendanceDeletes.push(attendanceSession._id);
      data = { deletedCount: attendanceRecords.length };
      attendanceSessionAvailable = false;
      attendanceRecords = [];
    } else if (endpoint === '/attendance/sessions/session-fixture/records') {
      if (req.method === 'DELETE') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const { recordIds } = JSON.parse(body);
        attendanceDeletes.push(recordIds);
        const before = attendanceRecords.length;
        attendanceRecords = attendanceRecords.filter(record => !recordIds.includes(record._id));
        data = { deletedCount: before - attendanceRecords.length };
      } else {
        attendanceRecordReads++;
        data = { items: attendanceRecords, total: attendanceRecords.length, page: 1, totalPages: 1 };
      }
    }
    else if (endpoint === '/students/me/syllabi') data = { academicYear:'2026-2027', semester:'second', registeredCourses:hasApprovedCourses ? [fixtureCourse] : [], availableLevelCourses:[{ _id:'second-fixture', code:'414', name:'Statistics', nameAr:'الإحصاء', level:'3' }] };
    else if (endpoint === '/admin/students/tuition/stats') {
      data = { total: 1, blocked: Number(tuitionStudent.isBlocked), paid: Number(!tuitionStudent.isBlocked), unpaid: Number(tuitionStudent.isBlocked), exempt: 0 };
    } else if (endpoint === '/admin/students/tuition/list') {
      data = { items: [tuitionStudent], total: 1, page: 1, totalPages: 1 };
    } else if (endpoint === '/admin/students/tuition/first-year-fixture/status' && req.method === 'PATCH') {
      let body = ''; for await (const chunk of req) body += chunk;
      const change = JSON.parse(body);
      tuitionChanges.push(change);
      Object.assign(tuitionStudent, change);
      data = { message: 'Tuition status updated' };
    } else if (endpoint === '/admin/students') {
      const search = url.searchParams.get('search');
      const isStudentLookup = url.searchParams.get('limit') === '10';
      if (isStudentLookup) {
        assert.ok(search);
        assert.equal(url.searchParams.get('level'), '1');
        assert.equal(url.searchParams.get('enrollmentStatus'), 'active');
      }
      const items = !isStudentLookup || levelOneStudent.studentCode.includes(search) ? [levelOneStudent] : [];
      data = { items, total: items.length, page: 1, totalPages: 1 };
    } else if (endpoint === '/admin/academic-years/options') {
      data = { items: ['2026-2027'], currentYear: '2026-2027' };
    } else if (endpoint === '/admin/registrations/level-one/options' || endpoint === '/admin/registrations/level-one') {
      let body = '';for await (const chunk of req) body += chunk;
      const selection = JSON.parse(body);
      if (endpoint.endsWith('/options')) {
        registrationOptions.push(selection);
        data = { courses: [{ code: 'SYNTH101', name: 'Synthetic course', nameAr: 'مقرر تجريبي', creditHours: 3 }],
          students: [{ studentCode: levelOneStudent.studentCode, status: 'eligible' }] };
      } else {
        registrations.push(selection);
        data = { results: [{ studentCode: levelOneStudent.studentCode, status: 'registered' }] };
      }
    }
    else if (endpoint === '/admin/students-must-change-password-summary') {
      data = {
        totalStudents: 8038,
        mustChangeCount: requiredCodes.length,
        allEnabled: false,
        anyEnabled: requiredCodes.length > 0,
      };
    }
    else if (endpoint === '/admin/students-must-change-password-codes') data = {items:requiredCodes,total:requiredCodes.length,totalPages:1};
    else if (endpoint === '/admin/students-password-requirement' && req.method === 'POST') {
      let body = '';for await (const chunk of req) body += chunk;
      const update = JSON.parse(body);studentUpdates.push(update);
      if (!['20260001','20260002'].includes(update.studentCode)) {
        res.writeHead(404, {'Content-Type':'application/json'});res.end(JSON.stringify({message:'Student not found'}));return;
      }
      requiredCodes = requiredCodes.filter(code => code !== update.studentCode);
      if (update.enabled) requiredCodes.push(update.studentCode);
      data = update;
    }
    res.setHeader('Content-Type', 'application/json');res.end(JSON.stringify({success:true,data,timestamp:new Date().toISOString()}));return;
  }
  if (url.pathname.endsWith('.js')) {res.setHeader('Content-Type','text/javascript');res.end(await fs.readFile(path.join(output,path.basename(url.pathname))));return;}
  if (url.pathname === '/courses.css') {res.setHeader('Content-Type','text/css');res.end(css.css);return;}
  const styles = /\/(courses|control|students)$/.test(url.pathname) ? '<link rel="stylesheet" href="/courses.css">' : '';
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+ styles +'<div id="root"></div><script src="/app.js"></script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

const setTheme = (page, theme) => page.evaluate((value) => {
  document.documentElement.dataset.theme = value;
}, theme);

const readButtonColors = (button) => button.evaluate(async (node) => {
  await Promise.all(node.getAnimations().map((animation) => animation.finished));
  const style = getComputedStyle(node);
  const sample = node.ownerDocument.createElement('span');
  node.append(sample);
  const readColor = (token) => {
    sample.style.color = 'var(' + token + ')';
    return getComputedStyle(sample).color;
  };
  const colors = {
    background: style.backgroundColor,
    border: style.borderTopColor,
    text: style.color,
    themeBorder: readColor('--border'),
    hoverBackground: readColor('--card-hover'),
    primary: readColor('--primary'),
  };
  sample.remove();
  return colors;
});

const assertOutlineHover = async (button, context) => {
  const resting = await readButtonColors(button);
  assert.equal(resting.border, resting.themeBorder, `${context} border`);
  assert.notEqual(resting.background, resting.hoverBackground, `${context} resting background`);
  await button.hover();
  const hovered = await readButtonColors(button);
  assert.equal(hovered.background, hovered.hoverBackground, `${context} hover background`);
  assert.equal(hovered.text, resting.text, `${context} hover text color`);
};

let browser;
try {
  browser = await chromium.launch({headless:true});
  for (const [locale, account] of [['ar', 'admin'], ['en', 'staff&levelOne=1'], ['ar', 'staff']]) {
    const messages = JSON.parse(await fs.readFile(path.join(web, 'src/messages', `${locale}.json`), 'utf8'));
    const t = messages.levelOneRegistration;
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const start = registrations.length;
    const optionsBefore = registrationOptions.length;
    await page.goto(`http://127.0.0.1:${server.address().port}/${locale}/admin/students?role=${account}`);
    await page.getByText(levelOneStudent.studentCode, { exact: true }).first().waitFor();
    const trigger = page.getByRole('button', { name: t.title, exact: true });
    if (account === 'staff') {
      assert.equal(await trigger.count(), 0);
      assert.equal(await page.locator('[data-admin-action-group]').count(), 0, 'Read-only staff have no registry action bar');
    } else {
      if (locale === 'ar') {
        await page.getByRole('button', { name: messages.common.copy, exact: true }).first().waitFor();
        await page.getByText(messages.courseTimetable.semesters.first, { exact: false }).first().waitFor();
      }
      await trigger.click();
      const dialog = page.getByRole('dialog', { name: t.title });
      const review = dialog.getByRole('button', { name: t.review, exact: true });
      assert.equal(await review.isEnabled(), false);
      assert.equal(registrationOptions.length, optionsBefore, 'opening an empty dialog does not request course options');
      const search = dialog.getByRole('textbox', { name: t.searchStudents });
      await search.fill(levelOneStudent.studentCode);
      const suggestion = dialog.getByRole('list', { name: t.searchResults }).getByRole('button');
      await suggestion.click();
      await dialog.getByRole('checkbox', { name: /SYNTH101/ }).waitFor();
      assert.deepEqual(registrationOptions.at(-1)?.studentCodes, [levelOneStudent.studentCode]);
      await dialog.getByRole('button', { name: t.removeStudent.replace('{code}', levelOneStudent.studentCode) }).click();
      assert.equal(await review.isEnabled(), false);
      await search.fill(levelOneStudent.studentCode);
      await suggestion.click();
      await dialog.getByRole('checkbox', { name: /SYNTH101/ }).click();
      await review.click();
      assert.equal(registrations.length, start, 'review does not register students');
      await dialog.getByRole('button', { name: t.confirm, exact: true }).click();
      await dialog.getByText(t.statuses.registered, { exact: false }).waitFor();
      assert.deepEqual(registrations.at(-1), {
        studentCodes: [levelOneStudent.studentCode], courseCodes: ['SYNTH101'], academicYear: '2026-2027', semester: 'first',
      });
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  for (const locale of ['ar', 'en']) {
    const isAr = locale === 'ar';
    const messages = JSON.parse(await fs.readFile(path.join(web, 'src/messages', `${locale}.json`), 'utf8'));
    const page = await browser.newPage({ viewport: { width: 320, height: 780 }, hasTouch: true });
    const url = `http://127.0.0.1:${server.address().port}/${locale}/admin/students`;
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    await page.goto(`${url}?role=admin`);
    const row = page.getByRole('row').filter({ hasText: levelOneStudent.studentCode });
    await row.waitFor();
    assert.equal(await row.evaluate((node) => getComputedStyle(node).display), 'grid');
    assert.ok(await fits(), `The ${locale} student registry fits at 320px`);
    const actions = page.locator('[data-admin-action-group]');
    const add = actions.getByRole('button', { name: messages.students.addStudent, exact: true });
    const upload = actions.getByRole('button', { name: isAr ? 'رفع الطلاب' : 'Upload Students', exact: true });
    const pageTools = actions.getByRole('button', { name: isAr ? 'أدوات الصفحة' : 'Page tools', exact: true });
    const exportName = isAr ? 'تصدير Excel' : 'Export Excel';
    for (const shortcut of [add, upload]) {
      const { width, height } = await shortcut.boundingBox();
      assert.equal(width, 44);
      assert.ok(height >= 44);
      assert.equal(await shortcut.locator('span').last().evaluate((node) => getComputedStyle(node).position), 'absolute');
    }
    await add.tap();
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await upload.tap();
    await page.getByRole('dialog', { name: isAr ? 'رفع ملف بيانات الطلاب' : 'Bulk Upload Students' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal(await actions.getByRole('button', { name: exportName, exact: true }).count(), 0);
    await pageTools.press('Enter');
    const toolsMenu = page.getByRole('menu');
    assert.equal(await toolsMenu.getAttribute('dir'), isAr ? 'rtl' : 'ltr');
    await toolsMenu.getByRole('menuitem', { name: exportName, exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await toolsMenu.waitFor({ state: 'hidden' });
    await page.waitForFunction((label) => document.activeElement?.textContent?.trim() === label, isAr ? 'أدوات الصفحة' : 'Page tools');
    const details = row.getByRole('button', { name: isAr ? /تفاصيل الطالب/ : /Details for student/ });
    assert.equal(await row.getByText('4122', { exact: true }).isVisible(), false);
    await details.press('Enter');
    assert.equal(await details.getAttribute('aria-expanded'), 'true');
    await row.getByText('4122', { exact: true }).waitFor();
    const selection = row.getByRole('checkbox');
    await selection.click();
    const menu = row.getByRole('button', { name: `${messages.common.actions} · ${levelOneStudent.studentCode}` });
    const menuBox = await menu.boundingBox();
    assert.ok(menuBox?.width >= 44 && menuBox?.height >= 44, 'The student row menu has a 44px touch target');
    const detailsBox = await details.boundingBox();
    assert.ok(detailsBox?.width >= 44 && detailsBox?.height >= 44, 'The details toggle has a 44px touch target');
    assert.equal(menuBox.y, detailsBox.y, 'The row controls share the same header line');
    const [cardBox, wideBox] = await Promise.all([
      row.boundingBox(),
      row.locator('[data-record-wide]').boundingBox(),
    ]);
    assert.ok(wideBox?.width >= cardBox.width - 28, 'Expanded details use the full card width');
    await menu.click();
    await page.getByRole('menuitem', { name: isAr ? 'عرض الملف الكامل' : 'View Full Profile' }).waitFor();
    await page.keyboard.press('Escape');
    const search = page.getByRole('textbox', { name: messages.students.searchPlaceholder });
    await search.fill(levelOneStudent.studentCode);
    await page.waitForURL(/search=26090001/);
    for (const width of [360, 390, 430, 768, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      assert.ok(await fits(), `The ${locale} student registry fits at ${width}px`);
      assert.equal(await selection.getAttribute('aria-checked'), 'true');
      assert.equal(await search.inputValue(), levelOneStudent.studentCode);
    }
    assert.equal(await row.evaluate((node) => getComputedStyle(node).display), 'table-row');
    assert.equal(await add.innerText(), messages.students.addStudent);
    assert.equal(await upload.innerText(), isAr ? 'رفع الطلاب' : 'Upload Students');
    assert.equal(await pageTools.isVisible(), false);
    await actions.getByRole('button', { name: exportName, exact: true }).waitFor();

    await page.setViewportSize({ width: 390, height: 844 });
    for (const theme of ['light', 'dark']) {
      await setTheme(page, theme);
      assert.ok(await fits(), `The ${locale} student cards fit in ${theme} mode`);
      const colors = await readButtonColors(pageTools);
      assert.equal(colors.border, colors.themeBorder, `${locale} ${theme} page tools border`);
    }
    await page.screenshot({ path: path.join(output, `students-${locale}-mobile.png`), fullPage: true });
    const tuitionTab = page.getByRole('tab', { name: isAr ? 'المصروفات' : 'Tuition', exact: true });
    const inactiveBackground = await tuitionTab.evaluate((node) => getComputedStyle(node).backgroundColor);
    await tuitionTab.click();
    assert.equal(await tuitionTab.getAttribute('aria-selected'), 'true');
    await tuitionTab.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
    assert.notEqual(await tuitionTab.evaluate((node) => getComputedStyle(node).backgroundColor), inactiveBackground);
    await row.getByText(isAr ? 'محجوب' : 'Blocked', { exact: true }).waitFor();
    await row.getByRole('button', { name: isAr ? /تفاصيل المصروفات/ : /Tuition details/ }).click();
    await row.getByText('Fixture arrears', { exact: true }).waitFor();
    assert.ok(await fits(), `The ${locale} tuition cards fit at 390px`);
    const unblock = row.getByRole('button', { name: isAr ? 'إلغاء الحجب' : 'Unblock', exact: true });
    assert.ok((await unblock.boundingBox())?.height >= 44, 'Unblock has a 44px touch target');
    await unblock.click();
    await row.getByText(isAr ? 'مفعّل' : 'Active', { exact: true }).waitFor();
    assert.deepEqual(tuitionChanges.at(-1), { isBlocked: false, tuitionFeesStatus: 'paid' });
    const block = row.getByRole('button', { name: isAr ? 'حجب' : 'Block', exact: true });
    await block.click();
    await row.getByText(isAr ? 'محجوب' : 'Blocked', { exact: true }).waitFor();
    assert.deepEqual(tuitionChanges.at(-1), {
      isBlocked: true,
      tuitionFeesStatus: 'unpaid',
      blockReason: 'عدم سداد المصروفات الدراسية',
    });

    await page.goto(`${url}?role=staff&tuition=1&tab=tuition`);
    await row.getByText(isAr ? 'محجوب' : 'Blocked', { exact: true }).waitFor();
    assert.equal(await unblock.count(), 0);
    assert.equal(await block.count(), 0);
    assert.equal(await row.getByRole('checkbox').count(), 0);
    tuitionStudent.blockReason = 'Fixture arrears';
    await page.close();

    const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await desktop.goto(`${url}?role=admin`);
    const desktopActions = desktop.locator('[data-admin-action-group]');
    const desktopAdd = desktopActions.getByRole('button', { name: messages.students.addStudent, exact: true });
    await desktopAdd.waitFor();
    const desktopButtons = await desktopActions.getByRole('button').all();
    assert.equal(desktopButtons.length, 6, `All ${locale} desktop actions are visible`);
    const secondaryButtons = desktopButtons.slice(1);
    const addBox = await desktopAdd.boundingBox();
    const uploadBox = await secondaryButtons[0].boundingBox();
    assert.equal(addBox.x > uploadBox.x, isAr, `The ${locale} primary action is at the start of the toolbar`);

    for (const theme of ['light', 'dark']) {
      await desktop.mouse.move(0, 0);
      await setTheme(desktop, theme);
      const primary = await readButtonColors(desktopAdd);
      assert.equal(primary.background, primary.primary, `${locale} ${theme} primary background`);

      for (const button of secondaryButtons) {
        await assertOutlineHover(button, `${locale} ${theme} ${await button.getAttribute('title')}`);
      }

      await desktopAdd.focus();
      await desktop.keyboard.press('Tab');
      assert.ok(await secondaryButtons[0].evaluate((node) => node.matches(':focus-visible') && getComputedStyle(node).boxShadow !== 'none'));

      await desktopAdd.click();
      const addDialog = desktop.getByRole('dialog');
      const cancel = addDialog.getByRole('button', { name: isAr ? 'إلغاء' : 'Cancel', exact: true });
      await assertOutlineHover(cancel, `${locale} ${theme} add student dialog cancel`);
      await desktop.keyboard.press('Escape');
      await addDialog.waitFor({ state: 'hidden' });

      await desktop.getByRole('tab', { name: isAr ? 'المصروفات' : 'Tuition', exact: true }).click();
      for (const name of isAr ? ['تصدير الكشف (.xlsx)', 'تحميل شيت النموذج (.xlsx)'] : ['Export List (.xlsx)', 'Download Template']) {
        await assertOutlineHover(desktopActions.getByRole('button', { name, exact: true }), `${locale} ${theme} ${name}`);
      }
      await desktop.getByRole('tab', { name: isAr ? 'الطلبة' : 'Students', exact: true }).click();
    }
    await desktop.close();
  }
  for (const locale of ['en','ar']) {
    requiredCodes = ['20260001', '20260002'];studentUpdates.length = 0;
    const page = await browser.newPage();const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
    await page.goto(`http://127.0.0.1:${server.address().port}/${locale}/dashboard`);
    const input = page.getByRole('textbox');await input.fill('20');
    await page.waitForTimeout(350);await input.press('End');await input.pressSequentially('26012345',{delay:15});
    await page.waitForTimeout(1100);assert.equal(await input.inputValue(),'2026012345');assert.equal(await page.locator('output').textContent(),'2026012345');
    await page.getByRole('button',{name:locale==='ar'?'مسح البحث':'Clear search'}).click();await page.waitForTimeout(600);assert.equal(await input.inputValue(),'');
    await page.getByRole('button',{name:'External reset'}).click();await page.waitForFunction(()=>document.querySelector('input').value==='external');
    for (const view of ['home','quizzes','home','quizzes']) {
      await page.evaluate(v=>window.view(v),view);
      await page.waitForFunction(()=>Boolean(window.client.getQueryData(['student-online-quizzes'])?.quizzes));
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(()=>Array.isArray(window.client.getQueryData(['student-online-quizzes']).quizzes)),true);
    }
    await page.evaluate(()=>window.view('passwords'));const dialog=page.getByRole('dialog');await dialog.getByText('20260001',{exact:true}).waitFor();
    const toggle=dialog.getByRole('switch',{name:locale==='ar'?'إلزام جميع الطلاب بتغيير كلمة المرور':'Require all students to change their password'});assert.equal(await toggle.getAttribute('aria-checked'),'false');
    const save=dialog.getByRole('button',{name:locale==='ar'?'حفظ للجميع':'Save for all students',exact:true});
    await save.click();assert.equal(await page.evaluate(()=>window.saved),false);
    await toggle.click();await save.click();assert.equal(await page.evaluate(()=>window.saved),true);
    const codeInput=dialog.getByRole('textbox',{name:locale==='ar'?'كود الطالب':'Student code'});
    const individualToggle=dialog.getByRole('switch',{name:locale==='ar'?'إلزام هذا الطالب بتغيير كلمة المرور':'Require this student to change their password'});
    const individualSave=dialog.getByRole('button',{name:locale==='ar'?'حفظ لهذا الطالب فقط':'Save for this student only',exact:true});
    await dialog.getByRole('button',{name:'20260001',exact:true}).click();
    assert.equal(await codeInput.inputValue(),'20260001');assert.equal(await individualToggle.getAttribute('aria-checked'),'true');
    await individualToggle.click();await individualSave.click();
    await dialog.getByRole('status').waitFor();
    await dialog.getByRole('button',{name:'20260001',exact:true}).waitFor({state:'detached'});
    assert.deepEqual(studentUpdates,[{studentCode:'20260001',enabled:false}]);
    await dialog.getByRole('button',{name:'20260002',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.saved),true);
    await codeInput.fill('20260001');await individualToggle.click();await individualSave.click();
    await dialog.getByRole('button',{name:'20260001',exact:true}).waitFor();
    assert.deepEqual(studentUpdates.at(-1),{studentCode:'20260001',enabled:true});
    await codeInput.fill('unknown');await individualSave.click();await dialog.getByRole('alert').waitFor();
    assert.equal(studentUpdates.length,2);
    await codeInput.fill('99999999');await individualSave.click();await dialog.getByRole('alert').filter({hasText:'Student not found'}).waitFor();
    assert.deepEqual(requiredCodes.sort(),['20260001','20260002']);
    assert.deepEqual(errors,[]);await page.close();
  }
  for (const account of ['admin', 'staff&delete=1', 'staff']) {
    attendanceRecords = account === 'staff&delete=1' ? [] : [attendanceRecord];
    attendanceSessionAvailable = true;
    attendanceRecordReads = 0;
    attendanceDeletes.length = 0;
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/ar/admin/attendance?role=${account}`);
    await page.getByRole('button', { name: account === 'admin' ? 'الرقابة وإدارة الحضور العامة' : 'جلساتي وسجل الحضور' }).click();
    await page.getByRole('button', { name: 'إجراءات جلسة TEST' }).click();
    const deleteAction = page.getByRole('menuitem', { name: 'حذف الجلسة' });
    if (account === 'staff') {
      assert.equal(await deleteAction.count(), 0);
      await page.getByRole('menuitem', { name: 'سجل الطلاب' }).click();
      await page.getByRole('dialog', { name: 'سجل حضور الجلسة' }).getByText('Synthetic attendee').waitFor();
      assert.equal(await page.getByRole('button', { name: 'حذف المحدد' }).count(), 0);
    } else {
      await deleteAction.click();
      const confirmation = page.getByRole('alertdialog', { name: 'هل أنت متأكد من حذف الجلسة؟' });
      await confirmation.waitFor();
      assert.equal(await page.getByRole('dialog', { name: 'سجل حضور الجلسة' }).count(), 0);
      assert.equal(await confirmation.getByRole('button', { name: 'نعم', exact: true }).isEnabled(), true);
      await confirmation.getByRole('button', { name: 'لا', exact: true }).click();
      await confirmation.waitFor({ state: 'detached' });
      assert.deepEqual(attendanceDeletes, []);
      await page.getByRole('button', { name: 'إجراءات جلسة TEST' }).click();
      await deleteAction.click();
      await confirmation.getByRole('button', { name: 'نعم', exact: true }).click();
      await page.getByRole('button', { name: 'إجراءات جلسة TEST' }).waitFor({ state: 'detached' });
      assert.deepEqual(attendanceDeletes, [attendanceSession._id]);
      assert.deepEqual(attendanceRecords, []);
      assert.equal(attendanceRecordReads, 0);
    }
    await page.close();
  }
  attendanceSessionAvailable = true;
  attendanceRecords = [attendanceRecord];
  for (const [status, closeBeforeQr] of [['CLOSED', false], ['EXPIRED', false], ['OPEN', false], ['OPEN', true]]) {
    attendanceSessionStatus = status;
    attendanceClosesBeforeQr = closeBeforeQr;
    attendanceQrReads = 0;
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/ar/admin/attendance?role=admin`);
    await page.getByRole('button', { name: 'الرقابة وإدارة الحضور العامة' }).click();
    const course = page.getByRole('button', { name: /Synthetic course/ });
    await course.press('Enter');
    if (status === 'OPEN' && !closeBeforeQr) {
      await page.getByText('123456', { exact: true }).waitFor();
      await page.locator('svg[shape-rendering="crispEdges"]').waitFor();
      assert.equal(await page.getByRole('dialog', { name: 'سجل حضور الجلسة' }).count(), 0);
    } else {
      await page.getByRole('dialog', { name: 'سجل حضور الجلسة' }).getByText('Synthetic attendee').waitFor();
    }
    assert.equal(attendanceQrReads, status === 'OPEN' ? 1 : 0);
    await page.close();
  }
  for (const [locale, englishName, expected] of [
    ['ar', 'TA. Mokhtar Zaher', 'م. مختار زاهر'],
    ['en', 'TA. Mokhtar Zaher', 'TA. Mokhtar Zaher'],
    ['en', undefined, 'مختار زاهر'],
  ]) {
    attendanceSession.createdByNameEn = englishName;
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(`http://127.0.0.1:${server.address().port}/${locale}/admin/attendance?role=admin`);
    await page.getByRole('button', {
      name: locale === 'ar' ? 'الرقابة وإدارة الحضور العامة' : 'System Overview & Sessions',
    }).click();
    await page.getByRole('row').filter({ hasText: attendanceSession.courseName })
      .locator('[data-record-cell="details"] button').click();
    await page.getByText(expected, { exact: true }).waitFor();
    await page.close();
  }
  console.log('Attendance staff names and legacy fallback verified in Arabic and English.');
  console.log('Course-name actions verified for closed, expired, active and just-closed sessions.');
  console.log('Direct session deletion verified for admins and staff, including empty sessions, cancellation and permission checks.');
  for (const locale of ['ar', 'en']) {
    const ar = locale === 'ar';
    const page = await browser.newPage({ viewport: { width: 320, height: 780 }, isMobile: true, hasTouch: true });
    await page.goto(`http://127.0.0.1:${server.address().port}/${locale}/dashboard/courses`);
    const longTitle = page.getByRole('heading', { name: ar ? fixtureCourse.nameAr : fixtureCourse.name, exact: true });
    await longTitle.waitFor();
    await page.getByText(ar ? 'الفصل الدراسي الثاني' : 'Second semester', { exact: false }).waitFor();
    assert.equal(await longTitle.count(), 1, 'enrolled courses are not duplicated');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.equal(await longTitle.evaluate(el => el.scrollHeight <= el.clientHeight), true);
    const search = page.getByRole('searchbox');
    await search.fill(ar ? '٤١٣' : 'Applied economics');
    await longTitle.waitFor();
    await search.fill(ar ? '٤١٤' : 'Statistics');
    await page.getByText(ar ? 'لا توجد مقررات تطابق البحث.' : 'No courses match your search.', { exact: true }).waitFor();
    assert.equal(await longTitle.count(), 0);
    await search.fill('');
    assert.equal(await page.getByRole('button', { name: ar ? 'كل المقررات' : 'All courses' }).count(), 0);
    assert.equal(await page.getByRole('heading', { name: ar ? 'الإحصاء' : 'Statistics', exact: true }).count(), 0);
    await page.getByRole('button', { name: ar ? 'المحاضرات والسكاشن' : 'Lectures & sections' }).click();
    await page.getByRole('dialog').waitFor();
    await page.close();
  }
  console.log('Mobile course catalog verified at 320px in Arabic and English.');
  const controlUrl = `http://127.0.0.1:${server.address().port}`;
  const controlPage = await browser.newPage({ viewport: { width: 320, height: 780 }, isMobile: true, hasTouch: true });
  await controlPage.goto(`${controlUrl}/en/admin/control?role=staff&approval=midterm&academicYear=2026-2027`);
  const firstCourse = controlPage.getByRole('row').filter({ has: controlPage.getByRole('checkbox', { name: 'Select course 111', exact: true }) });
  await firstCourse.getByRole('button', { name: 'Control fixture course 1' }).waitFor();
  assert.equal(await firstCourse.locator('[data-column="component"]').isVisible(), false);
  await firstCourse.getByRole('button', { name: 'Details for course 111' }).click();
  await firstCourse.locator('[data-column="component"]').waitFor();
  await firstCourse.getByRole('button', { name: 'Details for course 111' }).click();
  assert.equal(await firstCourse.locator('[data-column="component"]').isVisible(), false);
  assert.equal(await controlPage.locator('.control-course-list').evaluate((table) => table.parentElement.scrollWidth <= table.parentElement.clientWidth), true);
  await controlPage.getByRole('checkbox', { name: 'Select all visible courses' }).click();
  await controlPage.getByRole('button', { name: 'Approve selected (2)', exact: true }).click();
  const bulk = controlPage.getByRole('dialog', { name: 'Bulk sheet approval' });
  await bulk.getByText('112 · Control fixture course 2', { exact: true }).waitFor();
  await bulk.getByRole('button', { name: 'Preview sheets' }).click();
  await bulk.getByText('Already approved', { exact: true }).waitFor();
  await bulk.getByText('Sheet is locked', { exact: true }).waitFor();
  assert.equal(await bulk.getByRole('button', { name: 'Approve 0 sheets' }).isDisabled(), true);
  await bulk.getByRole('button', { name: 'Edit approval options' }).click();
  await bulk.getByRole('checkbox', { name: /unentered grades/i }).check();
  await bulk.getByRole('button', { name: 'Preview sheets' }).click();
  await bulk.getByRole('button', { name: 'Approve 2 sheets' }).click();
  await bulk.getByText('1 sheets approved', { exact: true }).waitFor();
  await bulk.getByText('Sheet changed after preview', { exact: true }).waitFor();
  assert.deepEqual(approvalPreviews.map(({ allowMissing }) => allowMissing), [false, true]);
  assert.deepEqual(approvalPreviews[1].components, ['midterm']);
  assert.deepEqual(approvalWrites[0].sheets, [
    { sheetId: 'midterm-0', expectedRevision: 7 },
    { sheetId: 'midterm-3', expectedRevision: 7 },
  ]);
  await bulk.getByRole('button', { name: 'Close', exact: true }).last().click();
  assert.equal(await firstCourse.getByRole('checkbox').isChecked(), false);
  assert.equal(await controlPage.getByRole('checkbox', { name: 'Select course 114', exact: true }).isChecked(), true);
  assert.equal(await firstCourse.locator('[data-column="visibility"]').textContent(), 'Hidden');
  const remoteApproval = controlCourses[3].components.find(({ key }) => key === 'midterm');
  assert.equal(remoteApproval.workflowState, 'PENDING_APPROVAL');
  remoteApproval.workflowState = 'APPROVED';
  await controlPage.getByRole('button', { name: 'Approve selected (1)', exact: true }).waitFor({ state: 'hidden', timeout: 9_000 });
  assert.equal(await controlPage.getByRole('checkbox', { name: 'Select course 114', exact: true }).isChecked(), true);
  remoteApproval.workflowState = 'PENDING_APPROVAL';
  await controlPage.close();

  for (const [component, permission, expected] of [
    ['final', 'midterm', false], ['midterm', 'final', false], ['final', 'final', true],
    ['midterm', 'none', false],
  ]) {
    const page = await browser.newPage();
    await page.goto(`${controlUrl}/ar/admin/control?role=staff&academicYear=2026-2027&component=${component}&approval=${permission}`);
    await page.getByRole('columnheader', { name: 'كود المقرر', exact: true }).waitFor();
    await page.getByRole('checkbox', { name: 'تحديد المقرر 114', exact: true }).click();
    const action = page.getByRole('button', { name: 'اعتماد المحدد (1)', exact: true });
    if (expected) await action.waitFor();
    else assert.equal(await action.count(), 0);
    await page.close();
  }
  console.log('Selected Control approval verified for approval-only staff, final permission, held/approved sheets, blank opt-in, stale revision, and a 320px course list.');
  const restrictedPage = await browser.newPage();
  const catalogUrl = `http://127.0.0.1:${server.address().port}/en/dashboard/courses`;
  studentBlocked = true;
  await restrictedPage.goto(catalogUrl);
  await restrictedPage.getByText('Syllabus locked', { exact: true }).waitFor();
  assert.equal(await restrictedPage.getByRole('link', { name: 'Syllabus PDF' }).count(), 0);
  hasApprovedCourses = false;
  await restrictedPage.reload();
  await restrictedPage.getByText('You have no approved courses for this semester.', { exact: true }).waitFor();
  await restrictedPage.getByRole('link', { name: 'Study plan & registration' }).waitFor();
  catalogVisible = false;
  await restrictedPage.reload();
  await restrictedPage.getByText('Courses are currently unavailable.', { exact: true }).waitFor();
  assert.equal(await restrictedPage.getByRole('heading', { name: fixtureCourse.name }).count(), 0);
  await restrictedPage.close();
  console.log('Portal regressions passed in Arabic and English: delayed search echoes, continuous parent renders, clear/reset, dashboard ↔ quizzes shared cache, and mixed password flags with explicit bulk enable/disable.');
} finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
