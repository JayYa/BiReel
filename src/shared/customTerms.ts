export const CUSTOM_TERMS_VERSION_CONFLICT_MESSAGE = '术语表已被预分析更新，请刷新后重新修改';

export function customTermsLockedMessage(videoTitle: string): string {
  return `正在预分析《${videoTitle}》，完成后可编辑`;
}
