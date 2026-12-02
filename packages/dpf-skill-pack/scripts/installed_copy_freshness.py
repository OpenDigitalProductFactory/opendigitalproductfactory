#!/usr/bin/env python3
"""Warn at session start when an installed dpf-platform copy has drifted.

BI-16EAAB62. The SessionStart checks read the repository: mcp-health probes the
descriptor the repo intends, and governance-freshness compares working-tree hook
wiring with origin/main. Neither reads a copy a client actually loaded, so on
2026-10-01 a shared managed copy left at 0.2.5 with the old plain-http bearer
descriptor went unnoticed while the desktop app refused sign-in. BI-F4BE47B5
was the same class: a plugin-cache copy at the current version whose hook code
predated two merges.

This compares every copy update_agent_toolchain.installed_plugin_copies() names
against a reference -- by version, by delivered content at an equal version, and, for the
copies a Claude client reads its connector from, by the dpf endpoint and auth
mode the updater's own policy would write for this environment. A copy newer
than the reference is not called stale: the reference is behind, not the copy.

The reference resolves in this order (BI-A67B65F4, design 2026-10-07 section 5.4):
1. the manifest the portal serves -- --manifest-url, else the origin of the
   shared copy's connector -- so an installed-runtime session with no source
   checkout still has one;
2. the root clone's pack (root-clone-freshness keeps it on main). An explicit
   --skill-pack-path names this reference and skips the manifest.
The manifest fetch waits 2 seconds. With no reference the result is "unknown",
never "current". --json prints one status object for hooks/toolchain-freshness.mjs.

Advisory only: prints one WARN line per stale copy, naming it and the repair,
and exits 0 on every path. Never writes. Dependency-free; runs on the stock
macOS python3 (3.9). DPF_SKIP_PLUGIN_COPY_CHECK=1 silences it.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.request
from pathlib import Path
from typing import Any, Callable, Mapping, Optional
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
import update_agent_toolchain as updater  # noqa: E402

BACKLOG_ID = "BI-16EAAB62"
SKIP_ENV_VAR = "DPF_SKIP_PLUGIN_COPY_CHECK"
MANIFEST_PATH = "/api/agent-toolchain/manifest"
MANIFEST_TIMEOUT_SECONDS = 2.0
# The variable a copy's template names is the one the client loading it reads:
# DPF_CLAUDE_MCP_URL on current copies, DPF_MCP_URL on legacy ones (BI-D6A6462A).
_TEMPLATE = re.compile(r"^\$\{(DPF_(?:CLAUDE_)?MCP_URL):-([^}]+)\}$")
# Written per install, so they legitimately differ between copies: the updater
# regenerates the root descriptors for this host's endpoint, rewrites the Codex
# manifest with a content version, and Claude Code keeps one marker file per
# loading process under .in_use/ in a cache dir. The connector the client loads
# is compared on its own, below.
# toolchain-declaration.json is the Claude declaration the updater writes per
# copy (BI-BDC94789, toolchain_convergence.DECLARATION_SIDECAR).
_PER_INSTALL = {Path(".codex-plugin") / "plugin.json", Path(".dpf-delivery.json"), Path("toolchain-declaration.json")}
_PER_INSTALL_DIRS = {".in_use"}
# BI-4F9E3221: the updater stamps `<packVersion>+c.<digest12>` into these
# client manifests when it delivers the pack, so a version-keyed client cache
# (Claude Code) refreshes on any content change without a manual bump. Their
# version value is therefore per delivery and is hashed blank; every other byte
# of the manifest still counts. The portal's TypeScript copy normalizes the
# same way (apps/web/lib/agent-toolchain/pack-digest.ts).
STAMPED_MANIFESTS = frozenset(Path(client) / "plugin.json" for client in (".claude-plugin", ".grok-plugin", ".antigravity-plugin"))
_VERSION_VALUE = re.compile(rb'("version"\s*:\s*")[^"]*(")')


def blank_version(content: bytes) -> bytes:
    """A stamped manifest's bytes with its first version value emptied."""
    return _VERSION_VALUE.sub(rb"\1\2", content, count=1)


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None


def pack_version(pack: Path) -> Optional[str]:
    for manifest in (pack / ".claude-plugin" / "plugin.json", pack / ".codex-plugin" / "plugin.json"):
        data = _read_json(manifest)
        if isinstance(data, dict) and data.get("version"):
            return str(data["version"]).split("+", 1)[0]
    return None


