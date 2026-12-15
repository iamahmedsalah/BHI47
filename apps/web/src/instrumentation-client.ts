import { examObserveOptions, registerExamObserver } from '@/features/observability/exam-observe';

const options = examObserveOptions();
if (options) {
  void import('@nestjs/observe-browser/next')
    .then(({ initObserve, observe }) => {
      initObserve(options);
      registerExamObserver(observe);
    })
    .catch(() => undefined);
}
