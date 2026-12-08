import packageJson from '../package.json' with { type: 'json' };

/**
 * Product version: package.json is the single source. The release workflow refuses a tag that
 * differs from it, so the running server, the agents and the published release always agree.
 */
export const CRONFORGE_VERSION: string = packageJson.version;

/** Git tag and GitHub Release name of this version, used to build agent download URLs. */
export const CRONFORGE_RELEASE_TAG = `v${CRONFORGE_VERSION}`;

/** Default distribution settings: where agents and installers download this version from. */
export function defaultDistributionConfig() {
  return {
    githubRepo: 'salvo8519/cronforge',
    releaseTag: CRONFORGE_RELEASE_TAG,
    dockerImage: 'ghcr.io/salvo8519/cronforge:latest',
    defaultControlPlanePort: 3000,
    defaultInstallMode: 'full' as const,
  };
}
