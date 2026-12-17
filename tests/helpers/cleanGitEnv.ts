export function cleanGitEnv(): NodeJS.ProcessEnv {
  const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => {
        const upper = key.toUpperCase();
        return !upper.startsWith('GIT_') && upper !== 'XDG_CONFIG_HOME';
      }),
    ),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: nullDevice,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.excludesFile',
    GIT_CONFIG_VALUE_0: nullDevice,
  };
}
