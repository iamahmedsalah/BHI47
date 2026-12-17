import api from '@/lib/api';
import { downloadFileBlob } from '@/lib/export-utils';
import { QUIZ_IMAGE_MIME_TYPES } from '@student-portal/shared';
import { bankImagePath, type QuizItem } from './api';
import { quizPrintQuestions, quizPrintRows } from './quiz-preview-questions';

const PAPER_FONTS = `
@font-face{font-family:Cairo;src:url("/fonts/ar/Cairo-VariableFont_slnt,wght.woff2") format("woff2");font-weight:200 1000;font-display:swap}
@font-face{font-family:"DM Sans";src:url("/fonts/en/DMSans-VariableFont_opsz,wght.ttf") format("truetype");font-weight:100 1000;font-display:swap}
`;

const PAPER_CSS = `
*{box-sizing:border-box}
body{margin:0;background:#e6ebe9;color:#172823;font:10pt/1.45 "DM Sans",Cairo,Arial,sans-serif}
html[lang=ar] body{font-family:Cairo,"DM Sans",Arial,sans-serif}
main{width:max-content;margin-inline:auto}
.paper{display:flex;flex-direction:column;width:210mm;height:297mm;padding:11mm 12mm;background:#fff;overflow:hidden}
.paper+.paper{margin-block-start:12px}
header{display:flex;align-items:center;gap:12px;padding-block-end:9px;margin-block-end:10px;border-block-end:2px solid #245747}
header img{width:11mm;height:11mm;flex:none;object-fit:contain}
header div{min-width:0}
h1,p{margin:0;overflow-wrap:anywhere}
h1{font-size:15pt;line-height:1.3;font-weight:700}
.document-name{font-size:9pt;color:#245747;font-weight:700}
.meta{display:flex;flex-wrap:wrap;gap:2px 12px;margin-block-start:4px;color:#384c45;font-size:9pt}
.model{margin-block-start:3px;font-size:8.5pt;color:#384c45}
.body{flex:1 1 0;min-height:0}
.row{display:grid;grid-template-columns:12mm minmax(0,1.75fr) minmax(0,1fr) 13mm;border-block-end:1px solid #d7e0dc}
.row>div{min-width:0;padding:5px 6px;white-space:pre-wrap;overflow-wrap:anywhere;text-align:start}
.labels{background:#eef3f0;color:#244338;font-weight:700;font-size:9pt}
.row>div:last-child{text-align:end;font-variant-numeric:tabular-nums}
.number{font-variant-numeric:tabular-nums}
.answer{font-weight:600}
.choices{display:flex;flex-wrap:wrap;align-items:flex-start;gap:2px 10px}
.choice{min-width:0;max-width:100%;overflow-wrap:anywhere}
.figure{display:block;max-width:100%;max-height:48mm;width:auto;height:auto;margin-block:4px 2px;object-fit:contain}
.continued{display:block;font-size:8.5pt;font-weight:700;color:#245747}
footer{display:flex;flex:none;min-height:27px;align-items:end;justify-content:space-between;padding-block-start:6px;margin-block-start:7px;border-block-start:1px solid #d7e0dc;font-size:9pt;color:#384c45}
.seal{display:grid;place-items:end center;min-width:37mm;height:24mm;padding:3px;border:1px dashed #889b92;border-radius:3px;white-space:nowrap}
@page{size:A4 portrait;margin:0}
@media print{
  body{background:#fff;print-color-adjust:exact;-webkit-print-color-adjust:exact}
  main{zoom:1!important;margin:0}
  .paper{break-inside:avoid;break-after:page}
  .paper:last-child{break-after:auto}
  .paper+.paper{margin-block-start:0}
}
`;

type Row = ReturnType<typeof quizPrintRows>[number];
type Part = { text: string; image?: string };
type Fragment = { prompt: Part; options: Part[]; continued: boolean };
export type QuizPaperKind = 'questions' | 'answer-key';

