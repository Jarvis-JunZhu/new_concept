/** 艾宾浩斯遗忘曲线标准复习间隔（天数） */
export const SRS_INTERVAL_DAYS = [1, 2, 4, 7, 15, 30] as const;

export type SrsFeedback = 'forgot' | 'hard' | 'good' | 'easy';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 根据用户复习反馈计算下一个复习阶段与时间戳
 */
export function computeNextReview(
  currentStep: number,
  feedback: SrsFeedback,
  now: number = Date.now()
): { nextStep: number; nextReviewAt: number; intervalDays: number } {
  let nextStep = currentStep;

  switch (feedback) {
    case 'forgot':
      nextStep = 0;
      break;
    case 'hard':
      nextStep = Math.max(0, currentStep);
      break;
    case 'good':
      nextStep = Math.min(SRS_INTERVAL_DAYS.length - 1, currentStep + 1);
      break;
    case 'easy':
      nextStep = Math.min(SRS_INTERVAL_DAYS.length - 1, currentStep + 2);
      break;
  }

  const intervalDays = SRS_INTERVAL_DAYS[nextStep];
  return {
    nextStep,
    nextReviewAt: now + intervalDays * DAY_MS,
    intervalDays,
  };
}

export function isDueForReview(nextReviewAt?: number, now: number = Date.now()): boolean {
  if (!nextReviewAt) return false;
  return now >= nextReviewAt;
}

export function formatTimeRemaining(targetTimestamp?: number, now: number = Date.now()): string {
  if (!targetTimestamp) return '未排期';
  const diff = targetTimestamp - now;
  if (diff <= 0) return '已到期 · 立即复习';
  const hours = Math.floor(diff / (60 * 60 * 1000));
  if (hours < 24) return `${Math.max(1, hours)} 小时后`;
  const days = Math.ceil(diff / DAY_MS);
  return `${days} 天后`;
}