def _version_key(version: str) -> Optional[tuple[int, ...]]:
    try:
        return tuple(int(part) for part in version.split("."))
    except ValueError:
        return None


def delivered_digest(pack: Path) -> str:
    # Order by relative path segments, case-sensitive. Sorting Path objects is
    # case-insensitive on Windows, so the same tree hashed differently there and
    # on the Linux portal that publishes this digest (BI-52934B3E). The portal's
    # TypeScript copy is apps/web/lib/agent-toolchain/pack-digest.ts.
    digest = hashlib.sha256()
    for path in sorted(pack.rglob("*"), key=lambda candidate: candidate.relative_to(pack).parts):
        relative = path.relative_to(pack)
        if not path.is_file() or updater.is_build_debris(relative) or relative in _PER_INSTALL:
            continue
        if relative.parts[0] in _PER_INSTALL_DIRS:
            continue
        if len(relative.parts) == 1 and relative.name.endswith(".mcp.json"):
            continue
        content = path.read_bytes()
        if relative in STAMPED_MANIFESTS:
            content = blank_version(content)
        digest.update(relative.as_posix().encode("utf-8") + b"\0")
        digest.update(hashlib.sha256(content).digest())
    return digest.hexdigest()


def delivered_version(pack: Path) -> Optional[str]:
    """The version a delivery stamps: the base pack version plus its content digest."""
    base = pack_version(pack)
    return f"{base}+c.{delivered_digest(pack)[:12]}" if base else None


def installed_version(pack: Path) -> Optional[str]:
    """The exact version string a copy's Claude manifest carries, stamp included."""
    data = _read_json(pack / ".claude-plugin" / "plugin.json")
    return str(data["version"]) if isinstance(data, dict) and data.get("version") else None


def _endpoint(url: str) -> tuple[str, str, Optional[int], str]:
    parts = urlsplit(url)
    port = parts.port or {"https": 443, "http": 80}.get(parts.scheme)
    return (parts.scheme, (parts.hostname or "").lower(), port, parts.path.rstrip("/"))


def _display(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}{parts.path}"


def _saved_connector_endpoint(home: Path) -> Optional[str]:
    """Read the installer-owned HTTPS preference without sourcing its env file."""
    prefix = "export DPF_MCP_URL='"
    found = None
    try:
        with (home / ".dpf" / "agent-toolchain.env").open(encoding="utf-8") as saved:
            for line in saved:
                line = line.rstrip("\r\n")
                if not line.startswith(prefix) or not line.endswith("'"):
                    continue
                # The POSIX writer escapes an apostrophe by leaving and
                # re-entering the single-quoted value. Reject other syntax.
                chunks = line[len(prefix):-1].split("'\\''")
                if any("'" in chunk for chunk in chunks):
                    continue
                try:
                    endpoint = updater.normalize_mcp_endpoint("'".join(chunks))
                except ValueError:
                    continue
                authority = urlsplit(endpoint).netloc
                if endpoint.startswith("https://") and "@" not in authority and not authority.startswith("["):
                    found = endpoint
    except (OSError, UnicodeError):
        return None
    return found


def expected_connector(env: Mapping[str, str], home: Path) -> tuple[str, bool]:
    """The intended endpoint and auth, independent of the descriptor being checked."""
    # Claude's own variable outranks the shared one, which a stale checkout or
    # another client may have set (BI-D6A6462A); the shared one still names an
    # http-only install's endpoint (BI-46B636B0).
    named = env.get(updater.CLAUDE_MCP_URL_ENV_VAR) or env.get("DPF_MCP_URL")
    # A GUI hook can lack variables from the launchd user environment, for
    # example when its parent was already running when bootstrap set them.
    url = updater.with_mcp_catalog_tier(named or _saved_connector_endpoint(home) or updater.DEFAULT_MCP_URL, "full")
    try:
        bearer = updater.mcp_client_bearer_header_required(url, "claude", env.get("DPF_MCP_AUTH_MODE") or "oauth")
    except ValueError:
        bearer = updater.mcp_client_bearer_header_required(url, "claude", "oauth")
    return url, bearer


