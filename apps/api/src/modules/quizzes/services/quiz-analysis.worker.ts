import { parentPort, workerData } from 'node:worker_threads';
import { QuizQuestionExcelService } from './quiz-question-excel.service';

const args = workerData as Parameters<
  QuizQuestionExcelService['generateQuizAnalysisExcel']
>;
void new QuizQuestionExcelService()
  .generateQuizAnalysisExcel(...args)
  .then((report) => parentPort!.postMessage(report));
