export function locateJob(id: string) {
  const row = document.getElementById('job-' + id);
  if (!row) return;
  row.focus({ preventScroll: true });
  row.scrollIntoView?.({
    block: 'center',
    behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
  });
  row.animate?.(
    [{ backgroundColor: 'var(--ui-ring)' }, { backgroundColor: 'var(--ui-ring)' }, { backgroundColor: 'transparent' }],
    { duration: 1200 },
  );
}
