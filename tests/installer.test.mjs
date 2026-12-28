import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, it } from "node:test";

let root;

function shellFunction(script, name) {
  const start = script.indexOf(`${name}() {`);
  assert.notEqual(start, -1, name);
  return script.slice(start, script.indexOf("\n}\n", start) + 3);
}

function removePreviousGlobalPackageSource() {
  const script = readFileSync("install.sh", "utf8");
  const names = script.match(/^PACKAGE_NAME=.*\n(?:#.*\n)*LEGACY_PACKAGE_NAMES=.*$/m)[0];
  return [names, ...["private_mkdir", "owned_by_agent_tools", "links_to_agent_tools_executable", "remove_previous_global_package"].map(name => shellFunction(script, name))].join("\n");
}

function removePreviousGlobalPackageHarness(source, stateDir) {
  return `say() { printf '%s\\n' "$*"; }\nwarn() { printf 'warn: %s\\n' "$*"; }\nfail_line() { printf 'fail: %s\\n' "$*"; }\nlog() { :; }\nSTATE_DIR=${JSON.stringify(stateDir)}\n${source}\nremove_previous_global_package\n`;
}

describe("install.sh", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "understudy-installer-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("keeps the curl installer off the desktop and development dependency paths", () => {
    const script = readFileSync("install.sh", "utf8");
    assert.match(script, /git clone --depth 1 --filter=blob:none --sparse/);
    assert.match(script, /sparse-checkout set/);
    assert.doesNotMatch(script, /sparse-checkout set[^\n]*apps\/homescreen/);
    assert.match(script, /cd "\$INSTALL_SOURCE_DIR" && run_logged "Install runtime dependencies" npm ci --omit=dev --ignore-scripts/);
    assert.match(script, /tsconfig\.install\.json/);
    assert.match(script, /npm pkg delete scripts\.prepare --prefix "\$INSTALL_SOURCE_DIR"/);
    assert.match(script, /npm pack \. --ignore-scripts/);
    // npm pack drops package-lock.json, so the runtime dependencies installed
    // from the lockfile must be bundled into the tarball before it is packed.
    assert.match(script, /npm pkg set --prefix "\$INSTALL_SOURCE_DIR" --json bundleDependencies=/);
    assert.ok(script.indexOf("--json bundleDependencies=") < script.indexOf("npm pack . --ignore-scripts"));
  });

  it("runs from a pipe when noninteractive mode is explicit", () => {
    const script = readFileSync("install.sh", "utf8");
    const lab = join(root, "lab");
    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "3",
        "--no-claude",
        "--agents",
        "claude-code",
        "--lab",
        lab,
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Running non-interactively/);
    assert.match(result.stdout, /Skipping coding-agent launch because --no-claude is set/);
  });

  it("lets require-confirm override noninteractive mode", () => {
    const script = readFileSync("install.sh", "utf8");
    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--require-confirm",
        "--only-step",
        "3",
        "--no-claude",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 1);
    assert.match(result.stdout, /Confirmation is required/);
  });

  it("signs out an existing sign-in with --fresh-login, preserving everything else", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const understudyDir = join(home, ".understudy");
    mkdirSync(understudyDir, { recursive: true });
    writeFileSync(
      join(understudyDir, "credentials.json"),
      `${JSON.stringify({ api_key: "sk_demo", gateway_url: "https://api.understudylabs.com", email: "demo@example.com", orgs: {} })}\n`,
    );
    writeFileSync(join(understudyDir, "profile.json"), '{"keep":"me"}\n');
    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--fresh-login",
        "--from-step",
        "3",
        "--no-claude",
        "--agents",
        "claude-code",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          HOME: home,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Signed out demo@example\.com/);
    assert.equal(existsSync(join(understudyDir, "credentials.json")), false);
    const backups = readdirSync(understudyDir).filter((name) => name.startsWith("credentials.json.bak-"));
    assert.equal(backups.length, 1);
    assert.equal(readFileSync(join(understudyDir, "profile.json"), "utf8"), '{"keep":"me"}\n');
  });

  it("does not reuse a GitHub noreply email from existing credentials", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const understudyDir = join(home, ".understudy");
    mkdirSync(understudyDir, { recursive: true });
    writeFileSync(
      join(understudyDir, "credentials.json"),
      `${JSON.stringify({
        api_key: "sk_demo",
        gateway_url: "https://api.understudylabs.com",
        email: "166242911+lluisinthedesert@users.noreply.github.com",
        orgs: {},
      })}\n`,
    );

    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--fresh-login",
        "--from-step",
        "3",
        "--no-claude",
        "--agents",
        "none",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          HOME: home,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Ignoring GitHub noreply email from existing Orchestra credentials/);
    assert.match(result.stdout, /Signed out the existing Orchestra sign-in/);
    assert.doesNotMatch(result.stdout, /users\.noreply\.github\.com/);
  });

  it("does not seed the launch prompt from a GitHub noreply git email", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, ".gitconfig"),
      "[user]\n\temail = 166242911+lluisinthedesert@users.noreply.github.com\n",
    );

    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--from-step",
        "3",
        "--no-claude",
        "--agents",
        "none",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          HOME: home,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Ignoring GitHub noreply email from git config user\.email/);
    assert.doesNotMatch(result.stdout, /users\.noreply\.github\.com/);
  });

  it("keeps the sign-in with --keep-login", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const understudyDir = join(home, ".understudy");
    mkdirSync(understudyDir, { recursive: true });
    writeFileSync(
      join(understudyDir, "credentials.json"),
      `${JSON.stringify({ api_key: "sk_demo", gateway_url: "https://api.understudylabs.com", email: "demo@example.com", orgs: {} })}\n`,
    );
    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--keep-login",
        "--from-step",
        "3",
        "--no-claude",
        "--agents",
        "claude-code",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          HOME: home,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Already signed in as demo@example\.com; keeping that sign-in/);
    assert.equal(existsSync(join(understudyDir, "credentials.json")), true);
  });

  it("leaves login state alone when running a single step", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const understudyDir = join(home, ".understudy");
    mkdirSync(understudyDir, { recursive: true });
    writeFileSync(join(understudyDir, "credentials.json"), '{"api_key":"sk_demo","orgs":{}}\n');
    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "3",
        "--no-claude",
        "--agents",
        "claude-code",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          HOME: home,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(existsSync(join(understudyDir, "credentials.json")), true);
  });

  it("installs the Cursor adapter when explicitly requested", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "2",
        "--agents",
        "cursor",
        "--no-launch-claude",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          // The piped installer only trusts the installed package; the tests
          // install the adapters from this checkout, which needs the opt-in.
          UNDERSTUDY_INSTALL_FROM_CWD: "1",
          HOME: home,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Orchestra Cursor plugin linked/);
    assert.equal(existsSync(join(home, ".cursor", "plugins", "local", "orchestra")), true);
  });

  it("does not overwrite an existing Cursor plugin path", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const dest = join(home, ".cursor", "plugins", "local", "orchestra");
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, "marker.txt"), "keep me\n");

    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "2",
        "--agents",
        "cursor",
        "--no-launch-agent",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_FROM_CWD: "1",
          HOME: home,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    // The path is preserved, but an explicitly requested adapter that ends up
    // not installed is no longer a silent success: exit 3 with a loud warning.
    assert.equal(result.status, 3, result.stderr || result.stdout);
    assert.match(result.stdout, /Cursor plugin path already exists/);
    assert.match(result.stdout, /NO CODING-AGENT PLUGIN WAS INSTALLED/);
    assert.match(result.stdout, /adapter installation was incomplete/);
    assert.equal(readFileSync(join(dest, "marker.txt"), "utf8"), "keep me\n");
  });

  it("registers the Codex marketplace when explicitly requested", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const bin = join(root, "bin");
    const calls = join(root, "codex-calls.txt");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "codex"),
      `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${calls}"\nexit 0\n`,
    );
    chmodSync(join(bin, "codex"), 0o755);

    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "2",
        "--agents",
        "codex",
        "--no-launch-claude",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_FROM_CWD: "1",
          HOME: home,
          PATH: `${bin}:${process.env.PATH}`,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Orchestra Codex marketplace registered/);
    assert.match(readFileSync(calls, "utf8"), /plugin marketplace add /);
  });

  it("resolves the npm package symlink before registering the Codex marketplace", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const bin = join(root, "bin");
    const npmRoot = join(root, "npm-root");
    const packageLink = join(npmRoot, "@orchestraai", "agent-tools");
    const calls = join(root, "codex-realpath-calls.txt");
    mkdirSync(dirname(packageLink), { recursive: true });
    mkdirSync(bin, { recursive: true });
    symlinkSync(process.cwd(), packageLink, "dir");
    writeFileSync(
      join(bin, "npm"),
      `#!/usr/bin/env bash\nif [[ "$*" == "root -g" ]]; then printf '%s\\n' "${npmRoot}"; exit 0; fi\nexit 1\n`,
    );
    writeFileSync(
      join(bin, "codex"),
      `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${calls}"\nexit 0\n`,
    );
    chmodSync(join(bin, "npm"), 0o755);
    chmodSync(join(bin, "codex"), 0o755);

    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "2",
        "--agents",
        "codex",
        "--no-launch-agent",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          HOME: home,
          PATH: `${bin}:${process.env.PATH}`,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    const callsText = readFileSync(calls, "utf8");
    assert.ok(callsText.includes(`plugin marketplace add ${process.cwd()}`));
    assert.equal(callsText.includes(packageLink), false);
  });

  it("links the OpenCode skills when explicitly requested", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "2",
        "--agents",
        "opencode",
        "--no-launch-claude",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_FROM_CWD: "1",
          HOME: home,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Orchestra OpenCode skills linked/);
    assert.equal(existsSync(join(home, ".config", "opencode", "skills", "understudy", "SKILL.md")), true);
    assert.match(
      readlinkSync(join(home, ".config", "opencode", "skills", "understudy")),
      /skills\/understudy$/,
    );
    assert.equal(existsSync(join(home, ".config", "opencode", "commands", "orchestra-onboard.md")), true);
  });

  it("hands off to OpenCode without auto-launching it", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "opencode"), "#!/usr/bin/env bash\nexit 0\n");
    chmodSync(join(bin, "opencode"), 0o755);

    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "3",
        "--agents",
        "opencode",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          HOME: home,
          PATH: `${bin}:${process.env.PATH}`,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /OpenCode skills and commands are installed/);
    assert.match(result.stdout, /Open a fresh OpenCode TUI session/);
    assert.match(result.stdout, /Then run \/orchestra-onboard/);
    assert.doesNotMatch(result.stdout, /OpenCode exited with status/);
  });

  it("leaves detected OpenCode alone in auto mode now that it is deprecated", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "opencode"), "#!/usr/bin/env bash\nexit 0\n");
    chmodSync(join(bin, "opencode"), 0o755);

    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "3",
        "--no-claude",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          HOME: home,
          PATH: `${bin}:${process.env.PATH}`,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.doesNotMatch(result.stdout, /OpenCode skills and commands are installed/);
    assert.match(result.stdout, /no other launchable adapter is available/);
  });

  it("registers the Hermes skills tree through a stable symlink when explicitly requested", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const hermesHome = join(home, ".hermes");
    const config = join(hermesHome, "config.yaml");
    const stableLink = join(home, ".understudy", "skills");
    const realSkills = join(process.cwd(), "skills");
    const env = {
      ...process.env,
      CI: "1",
      UNDERSTUDY_INSTALL_FROM_CWD: "1",
      HOME: home,
      HERMES_HOME: hermesHome,
      UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
    };
    const args = [
      "-s",
      "--",
      "--non-interactive",
      "--only-step",
      "2",
      "--agents",
      "hermes",
      "--no-launch-claude",
      "--lab",
      join(root, "lab"),
    ];

    const first = spawnSync("bash", args, { cwd: process.cwd(), input: script, encoding: "utf8", env });
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.match(first.stdout, /registered Orchestra skills in skills\.external_dirs/);
    // A durable ~/.understudy/skills symlink points at the resolved skills tree.
    assert.equal(readlinkSync(stableLink), realSkills);
    // The config registers the stable symlink path, not the resolved checkout path.
    assert.equal(existsSync(config), true);
    const written = readFileSync(config, "utf8");
    assert.match(written, /external_dirs/);
    assert.ok(written.includes(stableLink), `expected ${config} to list ${stableLink}`);

    // A second run is idempotent: the path is already present, so nothing changes.
    const second = spawnSync("bash", args, { cwd: process.cwd(), input: script, encoding: "utf8", env });
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.match(second.stdout, /already registered in .*config\.yaml/);
    const after = readFileSync(config, "utf8");
    assert.equal((after.match(new RegExp(stableLink.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) || []).length, 1);
  });

  it("autodetects available agent adapters by default", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const bin = join(root, "bin");
    const calls = join(root, "agent-calls.txt");
    mkdirSync(join(home, ".cursor"), { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "claude"),
      `#!/usr/bin/env bash\nprintf 'claude %s\\n' "$*" >> "${calls}"\nif [ "$*" = "plugin list --json" ]; then printf '[]\\n'; fi\nexit 0\n`,
    );
    writeFileSync(
      join(bin, "codex"),
      `#!/usr/bin/env bash\nprintf 'codex %s\\n' "$*" >> "${calls}"\nexit 0\n`,
    );
    writeFileSync(
      join(bin, "opencode"),
      `#!/usr/bin/env bash\nprintf 'opencode %s\\n' "$*" >> "${calls}"\nexit 0\n`,
    );
    chmodSync(join(bin, "claude"), 0o755);
    chmodSync(join(bin, "codex"), 0o755);
    chmodSync(join(bin, "opencode"), 0o755);

    const result = spawnSync(
      "bash",
      ["-s", "--", "--non-interactive", "--only-step", "2", "--no-launch-claude", "--lab", join(root, "lab")],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_FROM_CWD: "1",
          HOME: home,
          // Isolate from any real ~/.hermes so autodetection never edits it.
          HERMES_HOME: join(home, ".hermes"),
          PATH: `${bin}:${process.env.PATH}`,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Orchestra plugin installed/);
    assert.match(result.stdout, /Orchestra Cursor plugin linked/);
    assert.match(result.stdout, /Orchestra Codex marketplace registered/);
    // OpenCode is deprecated: detected, but not installed unless named.
    assert.doesNotMatch(result.stdout, /Orchestra OpenCode skills linked/);
    assert.equal(existsSync(join(home, ".config", "opencode", "skills", "onboard")), false);
    const callsText = readFileSync(calls, "utf8");
    assert.match(callsText, /claude plugin marketplace add /);
    assert.match(callsText, /claude plugin install orchestra@orchestra-skills/);
    assert.match(callsText, /codex plugin marketplace add /);
  });

  it("replaces pre-rename understudy plugin installs with orchestra", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const bin = join(root, "bin");
    const calls = join(root, "agent-calls.txt");
    const oldCheckout = join(root, "old", "understudy-agent-tools");
    mkdirSync(join(home, ".cursor", "plugins", "local"), { recursive: true });
    mkdirSync(join(home, ".config", "opencode", "commands"), { recursive: true });
    mkdirSync(bin, { recursive: true });
    symlinkSync(oldCheckout, join(home, ".cursor", "plugins", "local", "understudy"));
    symlinkSync(
      join(oldCheckout, ".opencode", "commands", "understudy-onboard.md"),
      join(home, ".config", "opencode", "commands", "understudy-onboard.md"),
    );
    writeFileSync(
      join(bin, "claude"),
      `#!/usr/bin/env bash\nprintf 'claude %s\\n' "$*" >> "${calls}"\ncase "$*" in\n  "plugin list --json") printf '[{"id":"understudy@understudy-skills"}]\\n' ;;\n  "plugin marketplace list") printf 'understudy-skills\\n' ;;\nesac\nexit 0\n`,
    );
    writeFileSync(join(bin, "codex"), `#!/usr/bin/env bash\nprintf 'codex %s\\n' "$*" >> "${calls}"\nexit 0\n`);
    writeFileSync(join(bin, "opencode"), `#!/usr/bin/env bash\nexit 0\n`);
    for (const name of ["claude", "codex", "opencode"]) chmodSync(join(bin, name), 0o755);

    const result = spawnSync(
      "bash",
      ["-s", "--", "--non-interactive", "--only-step", "2", "--agents", "claude-code,cursor,codex,opencode", "--no-launch-claude", "--lab", join(root, "lab")],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_FROM_CWD: "1",
          HOME: home,
          HERMES_HOME: join(home, ".hermes"),
          PATH: `${bin}:${process.env.PATH}`,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Removed the old understudy plugin/);
    const callsText = readFileSync(calls, "utf8");
    assert.match(callsText, /claude plugin uninstall understudy@understudy-skills/);
    assert.match(callsText, /claude plugin marketplace remove understudy-skills/);
    assert.match(callsText, /claude plugin install orchestra@orchestra-skills/);
    assert.match(callsText, /codex plugin marketplace remove understudy-skills/);
    // lstat, not existsSync: the old links point at a checkout that no longer exists.
    assert.throws(() => lstatSync(join(home, ".cursor", "plugins", "local", "understudy")), { code: "ENOENT" });
    assert.equal(lstatSync(join(home, ".cursor", "plugins", "local", "orchestra")).isSymbolicLink(), true);
    assert.throws(() => lstatSync(join(home, ".config", "opencode", "commands", "understudy-onboard.md")), { code: "ENOENT" });
    assert.equal(
      lstatSync(join(home, ".config", "opencode", "commands", "orchestra-onboard.md")).isSymbolicLink(),
      true,
    );
  });

  it("moves Claude and Codex marketplaces left at an earlier package folder", () => {
    const script = readFileSync("install.sh", "utf8");
    const earlier = [
      join(root, "npm-root", "@understudylabs", "understudy-agent-tools"),
      join(root, "npm-root", "orchestra-agent-tools"),
    ];
    for (const [index, oldPackage] of earlier.entries()) {
    const home = join(root, `home-${index}`);
    const bin = join(root, `bin-${index}`);
    const calls = join(root, `agent-calls-${index}.txt`);
    mkdirSync(home, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const claudeList = JSON.stringify([{ name: "orchestra-skills", source: "directory", path: oldPackage }]);
    const codexList = JSON.stringify({ marketplaces: [{ name: "orchestra-skills", root: oldPackage }] });
    writeFileSync(
      join(bin, "claude"),
      `#!/usr/bin/env bash\nprintf 'claude %s\\n' "$*" >> "${calls}"\ncase "$*" in\n  "plugin list --json") [ -e "${calls}.uninstalled" ] && printf '[]\\n' || printf '[{"id":"orchestra@orchestra-skills"}]\\n' ;;\n  "plugin uninstall orchestra@orchestra-skills") : > "${calls}.uninstalled" ;;\n  "plugin marketplace list --json") printf '%s\\n' '${claudeList}' ;;\nesac\nexit 0\n`,
    );
    writeFileSync(
      join(bin, "codex"),
      `#!/usr/bin/env bash\nprintf 'codex %s\\n' "$*" >> "${calls}"\ncase "$*" in\n  "plugin marketplace list --json") printf '%s\\n' '${codexList}' ;;\nesac\nexit 0\n`,
    );
    chmodSync(join(bin, "claude"), 0o755);
    chmodSync(join(bin, "codex"), 0o755);

    const result = spawnSync(
      "bash",
      ["-s", "--", "--non-interactive", "--only-step", "2", "--agents", "claude-code,codex", "--no-launch-agent", "--lab", join(root, "lab")],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_FROM_CWD: "1",
          HOME: home,
          HERMES_HOME: join(home, ".hermes"),
          PATH: `${bin}:${process.env.PATH}`,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.ok(result.stdout.includes(`Moving the Orchestra Claude Code plugin from ${oldPackage}.`), result.stdout);
    const callsText = readFileSync(calls, "utf8");
    assert.match(callsText, /claude plugin uninstall orchestra@orchestra-skills/);
    assert.match(callsText, /claude plugin marketplace remove orchestra-skills/);
    assert.match(callsText, /claude plugin marketplace add /);
    assert.match(callsText, /codex plugin marketplace remove orchestra-skills/);
    assert.match(callsText, /codex plugin marketplace add /);
    }
  });

  it("leaves Claude and Codex marketplaces that are current or not Orchestra's", () => {
    const script = readFileSync("install.sh", "utf8");
    const foreign = join(root, "elsewhere", "my-skills");
    // Each run pairs one adapter already at this checkout with one whose
    // orchestra-skills marketplace is someone else's folder.
    for (const [index, [claudePath, codexRoot]] of [[process.cwd(), foreign], [foreign, realpathSync(process.cwd())]].entries()) {
    const home = join(root, `home-${index}`);
    const bin = join(root, `bin-${index}`);
    const calls = join(root, `agent-calls-${index}.txt`);
    mkdirSync(home, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const claudeList = JSON.stringify([{ name: "orchestra-skills", source: "directory", path: claudePath }]);
    const codexList = JSON.stringify({ marketplaces: [{ name: "orchestra-skills", root: codexRoot }] });
    writeFileSync(
      join(bin, "claude"),
      `#!/usr/bin/env bash\nprintf 'claude %s\\n' "$*" >> "${calls}"\ncase "$*" in\n  "plugin list --json") printf '[{"id":"orchestra@orchestra-skills"}]\\n' ;;\n  "plugin marketplace list --json") printf '%s\\n' '${claudeList}' ;;\nesac\nexit 0\n`,
    );
    writeFileSync(
      join(bin, "codex"),
      `#!/usr/bin/env bash\nprintf 'codex %s\\n' "$*" >> "${calls}"\ncase "$*" in\n  "plugin marketplace list --json") printf '%s\\n' '${codexList}' ;;\nesac\nexit 0\n`,
    );
    chmodSync(join(bin, "claude"), 0o755);
    chmodSync(join(bin, "codex"), 0o755);

    const result = spawnSync(
      "bash",
      ["-s", "--", "--non-interactive", "--only-step", "2", "--agents", "claude-code,codex", "--no-launch-agent", "--lab", join(root, "lab")],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_FROM_CWD: "1",
          HOME: home,
          HERMES_HOME: join(home, ".hermes"),
          PATH: `${bin}:${process.env.PATH}`,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Orchestra plugin already appears installed/);
    const callsText = readFileSync(calls, "utf8");
    assert.doesNotMatch(callsText, /plugin uninstall orchestra@orchestra-skills/);
    assert.doesNotMatch(callsText, /marketplace remove orchestra-skills/);
    }
  });

  it("removes earlier global packages and their commands but not a user's own", () => {
    const fn = removePreviousGlobalPackageSource();
    const npmRoot = join(root, "prefix", "lib", "node_modules");
    const prefixBin = join(root, "prefix", "bin");
    // The current scoped folder (a reinstall) plus both earlier names.
    const installs = [
      join(npmRoot, "@orchestraai", "agent-tools"),
      join(npmRoot, "orchestra-agent-tools"),
      join(npmRoot, "@understudylabs", "understudy-agent-tools"),
    ];
    const home = join(root, "home");
    const bin = join(root, "bin");
    for (const dir of installs) {
      mkdirSync(join(dir, "dist"), { recursive: true });
      writeFileSync(join(dir, "dist", "bin.js"), "");
    }
    mkdirSync(prefixBin, { recursive: true });
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    mkdirSync(bin, { recursive: true });
    // Bins can belong to any earlier install; each must be recognized as ours.
    symlinkSync(join(installs[2], "dist", "bin.js"), join(prefixBin, "understudy"));
    symlinkSync(join(installs[1], "dist", "bin.js"), join(prefixBin, "orchestra"));
    symlinkSync(join(installs[0], "dist", "bin.js"), join(home, ".local", "bin", "understudy"));
    writeFileSync(join(home, ".local", "bin", "orchestra"), "#!/bin/sh\necho mine\n");
    writeFileSync(
      join(bin, "npm"),
      `#!/usr/bin/env bash\ncase "$*" in\n  "root -g") printf '%s\\n' "${npmRoot}" ;;\n  "prefix -g") printf '%s\\n' "${join(root, "prefix")}" ;;\nesac\nexit 0\n`,
    );
    chmodSync(join(bin, "npm"), 0o755);

    const result = spawnSync("bash", ["-c", removePreviousGlobalPackageHarness(fn, join(root, "state"))], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
    });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    for (const dir of installs) assert.equal(existsSync(dir), false, dir);
    assert.equal(existsSync(join(npmRoot, "@understudylabs")), false);
    assert.throws(() => lstatSync(join(prefixBin, "understudy")), { code: "ENOENT" });
    assert.throws(() => lstatSync(join(prefixBin, "orchestra")), { code: "ENOENT" });
    assert.throws(() => lstatSync(join(home, ".local", "bin", "understudy")), { code: "ENOENT" });
    assert.equal(readFileSync(join(home, ".local", "bin", "orchestra"), "utf8"), "#!/bin/sh\necho mine\n");
    assert.doesNotMatch(result.stdout, /warn: .*orchestra/);
  });

  // An earlier release installed in a throwaway prefix. Like npm, the stub
  // uninstall removes every command name that release listed, wherever the
  // link points and whatever the file is.
  function earlierRelease({ lockBinAfterUninstall = false } = {}) {
    const npmRoot = join(root, "prefix", "lib", "node_modules");
    const prefixBin = join(root, "prefix", "bin");
    const install = join(npmRoot, "@orchestraai", "agent-tools");
    const home = join(root, "home");
    const bin = join(root, "bin");
    const calls = join(root, "calls.txt");
    mkdirSync(join(install, "dist"), { recursive: true });
    writeFileSync(join(install, "dist", "bin.js"), "");
    mkdirSync(prefixBin, { recursive: true });
    mkdirSync(home, { recursive: true });
    mkdirSync(bin, { recursive: true });
    symlinkSync("../lib/node_modules/@orchestraai/agent-tools/dist/bin.js", join(prefixBin, "understudy"));
    const lock = lockBinAfterUninstall ? `chmod 555 "${prefixBin}"` : ":";
    writeFileSync(
      join(bin, "npm"),
      `#!/usr/bin/env bash\nprintf 'npm %s\\n' "$*" >> "${calls}"\ncase "$*" in\n  "root -g") printf '%s\\n' "${npmRoot}" ;;\n  "prefix -g") printf '%s\\n' "${join(root, "prefix")}" ;;\n  "uninstall -g @orchestraai/agent-tools") rm -rf "${install}" "${join(prefixBin, "orchestra")}" "${join(prefixBin, "understudy")}"; ${lock} ;;\nesac\nexit 0\n`,
    );
    chmodSync(join(bin, "npm"), 0o755);
    const run = () => spawnSync("bash", ["-c", removePreviousGlobalPackageHarness(removePreviousGlobalPackageSource(), join(root, "state"))], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
    });
    return { npmRoot, prefixBin, install, home, calls, run };
  }

  it("keeps a user's own orchestra script even when it names this package", () => {
    const release = earlierRelease();
    const script = "#!/bin/sh\n# wraps @orchestraai/agent-tools\nexec node ~/lib/node_modules/@orchestraai/agent-tools/dist/bin.js \"$@\"\n";
    writeFileSync(join(release.prefixBin, "orchestra"), script, { mode: 0o755 });
    const result = release.run();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(readFileSync(join(release.prefixBin, "orchestra"), "utf8"), script);
    assert.equal(statSync(join(release.prefixBin, "orchestra")).mode & 0o777, 0o755);
    assert.equal(existsSync(release.install), false);
  });

  it("keeps a link to another program whose path contains this package's name", () => {
    const release = earlierRelease();
    const target = "../lib/node_modules/orchestra-agent-tools-wrapper/@orchestraai/agent-tools/bin.js";
    mkdirSync(join(release.npmRoot, "orchestra-agent-tools-wrapper", "@orchestraai", "agent-tools"), { recursive: true });
    writeFileSync(join(release.npmRoot, "orchestra-agent-tools-wrapper", "@orchestraai", "agent-tools", "bin.js"), "");
    symlinkSync(target, join(release.prefixBin, "orchestra"));
    const result = release.run();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(readlinkSync(join(release.prefixBin, "orchestra")), target);
  });

  it("removes an orchestra link only when it resolves to this package's executable", () => {
    const release = earlierRelease();
    symlinkSync("../lib/node_modules/@orchestraai/agent-tools/dist/bin.js", join(release.prefixBin, "orchestra"));
    const result = release.run();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.throws(() => lstatSync(join(release.prefixBin, "orchestra")), { code: "ENOENT" });
    assert.deepEqual(existsSync(join(root, "state")) ? readdirSync(join(root, "state")) : [], []);
  });

  it("stops before the uninstall when another orchestra command cannot be copied", () => {
    const release = earlierRelease();
    writeFileSync(join(release.prefixBin, "orchestra"), "#!/bin/sh\necho mine\n", { mode: 0o000 });
    const result = release.run();
    chmodSync(join(release.prefixBin, "orchestra"), 0o644);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /fail: .*orchestra/);
    assert.doesNotMatch(readFileSync(release.calls, "utf8"), /npm uninstall/);
    assert.equal(readFileSync(join(release.prefixBin, "orchestra"), "utf8"), "#!/bin/sh\necho mine\n");
    assert.equal(existsSync(release.install), true);
  });

  it("keeps the copy and says where it is when another orchestra command cannot be put back", () => {
    const release = earlierRelease({ lockBinAfterUninstall: true });
    writeFileSync(join(release.prefixBin, "orchestra"), "#!/bin/sh\necho mine\n", { mode: 0o755 });
    const result = release.run();
    chmodSync(release.prefixBin, 0o755);
    assert.notEqual(result.status, 0);
    const kept = readdirSync(join(root, "state")).map(dir => join(root, "state", dir, "orchestra"));
    assert.equal(kept.length, 1);
    assert.equal(readFileSync(kept[0], "utf8"), "#!/bin/sh\necho mine\n");
    assert.ok(result.stdout.includes(kept[0]), result.stdout);
  });

  it("stops before the uninstall when understudy in npm's bin folder is a user's own file", () => {
    const release = earlierRelease();
    rmSync(join(release.prefixBin, "understudy"));
    const script = "#!/bin/sh\n# runs @orchestraai/agent-tools/dist/bin.js\necho mine\n";
    writeFileSync(join(release.prefixBin, "understudy"), script, { mode: 0o755 });
    const result = release.run();
    assert.notEqual(result.status, 0);
    assert.ok(result.stdout.includes(`fail: ${join(release.prefixBin, "understudy")}`), result.stdout);
    assert.match(result.stdout, /Move it/);
    assert.doesNotMatch(readFileSync(release.calls, "utf8"), /npm uninstall/);
    assert.equal(readFileSync(join(release.prefixBin, "understudy"), "utf8"), script);
    assert.equal(existsSync(release.install), true);
  });

  it("stops before the uninstall when understudy in npm's bin folder links to another program", () => {
    const release = earlierRelease();
    rmSync(join(release.prefixBin, "understudy"));
    const target = "../lib/node_modules/orchestra-agent-tools-wrapper/@orchestraai/agent-tools/dist/bin.js";
    mkdirSync(join(release.npmRoot, "orchestra-agent-tools-wrapper", "@orchestraai", "agent-tools", "dist"), { recursive: true });
    writeFileSync(join(release.npmRoot, "orchestra-agent-tools-wrapper", "@orchestraai", "agent-tools", "dist", "bin.js"), "");
    symlinkSync(target, join(release.prefixBin, "understudy"));
    const result = release.run();
    assert.notEqual(result.status, 0);
    assert.ok(result.stdout.includes(join(release.prefixBin, "understudy")), result.stdout);
    assert.doesNotMatch(readFileSync(release.calls, "utf8"), /npm uninstall/);
    assert.equal(readlinkSync(join(release.prefixBin, "understudy")), target);
    assert.equal(existsSync(release.install), true);
  });

  it("updates over an understudy link to this package's executable", () => {
    const release = earlierRelease();
    const result = release.run();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(readFileSync(release.calls, "utf8"), /npm uninstall -g @orchestraai\/agent-tools/);
    assert.equal(existsSync(release.install), false);
  });

  it("keeps another program's orchestra command when npm removes it with an earlier release", () => {
    const fn = removePreviousGlobalPackageSource();
    const npmRoot = join(root, "prefix", "lib", "node_modules");
    const prefixBin = join(root, "prefix", "bin");
    const install = join(npmRoot, "@orchestraai", "agent-tools");
    const other = join(npmRoot, "other-cli");
    const home = join(root, "home");
    const bin = join(root, "bin");
    for (const dir of [install, other]) {
      mkdirSync(join(dir, "dist"), { recursive: true });
      writeFileSync(join(dir, "dist", "bin.js"), "");
    }
    mkdirSync(prefixBin, { recursive: true });
    mkdirSync(home, { recursive: true });
    mkdirSync(bin, { recursive: true });
    symlinkSync(join(install, "dist", "bin.js"), join(prefixBin, "understudy"));
    symlinkSync("../lib/node_modules/other-cli/dist/bin.js", join(prefixBin, "orchestra"));
    // Like npm with an earlier release installed: uninstall removes every
    // command name that release listed, wherever the link points.
    writeFileSync(
      join(bin, "npm"),
      `#!/usr/bin/env bash\ncase "$*" in\n  "root -g") printf '%s\\n' "${npmRoot}" ;;\n  "prefix -g") printf '%s\\n' "${join(root, "prefix")}" ;;\n  "uninstall -g @orchestraai/agent-tools") rm -rf "${install}" "${join(prefixBin, "orchestra")}" "${join(prefixBin, "understudy")}" ;;\nesac\nexit 0\n`,
    );
    chmodSync(join(bin, "npm"), 0o755);

    const result = spawnSync("bash", ["-c", removePreviousGlobalPackageHarness(fn, join(root, "state"))], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
    });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(existsSync(install), false);
    assert.equal(readlinkSync(join(prefixBin, "orchestra")), "../lib/node_modules/other-cli/dist/bin.js");
    assert.throws(() => lstatSync(join(prefixBin, "understudy")), { code: "ENOENT" });
    assert.equal(existsSync(other), true);
    assert.deepEqual(readdirSync(join(root, "state")), []);
  });

  it("refreshes Cursor and OpenCode links left at another @orchestraai/agent-tools folder", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const otherPrefix = join(root, "other-prefix", "lib", "node_modules", "@orchestraai", "agent-tools");
    mkdirSync(join(home, ".cursor", "plugins", "local"), { recursive: true });
    mkdirSync(join(home, ".config", "opencode", "skills"), { recursive: true });
    mkdirSync(join(home, ".config", "opencode", "commands"), { recursive: true });
    symlinkSync(otherPrefix, join(home, ".cursor", "plugins", "local", "orchestra"));
    symlinkSync(join(otherPrefix, "skills", "understudy"), join(home, ".config", "opencode", "skills", "understudy"));
    symlinkSync(
      join(otherPrefix, ".opencode", "commands", "orchestra-onboard.md"),
      join(home, ".config", "opencode", "commands", "orchestra-onboard.md"),
    );

    const result = spawnSync(
      "bash",
      ["-s", "--", "--non-interactive", "--only-step", "2", "--agents", "cursor,opencode", "--no-launch-agent", "--lab", join(root, "lab")],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_FROM_CWD: "1",
          HOME: home,
          HERMES_HOME: join(home, ".hermes"),
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Orchestra Cursor plugin refreshed/);
    assert.equal(readlinkSync(join(home, ".cursor", "plugins", "local", "orchestra")), process.cwd());
    assert.equal(readlinkSync(join(home, ".config", "opencode", "skills", "understudy")), join(process.cwd(), "skills", "understudy"));
    assert.equal(
      readlinkSync(join(home, ".config", "opencode", "commands", "orchestra-onboard.md")),
      join(process.cwd(), ".opencode", "commands", "orchestra-onboard.md"),
    );
  });

  it("leaves a pre-rename Cursor path alone when it is not an Orchestra checkout", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const foreign = join(home, ".cursor", "plugins", "local", "understudy");
    mkdirSync(foreign, { recursive: true });
    writeFileSync(join(foreign, "keep.txt"), "mine\n");

    const result = spawnSync(
      "bash",
      ["-s", "--", "--non-interactive", "--only-step", "2", "--agents", "cursor", "--no-launch-claude", "--lab", join(root, "lab")],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_FROM_CWD: "1",
          HOME: home,
          HERMES_HOME: join(home, ".hermes"),
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(readFileSync(join(foreign, "keep.txt"), "utf8"), "mine\n");
    assert.equal(lstatSync(join(home, ".cursor", "plugins", "local", "orchestra")).isSymbolicLink(), true);
  });

  it("surfaces an interactive install-target selector for human installs", () => {
    const script = readFileSync("install.sh", "utf8");

    assert.match(script, /Choose Coding Agent/);
    assert.match(script, /Where should Orchestra install its agent plugin/);
    assert.match(script, /Install target/);
    assert.match(script, /All detected coding agents/);
    assert.match(script, /CLI only, no coding-agent plugins/);
    assert.match(script, /OpenCode/);
    assert.match(script, /Hermes Agent/);
  });

  it("focuses the handoff on Anthropic bill reduction when requested", () => {
    const script = readFileSync("install.sh", "utf8");
    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "3",
        "--lower-my-ant-bill",
        "--no-launch-agent",
        "--agents",
        "none",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Focused path: lower Anthropic bill/);
    assert.match(result.stdout, /lower-anthropic-bill skill/);
  });

  it("continues when Codex marketplace registration cannot be refreshed", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const bin = join(root, "bin");
    const calls = join(root, "codex-failed-calls.txt");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "codex"),
      `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${calls}"\ncase "$*" in\n  plugin\\ marketplace\\ add*) echo "Error: --ref is only supported for git marketplace sources" >&2; exit 1 ;;\n  "plugin marketplace upgrade orchestra-skills") echo "Error: marketplace is not configured as a Git marketplace" >&2; exit 1 ;;\nesac\nexit 0\n`,
    );
    chmodSync(join(bin, "codex"), 0o755);

    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "2",
        "--agents",
        "codex",
        "--no-launch-claude",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_FROM_CWD: "1",
          HOME: home,
          PATH: `${bin}:${process.env.PATH}`,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    // The install still continues through the remaining adapters, but an
    // explicitly requested adapter that failed now yields exit code 3.
    assert.equal(result.status, 3, result.stderr || result.stdout);
    assert.match(result.stdout, /Codex marketplace add failed; trying marketplace refresh/);
    assert.match(result.stdout, /Codex marketplace registration failed; continuing/);
    assert.match(result.stdout, /Manual recovery: run `codex plugin marketplace remove orchestra-skills`/);
    assert.match(result.stdout, /codex: failed — marketplace registration failed/);
    assert.match(result.stdout, /NO CODING-AGENT PLUGIN WAS INSTALLED/);
    const callsText = readFileSync(calls, "utf8");
    assert.match(callsText, /plugin marketplace add /);
    assert.match(callsText, /plugin marketplace upgrade orchestra-skills/);
  });

  it("rejects ambiguous mixed agent adapter modes", () => {
    const script = readFileSync("install.sh", "utf8");
    const result = spawnSync(
      "bash",
      ["-s", "--", "--non-interactive", "--only-step", "2", "--agents", "auto,cursor", "--lab", join(root, "lab")],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 2);
    assert.match(result.stdout, /cannot be combined/);
  });

  it("skips agent adapters with --no-agents", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const result = spawnSync(
      "bash",
      ["-s", "--", "--non-interactive", "--only-step", "2", "--no-agents", "--lab", join(root, "lab")],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          HOME: home,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Claude Code adapter not selected or not detected/);
    assert.match(result.stdout, /Cursor adapter not selected or not detected/);
    assert.match(result.stdout, /Codex adapter not selected or not detected/);
    assert.match(result.stdout, /OpenCode adapter not selected or not detected/);
    assert.match(result.stdout, /Hermes adapter not selected or not detected/);
    assert.match(result.stdout, /No coding-agent plugins were requested/);
    assert.doesNotMatch(result.stdout, /NO CODING-AGENT PLUGIN WAS INSTALLED/);
    assert.equal(existsSync(join(home, ".cursor", "plugins", "local", "orchestra")), false);
  });

  it("logs the resolved adapter selection to stdout and the install log", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const logDir = join(root, "logs");
    const result = spawnSync(
      "bash",
      ["-s", "--", "--non-interactive", "--only-step", "2", "--agents", "none", "--lab", join(root, "lab")],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          HOME: home,
          UNDERSTUDY_INSTALL_LOG_DIR: logDir,
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Agent adapter selection: none \(source: --agents flag\)/);
    const logs = readdirSync(logDir).filter((name) => name.startsWith("install-"));
    assert.equal(logs.length, 1);
    assert.match(
      readFileSync(join(logDir, logs[0]), "utf8"),
      /Agent adapter selection: none \(source: --agents flag\)/,
    );
  });

  it("fails loudly when an explicitly requested adapter has no CLI on PATH", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    // A minimal PATH with node + npm but no claude: the explicit request must
    // become a recorded failure with recovery commands and exit code 3.
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    symlinkSync(process.execPath, join(bin, "node"));
    symlinkSync(join(dirname(process.execPath), "npm"), join(bin, "npm"));
    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "2",
        "--agents",
        "claude-code",
        "--no-launch-agent",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          HOME: home,
          PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 3, result.stderr || result.stdout);
    assert.match(result.stdout, /Agent adapter selection: claude-code \(source: --agents flag\)/);
    assert.match(result.stdout, /explicitly requested but the claude CLI is not on PATH/);
    assert.match(result.stdout, /claude-code: failed — the claude CLI is not on PATH/);
    assert.match(result.stdout, /NO CODING-AGENT PLUGIN WAS INSTALLED/);
    assert.match(result.stdout, /claude plugin marketplace add .+ && claude plugin install orchestra@orchestra-skills/);
    assert.match(result.stdout, /skills are NOT ready in any coding agent/);
    assert.doesNotMatch(result.stdout, /Claude Code: run \/reload-plugins and then \/orchestra:onboard\./);
  });

  it("only prints next steps for adapters that actually installed", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const bin = join(root, "bin");
    const calls = join(root, "claude-calls.txt");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "claude"),
      `#!/usr/bin/env bash\nprintf 'claude %s\\n' "$*" >> "${calls}"\nif [ "$*" = "plugin list --json" ]; then printf '[]\\n'; fi\nexit 0\n`,
    );
    chmodSync(join(bin, "claude"), 0o755);

    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "2",
        "--agents",
        "claude-code",
        "--no-launch-agent",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_FROM_CWD: "1",
          HOME: home,
          PATH: `${bin}:${process.env.PATH}`,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Adapter summary/);
    assert.match(result.stdout, /claude-code: plugin installed/);
    assert.match(result.stdout, /cursor: skipped — not selected or not detected/);
    assert.match(result.stdout, /Claude Code: run \/reload-plugins and then \/orchestra:onboard\./);
    assert.doesNotMatch(result.stdout, /Cursor: restart Cursor or run Developer: Reload Window/);
    assert.doesNotMatch(result.stdout, /Codex: run \/plugins/);
    assert.doesNotMatch(result.stdout, /NO CODING-AGENT PLUGIN WAS INSTALLED/);
  });

  it("treats --agents claude-code --no-claude as an intentional CLI-only install", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "2",
        "--agents",
        "claude-code",
        "--no-claude",
        "--no-launch-agent",
        "--lab",
        join(root, "lab"),
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          HOME: home,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    // The user disabled the adapter themselves, so this is a CLI-only
    // install by choice, not a zero-adapter failure: exit 0, no loud block.
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /claude-code: skipped — disabled by --no-claude/);
    assert.match(result.stdout, /disabled by a flag/);
    assert.doesNotMatch(result.stdout, /NO CODING-AGENT PLUGIN WAS INSTALLED/);
    assert.doesNotMatch(result.stdout, /skills are NOT ready in any coding agent/);
  });

  it("does not mark step 2 resumable when adapter installation is incomplete", () => {
    const script = readFileSync("install.sh", "utf8");
    const home = join(root, "home");
    const lab = join(root, "lab");
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    symlinkSync(process.execPath, join(bin, "node"));
    symlinkSync(join(dirname(process.execPath), "npm"), join(bin, "npm"));
    const result = spawnSync(
      "bash",
      [
        "-s",
        "--",
        "--non-interactive",
        "--only-step",
        "2",
        "--agents",
        "claude-code",
        "--no-launch-agent",
        "--lab",
        lab,
      ],
      {
        cwd: process.cwd(),
        input: script,
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          HOME: home,
          PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
        },
      },
    );

    // The failed adapter step must not write last-step=2, or --resume would
    // start at step 3 and exit 0 while the plugin is still missing. The state
    // dir follows the --lab override.
    assert.equal(result.status, 3, result.stderr || result.stdout);
    assert.match(result.stdout, /Step 2 is not marked complete/);
    const stateDir = join(lab, "install-state");
    assert.equal(existsSync(join(home, ".understudy", "agent-tools", "install-state")), false);
    const lastStep = join(stateDir, "last-step");
    if (existsSync(lastStep)) {
      assert.notEqual(readFileSync(lastStep, "utf8").trim(), "2");
    }
    assert.equal(existsSync(join(stateDir, "step-2.done")), false);
  });

  // Stubs for the commands the new install flow shells out to. The PATH holds
  // only these stubs and node, so a real npm, git, uv, or brew on the machine
  // can never be reached.
  function flowStubs({ npmView = {}, packFails = false, uname = ["Darwin", "arm64"], uv = true, uninstall = ":", installedBin } = {}) {
    const bin = join(root, "bin");
    const nodeBin = join(root, "node-bin");
    const calls = join(root, "calls.txt");
    const prefix = join(root, "prefix");
    mkdirSync(bin, { recursive: true });
    mkdirSync(nodeBin, { recursive: true });
    symlinkSync(process.execPath, join(nodeBin, "node"));
    const views = Object.entries(npmView)
      .map(([args, out]) => `  "view ${args}") printf '%s\\n' '${out}' ;;\n`)
      .join("");
    const stubs = {
      npm: `#!/bin/bash\nprintf 'npm %s\\n' "$*" >> "${calls}"\ncase "$*" in\n  "root -g") printf '%s\\n' "${join(prefix, "lib", "node_modules")}" ;;\n  "prefix -g") printf '%s\\n' "${prefix}" ;;\n${views}  pack*) ${packFails ? 'exit 1' : 'printf tarball > "$5/orchestraai-agent-tools-0.7.0.tgz"'} ;;\n  view*) exit 1 ;;\n  "uninstall -g @orchestraai/agent-tools") ${uninstall} ;;\n  "install -g --ignore-scripts "*) ${installedBin ? `mkdir -p "${join(prefix, "lib", "node_modules", "@orchestraai", "agent-tools")}" && printf '%s' '${JSON.stringify({ name: "@orchestraai/agent-tools", bin: installedBin })}' > "${join(prefix, "lib", "node_modules", "@orchestraai", "agent-tools", "package.json")}"` : ":"} ;;\nesac\nexit 0\n`,
      git: `#!/bin/bash\nprintf 'git %s\\n' "$*" >> "${calls}"\nexit 1\n`,
      understudy: `#!/bin/bash\nprintf 'understudy %s\\n' "$*" >> "${calls}"\nexit 0\n`,
      uname: `#!/bin/bash\ncase "$1" in\n  -s) echo ${uname[0]} ;;\n  -m) echo ${uname[1]} ;;\n  *) /usr/bin/uname "$@" ;;\nesac\n`,
      date: `#!/bin/bash\nexec /bin/date "$@"\n`,
    };
    if (uv) stubs.uv = `#!/bin/bash\nexit 0\n`;
    for (const [name, body] of Object.entries(stubs)) {
      writeFileSync(join(bin, name), body);
      chmodSync(join(bin, name), 0o755);
    }
    return { calls, path: `${bin}:${nodeBin}:/usr/bin:/bin` };
  }

  function runFlow(args, stubs) {
    return spawnSync("bash", ["-s", "--", ...args, "--lab", join(root, "lab")], {
      cwd: process.cwd(),
      input: readFileSync("install.sh", "utf8"),
      encoding: "utf8",
      env: {
        HOME: join(root, "home"),
        PATH: stubs.path,
        CI: "1",
        UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
      },
    });
  }

  function waitForCalls(calls, pattern) {
    for (let i = 0; i < 50; i += 1) {
      if (existsSync(calls) && pattern.test(readFileSync(calls, "utf8"))) return;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }

  const oneCommandRelease = {
    "@orchestraai/agent-tools@latest version": "0.7.0",
    "@orchestraai/agent-tools@0.7.0 deprecated": "",
    "@orchestraai/agent-tools@0.7.0 bin --json": '{"understudy":"dist/bin.js"}',
  };

  // An earlier release in the prefix, plus another program's orchestra file.
  function earlierReleaseWithOtherOrchestra(mode) {
    const prefix = join(root, "prefix");
    const install = join(prefix, "lib", "node_modules", "@orchestraai", "agent-tools");
    mkdirSync(join(install, "dist"), { recursive: true });
    writeFileSync(join(install, "dist", "bin.js"), "");
    mkdirSync(join(prefix, "bin"), { recursive: true });
    writeFileSync(join(prefix, "bin", "orchestra"), "#!/bin/sh\necho mine\n", { mode });
    return { prefix, install };
  }

  it("stops without a source build when another orchestra command cannot be copied", () => {
    mkdirSync(join(root, "home"), { recursive: true });
    const { prefix } = earlierReleaseWithOtherOrchestra(0o000);
    const stubs = flowStubs({ npmView: oneCommandRelease, uninstall: `rm -f "${join(prefix, "bin", "orchestra")}"` });
    const result = runFlow(["--non-interactive", "--only-step", "1"], stubs);
    chmodSync(join(prefix, "bin", "orchestra"), 0o644);
    assert.notEqual(result.status, 0, result.stdout);
    const callsText = readFileSync(stubs.calls, "utf8");
    assert.doesNotMatch(callsText, /npm uninstall|npm install -g|git clone/);
    assert.equal(readFileSync(join(prefix, "bin", "orchestra"), "utf8"), "#!/bin/sh\necho mine\n");
  });

  it("stops without a source build when another orchestra command cannot be put back", () => {
    mkdirSync(join(root, "home"), { recursive: true });
    const { prefix } = earlierReleaseWithOtherOrchestra(0o755);
    const stubs = flowStubs({ npmView: oneCommandRelease, uninstall: `rm -f "${join(prefix, "bin", "orchestra")}"; chmod 555 "${join(prefix, "bin")}"` });
    const result = runFlow(["--non-interactive", "--only-step", "1"], stubs);
    chmodSync(join(prefix, "bin"), 0o755);
    assert.notEqual(result.status, 0, result.stdout);
    const callsText = readFileSync(stubs.calls, "utf8");
    assert.match(callsText, /npm uninstall -g @orchestraai\/agent-tools/);
    assert.doesNotMatch(callsText, /npm install -g|git clone/);
    const state = join(root, "lab", "install-state");
    const kept = readdirSync(state).filter(name => name.startsWith("other-orchestra.")).map(dir => join(state, dir, "orchestra"));
    assert.equal(kept.length, 1);
    assert.equal(readFileSync(kept[0], "utf8"), "#!/bin/sh\necho mine\n");
    assert.ok(result.stdout.includes(kept[0]), result.stdout);
  });

  it("stops without a source build when understudy in npm's bin folder is a user's own file", () => {
    mkdirSync(join(root, "home"), { recursive: true });
    const prefix = join(root, "prefix");
    mkdirSync(join(prefix, "bin"), { recursive: true });
    writeFileSync(join(prefix, "bin", "understudy"), "#!/bin/sh\necho mine\n", { mode: 0o755 });
    const stubs = flowStubs({ npmView: oneCommandRelease, installedBin: { understudy: "dist/bin.js" } });
    const result = runFlow(["--non-interactive", "--only-step", "1"], stubs);
    assert.notEqual(result.status, 0, result.stdout);
    assert.ok(result.stdout.includes(join(prefix, "bin", "understudy")), result.stdout);
    assert.doesNotMatch(readFileSync(stubs.calls, "utf8"), /npm uninstall|npm install -g|git clone/);
    assert.equal(readFileSync(join(prefix, "bin", "understudy"), "utf8"), "#!/bin/sh\necho mine\n");
  });

  it("warns about a ~/.local/bin/orchestra link that still starts agent-tools, and leaves it", () => {
    for (const kind of ["agent-tools", "dangling", "other"]) {
      rmSync(root, { recursive: true, force: true });
      const home = join(root, "home");
      const localBin = join(home, ".local", "bin");
      mkdirSync(localBin, { recursive: true });
      // An agent-tools package in another npm folder, not the one this run installs into.
      const otherPackage = join(root, "other-prefix", "lib", "node_modules", "@orchestraai", "agent-tools");
      mkdirSync(join(otherPackage, "dist"), { recursive: true });
      writeFileSync(join(otherPackage, "package.json"), '{"name":"@orchestraai/agent-tools"}');
      writeFileSync(join(otherPackage, "dist", "bin.js"), "");
      const otherProgram = join(root, "other-cli", "dist", "bin.js");
      mkdirSync(dirname(otherProgram), { recursive: true });
      writeFileSync(join(root, "other-cli", "package.json"), '{"name":"other-cli"}');
      writeFileSync(otherProgram, "");
      const target = { "agent-tools": join(otherPackage, "dist", "bin.js"), dangling: join(root, "gone", "@orchestraai", "agent-tools", "dist", "bin.js"), other: otherProgram }[kind];
      symlinkSync(target, join(localBin, "orchestra"));
      const stubs = flowStubs({ npmView: oneCommandRelease, installedBin: { understudy: "dist/bin.js" } });
      const result = runFlow(["--non-interactive", "--only-step", "1"], { ...stubs, path: `${localBin}:${stubs.path}` });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(readlinkSync(join(localBin, "orchestra")), target);
      const warned = result.stdout.includes(`${join(localBin, "orchestra")} still starts agent-tools`);
      assert.equal(warned, kind === "agent-tools", `${kind}:\n${result.stdout}`);
      if (warned) assert.ok(result.stdout.includes(`rm "${join(localBin, "orchestra")}"`), result.stdout);
    }
  });

  it("says the command is now understudy only when the installed release has that one command", () => {
    for (const [installedBin, expected] of [
      [{ understudy: "dist/bin.js" }, true],
      [{ orchestra: "dist/bin.js", understudy: "dist/bin.js" }, false],
    ]) {
      rmSync(root, { recursive: true, force: true });
      mkdirSync(join(root, "home"), { recursive: true });
      const stubs = flowStubs({ npmView: oneCommandRelease, installedBin });
      const result = runFlow(["--non-interactive", "--only-step", "1"], stubs);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(/The command is now `understudy`/.test(result.stdout), expected, JSON.stringify(installedBin));
      assert.ok((result.stdout.match(/The command is now/g) ?? []).length <= 1);
    }
  });

  it("installs the published npm release by default, without cloning", () => {
    mkdirSync(join(root, "home"), { recursive: true });
    const stubs = flowStubs({
      npmView: {
        "@orchestraai/agent-tools@latest version": "0.7.0",
        "@orchestraai/agent-tools@0.7.0 deprecated": "",
        "@orchestraai/agent-tools@0.7.0 bin --json": '{"understudy":"dist/bin.js"}',
      },
    });
    const result = runFlow(["--non-interactive", "--only-step", "1"], stubs);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Installing @orchestraai\/agent-tools@0\.7\.0 from npm/);
    const callsText = readFileSync(stubs.calls, "utf8");
    assert.match(callsText, /npm pack @orchestraai\/agent-tools@0\.7\.0 --ignore-scripts --pack-destination/);
    assert.match(callsText, /npm install -g --ignore-scripts .*orchestraai-agent-tools-0\.7\.0\.tgz/);
    assert.ok(callsText.indexOf('npm pack ') < callsText.indexOf('npm install -g'));
    assert.doesNotMatch(callsText, /git clone/);
    assert.equal(readFileSync(join(root, "lab", "install-state", "package-version"), "utf8"), "0.7.0\n");
  });

  it("preserves the installed CLI when a published tarball cannot be downloaded", () => {
    mkdirSync(join(root, "home"), { recursive: true });
    const installed = join(root, "prefix", "lib", "node_modules", "@orchestraai", "agent-tools");
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, "package.json"), '{"version":"0.6.0"}');
    const stubs = flowStubs({ packFails: true, npmView: {
      "@orchestraai/agent-tools@latest version": "0.7.0",
      "@orchestraai/agent-tools@0.7.0 deprecated": "",
      "@orchestraai/agent-tools@0.7.0 bin --json": '{"understudy":"dist/bin.js"}',
    }});
    const result = runFlow(["--non-interactive", "--only-step", "1"], stubs);
    assert.notEqual(result.status, 0);
    assert.equal(JSON.parse(readFileSync(join(installed, "package.json"))).version, "0.6.0");
    const callsText = readFileSync(stubs.calls, "utf8");
    assert.match(callsText, /npm pack/);
    assert.doesNotMatch(callsText, /npm uninstall|npm install -g/);
  });

  it("builds from source when npm has no usable release", () => {
    for (const npmView of [
      {},
      // The deprecated name-reservation placeholder.
      { "@orchestraai/agent-tools@latest version": "0.0.1", "@orchestraai/agent-tools@0.0.1 deprecated": "Not installable from npm." },
      // npm's staged-publishing stand-in: latest is a pre-release with no CLI.
      {
        "@orchestraai/agent-tools@latest version": "0.0.0-stage",
        "@orchestraai/agent-tools@0.0.0-stage deprecated": "",
        "@orchestraai/agent-tools@0.0.0-stage bin --json": "",
      },
      // A pre-release that does ship the CLI is still not taken by default.
      {
        "@orchestraai/agent-tools@latest version": "0.8.0-beta.1",
        "@orchestraai/agent-tools@0.8.0-beta.1 deprecated": "",
        "@orchestraai/agent-tools@0.8.0-beta.1 bin --json": '{"understudy":"dist/bin.js"}',
      },
      // A stable version that ships no understudy command.
      {
        "@orchestraai/agent-tools@latest version": "0.7.1",
        "@orchestraai/agent-tools@0.7.1 deprecated": "",
        "@orchestraai/agent-tools@0.7.1 bin --json": "",
      },
    ]) {
      rmSync(root, { recursive: true, force: true });
      mkdirSync(join(root, "home"), { recursive: true });
      const stubs = flowStubs({ npmView });
      const result = runFlow(["--non-interactive", "--only-step", "1"], stubs);

      // The stub git fails the clone, so the run stops there; what matters is
      // that it went to the source build and never installed from npm.
      assert.match(result.stdout, /Building Orchestra from the GitHub source instead/);
      const callsText = readFileSync(stubs.calls, "utf8");
      assert.match(callsText, /git clone/);
      assert.doesNotMatch(callsText, /npm install -g --ignore-scripts @orchestraai/);
    }
  });

  it("starts the local model lab in the background on Apple Silicon", () => {
    mkdirSync(join(root, "home"), { recursive: true });
    const stubs = flowStubs();
    const result = runFlow(["--non-interactive", "--from-step", "2", "--agents", "none", "--local-models"], stubs);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Downloading the Orchestra 2B model \(about 3\.6 GB\) in the background/);
    waitForCalls(stubs.calls, /models runtime install[\s\S]*models pull|models pull[\s\S]*models runtime install/);
    const callsText = readFileSync(stubs.calls, "utf8");
    assert.match(callsText, /understudy models runtime install/);
    assert.match(callsText, /understudy models pull gemma-4-e2b-it-qat-mlx-vlm-understudy/);
    const lab = JSON.parse(readFileSync(join(root, "lab", "install-state", "local-model-lab.json"), "utf8"));
    assert.equal(lab.model, "gemma-4-e2b-it-qat-mlx-vlm-understudy");
    assert.ok(lab.pull.log.endsWith(".log"));
    assert.ok(lab.runtime.log.endsWith(".log"));
  });

  it("still downloads the model but never installs uv when uv is missing", () => {
    mkdirSync(join(root, "home"), { recursive: true });
    const stubs = flowStubs({ uv: false });
    const result = runFlow(["--non-interactive", "--from-step", "2", "--agents", "none", "--local-models"], stubs);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /uv is not installed, so the MLX runtime was not set up/);
    waitForCalls(stubs.calls, /models pull/);
    const callsText = readFileSync(stubs.calls, "utf8");
    assert.match(callsText, /understudy models pull gemma-4-e2b-it-qat-mlx-vlm-understudy/);
    assert.doesNotMatch(callsText, /models runtime install|brew/);
    assert.equal(JSON.parse(readFileSync(join(root, "lab", "install-state", "local-model-lab.json"), "utf8")).runtime, null);
  });

  it("skips the local model lab off Apple Silicon", () => {
    mkdirSync(join(root, "home"), { recursive: true });
    const stubs = flowStubs({ uname: ["Linux", "x86_64"] });
    const result = runFlow(["--non-interactive", "--from-step", "2", "--agents", "none", "--local-models"], stubs);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /The local model lab needs an Apple Silicon Mac; skipping it/);
    assert.equal(existsSync(join(root, "lab", "install-state", "local-model-lab.json")), false);
    assert.doesNotMatch(existsSync(stubs.calls) ? readFileSync(stubs.calls, "utf8") : "", /models (pull|runtime)/);
  });

  it("keeps an existing sign-in by default and leaves sign-in to the terminal", () => {
    const understudyDir = join(root, "home", ".understudy");
    mkdirSync(understudyDir, { recursive: true });
    writeFileSync(join(understudyDir, "credentials.json"), '{"api_key":"sk_demo","orgs":{}}\n');
    let stubs = flowStubs();
    let result = runFlow(["--non-interactive", "--from-step", "2", "--agents", "none"], stubs);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Already signed in; keeping that sign-in/);
    assert.equal(existsSync(join(understudyDir, "credentials.json")), true);
    assert.equal(readdirSync(understudyDir).some((name) => name.startsWith("credentials.json.bak-")), false);

    // Not signed in and no terminal: point at `understudy login`, never sign in for the user.
    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, "home"), { recursive: true });
    stubs = flowStubs();
    result = runFlow(["--non-interactive", "--from-step", "2", "--agents", "none"], stubs);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Not signed in\. Run `understudy login` in a terminal/);
    assert.doesNotMatch(existsSync(stubs.calls) ? readFileSync(stubs.calls, "utf8") : "", /understudy login/);

    result = runFlow(["--non-interactive", "--from-step", "2", "--agents", "none", "--skip-login"], stubs);
    assert.match(result.stdout, /Skipping the Orchestra sign-in/);
  });

  it("hands off without forcing a permission mode, recording the session, or asking the agent to handle codes", () => {
    const script = readFileSync("install.sh", "utf8");
    assert.match(script, /^CLAUDE_PERMISSION_MODE="\$\{UNDERSTUDY_CLAUDE_PERMISSION_MODE:-\}"$/m);
    assert.doesNotMatch(script, /script -q/);
    const start = script.indexOf("compose_initial_prompt() {");
    const prompt = script
      .slice(start, script.indexOf("\n}\n", start))
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n");
    assert.doesNotMatch(prompt, /inbox|login --code|login --email/);
    assert.match(prompt, /Use the Orchestra onboarding skill for this project\./);
  });

  it("offers a short setup menu with the local model lab only on Apple Silicon", () => {
    const script = readFileSync("install.sh", "utf8");
    assert.match(script, /What do you want to set up\?/);
    assert.match(script, /Orchestra account \+ plugin for your coding agents/);
    assert.match(script, /if local_models_supported; then\n\s+say "  \$\{G3\}2\.\$\{R\} Option 1 \+ local model lab/);
    assert.match(script, /Advanced: choose which coding agents get the plugin/);
  });

  function runStepTwo(args, extraEnv = {}) {
    const home = join(root, "home");
    return spawnSync(
      "bash",
      ["-s", "--", "--non-interactive", "--only-step", "2", "--no-launch-agent", ...args, "--lab", join(root, "lab")],
      {
        cwd: process.cwd(),
        input: readFileSync("install.sh", "utf8"),
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "1",
          UNDERSTUDY_INSTALL_FROM_CWD: "1",
          HOME: home,
          HERMES_HOME: join(home, ".hermes"),
          UNDERSTUDY_INSTALL_LOG_DIR: join(root, "logs"),
          ...extraEnv,
        },
      },
    );
  }

  it("summarizes OpenCode skill conflicts in one warning and replaces dead links", () => {
    const skillRoot = join(root, "home", ".config", "opencode", "skills");
    mkdirSync(skillRoot, { recursive: true });
    for (const name of ["onboard", "ladder", "watch-logs"]) {
      mkdirSync(join(skillRoot, name));
      writeFileSync(join(skillRoot, name, "SKILL.md"), "# an older copy\n");
    }
    symlinkSync(join(root, "gone", "skills", "instrument"), join(skillRoot, "instrument"));

    const result = runStepTwo(["--agents", "opencode"]);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.doesNotMatch(result.stdout, /OpenCode skill already exists at/);
    assert.match(result.stdout, /3 OpenCode skills already exist in .* as folders or links this installer did not create/);
    assert.match(result.stdout, /mkdir -p .*skills\.bak.* while read -r s; do mv /);
    const conflicts = readFileSync(join(root, "lab", "install-state", "opencode-skill-conflicts.txt"), "utf8");
    assert.deepEqual(conflicts.trim().split("\n").sort(), ["ladder", "onboard", "watch-logs"]);
    // The user's folders are untouched; the dead link now points at the current skill.
    assert.equal(readFileSync(join(skillRoot, "onboard", "SKILL.md"), "utf8"), "# an older copy\n");
    assert.equal(readlinkSync(join(skillRoot, "instrument")), join(process.cwd(), "skills", "instrument"));
  });

  it("repoints a Hermes stable skills link whose target no longer exists", () => {
    const stableLink = join(root, "home", ".understudy", "skills");
    mkdirSync(dirname(stableLink), { recursive: true });
    symlinkSync(join(root, "old-worktree", "skills"), stableLink);

    const result = runStepTwo(["--agents", "hermes"]);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.doesNotMatch(result.stdout + result.stderr, /unexpected symlink/);
    assert.equal(readlinkSync(stableLink), join(process.cwd(), "skills"));
    assert.ok(readFileSync(join(root, "home", ".hermes", "config.yaml"), "utf8").includes(stableLink));
  });

  it("keeps quiet output to results while the log keeps the detail", () => {
    const result = runStepTwo(["--agents", "cursor"], { UNDERSTUDY_INSTALL_OUTPUT: "quiet" });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.doesNotMatch(result.stdout, /Installing the Orchestra Cursor plugin from/);
    assert.doesNotMatch(result.stdout, /Orchestra Cursor plugin linked at/);
    assert.doesNotMatch(result.stdout, /Adapter summary/);
    assert.match(result.stdout, /Plugin installed: Cursor/);
    assert.match(result.stdout, /Full install log: /);
    const logs = readdirSync(join(root, "logs")).map((name) => readFileSync(join(root, "logs", name), "utf8")).join("\n");
    assert.match(logs, /Installing the Orchestra Cursor plugin from/);
    assert.match(logs, /Orchestra Cursor plugin linked at/);
  });

  it("prints a paste-ready prompt for coding agent apps", () => {
    const result = runStepTwo(["--agents", "cursor"]);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Paste into your coding agent/);
    assert.match(result.stdout, /Use the Orchestra onboarding skill for this project\./);
    // Signed out: the prompt asks the agent to send the person to `understudy login`.
    assert.match(result.stdout, /ask me to run `understudy login` in my terminal/);
  });

  it("installs deprecated OpenCode only when named, with a deprecation notice", () => {
    mkdirSync(join(root, "home", ".config", "opencode"), { recursive: true });
    // Only node and system tools on PATH, so no real coding agent is invoked.
    const nodeBin = join(root, "node-bin");
    mkdirSync(nodeBin, { recursive: true });
    symlinkSync(process.execPath, join(nodeBin, "node"));
    writeFileSync(join(nodeBin, "npm"), `#!/bin/bash\ncase "$*" in\n  "root -g") echo "${join(root, "npm-root")}" ;;\n  "prefix -g") echo "${root}" ;;\nesac\n`);
    chmodSync(join(nodeBin, "npm"), 0o755);
    const isolated = { PATH: `${nodeBin}:/usr/bin:/bin` };
    let result = runStepTwo(["--agents", "all"], isolated);
    assert.doesNotMatch(result.stdout, /Orchestra OpenCode skills linked/);
    assert.doesNotMatch(result.stdout, /registered Orchestra skills in skills\.external_dirs/);

    result = runStepTwo(["--agents", "opencode"], isolated);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /OpenCode support is deprecated and will be removed in a future release/);
    assert.match(result.stdout, /Orchestra OpenCode skills linked/);
  });

  it("collects problems into one Needs attention block after progress in quiet output", () => {
    const skillRoot = join(root, "home", ".config", "opencode", "skills");
    mkdirSync(join(skillRoot, "onboard"), { recursive: true });

    const result = runStepTwo(["--agents", "cursor,opencode"], { UNDERSTUDY_INSTALL_OUTPUT: "quiet" });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    const out = result.stdout;
    const summary = out.indexOf("Plugin installed: Cursor, OpenCode");
    const block = out.indexOf("Needs attention");
    assert.ok(summary > -1 && block > summary, out);
    // Nothing that needs the person shows up before the progress is done.
    assert.doesNotMatch(out.slice(0, summary), /deprecated|already exist/);
    assert.match(out.slice(block), /OpenCode support is deprecated/);
    assert.match(out.slice(block), /1 OpenCode skills already exist/);
    assert.match(out.slice(block), /mkdir -p .*skills\.bak/);
  });

  it("hands a person at a terminal to understudy init, and only them", () => {
    const script = readFileSync("install.sh", "utf8");
    const handoff = script.slice(script.indexOf("# A person at a terminal gets the guided setup"), script.indexOf("\nbanner\nif [ \"$FANCY\""));
    // Only full, interactive runs: never --yes, --non-interactive, CI or partial steps.
    assert.match(handoff, /if \[ "\$HUMAN_RUN" = "1" \] && \[ -z "\$ONLY_STEP" \] && \[ "\$START_STEP" = "1" \] && \[ "\$RESUME" = "0" \]/);
    // Older CLIs answer `init --help` with exit 0, so the guard reads the command list.
    assert.doesNotMatch(handoff, /if "\$ORCHESTRA_BIN" init --help/);
    assert.match(handoff, /"\$ORCHESTRA_BIN" --help 2>\/dev\/null \| grep -qE '\^\[\[:space:\]\]\+init/);
    assert.match(handoff, /exec "\$ORCHESTRA_BIN" init .*<"\$terminal" >"\$terminal"/);
    // Without an init command the installer carries on with its own steps.
    assert.match(handoff, /START_STEP=2\nfi\s*$/);
    assert.match(script, /^HUMAN_RUN=0$/m);
  });
});
