import { waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { expect } from 'vitest';

export async function clickWhenEnabled(user: UserEvent, element: HTMLElement): Promise<void> {
  await waitFor(() => {
    expect(element).toBeEnabled();
  });
  await user.click(element);
}