def installed_connector(copy: Path, env: Mapping[str, str]) -> Optional[tuple[str, bool]]:
    data = _read_json(copy / "claude.mcp.json")
    server = data.get("mcpServers", {}).get("dpf") if isinstance(data, dict) else None
    if not isinstance(server, dict) or not isinstance(server.get("url"), str):
        return None
    url = server["url"]
    template = _TEMPLATE.match(url)
    if template:
        url = env.get(template.group(1)) or template.group(2)
    headers = server.get("headers")
    bearer = isinstance(headers, dict) and any(str(k).lower() == "authorization" for k in headers)
    return url, bearer


def _auth_name(bearer: bool) -> str:
    return "a bearer header" if bearer else "OAuth"


def _assess(
    want: str,
    want_digest: Callable[[], str],
    skip: Optional[Path],
    home: Path,
    project_dir: Optional[Path],
    env: Mapping[str, str],
    reference_name: str,
) -> tuple[list[dict[str, Any]], int]:
    """Findings for every installed copy, and how many copies were compared."""
    expected = expected_connector(env, home)
    findings: list[dict[str, Any]] = []
    checked = 0
    for copy in updater.installed_plugin_copies(home, project_dir):
        path: Path = copy["path"]
        if not path.is_dir() or (skip is not None and path.resolve() == skip.resolve()):
            continue
        have = pack_version(path)
        if have is None:
            continue
        checked += 1
        have_key, want_key = _version_key(have), _version_key(want)
        if have_key is not None and want_key is not None and have_key > want_key:
            continue
        reasons: list[str] = []
        if have != want:
            reasons.append(f"version {have}, {reference_name} is {want}")
        elif delivered_digest(path) != want_digest():
            reasons.append(f"content differs from {reference_name} at the same version {want}")
        if copy["connector"]:
            loaded = installed_connector(path, env)
            if loaded is not None and (_endpoint(loaded[0]) != _endpoint(expected[0]) or loaded[1] != expected[1]):
                reasons.append(
                    f"connector {_display(loaded[0])} with {_auth_name(loaded[1])}, "
                    f"expected {_display(expected[0])} with {_auth_name(expected[1])}"
                )
        if reasons:
            findings.append({"label": copy["label"], "path": path, "reasons": reasons})
    return findings, checked


def _assess_against_pack(
    reference: Path, home: Path, project_dir: Optional[Path], env: Mapping[str, str]
) -> Optional[tuple[list[dict[str, Any]], int]]:
    want = pack_version(reference)
    if want is None:
        return None
    cached: list[str] = []

    def want_digest() -> str:
        if not cached:
            cached.append(delivered_digest(reference))
        return cached[0]

    return _assess(want, want_digest, reference, home, project_dir, env, "the reference pack")


def assess_installed_copies(
    reference: Path, home: Path, project_dir: Optional[Path], env: Mapping[str, str]
) -> list[dict[str, Any]]:
    result = _assess_against_pack(reference, home, project_dir, env)
    return result[0] if result else []


def manifest_url_from_connector(home: Path, env: Mapping[str, str]) -> Optional[str]:
    """The manifest URL on the origin the shared copy's dpf connector points at."""
    loaded = installed_connector(updater.shared_managed_plugin_path(home), env)
    if loaded is None:
        return None
    parts = urlsplit(loaded[0])
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return None
    return f"{parts.scheme}://{parts.netloc}{MANIFEST_PATH}"


