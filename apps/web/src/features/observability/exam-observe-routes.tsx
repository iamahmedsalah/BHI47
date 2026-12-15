'use client';

import dynamic from 'next/dynamic';
import { isExamObservePageEnabled } from './exam-observe';

const ObserveRoutes = process.env.NEXT_PUBLIC_PORTAL_OBSERVE_ORIGIN
  ? dynamic(() => import('@nestjs/observe-browser/next').then((sdk) => sdk.ObserveRoutes), { ssr: false })
  : null;

export function ExamObserveRoutes() {
  return ObserveRoutes && isExamObservePageEnabled() ? <ObserveRoutes /> : null;
}
