// Real staff dialogs, controls and CSS with a local synthetic account.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const web = path.join(root, "apps/web");
const requireWeb = createRequire(path.join(web, "package.json"));
const requireApi = createRequire(path.join(root, "apps/api/package.json"));
const { webpack } = requireWeb("next/dist/compiled/webpack/webpack");
const { chromium } = requireApi("playwright");
const output = path.join(root, "outputs/notification-center");
await fs.mkdir(output, { recursive: true });
const local = (p) => path.join(web, p).replaceAll("\\", "/");
await fs.writeFile(
  path.join(output, "loader.cjs"),
  `const ts=require(${JSON.stringify(requireWeb.resolve("typescript"))});module.exports=source=>ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,esModuleInterop:true}}).outputText;`,
);
await fs.writeFile(
  path.join(output, "api.ts"),
  `
export const getApiErrorMessage = error => error.message;
export const getApiErrorDetails = error => ({ message: error.message });
export default {
 get: async(url)=>({data:url.endsWith('/mail-status')?{state:'configured',ready:true,provider:'resend',from:'Campus <notify@campus.edu>',timestamp:Date.now()}:url.endsWith('/options')?{enabled:true,manual:true,quiz:true,terms:[{academicYear:'2026-2027',semester:'first'}]}:url.endsWith('/stats')?{total:21,today:3,sent:8,failed:0}:{items:[{_id:'01',targetType:'course',title:'Quiz 4',body:'Test notification',channels:['portal','push'],createdAt:new Date().toISOString(),deliveryStatus:'sent',courseLabel:'CS 101',sentBy:{name:'Test Admin'},readCount:0}],totalPages:1,total:1}}),
 post:async(url,data)=>{if(url.endsWith('/preview'))return {data:{total:1,confirmed:1,missing:0,unconfirmed:0}};window.delivery=data;return {data:{_id:'02'}}}
};
`,
);
await fs.writeFile(
  path.join(output, "auth.ts"),
  "export const useAuth=()=>({user:{role:'admin',_id:'admin',permissions:[]}});",
);
await fs.writeFile(
  path.join(output, "router.ts"),
  `
import React from 'react';
const old=history.replaceState.bind(history);
history.replaceState=(...a)=>{old(...a);window.dispatchEvent(new Event('navigate'))};
export const usePathname=()=>location.pathname;
export const useParams=()=>({locale:location.pathname.slice(1,3)});
export const useRouter=()=>({});
export function useSearchParams(){const [s,set]=React.useState(location.search);React.useEffect(()=>{const l=()=>set(location.search);addEventListener('navigate',l);return()=>removeEventListener('navigate',l)},[]);return new URLSearchParams(s)}
`,
);
await fs.writeFile(
  path.join(output, "entry.tsx"),
  `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {NextIntlClientProvider} from 'next-intl';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import Center from '${local("src/app/[locale]/admin/notifications/page")}';
import ar from '${local("src/messages/ar.json")}';
import en from '${local("src/messages/en.json")}';
const locale=location.pathname.slice(1,3);
document.documentElement.dir=locale==='ar'?'rtl':'ltr';
document.documentElement.dataset.theme=location.pathname.includes('dark')?'dark':'light';
createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale={locale} messages={locale==='ar'?ar:en}><QueryClientProvider client={new QueryClient()}><div data-admin-content="" style={{padding:12}}><Center/></div></QueryClientProvider></NextIntlClientProvider>);
`,
);
await new Promise((resolve, reject) =>
  webpack(
    {
      mode: "development",
      devtool: false,
      context: web,
      entry: path.join(output, "entry.tsx"),
      output: { path: output, filename: "app.js" },
      module: {
        rules: [
          {
            test: /\.tsx?$/,
            exclude: /node_modules/,
            use: path.join(output, "loader.cjs"),
          },
        ],
      },
      resolve: {
        extensions: [".tsx", ".ts", ".jsx", ".js"],
        modules: [path.join(web, "node_modules"), "node_modules"],
        alias: {
          "next/navigation": path.join(output, "router.ts"),
          "@/lib/api": path.join(output, "api.ts"),
          "@/providers/auth-provider": path.join(output, "auth.ts"),
          "@": path.join(web, "src"),
        },
      },
    },
    (error, stats) =>
      error || stats.hasErrors()
        ? reject(
            error || new Error(stats.toString({ all: false, errors: true })),
          )
        : resolve(),
  ),
);
const css = await requireWeb("postcss")([
  requireWeb("@tailwindcss/postcss")({ base: web }),
]).process(await fs.readFile(path.join(web, "src/app/globals.css"), "utf8"), {
  from: path.join(web, "src/app/globals.css"),
});
await fs.writeFile(path.join(output, "styles.css"), css.css);
const server = http.createServer(async (req, res) => {
  const filename = path.basename(new URL(req.url, "http://localhost").pathname);
  if (/\.(js|css)$/.test(filename)) {
    res.setHeader(
      "content-type",
      filename.endsWith(".js") ? "text/javascript" : "text/css",
    );
    res.end(await fs.readFile(path.join(output, filename)));
  } else {
    res.setHeader("content-type", "text/html");
    res.end(
      '<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"><body><div id="root"></div><script src="/app.js"></script></body></html>',
    );
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ headless: true });
try {
  for (const [lang, theme, width] of [
    ["ar", "dark", 360],
    ["en", "light", 1366],
    ["ar", "light", 390],
    ["ar", "light", 1560],
    ["en", "dark", 1280],
  ]) {
    const page = await browser.newPage({ viewport: { width, height: 760 } });
    page.setDefaultTimeout(8000);
    const ar = lang === "ar";
    const errors = [];
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    await page.goto(
      "http://127.0.0.1:" +
        server.address().port +
        "/" +
        lang +
        "/" +
        theme +
        "?tab=overview",
    );
    const snap = async (name) =>
      page.screenshot({
        path: path.join(output, [lang, theme, width, name].join("-") + ".png"),
      });
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.getByText("Quiz 4").first().waitFor({ state: "attached" });
    const checkAdminTheme = async (selector) => {
      const actual = await page
        .locator(selector)
        .first()
        .evaluate((el) => {
          const reference = document.createElement("div");
          reference.className = el.matches('[role="dialog"]')
            ? "bg-card text-foreground border-border/80"
            : "bg-card text-foreground border-border";
          document.body.append(reference);
          const colors = (node) => {
            const css = getComputedStyle(node);
            return [css.backgroundColor, css.color, css.borderColor];
          };
          const result = {
            adminCard: colors(reference),
            card: colors(el),
            adminBackground: getComputedStyle(document.body).backgroundColor,
            main: getComputedStyle(
              document.querySelector("[data-admin-content]"),
            ).backgroundColor,
          };
          reference.remove();
          return result;
        });
      assert.deepEqual(actual.card, actual.adminCard);
      assert(
        ["rgba(0, 0, 0, 0)", actual.adminBackground].includes(actual.main),
      );
      return actual.card[0];
    };
    const header = ".notification-center header";
    const original = await checkAdminTheme(header);
    await snap("overview");
    await page.evaluate(
      (value) => {
        document.documentElement.dataset.theme = value;
      },
      theme === "dark" ? "light" : "dark",
    );
    assert.notEqual(await checkAdminTheme(header), original);
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await button(ar ? "إشعارات الطلاب" : "Students").click();
    await button(ar ? "تصفية" : "Filters").click();
    await snap("log");
    assert.equal(await checkAdminTheme(header), original);
    if (width > 1024)
      assert.equal(
        await page.locator("tbody tr").first().locator(":scope > td").count(),
        7,
      );
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "horizontal overflow",
    );
    await button(ar ? "إشعار جديد" : "New notification").click();
    await page.getByRole("dialog").getByRole("textbox").fill("12345");
    await checkAdminTheme('[role="dialog"].notification-theme');
    const next = button(ar ? "التالي" : "Next");
    await next.click();
    const fields = page.getByRole("dialog").getByRole("textbox");
    await fields.first().fill("Notice");
    await fields.last().fill("Message");
    await page
      .getByRole("switch", { name: ar ? "البريد الجامعي" : "Academic email" })
      .click();
    await snap("compose");
    const box = await next.boundingBox();
    assert(box && box.y + box.height <= 760, "clipped dialog footer");
    await next.click();
    await button(ar ? "تأكيد الإرسال" : "Confirm send").click();
    await page.waitForFunction(() => window.delivery?.email === true);
    await button(ar ? "الإعدادات" : "Settings").click();
    await page.getByText("Campus <notify@campus.edu>").waitFor();
    assert.equal(await page.getByText("Resend", { exact: true }).count(), 1);
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await snap("mail-status");
    assert.deepEqual(errors, []);
    await page.close();
    console.log(lang, theme, width, "passed");
  }
} finally {
  await browser.close();
  server.close();
}