def fetch_manifest(url: str, timeout: float = MANIFEST_TIMEOUT_SECONDS) -> dict[str, Any]:
    """The served manifest's version and digest. Raises on any failure.

    Advisory only: this compares versions and never runs what it reads, so the
    signature is not checked here. The updater verifies it before any use.
    """
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 -- caller allows http(s) only
        data = json.loads(response.read(1_000_000).decode("utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("packVersion"), str) or not isinstance(data.get("packDigest"), str):
        raise ValueError("the manifest has no packVersion or packDigest")
    return data


def assess_against_manifest(
    manifest: Mapping[str, Any], home: Path, project_dir: Optional[Path], env: Mapping[str, str]
) -> tuple[list[dict[str, Any]], int]:
    digest = str(manifest["packDigest"])
    return _assess(str(manifest["packVersion"]), lambda: digest, None, home, project_dir, env, "the portal manifest")


def repair_command(reference: Path) -> str:
    script = reference / "scripts" / "update_agent_toolchain.py"
    return f'run {"python" if os.name == "nt" else "python3"} "{script}"'


def render_findings(
    findings: list[dict[str, Any]], reference: Optional[Path] = None, repair: Optional[str] = None
) -> list[str]:
    repair = repair or (repair_command(reference) if reference else "update the DPF agent toolchain")
    return [
        f"WARN: stale DPF plugin copy -- {f['label']} at {f['path']}: {'; '.join(f['reasons'])}. "
        "A client that loads it runs old skills and hooks, and a connector that differs makes the "
        f"desktop app see two dpf servers and refuse sign-in. Repair: {repair}, then restart "
        f"the client. ({BACKLOG_ID}; silence: {SKIP_ENV_VAR}=1)"
        for f in findings
    ]


def resolve_reference_skill_pack(project_dir: Path) -> Path:
    """The root clone's pack when the checkout is a linked worktree, else its own."""
    own = project_dir / "packages" / "dpf-skill-pack"
    try:
        result = subprocess.run(
            ["git", "-C", str(project_dir), "rev-parse", "--git-common-dir"],
            capture_output=True, text=True, timeout=3,
        )
    except (OSError, subprocess.SubprocessError):
        return own
    if result.returncode != 0 or not result.stdout.strip():
        return own
    common = Path(result.stdout.strip())
    if not common.is_absolute():
        common = project_dir / common
    if common.name != ".git":
        return own
    root_pack = common.resolve().parent / "packages" / "dpf-skill-pack"
    return root_pack if (root_pack / ".claude-plugin" / "plugin.json").is_file() else own


def _origin(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


def _reason(error: BaseException) -> str:
    reason = getattr(error, "reason", None)
    return str(reason if reason is not None else error) or type(error).__name__


def _status(findings: list[dict[str, Any]], checked: int, reference: str, lines: list[str]) -> dict[str, Any]:
    if findings:
        return {"status": "stale", "reference": reference, "lines": lines}
    if checked == 0:
        return {"status": "unknown", "reference": reference, "reason": "no installed copy was found to compare", "lines": []}
    return {"status": "current", "reference": reference, "lines": []}


def check(args: argparse.Namespace, env: Mapping[str, str]) -> dict[str, Any]:
    """One status object: current, stale or unknown, with its reference and lines."""
    home = updater.home_dir()
    project_dir = Path(args.project_dir).expanduser().resolve()
    unreachable = ""
    if not args.skill_pack_path:
        url = args.manifest_url or manifest_url_from_connector(home, env)
        if not url or urlsplit(url).scheme not in ("http", "https"):
            unreachable = "no portal address was found in the shared copy's connector"
        else:
            try:
                manifest = fetch_manifest(url)
            except Exception as error:  # noqa: BLE001 -- offline is a result, not a failure
                unreachable = f"the portal manifest at {_display(url)} was unreachable ({_reason(error)})"
            else:
                findings, checked = assess_against_manifest(manifest, home, project_dir, env)
                reference = f"the portal manifest at {_display(url)} (pack {manifest['packVersion']})"
                repair = f"update the DPF agent toolchain from {_origin(url)}"
                return _status(findings, checked, reference, render_findings(findings, repair=repair))
    pack = (
        Path(args.skill_pack_path).expanduser().resolve()
        if args.skill_pack_path
        else resolve_reference_skill_pack(project_dir)
    )
    result = _assess_against_pack(pack, home, project_dir, env)
    if result is None:
        reason = unreachable or "no reference pack was found"
        return {"status": "unknown", "reference": None, "reason": f"{reason}, and no source checkout is present", "lines": []}
    findings, checked = result
    reference = f"the reference pack at {pack}" + (f" ({unreachable})" if unreachable else "")
    return _status(findings, checked, reference, render_findings(findings, pack))


def main(argv: list[str]) -> int:
    as_json = "--json" in argv
    try:
        if os.environ.get(SKIP_ENV_VAR) == "1":
            return 0
        parser = argparse.ArgumentParser(description="Warn when an installed dpf-platform copy has drifted.")
        parser.add_argument("--project-dir", default=os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd())
        parser.add_argument("--skill-pack-path", default=None)
        parser.add_argument("--manifest-url", default=None)
        parser.add_argument("--json", action="store_true")
        args = parser.parse_args(argv)
        report = check(args, os.environ)
        if args.json:
            print(json.dumps(report))
        else:
            for line in report["lines"]:
                print(line)
    except (Exception, SystemExit) as error:  # noqa: BLE001 -- an advisory never fails a session
        if as_json:
            print(json.dumps({"status": "unknown", "reference": None, "reason": f"the checker failed ({_reason(error)})", "lines": []}))
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
