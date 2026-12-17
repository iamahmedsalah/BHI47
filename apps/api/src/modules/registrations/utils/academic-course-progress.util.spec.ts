import { mergeAcademicCourseProgress } from './academic-course-progress.util';

describe('mergeAcademicCourseProgress', () => {
  it('counts only four active courses, including a banned final at zero points', () => {
    const grades = ['A', 'B', 'C', 'D', 'E'].map((courseCode, i) => ({
      courseCode,
      examType: 'final',
      grade: i < 3 ? 100 : 0,
      maxGrade: 100,
      status: i < 3 ? 'present' : i === 3 ? 'banned' : 'withdrawn',
    }));
    const result = mergeAcademicCourseProgress({
      grades,
      courseCredits: { A: 3, B: 3, C: 3, D: 3, E: 4 },
    });
    expect(result).toMatchObject({
      calculatedGpa: 3,
      gradedCredits: 12,
      failedCourses: ['D'],
    });
    expect(result.courseResults).toHaveLength(4);
    expect(result.courseResults[3]).toMatchObject({
      passed: false,
      gradePoints: 0,
    });
  });

  it('marks a course passed from published coursework and final grades', () => {
    expect(
      mergeAcademicCourseProgress({
        completedCourses: [],
        failedCourses: [],
        grades: [
          {
            courseCode: 'ACC101',
            examType: 'midterm',
            grade: 15,
            maxGrade: 20,
            status: 'present',
          },
          {
            courseCode: 'ACC101',
            examType: 'final',
            grade: 50,
            maxGrade: 60,
            status: 'present',
          },
        ],
      }),
    ).toMatchObject({ completedCourses: ['ACC101'], failedCourses: [] });
  });

  it('calculates a credit-weighted GPA on a 4.0 scale', () => {
    const result = mergeAcademicCourseProgress({
      grades: [
        {
          courseCode: 'PASS101',
          examType: 'final',
          grade: 100,
          maxGrade: 100,
          status: 'present',
        },
        {
          courseCode: 'FAIL101',
          examType: 'final',
          grade: 0,
          maxGrade: 100,
          status: 'present',
        },
      ],
      courseCredits: { PASS101: 3, FAIL101: 1 },
    });
    expect(result.calculatedGpa).toBe(3);
    expect(result.gradedCredits).toBe(4);
  });

  it('marks an absent final as failed', () => {
    expect(
      mergeAcademicCourseProgress({
        completedCourses: ['ECO101'],
        grades: [
          {
            courseCode: 'ECO101',
            examType: 'final',
            grade: 0,
            maxGrade: 60,
            status: 'absent',
          },
        ],
      }),
    ).toMatchObject({ completedCourses: [], failedCourses: ['ECO101'] });
  });

  it('does not finalize progress without a final exam record', () => {
    expect(
      mergeAcademicCourseProgress({
        completedCourses: [],
        failedCourses: [],
        grades: [
          {
            courseCode: 'BUS101',
            examType: 'midterm',
            grade: 20,
            maxGrade: 20,
            status: 'present',
          },
        ],
      }),
    ).toMatchObject({ completedCourses: [], failedCourses: [] });
  });
});
