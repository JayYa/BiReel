export declare const BUILD_ARTIFACTS: readonly string[];

/**
 * Whether the production build under `dist/` must be (re)built before
 * starting: forced, an artifact is missing, or any build input is newer than
 * the oldest artifact.
 */
export declare function isBuildStale(options: { rootDir: string; force?: boolean }): boolean;
