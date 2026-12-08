import { waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { expect } from 'vitest';

export async function clickWhenEnabled(user: UserEvent, element: HTMLElement): Promise<void> {
  await waitFor(() => {
    expect(element).toBeEnabled();
  });
  await user.click(element);
}

export async function expandSettingsChecklist(user: UserEvent): Promise<void> {
  await waitFor(() => {
    expect(document.querySelector('section.check[data-check-state="pending"]')).toBeNull();
  });
  const collapsed = document.querySelectorAll<HTMLElement>('section.check .check-trigger[aria-expanded="false"]');
  for (const trigger of collapsed) {
    await user.click(trigger);
  }
}
