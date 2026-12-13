import type { PublicSettings, SettingsUpdateInput } from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';

export function createSavedSettings(
  api: Pick<BiReelApiClient, 'fetchSettings' | 'updateSettings' | 'markCookieMigrationNoticeSeen'>,
  publish: (settings: PublicSettings) => void,
  refreshChecks: () => void,
) {
  const lifetime = new AbortController();
  let revision = 0;
  let latestLoad = 0;
  let pending: Promise<PublicSettings> | undefined;

  const accept = (settings: PublicSettings) => {
    revision += 1;
    publish(settings);
  };

  return {
    dispose() {
      lifetime.abort();
    },

    async prepareInitialSettings() {
      const request = ++latestLoad;
      const startedAt = revision;
      const settings = await api.fetchSettings();
      return () => {
        if (request !== latestLoad || startedAt !== revision) return {};
        revision += 1;
        return { settings };
      };
    },

    save: (patch: SettingsUpdateInput) => {
      const write = async () => {
        lifetime.signal.throwIfAborted();
        const settings = await api.updateSettings(patch);
        accept(settings);
        refreshChecks();
        return settings;
      };
      const result = pending ? pending.then(write, write) : write();
      pending = result;
      return result.finally(() => {
        if (pending === result) pending = undefined;
      });
    },

    acknowledgeCookieMigrationNotice: async () => {
      const startedAt = revision;
      const settings = await api.markCookieMigrationNoticeSeen().catch(() => null);
      if (settings && startedAt === revision) accept(settings);
    },
  };
}