export function quizPaperTitle(isAr: boolean, kind: QuizPaperKind) {
  if (kind === 'questions') return isAr ? 'ورقة أسئلة الكويز' : 'Quiz question paper';
  return isAr ? 'نموذج إجابة الكويز' : 'Quiz answer key';
}

const labels = (isAr: boolean, kind: QuizPaperKind) => ({
  name: quizPaperTitle(isAr, kind),
  number: isAr ? 'رقم' : 'No.',
  question: isAr ? 'السؤال' : 'Question',
  answer: kind === 'questions'
    ? (isAr ? 'الاختيارات' : 'Choices')
    : (isAr ? 'الإجابة الصحيحة' : 'Correct answer'),
  marks: isAr ? 'الدرجة' : 'Marks',
  total: isAr ? 'الدرجة الكلية' : 'Total marks',
  count: isAr ? 'عدد الأسئلة' : 'Questions',
  author: isAr ? 'إعداد' : 'Prepared by',
  unknown: isAr ? 'غير متاح' : 'Unavailable',
  sample: isAr ? 'نموذج من كويز عشوائي' : 'Sample from a randomized quiz',
  continued: isAr ? 'تابع السؤال' : 'Question continued',
  seal: isAr ? 'ختم المعهد' : 'Institute seal',
  page: isAr ? 'صفحة' : 'Page',
  noQuestions: isAr ? 'لا توجد أسئلة في الكويز.' : 'This quiz has no questions.',
  invalidDraw: isAr ? 'راجع توزيع الأسئلة قبل التصدير.' : 'Check the question draw settings before exporting.',
  incomplete: kind === 'questions'
    ? (isAr ? 'راجع نص السؤال والاختيارات والدرجة قبل التصدير.' : 'Check the question text, choices, and marks before exporting.')
    : (isAr ? 'راجع نص السؤال والإجابة الصحيحة والدرجة قبل التصدير.' : 'Check the question text, correct answer, and marks before exporting.'),
  invalidImage: isAr ? 'تعذّر تحميل صورة في الورقة. جرّب مرة تانية.' : 'An image could not be loaded for the sheet. Try again.',
  cannotFit: isAr ? 'تعذّر توزيع أحد الأسئلة على الورقة.' : 'A question could not be laid out on the sheet.',
});

function rowFragment(row: Row, kind: QuizPaperKind): Fragment {
  const options = kind === 'questions' ? row.options : row.answer ? [row.answer] : [];
  return {
    continued: false,
    prompt: { text: row.question.text, image: row.question.imageId },
    options: options.map(({ letter, text, image }) => ({
      text: [letter, text].filter(Boolean).join(' · '),
      image,
    })),
  };
}

