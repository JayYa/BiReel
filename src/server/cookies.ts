import {
  SUPPORTED_BROWSER_OPTIONS,
  type SupportedBrowser,
} from '../shared/types.js';

const BROWSER_LABELS = new Map<SupportedBrowser, string>(
  SUPPORTED_BROWSER_OPTIONS.map((item) => [item.value, item.label]),
);

export function getBrowserDisplayLabel(browser: SupportedBrowser): string {
  return BROWSER_LABELS.get(browser) ?? browser;
}
