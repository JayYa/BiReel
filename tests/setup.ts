import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// CI runners under parallel Vitest workers routinely exceed the 1000ms default.
configure({ asyncUtilTimeout: 5000 });
