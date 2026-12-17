// Real staff dialogs, controls and CSS with a local synthetic account.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const web = path.join(root, 'apps/web');
const requireWeb = createRequire(path.join(web, 'package.json'));
const requireApi = createRequire(path.join(root, 'apps/api/package.json'));
const { webpack } = requireWeb('next/dist/compiled/webpack/webpack');
const { chromium } = requireApi('playwright');
const { formatStaffDisplayName } = requireWeb('@student-portal/shared');
const output = path.join(root, 'outputs/staff-permissions');
await fs.mkdir(output, { recursive: true });
const local = (p) => path.join(web, p).replaceAll('\\','/');
await fs.writeFile(path.join(output,'loader.cjs'),`const ts=require(${JSON.stringify(requireWeb.resolve('typescript'))});module.exports=source=>ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,esModuleInterop:true}}).outputText;`);
const officerPermissions = [
  'students.read', 'courses.read', 'control.access', 'control.sheets.view',
  'control.sheets.review', 'control.sheets.submit_approval', 'control.grades.review_edit',
  'control.audit.view', 'control.export',
];
const accounts = [
  {
    _id: '507f1f77bcf86cd799439013', name: 'Test Control Officer', email: 'officer@example.test',
    role: 'staff', staffType: 'control', permissions: officerPermissions, isActive: true,
  },
  {
    _id: '507f1f77bcf86cd799439014', name: 'Test Empty Account', email: 'empty@example.test',
    role: 'staff', staffType: 'administrative', permissions: [], isActive: true,
  },
];
await fs.writeFile(path.join(output,'api.ts'),`
export const getApiErrorMessage = error => error.message;
export const getApiErrorDetails = error => ({ message: error.message });
export default {
  get: async url => {
    if (url === '/admin/staff') return { data: { items: ${JSON.stringify(accounts)}, total: 2, page: 1, limit: 20, totalPages: 1 } };
    if (url.endsWith('/academic-years/options')) return { data: { items: ['2026-2027'], currentYear: '2026-2027' } };
    return { data: { items: [], totalPages: 1 } };
  },
};
`);
await fs.writeFile(path.join(output,'auth.ts'),`export const useAuth = () => ({ user: { _id: '507f1f77bcf86cd799439012', role: 'admin' } });`);
await fs.writeFile(path.join(output,'entry.tsx'),`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {NextIntlClientProvider} from 'next-intl';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {StaffPermissionFields} from '${local('src/features/staff/components/staff-permission-fields')}';
import {StaffFormDialog} from '${local('src/features/staff/components/staff-form-dialog')}';
import {StaffPermissionsDialog} from '${local('src/features/staff/components/staff-permissions-dialog')}';
import {StaffManagementPage} from '${local('src/features/staff/components/staff-management-page')}';
import ar from '${local('src/messages/ar.json')}';
import en from '${local('src/messages/en.json')}';
const locale = location.pathname.startsWith('/ar') ? 'ar' : 'en';
const mode = new URLSearchParams(location.search).get('dialog');
document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
const queryClient = new QueryClient();
const staff = {
  _id: '507f1f77bcf86cd799439013', name: 'Test Control Officer', email: 'officer@example.test',
  role: 'staff', staffType: 'control', permissions: ['students.read'], isActive: true,
};
function App() {
  const [value, setValue] = React.useState(staff.permissions);
  const [saved, setSaved] = React.useState(null);
  const save = async permissions => setSaved(permissions);
  return (
    <NextIntlClientProvider locale={locale} messages={locale === 'ar' ? ar : en}>
      <QueryClientProvider client={queryClient}>
        <main style={{maxWidth:760,margin:'20px auto',padding:12}}>
          {mode === 'edit'
            ? <StaffFormDialog open staff={staff} pending={false} onOpenChange={() => {}} onSubmit={values => save(values.permissions)} />
            : mode === 'permissions'
              ? <StaffPermissionsDialog staff={staff} pending={false} onClose={() => {}} onSave={save} />
              : mode === 'staff'
                ? <StaffManagementPage />
                : <StaffPermissionFields value={value} onChange={setValue} />}
          <output data-testid="selected">{JSON.stringify(saved ?? value)}</output>
        </main>
      </QueryClientProvider>
    </NextIntlClientProvider>
  );
}
createRoot(document.getElementById('root')).render(<App />);
`);
await new Promise((resolve,reject)=>webpack({mode:'development',devtool:false,context:web,entry:path.join(output,'entry.tsx'),output:{path:output,filename:'app.js'},module:{rules:[{test:/\.tsx?$/,exclude:/node_modules/,use:path.join(output,'loader.cjs')}]},resolve:{extensions:['.tsx','.ts','.jsx','.js'],modules:[path.join(web,'node_modules'),'node_modules'],alias:{'@/lib/api':path.join(output,'api.ts'),'@/providers/auth-provider':path.join(output,'auth.ts'),'@':path.join(web,'src')}}},(error,stats)=>error||stats.hasErrors()?reject(error||new Error(stats.toString({all:false,errors:true}))):resolve()));
const css=await requireWeb('postcss')([requireWeb('@tailwindcss/postcss')({base:web})]).process(await fs.readFile(path.join(web,'src/app/globals.css'),'utf8'),{from:path.join(web,'src/app/globals.css')});
await fs.writeFile(path.join(output,'styles.css'),css.css);
const server = http.createServer(async (req, res) => {
  const filename = path.basename(new URL(req.url, 'http://localhost').pathname);
  if (/\.(js|css)$/.test(filename)) {
    res.setHeader('content-type', filename.endsWith('.js') ? 'text/javascript' : 'text/css');
    res.end(await fs.readFile(path.join(output, filename)));
  } else {
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><html class="dark"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"><body><div id="root"></div><script src="/app.js"></script></body></html>');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({headless:true});
try {
  for (const locale of ['ar', 'en']) {
    const staffMessages = JSON.parse(await fs.readFile(path.join(web, `src/messages/${locale}.json`), 'utf8')).staff;
    const messages = staffMessages.permissions;
    const page = await browser.newPage({viewport:{width:1000,height:850}});
    await page.goto(`http://127.0.0.1:${server.address().port}/${locale}`);
    const search = page.getByRole('textbox', {name:messages.search});
    await search.fill('control.grades.grace');
    const grace = page.getByRole('checkbox', {name:messages.labels.control_grades_grace});
    await grace.waitFor();
    assert.equal(await page.getByRole('checkbox').count(), 1);
    await grace.click();
    assert((await page.getByTestId('selected').textContent()).includes('students.read'), 'filter must preserve hidden grants');
    assert((await page.getByTestId('selected').textContent()).includes('control.grades.grace'));
    await page.getByRole('button',{name:messages.selection,exact:true}).click();
    await page.getByRole('option',{name:messages.unselectedOnly,exact:true}).click();
    await page.getByText(messages.noMatches,{exact:true}).waitFor();
    await page.getByRole('button',{name:messages.selection,exact:true}).click();
    await page.getByRole('option',{name:messages.allPermissions,exact:true}).click();
    await search.fill('');
    await page.getByRole('button',{name:messages.section,exact:true}).click();
    await page.getByRole('option',{name:messages.groups.control,exact:true}).click();
    await page.getByRole('checkbox', {
      name: messages.labels.control_staff_entry_manage,
      exact: true,
    }).waitFor();
    for (const permission of [
      'control_sheets_approve_own',
      'control_partial_open',
      'control_coursework_preview',
      'control_coursework_apply',
      'control_withdrawals_approve',
    ]) {
      await page.getByRole('checkbox', { name: messages.labels[permission], exact: true }).waitFor();
    }
    assert.equal(await page.getByRole('checkbox').count(), 31);
    await page.getByRole('button',{name:messages.section,exact:true}).click();
    await page.getByRole('option',{name:messages.groups.tuition,exact:true}).click();
    await page.getByRole('checkbox',{name:messages.labels.tuition_status_manage,exact:true}).waitFor();
    await page.getByRole('checkbox',{name:messages.labels.tuition_settlements_read,exact:true}).waitFor();
    assert.equal(await page.getByRole('checkbox').count(), 5);
    await page.getByRole('button',{name:messages.section,exact:true}).click();
    await page.getByRole('option',{name:messages.groups.control,exact:true}).click();
    await search.fill('control.grades.grace');
    await page.screenshot({path:path.join(output,locale+'-desktop.png'),fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:path.join(output,locale+'-mobile.png'),fullPage:true});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    const accountant = page.getByRole('button', {
      name: `${staffMessages.types.accountant} ${messages.jobPresets.accountant}`,
      exact: true,
    });
    await accountant.click();
    assert.equal(await accountant.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(
      JSON.parse(await page.getByTestId('selected').textContent()).sort(),
      ['students.read', 'tuition.read', 'tuition.write', 'tuition.settlements.read'].sort(),
    );
    for (const [dialog, width] of [['edit', 1000], ['edit', 390], ['permissions', 1000], ['permissions', 390]]) {
      await page.setViewportSize({ width, height: 740 });
      await page.goto(`http://127.0.0.1:${server.address().port}/${locale}?dialog=${dialog}`);
      const dialogRole = page.getByRole('dialog');
      const save = dialogRole.getByRole('button', { name: staffMessages.save, exact: true });
      await save.waitFor();
      await page.locator('[role="dialog"]').evaluate((element) =>
        Promise.all(element.getAnimations().map((animation) => animation.finished)),
      );
      const before = await save.boundingBox();
      assert(before && before.y + before.height <= 740, 'Save starts inside the viewport');
      const scroller = dialogRole.locator('div.overflow-y-auto.flex-1');
      await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      assert(await scroller.evaluate((element) => element.scrollTop > 0));
      const after = await save.boundingBox();
      assert(after && Math.abs(after.y - before.y) < 1, 'Save remains fixed while the body scrolls');
      const gradeRead = dialogRole.getByRole('checkbox', { name: messages.labels.grades_read, exact: true });
      await gradeRead.click();
      await save.click();
      await page.waitForFunction(() => document.querySelector('[data-testid="selected"]').textContent.includes('grades.read'));
    }
    const staffUrl = `http://127.0.0.1:${server.address().port}/${locale}?dialog=staff`;
    await page.goto(staffUrl);
    const officerLabel = messages.viewAssignedFor.replace('{name}', formatStaffDisplayName(accounts[0], locale)).replace('{count}', '9');
    const officerBadge = page.getByRole('button', { name: officerLabel, exact: true });
    await officerBadge.click();
    const details = page.getByRole('dialog');
    const permissionsList = details.getByRole('list', { name: messages.selectedOnly });
    await permissionsList.waitFor();
    assert.deepEqual(await permissionsList.locator('bdi').allTextContents(), officerPermissions);
    assert.equal(await details.getByRole('checkbox').count(), 0);
    await details.getByRole('button', { name: staffMessages.details.close, exact: true }).last().click();

    const emptyLabel = messages.viewAssignedFor.replace('{name}', formatStaffDisplayName(accounts[1], locale)).replace('{count}', '0');
    await page.getByRole('button', { name: emptyLabel, exact: true }).click();
    await details.getByText(messages.noneAssigned, { exact: true }).waitFor();
    await details.getByRole('button', { name: staffMessages.details.close, exact: true }).last().click();

    await page.setViewportSize({ width: 1100, height: 850 });
    await page.getByRole('button', { name: staffMessages.viewModes.table, exact: true }).click();
    await officerBadge.click();
    await permissionsList.waitFor();
    assert.deepEqual(await permissionsList.locator('bdi').allTextContents(), officerPermissions);
    await page.close();
  }
  console.log('PASS: bilingual quick job presets, fixed Save, and direct links to assigned permissions from staff cards and table.');
} finally {
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
