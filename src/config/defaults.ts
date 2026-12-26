export const DEFAULT_GATEWAY_URL = "https://api.orchestra.ai";
// The default before api.orchestra.ai. Both hosts serve the same gateway, so
// credentials and sessions saved with this URL keep working unchanged, and
// compare as the same gateway as the new default.
export const LEGACY_GATEWAY_URL = "https://api.understudylabs.com";

export function sameGateway(a: string, b: string): boolean {
  const canonical = (url: string) => {
    const trimmed = url.replace(/\/+$/, "");
    return trimmed === LEGACY_GATEWAY_URL ? DEFAULT_GATEWAY_URL : trimmed;
  };
  return canonical(a) === canonical(b);
}

/** Host-only form of `sameGateway`, for checks that compare `URL.host`. */
export function sameGatewayHost(a: string, b: string): boolean {
  const legacy = new URL(LEGACY_GATEWAY_URL).host;
  const current = new URL(DEFAULT_GATEWAY_URL).host;
  const canonical = (host: string) => (host === legacy ? current : host);
  return canonical(a) === canonical(b);
}

export const CLI_NAME = "orchestra";
/** Pre-rebrand command name; still installed as an alias of `orchestra`. */
export const LEGACY_CLI_NAME = "understudy";
export const REPO_SLUG = "understudylabs/orchestra-agent-tools";
export const PACKAGE_NAME = "@orchestraai/agent-tools";