function captureFilename(quiz: QuizItem, isAr: boolean, kind: QuizPaperKind) {
  const title = (isAr ? quiz.titleAr || quiz.title : quiz.title)
    .replace(/[/\\?%*:|"<>\u0000-\u001f]/g, '-').trim().slice(0, 100);
  return `quiz-${kind}-${title || quiz.courseCode || 'quiz'}`;
}

async function loadPrintImages(paths: string[], courseId: string, signal: AbortSignal, urls: Map<string, string>) {
  for (let offset = 0; offset < paths.length; offset += 6) {
    await Promise.allSettled(paths.slice(offset, offset + 6).map(async (id) => {
      const response = await api.get<Blob>(bankImagePath(courseId, id), { responseType: 'blob', signal });
      const blob = response as unknown as Blob;
      if (!(blob instanceof Blob) || !blob.size || !QUIZ_IMAGE_MIME_TYPES.some((type) => type === blob.type)) return;
      signal.throwIfAborted();
      const url = URL.createObjectURL(blob);
      urls.set(id, url);
      const image = new Image();
      image.src = url;
      try {
        await image.decode();
      } catch {
        urls.delete(id);
        URL.revokeObjectURL(url);
      }
    }));
    signal.throwIfAborted();
  }
}

export function createQuizPrintDocument(isAr: boolean, styles: string) {
  return `<!doctype html><html lang="${isAr ? 'ar' : 'en'}" dir="${isAr ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><style>${PAPER_FONTS}${styles}</style></head><body><main></main></body></html>`;
}

export function quizPaperDocument(isAr: boolean) {
  return createQuizPrintDocument(isAr, PAPER_CSS);
}

export async function prepareQuizPaper(doc: Document, quiz: QuizItem, creatorName: string, course: string, isAr: boolean, kind: QuizPaperKind, signal: AbortSignal, urls: Map<string, string>) {
  const copy = labels(isAr, kind);
  const number = new Intl.NumberFormat(isAr ? 'ar-EG' : 'en', { numberingSystem: 'latn', maximumFractionDigits: 4 });
  const draw = quizPrintQuestions(quiz);
  const rows = quizPrintRows(quiz, draw.questions, isAr);
  const issues: string[] = [];
  if (!draw.complete || rows.length !== draw.questions.length) issues.push(copy.invalidDraw);
  if (!rows.length) issues.push(copy.noQuestions);
  const invalidRow = rows.find(({ question, answer, options, points }) => {
    const missingChoices = kind === 'questions'
      ? options.length < 2 || options.some((option) => !option.text && !option.image)
      : !answer?.text && !answer?.image;
    return !question.text?.trim() || missingChoices || !Number.isFinite(points) || points < 0;
  });
  if (invalidRow) issues.push(`${copy.number} ${invalidRow.number} · ${copy.incomplete}`);
  if (issues.length) return { pages: 0, issues };

  const fragments = rows.map((row) => rowFragment(row, kind));
  const ids = Array.from(new Set(fragments.flatMap(({ prompt, options }) =>
    [prompt, ...options].flatMap(({ image }) => image ? [image] : []),
  )));
  const logo = new Image();
  logo.src = '/logo.webp';
  const [logoLoaded] = await Promise.all([
    logo.decode().then(() => true, () => false),
    loadPrintImages(ids, quiz.courseId, signal, urls),
    doc.fonts.load('700 15pt ' + (isAr ? 'Cairo' : '"DM Sans"')).catch(() => []),
    doc.fonts.load('400 10pt Cairo').catch(() => []),
  ]);
  await doc.fonts.ready;
  signal.throwIfAborted();
  if (!logoLoaded || ids.some((id) => !urls.has(id))) return { pages: 0, issues: [copy.invalidImage] };

  const main = doc.querySelector('main') ?? doc.createElement('main');
  if (!main.isConnected) doc.body.append(main);
  main.replaceChildren();
  const title = isAr ? quiz.titleAr || quiz.title : quiz.title;
  doc.title = `${copy.name} · ${title}`;
  const total = number.format(rows.reduce((sum, row) => sum + row.points, 0));

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, parent: HTMLElement, text?: string, className?: string) {
    const node = doc.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }

  function addPage() {
    const page = element('section', main);
    page.className = 'paper';
    page.dataset.quizPrintPage = '';
    const header = element('header', page);
    const mark = element('img', header);
    mark.src = logo.src;
    mark.alt = '';
    const titleBlock = element('div', header);
    element('p', titleBlock, copy.name, 'document-name');
    element('bdi', element('h1', titleBlock), title);
    const meta = element('div', titleBlock, undefined, 'meta');
    element('bdi', meta, course);
    element('bdi', meta, `${copy.author} · ${creatorName || copy.unknown}`);
    element('span', meta, `${copy.count} ${number.format(rows.length)}`);
    element('span', meta, `${copy.total} ${total}`);
    if (quiz.randomizeQuestions) element('p', titleBlock, copy.sample, 'model');
    const body = element('div', page, undefined, 'body');
    body.setAttribute('role', 'table');
    body.setAttribute('aria-label', copy.name);
    const headings = element('div', body, undefined, 'row labels');
    headings.setAttribute('role', 'row');
    for (const name of [copy.number, copy.question, copy.answer, copy.marks]) {
      element('div', headings, name).setAttribute('role', 'columnheader');
    }
    const footer = element('footer', page);
    element('span', footer).dataset.quizPrintPageNumber = '';
    return { body, footer };
  }

  function renderRow(body: HTMLElement, row: Row, fragment: Fragment) {
    const node = element('article', body, undefined, 'row');
    node.dataset.questionNumber = row.number;
    node.setAttribute('role', 'row');
    element('bdi', element('div', node), row.number, 'number');
    const prompt = element('div', node);
    const options = element('div', node, undefined, kind === 'questions' ? 'choices' : 'answer');
    element('bdi', element('div', node), fragment.continued ? undefined : number.format(row.points));
    for (const cell of node.children) cell.setAttribute('role', 'cell');
    if (fragment.continued) element('span', prompt, copy.continued, 'continued');

    function renderPart(cell: HTMLElement, part: Part, alt: string) {
      if (part.text) element('bdi', cell, part.text);
      if (part.image) {
        const image = element('img', cell, undefined, 'figure');
        image.src = urls.get(part.image)!;
        image.alt = alt;
      }
    }
    renderPart(prompt, fragment.prompt, copy.question);
    for (const option of fragment.options) {
      if (!option.text && !option.image) continue;
      const cell = kind === 'questions' ? element('div', options, undefined, 'choice') : options;
      renderPart(cell, option, copy.answer);
    }
    return node;
  }

  // Materialize the dimensions before any pagination measurements.
  const figures = await Promise.all(ids.map(async (id) => {
    const image = new Image();
    image.src = urls.get(id)!;
    await image.decode();
    return [id, { width: image.naturalWidth, height: image.naturalHeight }] as const;
  }));
  signal.throwIfAborted();
  const dimensions = new Map(figures);
  function appendRow(body: HTMLElement, row: Row, fragment: Fragment) {
    const node = renderRow(body, row, fragment);
    const imageIds = [fragment.prompt, ...fragment.options].flatMap(({ image }) => image ? [image] : []);
    node.querySelectorAll('img').forEach((image, index) => {
      const { width, height } = dimensions.get(imageIds[index])!;
      // CSS preserves the aspect ratio while reserving its final footprint.
      image.style.width = `${width}px`;
      image.style.aspectRatio = `${width} / ${height}`;
      image.style.maxWidth = `min(100%, ${width / height * 48}mm)`;
    });
    return node;
  }

  function fits(body: HTMLElement) {
    return body.scrollHeight <= body.clientHeight;
  }

  function addStamp(footer: HTMLElement) {
    return element('div', footer, copy.seal, 'seal');
  }

  function splitRow(body: HTMLElement, row: Row, fragment: Fragment) {
    const head: Fragment = { continued: fragment.continued, prompt: { text: '' }, options: [] };
    const tail: Fragment = { continued: true, prompt: { text: '' }, options: [] };
    const canFit = () => {
      const node = appendRow(body, row, head);
      const ok = fits(body);
      node.remove();
      return ok;
    };

    function splitPart(part: Part, prefix: Part): Part {
      const characters = Array.from(part.text);
      let low = 0;
      let high = characters.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        prefix.text = characters.slice(0, middle).join('');
        if (canFit()) low = middle;
        else high = middle - 1;
      }
      if (low < characters.length) {
        const start = Math.max(0, low - 24);
        const lastSpace = characters.slice(start, low).findLastIndex((character) => /\s/u.test(character));
        if (lastSpace >= 0) low = start + lastSpace + 1;
      }
      prefix.text = characters.slice(0, low).join('');
      const remainder = { text: characters.slice(low).join(''), image: part.image };
      if (!remainder.text && part.image) {
        prefix.image = part.image;
        if (canFit()) remainder.image = undefined;
        else prefix.image = undefined;
      }
      return remainder;
    }

    tail.prompt = splitPart(fragment.prompt, head.prompt);
    for (const [index, option] of fragment.options.entries()) {
      const prefix = { text: '' };
      head.options.push(prefix);
      const remainder = splitPart(option, prefix);
      if (remainder.text || remainder.image) {
        tail.options = [remainder, ...fragment.options.slice(index + 1)];
        break;
      }
    }
    if (![head.prompt, ...head.options].some(({ text, image }) => text.length || image)) throw new Error(copy.cannotFit);
    appendRow(body, row, head);
    return tail;
  }

  let active = addPage();
  for (const [index, row] of rows.entries()) {
    let fragment = fragments[index];
    const last = index === rows.length - 1;
    while (true) {
      const stamp = last ? addStamp(active.footer) : undefined;
      const node = appendRow(active.body, row, fragment);
      if (fits(active.body)) break;
      node.remove();
      stamp?.remove();
      if (active.body.childElementCount > 1) {
        active = addPage();
        continue;
      }
      const fullRow = appendRow(active.body, row, fragment);
      if (fits(active.body)) {
        // Only a large final fragment may need the seal on a separate page.
        const finalPage = addPage();
        finalPage.body.replaceChildren();
        addStamp(finalPage.footer);
        break;
      }
      fullRow.remove();
      fragment = splitRow(active.body, row, fragment);
      active = addPage();
    }
  }

  const pages = Array.from(main.querySelectorAll<HTMLElement>('[data-quiz-print-page]'));
  pages.forEach((page, index) => {
    page.querySelector('[data-quiz-print-page-number]')!.textContent =
      `${copy.page} ${number.format(index + 1)} / ${number.format(pages.length)}`;
  });
  await Promise.all(Array.from(main.querySelectorAll('img'), (image) => image.decode()));
  signal.throwIfAborted();
  return { pages: pages.length, issues };
}

export function fitQuizPaper(doc: Document, width: number, actualSize = false) {
  const main = doc.querySelector('main');
  const firstPage = main?.firstElementChild as HTMLElement | null;
  if (main && firstPage?.offsetWidth) main.style.zoom = actualSize ? '1' : String(Math.min(1, Math.max(0.1, (width - 2) / firstPage.offsetWidth)));
}

export async function downloadQuizPaper(doc: Document, quiz: QuizItem, isAr: boolean, kind: QuizPaperKind, format: 'png' | 'pdf', pngPage = 0) {
  const main = doc.querySelector('main');
  const pages = Array.from(doc.querySelectorAll<HTMLElement>('[data-quiz-print-page]'));
  if (!main || !pages.length) throw new Error(labels(isAr, kind).cannotFit);
  const filename = captureFilename(quiz, isAr, kind);
  const [{ toCanvas }, pdfModule] = await Promise.all([
    import('html-to-image'), format === 'pdf' ? import('jspdf') : undefined,
  ]);
  const zoom = main.style.zoom;
  main.style.zoom = '1';
  try {
    const capture = (page: HTMLElement) => toCanvas(page, { backgroundColor: '#fff', pixelRatio: 2.5 });
    if (format === 'png') {
      const canvas = await capture(pages[pngPage]);
      const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!png) throw new Error(labels(isAr, kind).cannotFit);
      await downloadFileBlob(png, `${filename}${pages.length > 1 ? `-${pngPage + 1}` : ''}.png`, 'image/png');
    } else if (pdfModule) {
      const pdf = new pdfModule.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
      for (const [index, page] of pages.entries()) {
        if (index) pdf.addPage();
        const canvas = await capture(page);
        pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, 210, 297, undefined, 'FAST');
      }
      pdf.save(`${filename}.pdf`);
    }
  } finally {
    main.style.zoom = zoom;
  }
}
