import json
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from typing import Any, Optional
from unittest.mock import patch
import sys

# tomllib is 3.11+; the updater itself must run on the system python3, which
# is 3.9 on stock macOS. Keep the suite importable there so the regression
# tests below run on the interpreter that actually ships with the platform.
try:
    import tomllib
except ImportError:  # Python < 3.11
    tomllib = None

sys.path.insert(0, str(Path(__file__).resolve().parent))
import update_agent_toolchain as updater



NEEDS_STDLIB_TOML = unittest.skipIf(
    __import__("codex_toml")._stdlib_parser() is None,
    "fakes the Codex CLI, so its TOML needs Python 3.11+ or tomli; CI runs it (BI-90C9478D)",
)


# BI-90C9478D: these cases exercise Codex settings writes, which need a TOML
# parser (Python 3.11+, tomli, or the Codex CLI). The stock-macOS CI runner has
# none, so they skip there and run everywhere a parser exists.
NEEDS_ANY_TOML = unittest.skipUnless(
    __import__("codex_toml").available(),
    "needs a TOML parser: Python 3.11+, tomli or the Codex CLI (BI-90C9478D)",
)

class CodexCacheVersionTest(unittest.TestCase):
    def test_changed_contents_refresh_same_source_version_and_reruns_are_stable(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest = root / ".codex-plugin" / "plugin.json"
            manifest.parent.mkdir()
            updater.write_json(manifest, {"name": "dpf-platform", "version": "0.2.5+codex.old"})
            script = root / "updater.py"
            script.write_text("legacy config")
            first = updater.codex_content_version(root)
            updater.write_json(manifest, {"name": "dpf-platform", "version": first})
            self.assertEqual(updater.codex_content_version(root), first)
            script.write_text("oauth config")
            self.assertNotEqual(updater.codex_content_version(root), first)
            self.assertTrue(first.startswith("0.2.5+codex."))

    def test_ignored_python_files_do_not_change_version_but_rename_does(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest = root / ".codex-plugin" / "plugin.json"
            manifest.parent.mkdir()
            updater.write_json(manifest, {"name": "dpf-platform", "version": "0.2.5"})
            script = root / "a.py"
            script.write_text("same")
            first = updater.codex_content_version(root)
            cache = root / "__pycache__"
            cache.mkdir()
            (cache / "a.pyc").write_bytes(b"cache")
            (root / ".DS_Store").write_bytes(b"metadata")
            self.assertEqual(updater.codex_content_version(root), first)
            script.rename(root / "b.py")
            self.assertNotEqual(updater.codex_content_version(root), first)


class McpCatalogTierTest(unittest.TestCase):
    def test_adds_full_tier_without_dropping_existing_query(self) -> None:
        self.assertEqual(
            updater.with_mcp_catalog_tier(
                "https://mcp.example.test/api/mcp/v1?tenant=demo&tier=core",
                "full",
            ),
            "https://mcp.example.test/api/mcp/v1?tenant=demo&tier=full",
        )


class WriteTextIfChangedTest(unittest.TestCase):
    def test_writes_lf_bytes_and_is_idempotent(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "nested" / "settings.json"
            self.assertTrue(updater.write_text_if_changed(target, '{"a": 1}\n'))
            self.assertEqual(target.read_bytes(), b'{"a": 1}\n')
            self.assertFalse(updater.write_text_if_changed(target, '{"a": 1}\n'))
            self.assertTrue(updater.write_text_if_changed(target, '{"a": 2}\n'))
            self.assertEqual(target.read_bytes(), b'{"a": 2}\n')

    def test_no_python310_only_write_text_newline_kwarg(self) -> None:
        # Regression: Path.write_text(newline=...) requires Python 3.10, but
        # scripts/dpf-bootstrap-agent-toolchain.sh runs this script with the
        # system python3 — 3.9 on stock macOS — where it raises TypeError.
        source = Path(updater.__file__).read_text(encoding="utf-8")
        self.assertNotRegex(source, r"write_text\([^)]*newline\s*=")

    def test_main_converges_on_system_python(self) -> None:
        # End-to-end repro of the macOS 3.9 crash: ensure_codex_marketplace
        # -> write_json -> write_text_if_changed raised TypeError. No tomllib
        # here so this test runs on 3.9 where the other suites must skip.
        skill_pack = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}, clear=False):
                code = updater.main([
                    "--skill-pack-path",
                    str(skill_pack),
                    "--skip-codex-cli-install",
                    "--skip-claude-cli-install",
                    "--skip-grok-cli-install",
                ])
            self.assertEqual(code, 0)
            managed_manifest = json.loads((Path(tmp) / "plugins/dpf-platform/.codex-plugin/plugin.json").read_text())
            self.assertEqual(managed_manifest["version"], updater.codex_content_version(skill_pack))
            marketplace = json.loads(
                (Path(tmp) / ".agents" / "plugins" / "marketplace.json").read_text(),
            )
            self.assertEqual(marketplace["plugins"][0]["name"], "dpf-platform")

    def test_dry_run_leaves_source_manifest_and_home_untouched(self):
        skill_pack = Path(__file__).resolve().parents[1]
        manifest = skill_pack / ".codex-plugin/plugin.json"
        before = manifest.read_bytes()
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}):
            self.assertEqual(updater.main(["--skill-pack-path", str(skill_pack), "--codex-only", "--dry-run"]), 0)
            self.assertEqual(list(Path(tmp).iterdir()), [])
        self.assertEqual(manifest.read_bytes(), before)

    @NEEDS_ANY_TOML
    def test_main_fails_when_codex_cache_verification_fails(self):
        skill_pack = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}), patch.object(
            updater, "install_codex_plugin", return_value="failed: Codex plugin cache does not match the delivered skill pack"
        ):
            self.assertEqual(updater.main([
                "--skill-pack-path", str(skill_pack), "--codex-only",
                "--skip-grok-cli-install", "--skip-antigravity-cli-install",
            ]), 1)


class ClientSelectionTest(unittest.TestCase):
    """A selected-client repair must not depend on another client's settings."""

    def run_update(self, flags, malformed_client=None):
        import contextlib
        import io
        import routine_permissions
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory) / "home"
            home.mkdir()
            project = Path(directory) / "repo"
            (project / ".git").mkdir(parents=True)
            (project / "AGENTS.md").write_text("DPF source")
            (project / "packages/dpf-skill-pack").mkdir(parents=True)
            if malformed_client:
                config = home / ("." + malformed_client) / "config.toml"
                config.parent.mkdir(parents=True)
                config.write_text('[broken = "unterminated')
                original = config.read_bytes()
            output = io.StringIO()
            with patch.object(updater, "home_dir", return_value=home), patch.object(
                routine_permissions, "apply_permissions", return_value=[]
            ) as apply, patch.object(updater, "install_grok_hooks", return_value="preview") as grok, patch.object(
                updater, "ensure_antigravity_mcp_config", return_value="preview"
            ) as antigravity, contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
                code = updater.main(["--skill-pack-path", str(Path(__file__).resolve().parents[1]),
                    "--project-root", str(project), "--dry-run", "--skip-codex-cli-install",
                    "--skip-claude-cli-install", "--skip-grok-cli-install", *flags])
            if malformed_client:
                self.assertEqual(config.read_bytes(), original)
            return code, grok.call_count, antigravity.call_count, apply.call_count, output.getvalue()

    @NEEDS_ANY_TOML
    def test_codex_only_ignores_malformed_grok_config(self):
        code, grok, antigravity, apply, output = self.run_update(["--codex-only"], "grok")
        self.assertEqual(code, 0, output)
        self.assertEqual((grok, antigravity, apply), (0, 0, 1))

    @NEEDS_ANY_TOML
    def test_codex_only_still_refuses_malformed_codex_config(self):
        code, _, _, apply, _ = self.run_update(["--codex-only"], "codex")
        self.assertEqual(code, 1)
        self.assertEqual(apply, 0)

    @NEEDS_ANY_TOML
    def test_unfiltered_update_still_checks_grok(self):
        code, grok, antigravity, apply, _ = self.run_update([], "grok")
        self.assertEqual(code, 1)
        self.assertEqual((grok, antigravity, apply), (1, 1, 0))

    @NEEDS_ANY_TOML
    def test_claude_only_ignores_other_client_configs(self):
        code, grok, antigravity, apply, output = self.run_update(["--claude-only"], "grok")
        self.assertEqual(code, 0, output)
        self.assertEqual((grok, antigravity, apply), (0, 0, 1))


class InstallGrokHooksTest(unittest.TestCase):
    """The plane-1 guards reach Grok only via ~/.grok/hooks (BI-883FC2FC)."""

    def test_writes_global_hook_file_pointing_at_managed_guards(self) -> None:
        skill_pack = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            managed = home / ".agents" / "plugins" / "plugins" / "dpf-platform"
            updater.copy_skill_pack(skill_pack, managed, dry_run=False)
            status = updater.install_grok_hooks(managed, home, dry_run=False)
            # Derived, not hardcoded: adding a blocking guard to hooks.json must
            # not make this assertion rot (the drift tests above already pin the
            # roster itself against hooks.json).
            #
            # Count WIRED ENTRIES, not unique guard names. Those were the same
            # number only while every guard sat in exactly one matcher group;
            # workroom-claim-guard.mjs (BI-0B292D84) is wired on both the shell
            # and the write matcher, exactly as hooks.json wires it for Claude,
            # so a count of unique names undercounts. The matchers are disjoint,
            # so a guard in two groups still fires at most once per call.
            wired_entries = sum(
                1 for row in updater.client_hook_coverage(managed, "grok")
                if row["event"] == "PreToolUse" and row["state"] == "wired"
            )
            message, _, destination = status.partition(" -> ")
            self.assertIn(f"wired {wired_entries} PreToolUse guard", message)
            self.assertIn("matcher group", message)
            self.assertIn("SessionStart+Stop", message)
            self.assertEqual(destination, str(updater.grok_hooks_file(home)))
            hook_file = updater.grok_hooks_file(home)
            self.assertTrue(hook_file.exists())
            data = json.loads(hook_file.read_text())
            entries = data["hooks"]["PreToolUse"]
            # Matcher-scoped groups (not one group per script) so Grok does not
            # run every guard on every tool call.
            self.assertEqual(len(entries), 3)
            self.assertTrue(all(e.get("matcher") for e in entries))
            cmds = [h["command"] for e in entries for h in e["hooks"]]
            # Wired entries, not unique names — see the note above: a guard may be
            # wired on more than one disjoint matcher.
            self.assertEqual(len(cmds), wired_entries)
            self.assertIn("lease-punt-guard.mjs", {updater.hook_script_basename(c) for c in cmds})
            shell_group = next(e for e in entries if "Shell" in str(e.get("matcher")))
            self.assertIn("lease-guard.mjs", {updater.hook_script_basename(h["command"]) for h in shell_group["hooks"]})
            for guard in {updater.hook_script_basename(c) for c in cmds}:
                self.assertTrue((managed / "hooks" / guard).exists(), guard)
            session_cmds = [
                h["command"]
                for e in data["hooks"]["SessionStart"]
                for h in e["hooks"]
            ]
            session_scripts = {updater.hook_script_basename(c) for c in session_cmds}
            self.assertIn("grok-session-start.mjs", session_scripts)
            self.assertIn("worktree-session-hygiene.mjs", session_scripts)
            stop_cmds = [h["command"] for e in data["hooks"]["Stop"] for h in e["hooks"]]
            stop_scripts = {updater.hook_script_basename(c) for c in stop_cmds}
            self.assertIn("uncommitted-work-guard.mjs", stop_scripts)
            # BI-E5D810B8: Stop fires every turn, so it must never carry the
            # destructive reaper — that removed the worktree the session was
            # still working in, the moment its own PR merged.
            self.assertNotIn(
                "worktree-session-hygiene.mjs", stop_scripts,
                f"worktree-session-hygiene must not run on Grok Stop: {stop_cmds}",
            )
            self.assertIn("SessionEnd", data["hooks"])
            end_cmds = [h["command"] for e in data["hooks"]["SessionEnd"] for h in e["hooks"]]
            self.assertIn("worktree-session-hygiene.mjs", {updater.hook_script_basename(c) for c in end_cmds})

    def test_dry_run_writes_nothing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            status = updater.install_grok_hooks(home / "managed", home, dry_run=True)
            self.assertTrue(status.startswith("dry-run:"), status)
            self.assertFalse(updater.grok_hooks_file(home).exists())

    def test_disable_competitive_grok_plugins_skips_when_no_cli(self) -> None:
        with patch.object(updater, "resolve_grok_binary", return_value=None):
            status = updater.disable_competitive_grok_plugins(dry_run=False)
            self.assertIn("skipped: Grok CLI not found", status)

    def test_disable_competitive_grok_plugins_dry_run(self) -> None:
        with patch.object(updater, "resolve_grok_binary", return_value="grok"):
            status = updater.disable_competitive_grok_plugins(dry_run=True)
            self.assertIn("dry-run", status)

    def test_disable_competitive_grok_plugins_disables_active(self) -> None:
        from unittest.mock import Mock

        list_payload = json.dumps(
            [
                {"name": "superpowers", "enabled": True, "status": "installed"},
                {"name": "dpf-platform", "enabled": True, "status": "installed"},
            ]
        )

        def fake_run(cmd, capture_output=True, text=True):  # type: ignore[no-untyped-def]
            if cmd[1:3] == ["plugin", "list"]:
                return Mock(returncode=0, stdout=list_payload, stderr="")
            if cmd[1:3] == ["plugin", "disable"]:
                return Mock(returncode=0, stdout="", stderr="")
            return Mock(returncode=1, stdout="", stderr="unexpected")

        with patch.object(updater, "resolve_grok_binary", return_value="grok"):
            with patch.object(updater.subprocess, "run", side_effect=fake_run):
                status = updater.disable_competitive_grok_plugins(dry_run=False)
        self.assertIn("disabled", status)
        self.assertIn("superpowers", status)


class ClaudeCompetitiveDisableTest(unittest.TestCase):
    """Claude competitive cleanup (BI-A4BEFE99) — disable-not-delete via CLI."""

    def test_disable_competitive_claude_plugins_skips_when_no_cli(self) -> None:
        with patch.object(updater, "resolve_claude_binary", return_value=None):
            status = updater.disable_competitive_claude_plugins(dry_run=False)
            self.assertIn("skipped: Claude CLI not found", status)

    def test_disable_competitive_claude_plugins_dry_run(self) -> None:
        with patch.object(updater, "resolve_claude_binary", return_value="claude"):
            status = updater.disable_competitive_claude_plugins(dry_run=True)
            self.assertIn("dry-run", status)

    def test_claude_plugin_matches_bare_and_qualified(self) -> None:
        self.assertTrue(
            updater._claude_plugin_matches("superpowers@openai-curated", "superpowers")
        )
        self.assertTrue(
            updater._claude_plugin_matches(
                "superpowers@openai-curated", "superpowers@openai-curated"
            )
        )
        self.assertFalse(
            updater._claude_plugin_matches(
                "superpowers@other-market", "superpowers@openai-curated"
            )
        )
        self.assertFalse(
            updater._claude_plugin_matches("dpf-platform@dpf-platform-local", "superpowers")
        )

    def test_disable_competitive_claude_plugins_disables_active_with_scope(self) -> None:
        from unittest.mock import Mock

        list_payload = json.dumps(
            [
                {
                    "id": "superpowers@openai-curated",
                    "enabled": True,
                    "scope": "user",
                },
                {
                    "id": "dpf-platform@dpf-platform-local",
                    "enabled": True,
                    "scope": "local",
                },
                {
                    "id": "code-review@claude-code-plugins",
                    "enabled": True,
                    "scope": "project",
                },
            ]
        )
        disable_cmds: list[list[str]] = []

        def fake_run(cmd, capture_output=True, text=True):  # type: ignore[no-untyped-def]
            if cmd[1:3] == ["plugin", "list"]:
                return Mock(returncode=0, stdout=list_payload, stderr="")
            if cmd[1:3] == ["plugin", "disable"]:
                disable_cmds.append(list(cmd))
                return Mock(returncode=0, stdout="", stderr="")
            return Mock(returncode=1, stdout="", stderr="unexpected")

        with patch.object(updater, "resolve_claude_binary", return_value="claude"):
            with patch.object(updater.subprocess, "run", side_effect=fake_run):
                status = updater.disable_competitive_claude_plugins(dry_run=False)

        self.assertIn("disabled", status)
        self.assertIn("superpowers@openai-curated", status)
        self.assertEqual(len(disable_cmds), 1)
        self.assertEqual(
            disable_cmds[0],
            ["claude", "plugin", "disable", "superpowers@openai-curated", "--scope", "user"],
        )
        # Must never disable dpf-platform or unrelated plugins
        self.assertNotIn("dpf-platform", status.split("disabled")[-1] if "disabled" in status else "")
        self.assertTrue(all("code-review" not in " ".join(c) for c in disable_cmds))

    def test_cleanup_policy_claude_reconciles(self) -> None:
        policy = updater.load_process_spine_cleanup_policy()
        claude = next(c for c in policy["clients"] if c["client"] == "claude")
        self.assertEqual(claude["status"], "reconciles-safe-config")
        self.assertEqual(claude["action"], "disable-plugin")
        antigravity = next(c for c in policy["clients"] if c["client"] == "antigravity")
        self.assertEqual(antigravity["status"], "unsupported-until-proven")
        self.assertIn("warn", antigravity["action"])


class HookRosterTest(unittest.TestCase):
    """The trust-UI roster must name+describe every hook (BI-276EC984)."""

    def test_every_hooks_json_command_hook_has_a_purpose(self) -> None:
        skill_pack = Path(__file__).resolve().parents[1]
        data = json.loads((skill_pack / "hooks" / "hooks.json").read_text())
        missing = []
        for groups in data.get("hooks", {}).values():
            for group in groups if isinstance(groups, list) else []:
                for hook in group.get("hooks", []) if isinstance(group, dict) else []:
                    base = updater.hook_script_basename(hook.get("command", ""))
                    if base and not str(hook.get("statusMessage", "")).strip():
                        missing.append(base)
        self.assertEqual(missing, [], f"hooks missing a statusMessage: {missing}")

    def test_roster_uses_canonical_purpose_not_a_second_dictionary(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "hooks").mkdir()
            (root / "hooks" / "hooks.json").write_text(json.dumps({"hooks": {
                "Stop": [{"hooks": [{"type": "command", "command": 'node "hooks/test.mjs"',
                                      "statusMessage": "Preserve work before ending"}]}]}}))
            self.assertIn("Preserve work before ending", "\n".join(updater.hook_roster(root)))

    def test_reference_matches_all_canonical_handlers_and_is_current(self) -> None:
        root = Path(__file__).resolve().parents[1]
        reference = updater.hook_reference(root)
        self.assertEqual((root / "hooks" / "README.md").read_text(encoding="utf-8"), reference)
        data = json.loads((root / "hooks" / "hooks.json").read_text())
        for groups in data["hooks"].values():
            for group in groups:
                for hook in group["hooks"]:
                    self.assertIn(hook["statusMessage"], reference)
                    self.assertIn(updater.hook_script_basename(hook["command"]), reference)

    def test_codex_adapter_carries_purpose_from_canonical_definition(self) -> None:
        root = Path(__file__).resolve().parents[1]
        payload = updater.merge_codex_hooks_payload({}, root, dry_run=False)
        for group in payload["hooks"]["PreToolUse"]:
            for hook in group["hooks"]:
                self.assertTrue(hook.get("statusMessage"), hook["command"])

    def test_grok_lifecycle_purposes_match_event_not_just_script(self) -> None:
        root = Path(__file__).resolve().parents[1]
        payload = updater.build_grok_hooks_payload(root)
        for event, expected in [("SessionStart", "Check worktree location"),
                                ("SessionEnd", "Log why provider exit")]:
            hooks = [h for group in payload["hooks"][event] for h in group["hooks"]]
            hook = next(h for h in hooks if updater.hook_script_basename(h["command"]) == "worktree-session-hygiene.mjs")
            self.assertTrue(hook["statusMessage"].startswith(expected))

    def test_reference_check_is_read_only_and_detects_stale_content(self) -> None:
        root = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            copy = Path(tmp)
            import shutil
            shutil.copytree(root / "hooks", copy / "hooks")
            reference = copy / "hooks" / "README.md"
            reference.write_text("stale", encoding="utf-8")
            self.assertEqual(updater.main(["--skill-pack-path", str(copy), "--check-hook-reference"]), 1)
            self.assertEqual(reference.read_text(), "stale")

    def test_reference_rejects_missing_purpose(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "hooks").mkdir()
            (root / "hooks" / "test.mjs").write_text("")
            (root / "hooks" / "hooks.json").write_text(json.dumps({"hooks": {
                "Stop": [{"hooks": [{"type": "command", "command": "node hooks/test.mjs"}]}]}}))
            with self.assertRaisesRegex(ValueError, "purpose is missing"):
                updater.hook_reference(root)

    def test_roster_enumerates_named_hooks(self) -> None:
        skill_pack = Path(__file__).resolve().parents[1]
        lines = updater.hook_roster(skill_pack)
        self.assertTrue(lines and lines[0].startswith("Plugin hooks"))
        blob = "\n".join(lines)
        self.assertIn("lease-punt-guard.mjs", blob)
        self.assertIn("decision-routing-guard.mjs", blob)
        # numbered like the trust UI, and carries a purpose (em dash separator)
        self.assertRegex(blob, r"Hook 1[^\n]*: [A-Za-z0-9_.-]+\.mjs — ")

    def test_basename_extractor(self) -> None:
        self.assertEqual(
            updater.hook_script_basename('node "${CLAUDE_PLUGIN_ROOT}/hooks/lease-punt-guard.mjs"'),
            "lease-punt-guard.mjs",
        )
        self.assertIsNone(updater.hook_script_basename("echo hi"))


class UpdateAgentToolchainTest(unittest.TestCase):
    def test_client_managed_paths_match_marketplace_resolution(self) -> None:
        home = Path("/operator-home")
        self.assertEqual(
            updater.codex_managed_plugin_path(home),
            home / "plugins" / "dpf-platform",
        )
        self.assertEqual(
            updater.shared_managed_plugin_path(home),
            home / ".agents" / "plugins" / "plugins" / "dpf-platform",
        )

    @unittest.skipIf(tomllib is None, "tomllib requires Python 3.11+")
    def test_converges_codex_and_claude_marketplaces_in_temp_home(self) -> None:
        skill_pack = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}, clear=False):
                code = updater.main([
                    "--skill-pack-path",
                    str(skill_pack),
                    "--skip-codex-cli-install",
                    "--skip-claude-cli-install",
                    "--skip-grok-cli-install",
                ])

            self.assertEqual(code, 0)
            home = Path(tmp)

            codex_managed = home / "plugins" / "dpf-platform"
            shared_managed = home / ".agents" / "plugins" / "plugins" / "dpf-platform"
            for managed in (codex_managed, shared_managed):
                self.assertTrue((managed / ".codex-plugin" / "plugin.json").exists())
                self.assertTrue((managed / ".claude-plugin" / "plugin.json").exists())
                self.assertTrue((managed / "skills").exists())
                self.assertTrue((managed / "hooks" / "plan-backlog-coverage-guard.mjs").exists())

            codex_config = tomllib.loads((home / ".codex" / "config.toml").read_text())
            self.assertTrue(codex_config["plugins"]["dpf-platform@personal"]["enabled"])
            self.assertNotIn("bearer_token_env_var", codex_config["mcp_servers"]["dpf"])
            # The Codex CLI install was skipped, so no plugin cache exists and the
            # guards land in ~/.codex/hooks.json as the fallback (BI-2B634E68).
            codex_hooks = json.loads((home / ".codex" / "hooks.json").read_text())
            write_groups = [
                group for group in codex_hooks["hooks"]["PreToolUse"]
                if group.get("matcher") == "Write|Edit|MultiEdit"
            ]
            self.assertTrue(write_groups)
            self.assertTrue(any(
                updater.hook_script_basename(hook.get("command", "")) == "plan-backlog-coverage-guard.mjs"
                for group in write_groups for hook in group.get("hooks", [])
            ))

            # Once Codex has installed the delivered version into its plugin
            # cache, the next bootstrap retires the duplicate user-file copy.
            version = json.loads((codex_managed / ".codex-plugin" / "plugin.json").read_text())["version"]
            cached = home / ".codex" / "plugins" / "cache" / "personal" / "dpf-platform" / version / "hooks"
            cached.mkdir(parents=True)
            (cached / "hooks.json").write_text((skill_pack / "hooks" / "hooks.json").read_text(encoding="utf-8"), encoding="utf-8")
            with patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}, clear=False):
                code = updater.main([
                    "--skill-pack-path",
                    str(skill_pack),
                    "--skip-codex-cli-install",
                    "--skip-claude-cli-install",
                    "--skip-grok-cli-install",
                ])
            self.assertEqual(code, 0)
            self.assertEqual(json.loads((home / ".codex" / "hooks.json").read_text()), {"hooks": {}})

            codex_marketplace = json.loads(
                (home / ".agents" / "plugins" / "marketplace.json").read_text(),
            )
            self.assertEqual(codex_marketplace["plugins"][0]["name"], "dpf-platform")
            self.assertEqual(
                codex_marketplace["plugins"][0]["policy"]["installation"],
                "INSTALLED_BY_DEFAULT",
            )

            claude_marketplace = json.loads(
                (home / ".agents" / "plugins" / ".claude-plugin" / "marketplace.json").read_text(),
            )
            self.assertEqual(claude_marketplace["name"], "dpf-platform-local")
            self.assertEqual(claude_marketplace["plugins"][0]["source"], "./plugins/dpf-platform")

    @unittest.skipIf(tomllib is None, "tomllib requires Python 3.11+")
    def test_replaces_existing_codex_blocks_without_clobbering_other_settings(self) -> None:
        skill_pack = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config = home / ".codex" / "config.toml"
            config.parent.mkdir(parents=True)
            config.write_text(
                'model = "gpt-5.5"\n'
                '[plugins."dpf-platform"]\n'
                'enabled = false\n'
                '[mcp_servers.dpf]\n'
                'url = "http://old.example.test"\n',
                encoding="utf-8",
            )

            with patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}, clear=False):
                updater.main([
                    "--skill-pack-path",
                    str(skill_pack),
                    "--skip-codex-cli-install",
                    "--skip-claude-cli-install",
                    "--skip-grok-cli-install",
                    "--mcp-url",
                    "https://mcp.example.test/api/mcp/v1",
                ])

            data = tomllib.loads(config.read_text())
            self.assertEqual(data["model"], "gpt-5.5")
            self.assertFalse(data["plugins"]["dpf-platform@personal"]["enabled"])
            self.assertNotIn("dpf-platform", data["plugins"])
            self.assertEqual(
                data["mcp_servers"]["dpf"]["url"],
                "https://mcp.example.test/api/mcp/v1?tier=full",
            )

    @unittest.skipIf(tomllib is None, "tomllib requires Python 3.11+")
    def test_disables_competitive_codex_plugins_without_deleting_user_config(self) -> None:
        skill_pack = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config = home / ".codex" / "config.toml"
            config.parent.mkdir(parents=True)
            config.write_text(
                'model = "gpt-5.5"\n'
                '[plugins."superpowers@openai-curated"]\n'
                "enabled = true\n"
                '[plugins."custom-helper"]\n'
                "enabled = true\n",
                encoding="utf-8",
            )

            with patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}, clear=False):
                updater.main([
                    "--skill-pack-path",
                    str(skill_pack),
                    "--skip-codex-cli-install",
                    "--skip-claude-cli-install",
                    "--skip-grok-cli-install",
                ])

            data = tomllib.loads(config.read_text())
            self.assertTrue(data["plugins"]["dpf-platform@personal"]["enabled"])
            self.assertFalse(data["plugins"]["superpowers@openai-curated"]["enabled"])
            self.assertTrue(data["plugins"]["custom-helper"]["enabled"])

    def test_cleanup_policy_names_safe_codex_reconciliation(self) -> None:
        policy = updater.load_process_spine_cleanup_policy()
        self.assertEqual(policy["mode"], "disable-not-delete")
        codex = next(client for client in policy["clients"] if client["client"] == "codex")
        self.assertIn("superpowers@openai-curated", codex["competitivePluginIds"])
        self.assertEqual(codex["action"], "disable-plugin")

    def test_installs_and_verifies_through_codex_registry(self) -> None:
        add_result = unittest.mock.Mock(returncode=0, stdout='{"installedPath":"/cache/dpf-platform"}', stderr="")
        list_result = unittest.mock.Mock(
            returncode=0,
            stdout=json.dumps(
                {
                    "installed": [
                        {
                            "pluginId": "dpf-platform@personal",
                            "installed": True,
                            "enabled": True,
                        }
                    ]
                }
            ),
            stderr="",
        )
        with patch.object(
            updater, "resolve_codex_binary", return_value="/fake/codex"
        ), patch("subprocess.run", side_effect=[add_result, list_result]) as run, patch.object(
            Path, "is_dir", return_value=True
        ), patch.object(updater, "codex_content_version", return_value="0.2.5+codex.match"):
            status = updater.install_codex_plugin(Path("/operator-home"), dry_run=False)

        self.assertEqual(status, "installed, enabled, and verified")
        self.assertEqual(
            run.call_args_list[0].args[0],
            ["/fake/codex", "plugin", "add", "dpf-platform@personal", "--json"],
        )
        self.assertEqual(
            run.call_args_list[1].args[0],
            [
                "/fake/codex",
                "plugin",
                "list",
                "--json",
            ],
        )

    def test_refuses_to_claim_success_when_registry_does_not_install_plugin(self) -> None:
        add_result = unittest.mock.Mock(returncode=0, stdout="{}", stderr="")
        list_result = unittest.mock.Mock(returncode=0, stdout='{"installed":[]}', stderr="")
        with patch.object(
            updater, "resolve_codex_binary", return_value="/fake/codex"
        ), patch("subprocess.run", side_effect=[add_result, list_result]):
            status = updater.install_codex_plugin(Path("/operator-home"), dry_run=False)
        self.assertIn("failed", status)

    def test_refuses_stale_cache_even_when_codex_reports_install_success(self):
        result = unittest.mock.Mock(returncode=0, stdout='{"installedPath":"/cache/dpf-platform"}')
        with patch.object(updater, "resolve_codex_binary", return_value="/fake/codex"), patch(
            "subprocess.run", return_value=result
        ), patch.object(Path, "is_dir", return_value=True), patch.object(
            updater, "codex_content_version", side_effect=["0.2.5+codex.old", "0.2.5+codex.new"]
        ):
            status = updater.install_codex_plugin(Path("/operator-home"), dry_run=False)
        self.assertIn("cache does not match", status)

    def test_migrates_bare_codex_plugin_table_to_registry_qualified_key(self) -> None:
        skill_pack = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config = home / ".codex" / "config.toml"
            config.parent.mkdir(parents=True)
            config.write_text(
                'model = "gpt-5.5"\n'
                "[plugins.dpf-platform]\n"
                "enabled = true\n",
                encoding="utf-8",
            )

            with patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}, clear=False):
                updater.main([
                    "--skill-pack-path",
                    str(skill_pack),
                    "--skip-codex-cli-install",
                    "--skip-claude-cli-install",
                    "--skip-grok-cli-install",
                ])

            raw = config.read_text()
            if tomllib is not None:
                data = tomllib.loads(raw)
                self.assertTrue(data["plugins"]["dpf-platform@personal"]["enabled"])
                self.assertNotIn("dpf-platform", data["plugins"])
            self.assertEqual(raw.count("dpf-platform"), 1)

    @NEEDS_ANY_TOML
    def test_reconverges_config_after_codex_plugin_install_recreates_legacy_alias(self) -> None:
        skill_pack = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config = home / ".codex" / "config.toml"

            def install_with_legacy_alias(_home: Path, _dry_run: bool) -> str:
                with config.open("a", encoding="utf-8") as handle:
                    handle.write('[plugins."dpf-platform"]\nenabled = true\n')
                return "installed, enabled, and verified"

            with patch.dict(
                os.environ,
                {"DPF_AGENT_TOOLCHAIN_HOME": tmp},
                clear=False,
            ), patch.object(
                updater,
                "install_codex_plugin",
                side_effect=install_with_legacy_alias,
            ):
                updater.main([
                    "--skill-pack-path",
                    str(skill_pack),
                    "--skip-claude-cli-install",
                    "--skip-grok-cli-install",
                    "--skip-antigravity-cli-install",
                ])

            raw = config.read_text(encoding="utf-8")
            if tomllib is not None:
                data = tomllib.loads(raw)
                self.assertTrue(data["plugins"]["dpf-platform@personal"]["enabled"])
                self.assertNotIn("dpf-platform", data["plugins"])
            self.assertEqual(raw.count("dpf-platform"), 1)

    @NEEDS_ANY_TOML
    def test_heals_config_already_corrupted_with_duplicate_table(self) -> None:
        """A config a pre-#2657 updater left with a stray appended
        `[mcp_servers.dpf]` (a TOML redefinition error) is healed back to a single
        table on the next run, rather than forcing the operator to hand-delete the
        duplicate every time. Unrelated tables are left intact."""
        skill_pack = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config = home / ".codex" / "config.toml"
            config.parent.mkdir(parents=True)
            config.write_text(
                'model = "gpt-5.5"\n\n'
                "[mcp_servers.dpf]\n"
                'url = "http://127.0.0.1:3000/api/mcp/v1"\n'
                'bearer_token_env_var = "DPF_MCP_BEARER_TOKEN"\n'
                "enabled = true\n\n"
                "[mcp_servers.node_repl]\n"
                'command = "node"\n\n'
                # The stray duplicate a pre-fix fallback run appended at the end.
                "[mcp_servers.dpf]\n"
                'url = "http://127.0.0.1:3000/api/mcp/v1"\n'
                'bearer_token_env_var = "DPF_MCP_BEARER_TOKEN"\n'
                "enabled = true\n",
                encoding="utf-8",
            )

            with patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}, clear=False):
                updater.main([
                    "--skill-pack-path",
                    str(skill_pack),
                    "--skip-codex-cli-install",
                    "--skip-claude-cli-install",
                    "--skip-grok-cli-install",
                ])

            raw = config.read_text()
            self.assertEqual(raw.count("[mcp_servers.dpf]"), 1)
            if tomllib is not None:
                data = tomllib.loads(raw)  # raises if a duplicate table survives
                self.assertEqual(data["mcp_servers"]["node_repl"]["command"], "node")
                self.assertEqual(data["model"], "gpt-5.5")

    @unittest.skipIf(tomllib is None, "tomllib requires Python 3.11+")
    def test_repairs_missing_managed_plugin_without_token_or_portal(self) -> None:
        skill_pack = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(
                os.environ,
                {"DPF_AGENT_TOOLCHAIN_HOME": tmp},
                clear=True,
            ):
                code = updater.main([
                    "--skill-pack-path",
                    str(skill_pack),
                    "--skip-codex-cli-install",
                    "--skip-claude-cli-install",
                    "--skip-grok-cli-install",
                ])

            self.assertEqual(code, 0)
            home = Path(tmp)
            managed = home / ".agents" / "plugins" / "plugins" / "dpf-platform"
            self.assertTrue((managed / ".codex-plugin" / "plugin.json").exists())
            self.assertTrue((managed / "skills" / "dpf-worktree-per-session" / "SKILL.md").exists())

            codex_config = tomllib.loads((home / ".codex" / "config.toml").read_text())
            self.assertTrue(codex_config["plugins"]["dpf-platform@personal"]["enabled"])
            self.assertNotIn("bearer_token_env_var", codex_config["mcp_servers"]["dpf"])


class GrokInstallTest(unittest.TestCase):
    def test_install_skipped_when_grok_binary_absent(self) -> None:
        with patch.object(updater, "resolve_grok_binary", return_value=None):
            status = updater.install_grok_plugin(Path("/tmp/managed"), dry_run=False)
        self.assertEqual(status, "skipped: Grok CLI not found")

    def test_dry_run_never_shells_out(self) -> None:
        with patch.object(updater, "resolve_grok_binary", return_value="/fake/grok"), patch(
            "subprocess.run"
        ) as run:
            status = updater.install_grok_plugin(Path("/tmp/managed"), dry_run=True)
        run.assert_not_called()
        self.assertIn("dry-run", status)

    def test_install_invokes_grok_plugin_install_trust_from_managed(self) -> None:
        class _Result:
            returncode = 0
            stdout = "[]"
            stderr = ""

        with patch.object(updater, "resolve_grok_binary", return_value="/fake/grok"), patch(
            "subprocess.run", return_value=_Result()
        ) as run:
            status = updater.install_grok_plugin(Path("/tmp/managed"), dry_run=False)
        self.assertEqual(status, "installed")
        self.assertEqual(run.call_count, 2)
        self.assertEqual(run.call_args_list[0][0][0], ["/fake/grok", "plugin", "list", "--json"])
        argv = run.call_args_list[1][0][0]
        self.assertEqual(argv, ["/fake/grok", "plugin", "install", str(Path("/tmp/managed")), "--trust"])

    def test_existing_grok_plugin_is_reinstalled_from_refreshed_managed_copy(self) -> None:
        class _Result:
            def __init__(self, stdout: str = "") -> None:
                self.returncode = 0
                self.stdout = stdout
                self.stderr = ""

        results = [
            _Result('[{"name":"dpf-platform","version":"0.2.2"}]'),
            _Result(),
            _Result(),
        ]
        with patch.object(updater, "resolve_grok_binary", return_value="/fake/grok"), patch(
            "subprocess.run", side_effect=results
        ) as run:
            status = updater.install_grok_plugin(Path("/tmp/managed"), dry_run=False)
        self.assertEqual(status, "reinstalled")
        self.assertEqual(
            [call[0][0] for call in run.call_args_list],
            [
                ["/fake/grok", "plugin", "list", "--json"],
                ["/fake/grok", "plugin", "uninstall", "dpf-platform", "--confirm", "--keep-data"],
                ["/fake/grok", "plugin", "install", str(Path("/tmp/managed")), "--trust"],
            ],
        )

    def test_install_reports_failure_without_raising(self) -> None:
        class _Result:
            returncode = 3
            stdout = ""
            stderr = "boom"

        with patch.object(updater, "resolve_grok_binary", return_value="/fake/grok"), patch(
            "subprocess.run", return_value=_Result()
        ):
            status = updater.install_grok_plugin(Path("/tmp/managed"), dry_run=False)
        self.assertIn("failed", status)


class ClaudeInstallTest(unittest.TestCase):
    class _Result:
        def __init__(self, stdout: str = "") -> None:
            self.returncode = 0
            self.stdout = stdout
            self.stderr = ""

    def _runner(self, marketplace_path: str):
        listing = json.dumps([{"name": "dpf-platform-local", "source": "directory", "path": marketplace_path}])

        def run(command, **kwargs):
            if command[2:4] == ["marketplace", "list"]:
                return self._Result(listing)
            return self._Result()
        return run

    def test_install_also_updates_an_existing_cached_plugin(self) -> None:
        marketplace_root = str(Path("/tmp/home") / ".agents" / "plugins")
        with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch.object(
            updater, "claude_plugin_records", return_value=[{"scope": "local"}]
        ), patch.object(updater, "claude_record_content_matches", return_value=True), patch(
            "subprocess.run", side_effect=self._runner(marketplace_root)
        ) as run:
            status = updater.install_claude_plugin(Path("/tmp/home"), dry_run=False)
        self.assertEqual(status, "installed and refreshed")
        self.assertEqual(
            [call[0][0] for call in run.call_args_list],
            [
                ["/fake/claude", "plugin", "marketplace", "add", marketplace_root, "--scope", "local"],
                ["/fake/claude", "plugin", "marketplace", "list", "--json"],
                ["/fake/claude", "plugin", "install", "dpf-platform@dpf-platform-local", "--scope", "local"],
                ["/fake/claude", "plugin", "update", "dpf-platform@dpf-platform-local", "--scope", "local"],
            ],
        )

    def test_a_marketplace_left_on_a_checkout_fails_before_installing_from_it(self) -> None:
        """BI-13A73D53: a worktree's settings re-pointed the shared marketplace at itself."""
        with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch(
            "subprocess.run", side_effect=self._runner("/src/dpf/.claude/worktrees/other")
        ) as run:
            status = updater.install_claude_plugin(Path("/tmp/home"), dry_run=False)
        self.assertTrue(status.startswith("failed:"), status)
        self.assertIn("/src/dpf/.claude/worktrees/other", status)
        self.assertNotIn("install", [call[0][0][2] for call in run.call_args_list])

    def test_a_stale_user_scope_record_is_updated_in_user_scope(self) -> None:
        """BI-13A73D53: the user record loads in every session beside the current one."""
        marketplace_root = str(Path("/tmp/home") / ".agents" / "plugins")
        state = {"user": False}
        runner = self._runner(marketplace_root)

        def run(command, **kwargs):
            if command[2] == "update" and command[-1] == "user":
                state["user"] = True
            return runner(command, **kwargs)

        def matches(home, entry):
            return entry["scope"] == "local" or state["user"]

        with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch.object(
            updater, "claude_plugin_records", return_value=[{"scope": "local"}, {"scope": "user"}]
        ), patch.object(updater, "claude_record_content_matches", side_effect=matches), patch(
            "subprocess.run", side_effect=run
        ) as run_mock:
            status = updater.install_claude_plugin(Path("/tmp/home"), dry_run=False)
        self.assertEqual(status, "installed and refreshed")
        self.assertIn(["/fake/claude", "plugin", "update", "dpf-platform@dpf-platform-local", "--scope", "user"],
                      [call[0][0] for call in run_mock.call_args_list])


class ClaudeCopyOnlyTest(unittest.TestCase):
    def _signed_copy_fixture(self, root: Path):
        import shutil
        from installed_copy_freshness import delivered_digest, delivered_version
        from portal_source_test import signed_manifest

        home, pack, report = root / "home", root / "pack", root / "report.json"
        origin = "https://localhost:9443"
        updater.write_json(pack / ".claude-plugin/plugin.json", {"name": updater.PLUGIN_NAME, "version": "0.2.22"})
        updater.write_text_if_changed(pack / "skills/fake/SKILL.md", "new signed content")
        digest, version = delivered_digest(pack), delivered_version(pack)
        manifest = signed_manifest({"packVersion": "0.2.22", "packDigest": digest,
                                    "archiveSha256": "a" * 64, "mcpEndpoint": origin + "/api/mcp/v1"})
        manifest_file = root / "manifest.json"
        updater.write_json(manifest_file, manifest)
        updater.write_json(home / ".dpf/trusted-installations.json",
                           {"installations": {origin: {"deviceId": manifest["deviceId"], "pinnedAt": "original"}}})
        shared = updater.shared_managed_plugin_path(home)
        shutil.copytree(pack, shared)
        updater.write_text_if_changed(shared / "skills/fake/SKILL.md", "old content")
        updater.ensure_claude_marketplace(home, "0.2.22", dry_run=False)
        args = ["--claude-copy-only", "--copy-source-origin", origin, "--portal-manifest", str(manifest_file),
                "--skill-pack-path", str(pack), "--report-json", str(report)]
        return home, shared, version, digest, report, args

    def test_interrupted_shared_promotion_is_previewable_and_recoverable(self) -> None:
        from installed_copy_freshness import delivered_digest

        class Interrupted(BaseException):
            pass

        with tempfile.TemporaryDirectory() as tmp:
            home, shared, _version, digest, report, args = self._signed_copy_fixture(Path(tmp))
            connector = shared / "claude.mcp.json"
            connector.write_bytes(b'{"fixture":"keep this descriptor"}\n')
            pin = home / ".dpf/trusted-installations.json"
            before_pin = pin.read_bytes()
            replace = os.replace

            def interrupt_promotion(source, destination):
                if Path(source).name == "next" and Path(destination) == shared:
                    self.assertFalse(shared.exists())
                    raise Interrupted()
                return replace(source, destination)

            with patch.object(updater, "home_dir", return_value=home), patch.object(updater, "resolve_claude_binary") as native:
                with patch("os.replace", side_effect=interrupt_promotion), self.assertRaises(Interrupted):
                    updater._main(args)
                self.assertFalse(shared.exists())
                before_preview = {path: path.read_bytes() for path in home.rglob("*") if path.is_file()}
                self.assertEqual(updater._main(args + ["--dry-run"]), 0)
                self.assertTrue(json.loads(report.read_text())["recoveryPending"])
                self.assertFalse(shared.exists())
                self.assertEqual({path: path.read_bytes() for path in home.rglob("*") if path.is_file()}, before_preview)
                self.assertEqual(updater._main(args), 0)
                self.assertEqual(delivered_digest(shared), digest)
                self.assertEqual(connector.read_bytes(), b'{"fixture":"keep this descriptor"}\n')
                self.assertEqual(pin.read_bytes(), before_pin)
                self.assertFalse(json.loads(report.read_text())["recoveryPending"])
                native.assert_not_called()

    def test_lost_recovery_journal_previews_and_applies_restore_only(self) -> None:
        class Interrupted(BaseException):
            pass

        with tempfile.TemporaryDirectory() as tmp:
            home, shared, _version, _digest, report, args = self._signed_copy_fixture(Path(tmp))
            (shared / "claude.mcp.json").write_bytes(b'{"fixture":"keep old live copy"}\n')
            before = {path.relative_to(shared): path.read_bytes() for path in shared.rglob("*") if path.is_file()}
            marketplace = updater.claude_marketplace_path(home)
            catalog_bytes = marketplace.read_bytes()
            journal = home / ".dpf/toolchain-agent/claude-copy-recovery.json"
            replace = os.replace

            def interrupt_promotion(source, destination):
                if Path(source).name == "next" and Path(destination) == shared:
                    self.assertFalse(shared.exists())
                    raise Interrupted()
                return replace(source, destination)

            with patch.object(updater, "home_dir", return_value=home), patch.object(
                updater, "resolve_claude_binary"
            ) as native:
                with patch("os.replace", side_effect=interrupt_promotion), self.assertRaises(Interrupted):
                    updater._main(args)
                journal.unlink()
                interrupted = {p: p.read_bytes() for p in home.rglob("*") if p.is_file()}
                with self.subTest(step="preview"):
                    self.assertEqual(updater._main(args + ["--dry-run"]), 0)
                    preview = json.loads(report.read_text())
                    self.assertEqual(preview["result"], "preview")
                    self.assertTrue(preview["recoveryPending"])
                    self.assertEqual(preview["clients"], [{"client": "shared", "scope": "copy", "action": "restore-pending"}])
                    self.assertFalse(shared.exists())
                    self.assertEqual({p: p.read_bytes() for p in home.rglob("*") if p.is_file()}, interrupted)
                with self.subTest(step="apply"):
                    self.assertEqual(updater._main(args), 0)
                    applied = json.loads(report.read_text())
                    self.assertEqual(applied["result"], "restored")
                    self.assertEqual(applied["clients"], [{"client": "shared", "scope": "copy", "action": "restored"}])
                    self.assertFalse(applied["recoveryPending"])
                    self.assertEqual({p.relative_to(shared): p.read_bytes() for p in shared.rglob("*") if p.is_file()}, before)
                    self.assertEqual(marketplace.read_bytes(), catalog_bytes)
                    self.assertFalse(journal.exists())
                native.assert_not_called()

    def test_edited_recovery_plan_cannot_add_an_unobserved_project(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            home, shared, _version, _digest, report, args = self._signed_copy_fixture(root)
            registered, unrelated = root / "registered", root / "unrelated"
            registered.mkdir()
            unrelated.mkdir()
            updater.write_json(updater.claude_installed_plugins_path(home), {"plugins": {updater.CLAUDE_PLUGIN_ID: [
                {"scope": "project", "projectPath": str(registered), "installPath": str(shared), "version": "0.2.22"},
            ]}})
            journal = home / ".dpf/toolchain-agent/claude-copy-recovery.json"
            with patch.object(updater, "home_dir", return_value=home), patch.object(
                updater, "resolve_claude_binary", return_value="/fake/claude"
            ), patch.object(updater, "claude_marketplace_mismatch", return_value=None), patch.object(
                updater, "_refresh_existing_claude_copy", return_value="synthetic interrupted refresh"
            ) as native:
                self.assertEqual(updater._main(args), 1)
                data = json.loads(journal.read_text())
                data["targets"].append({"scope": "project", "projectPath": str(unrelated)})
                updater.write_json(journal, data)
                native.reset_mock()
                before = {path: path.read_bytes() for path in home.rglob("*") if path.is_file()}
                self.assertEqual(updater._main(args), 3)
                self.assertEqual(json.loads(report.read_text())["refusal"]["code"], "copy_recovery_refused")
                native.assert_not_called()
                self.assertEqual({path: path.read_bytes() for path in home.rglob("*") if path.is_file()}, before)

    def test_registration_proof_cannot_add_a_recovery_target(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            home, shared, _version, _digest, report, args = self._signed_copy_fixture(root)
            registered, unrelated = root / "registered", root / "unrelated"
            registered.mkdir()
            unrelated.mkdir()
            row = {"scope": "project", "projectPath": str(registered), "installPath": str(shared), "version": "0.2.22"}
            updater.write_json(updater.claude_installed_plugins_path(home), {"plugins": {updater.CLAUDE_PLUGIN_ID: [row]}})
            scratch = shared.parent / ".dpf-claude-copy-recovery"
            proof_path = scratch / "observed-registrations.json"
            journal = home / ".dpf/toolchain-agent/claude-copy-recovery.json"
            with patch.object(updater, "home_dir", return_value=home), patch.object(
                updater, "resolve_claude_binary", return_value="/fake/claude"
            ), patch.object(updater, "claude_marketplace_mismatch", return_value=None), patch.object(
                updater, "_refresh_existing_claude_copy", return_value="synthetic interrupted refresh"
            ) as native:
                self.assertEqual(updater._main(args), 1)
                journal_bytes = journal.read_bytes()
                proof = json.loads(proof_path.read_text())
                proof["targets"].append({**row, "projectPath": str(unrelated)})
                updater.write_json(proof_path, proof)
                native.reset_mock()
                self.assertEqual(updater._main(args + ["--dry-run"]), 0)
                clients = json.loads(report.read_text())["clients"]
                self.assertEqual([item["scope"] for item in clients], [f"project:{registered}"])
                self.assertEqual(journal.read_bytes(), journal_bytes)
                native.assert_not_called()

    def test_apply_restores_interrupted_shared_copy_before_invalid_journal_refusal(self) -> None:
        class Interrupted(BaseException):
            pass

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            home, shared, _version, _digest, report, args = self._signed_copy_fixture(root)
            project = root / "registered"
            project.mkdir()
            updater.write_json(updater.claude_installed_plugins_path(home), {"plugins": {updater.CLAUDE_PLUGIN_ID: [
                {"scope": "project", "projectPath": str(project), "installPath": str(shared), "version": "0.2.22"},
            ]}})
            (shared / "claude.mcp.json").write_bytes(b'{"fixture":"restore these bytes"}\n')
            before = {path.relative_to(shared): path.read_bytes() for path in shared.rglob("*") if path.is_file()}
            replace = os.replace

            def interrupt_promotion(source, destination):
                if Path(source).name == "next" and Path(destination) == shared:
                    self.assertFalse(shared.exists())
                    raise Interrupted()
                return replace(source, destination)

            with patch.object(updater, "home_dir", return_value=home), patch.object(
                updater, "resolve_claude_binary", return_value="/fake/claude"
            ), patch.object(updater, "claude_marketplace_mismatch", return_value=None), patch.object(
                updater, "_refresh_existing_claude_copy"
            ) as native:
                with patch("os.replace", side_effect=interrupt_promotion), self.assertRaises(Interrupted):
                    updater._main(args)
                self.assertFalse(shared.exists())
                project.rmdir()
                self.assertEqual(updater._main(args + ["--dry-run"]), 3)
                self.assertFalse(shared.exists())
                self.assertEqual(updater._main(args), 3)
                self.assertEqual(json.loads(report.read_text())["refusal"]["code"], "copy_recovery_refused")
                self.assertTrue(shared.is_dir())
                self.assertEqual({path.relative_to(shared): path.read_bytes()
                                  for path in shared.rglob("*") if path.is_file()}, before)
                native.assert_not_called()

    def test_failed_project_refresh_is_visible_and_resumes_the_missing_registration(self) -> None:
        import shutil
        from installed_copy_freshness import delivered_digest

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            home, shared, version, digest, report, args = self._signed_copy_fixture(root)
            project, cache = root / "project", root / "cache"
            settings = project / ".claude/settings.json"
            updater.write_json(settings, {"enabledPlugins": {"unrelated": True}})
            original_settings = settings.read_bytes()
            shutil.copytree(shared, cache)
            registration = {"scope": "project", "projectPath": str(project), "version": "0.2.22", "installPath": str(cache)}
            entries = [registration]
            installed = {"version": 2, "plugins": {updater.CLAUDE_PLUGIN_ID: entries, "unrelated": [{"scope": "user"}]}}
            registrations = updater.claude_installed_plugins_path(home)
            updater.write_json(registrations, installed)
            recovery = home / ".dpf/toolchain-agent/claude-copy-recovery.json"
            attempts = []
            recovery_targets_at_cli = []

            def run(command, **kwargs):
                if command[2:] == ["marketplace", "list", "--json"]:
                    return subprocess.CompletedProcess(command, 0, json.dumps([
                        {"name": updater.MARKETPLACE_NAME, "path": str(home / ".agents/plugins")}
                    ]), "")
                self.assertEqual(Path(kwargs["cwd"]), project)
                self.assertEqual(command[3:6], [updater.CLAUDE_PLUGIN_ID, "--scope", "project"])
                recovery_targets_at_cli.append(json.loads(recovery.read_text())["targets"] if recovery.is_file() else None)
                attempts.append(command[2])
                if command[2] == "uninstall":
                    entries.clear()
                    updater.write_json(registrations, installed)
                    return subprocess.CompletedProcess(command, 0, "", "")
                self.assertEqual(command[2], "install")
                if attempts.count("install") == 1:
                    return subprocess.CompletedProcess(command, 7, "", "")
                shutil.copytree(shared, cache, dirs_exist_ok=True)
                entries.append({**registration, "version": version})
                updater.write_json(registrations, installed)
                return subprocess.CompletedProcess(command, 0, "", "")

            with patch.object(updater, "home_dir", return_value=home), patch.object(
                updater, "resolve_claude_binary", return_value="/fake/claude"
            ), patch("subprocess.run", side_effect=run) as native:
                self.assertEqual(updater._main(args), 1)
                self.assertEqual(entries, [])
                self.assertTrue(json.loads(report.read_text()).get("recoveryPending"))
                self.assertEqual(delivered_digest(shared), digest)
                self.assertEqual(json.loads(updater.claude_marketplace_path(home).read_text())["plugins"][0]["version"],
                                 version)
                self.assertEqual(settings.read_bytes(), original_settings)
                before = {path: path.read_bytes() for path in home.rglob("*") if path.is_file()}
                native.reset_mock()
                self.assertEqual(updater._main(args + ["--dry-run"]), 0)
                self.assertTrue(json.loads(report.read_text())["recoveryPending"])
                self.assertEqual({path: path.read_bytes() for path in home.rglob("*") if path.is_file()}, before)
                native.assert_not_called()
                self.assertEqual(updater._main(args), 0)
                self.assertEqual(attempts, ["uninstall", "install", "install"])
                self.assertEqual(recovery_targets_at_cli, [[{"scope": "project", "projectPath": str(project)}]] * 3)
                self.assertFalse(json.loads(report.read_text())["recoveryPending"])
                self.assertFalse(recovery.exists())
                self.assertEqual(delivered_digest(cache), digest)
                self.assertEqual(settings.read_bytes(), original_settings)
                self.assertEqual(json.loads(registrations.read_text())["plugins"]["unrelated"], [{"scope": "user"}])

    def test_unsupported_or_malformed_dpf_registration_refuses_before_any_repair(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            home, shared, version, _digest, report, args = self._signed_copy_fixture(root)
            registrations = updater.claude_installed_plugins_path(home)
            for record, reason in (
                ("not a record", "object"),
                ({"scope": "managed", "version": version, "installPath": str(shared)}, "scope"),
                ({"scope": "project", "projectPath": str(root / "missing"), "version": version,
                  "installPath": str(shared)}, "projectPath"),
                ({"scope": "user", "version": version}, "installPath"),
            ):
                with self.subTest(reason=reason):
                    updater.write_json(registrations, {"version": 2, "plugins": {updater.CLAUDE_PLUGIN_ID: [record]}})
                    before = {path: path.read_bytes() for path in home.rglob("*") if path.is_file()}
                    with patch.object(updater, "home_dir", return_value=home), patch.object(
                        updater, "resolve_claude_binary", return_value=None
                    ) as native:
                        self.assertEqual(updater._main(args), 3)
                        native.assert_not_called()
                    refusal = json.loads(report.read_text())["refusal"]
                    self.assertEqual(refusal["code"], "copy_registration_refused")
                    self.assertIn(reason, refusal["reason"])
                    self.assertEqual({path: path.read_bytes() for path in home.rglob("*") if path.is_file()}, before)

    def test_signed_preview_is_read_only_and_apply_refreshes_only_stale_dpf_copies(self) -> None:
        import shutil
        from installed_copy_freshness import delivered_digest, delivered_version
        from portal_source_test import signed_manifest

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            home, pack, report = root / "home", root / "pack", root / "report.json"
            origin = "https://localhost:9443"
            for client in ("codex", "claude", "grok"):
                updater.write_json(pack / f".{client}-plugin/plugin.json",
                                   {"name": updater.PLUGIN_NAME, "version": "0.2.22"})
            updater.write_text_if_changed(pack / "skills/fake/SKILL.md", "new signed content")
            updater.write_json(pack / "grok.mcp.json", {"fixture": "vendor default"})
            digest, version = delivered_digest(pack), delivered_version(pack)
            manifest = signed_manifest({"packVersion": "0.2.22", "packDigest": digest,
                                        "archiveSha256": "a" * 64, "mcpEndpoint": origin + "/api/mcp/v1"})
            manifest_file = root / "manifest.json"
            updater.write_json(manifest_file, manifest)
            trust = home / ".dpf/trusted-installations.json"
            updater.write_json(trust, {"installations": {origin: {"deviceId": manifest["deviceId"], "pinnedAt": "original"}}})
            shared = updater.shared_managed_plugin_path(home)
            shutil.copytree(pack, shared)
            updater.write_text_if_changed(shared / "skills/fake/SKILL.md", "old content")
            updater.ensure_claude_marketplace(home, "0.2.22", dry_run=False)
            marketplace = updater.claude_marketplace_path(home)
            catalog = json.loads(marketplace.read_text())
            other_plugin = {"name": "unrelated", "source": "./plugins/unrelated", "version": "1"}
            catalog["plugins"].append(other_plugin)
            updater.write_json(marketplace, catalog)
            protected = {
                trust: trust.read_bytes(),
                shared / "claude.mcp.json": b'{"fixture":"existing Claude connector"}\n',
                shared / "grok.mcp.json": b'{"fixture":"existing Grok connector"}\n',
                shared / ".codex-plugin/plugin.json": b'{"fixture":"existing Codex package stamp"}\n',
                home / ".grok/config.toml": b"existing grok settings\n",
                home / ".codex/config.toml": b"existing codex settings\n",
                home / ".gemini/antigravity/mcp_config.json": b'{"fixture":"existing Antigravity settings"}\n',
                home / ".claude/settings.json": b'{"enabledPlugins":{"unrelated":true}}\n',
            }
            for path, data in protected.items():
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)

            stale, current = root / "stale-cache", root / "current-cache"
            shutil.copytree(shared, stale)
            shutil.copytree(pack, current)
            updater.stamp_delivered_version(current, version)
            project = root / "project"
            project.mkdir()
            registrations = updater.claude_installed_plugins_path(home)
            entries = [
                {"scope": "user", "version": "0.2.22", "installPath": str(stale)},
                {"scope": "project", "projectPath": str(project), "version": version, "installPath": str(current)},
            ]
            installed = {"version": 2, "plugins": {updater.CLAUDE_PLUGIN_ID: entries, "unrelated": [{"scope": "user"}]}}
            updater.write_json(registrations, installed)
            args = ["--claude-copy-only", "--copy-source-origin", origin, "--portal-manifest", str(manifest_file),
                    "--skill-pack-path", str(pack), "--report-json", str(report)]

            def run(command, **kwargs):
                if command[2:] == ["marketplace", "list", "--json"]:
                    details = [{"name": updater.MARKETPLACE_NAME, "path": str(home / ".agents/plugins")}]
                    return subprocess.CompletedProcess(command, 0, json.dumps(details), "")
                self.assertEqual(command[1:], ["plugin", "update", updater.CLAUDE_PLUGIN_ID, "--scope", "user"])
                (home / ".claude/settings.json").write_text('{"enabledPlugins":{"unrelated":false}}\n')
                shutil.copytree(shared, stale, dirs_exist_ok=True)
                entries[0]["version"] = version
                updater.write_json(registrations, installed)
                return subprocess.CompletedProcess(command, 0, "", "")

            with patch.object(updater, "home_dir", return_value=home), patch.object(
                updater, "resolve_claude_binary", return_value="/fake/claude"
            ), patch("subprocess.run", side_effect=run) as native:
                before = {path: path.read_bytes() for path in home.rglob("*") if path.is_file()}
                self.assertEqual(updater._main(args + ["--dry-run"]), 0)
                self.assertEqual({path: path.read_bytes() for path in home.rglob("*") if path.is_file()}, before)
                native.assert_not_called()
                preview = json.loads(report.read_text())
                self.assertEqual(preview["result"], "preview")
                self.assertEqual([row["client"] for row in preview["clients"]], ["shared", "claude-code"])
                self.assertEqual(preview["marketplaceAction"], "preview")

                replace = os.replace

                def fail_promotion(source, destination):
                    if Path(source).name == "next":
                        raise PermissionError("synthetic promotion failure")
                    return replace(source, destination)

                with patch("os.replace", side_effect=fail_promotion):
                    self.assertEqual(updater._main(args), 1)
                self.assertEqual(json.loads(report.read_text())["result"], "failed")
                self.assertEqual({path: path.read_bytes() for path in home.rglob("*") if path.is_file()}, before)
                self.assertEqual([call.args[0][2] for call in native.call_args_list], ["marketplace"])
                native.reset_mock()

                self.assertEqual(updater._main(args), 0)
                self.assertEqual(delivered_digest(shared), digest)
                self.assertEqual(delivered_digest(stale), digest)
                self.assertEqual([call.args[0][2] for call in native.call_args_list], ["marketplace", "marketplace", "update"])
                self.assertEqual(json.loads(marketplace.read_text())["plugins"][1], other_plugin)
                self.assertEqual({path: path.read_bytes() for path in protected}, protected)
                self.assertEqual(json.loads(registrations.read_text())["plugins"]["unrelated"], [{"scope": "user"}])
                after = {path: path.read_bytes() for path in home.rglob("*") if path.is_file()}
                native.reset_mock()
                self.assertEqual(updater._main(args), 0)
                native.assert_not_called()
                self.assertEqual({path: path.read_bytes() for path in home.rglob("*") if path.is_file()}, after)

                signed_bytes = manifest_file.read_bytes()
                for bad_manifest, expected in (
                    ({**manifest, "signature": "not base64"}, "bad_signature"),
                    ({**manifest, "deviceId": "did_" + "b" * 64}, "identity_mismatch"),
                ):
                    updater.write_json(manifest_file, bad_manifest)
                    self.assertEqual(updater._main(args), 3)
                    self.assertEqual(json.loads(report.read_text())["refusal"]["code"], expected)
                    self.assertEqual({path: path.read_bytes() for path in home.rglob("*") if path.is_file()}, after)
                manifest_file.write_bytes(signed_bytes)
                trust.unlink()
                self.assertEqual(updater._main(args), 3)
                self.assertEqual(json.loads(report.read_text())["refusal"]["code"], "not_paired")
                native.assert_not_called()

    def test_copy_only_is_not_available_for_a_local_pack_without_signed_delivery(self) -> None:
        with patch.object(updater, "home_dir") as home:
            with self.assertRaises(SystemExit) as rejected:
                updater._main(["--claude-copy-only"])
        self.assertEqual(rejected.exception.code, 2)
        home.assert_not_called()

    def test_signed_wrapper_keeps_the_existing_pin_bytes_and_passes_only_copy_scope(self) -> None:
        import hashlib
        import portal_source
        from installed_copy_freshness import delivered_digest
        from portal_source_test import _fixture_pack, _pack_archive, _Portal, signed_manifest

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pack = _fixture_pack(root)
            archive = _pack_archive(pack)
            portal = _Portal({})
            try:
                manifest = signed_manifest({"packVersion": "0.2.9", "packDigest": delivered_digest(pack),
                                            "archiveSha256": hashlib.sha256(archive).hexdigest(),
                                            "mcpEndpoint": portal.origin + "/api/mcp/v1"})
                portal.routes = {portal_source.MANIFEST_PATH: json.dumps(manifest).encode(),
                                 portal_source.PACK_PATH: archive}
                home = root / "home"
                updater.write_json(updater.shared_managed_plugin_path(home) / "claude.mcp.json",
                                   {"mcpServers": {"dpf": {"url": portal.origin + "/api/mcp/v1"}}})
                trust = home / ".dpf/trusted-installations.json"
                original = {"installations": {portal.origin: {
                    "deviceId": manifest["deviceId"], "pinnedAt": "old timestamp"}}}
                updater.write_json(trust, original)
                before = trust.read_bytes()
                argv = ["--claude-copy-only", "--from-portal", portal.origin,
                        "--expect-installation", manifest["deviceId"]]
                child_out = root / "child.json"
                with patch.dict(os.environ, {"DPF_MCP_URL": "", "DPF_TEST_CHILD_OUT": str(child_out)}), patch.object(
                    updater, "home_dir", return_value=home
                ):
                    self.assertEqual(updater._main(argv), 0)
                    self.assertEqual(trust.read_bytes(), before)
                    command = json.loads(child_out.read_text())
                    self.assertIn("--claude-copy-only", command)
                    self.assertEqual(command[command.index("--copy-source-origin") + 1], portal.origin)
                    self.assertNotIn("--mcp-url", command)
                    child_out.unlink()
                    trust.unlink()
                    self.assertEqual(updater._main(argv), 3)
                    self.assertFalse(child_out.exists())
                    self.assertFalse(trust.exists())
            finally:
                portal.close()


class ClaudeProjectScopeConvergenceTest(unittest.TestCase):
    """BI-B9F359AC: project-scope records and project .mcp.json leftovers."""

    class _Result:
        returncode = 0
        stdout = ""
        stderr = ""

    def setUp(self) -> None:
        # The marketplace read-back is its own subprocess; these tests start
        # from a marketplace that already points at the shared copy.
        patcher = patch.object(updater, "claude_marketplace_mismatch", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def _home(self, root: Path, entries: list[dict]) -> Path:
        home = root / "home"
        source = updater.shared_managed_plugin_path(home)
        updater.write_json(source / ".claude-plugin" / "plugin.json", {"name": "dpf-platform", "version": "0.2.8"})
        (source / "hook.mjs").write_text("new hook")
        for index, entry in enumerate(entries):
            if "installPath" not in entry:
                cache = root / f"cache-{index}"
                updater.write_json(cache / ".claude-plugin" / "plugin.json", {"name": "dpf-platform", "version": entry.get("version")})
                (cache / "hook.mjs").write_text("new hook")
                entry["installPath"] = str(cache)
        path = updater.claude_installed_plugins_path(home)
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({"version": 2, "plugins": {updater.CLAUDE_PLUGIN_ID: entries}}))
        return home

    def _project(self, root: Path, name: str) -> Path:
        project = root / name
        project.mkdir()
        return project

    def test_equal_version_stale_bytes_are_not_current_after_successful_noop_update(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project = self._project(root, "project")
            cache = root / "cache"
            cache.mkdir()
            (cache / "hook.mjs").write_text("old hook")
            home = self._home(root, [{"scope": "project", "projectPath": str(project),
                "version": "0.2.8", "installPath": str(cache)}])
            source = updater.shared_managed_plugin_path(home)
            source.mkdir(parents=True, exist_ok=True)
            (source / "hook.mjs").write_text("new hook")
            for pack in (source, cache):
                updater.write_json(pack / ".claude-plugin" / "plugin.json",
                                   {"name": "dpf-platform", "version": "0.2.8"})
            with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch(
                "subprocess.run", return_value=self._Result()
            ) as run:
                result = updater.converge_claude_project_plugins(home, "0.2.8", dry_run=False)
            self.assertEqual(result["current"], [])
            self.assertEqual(result["updated"], [])
            self.assertEqual(result["failed"], [str(project)])
            self.assertEqual(run.call_count, 2)
            self.assertEqual((cache / "hook.mjs").read_text(), "old hook")

    def test_stale_project_records_are_updated_in_their_project(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stale = self._project(root, "stale")
            current = self._project(root, "current")
            home = self._home(root, [
                {"scope": "local", "projectPath": str(root), "version": "0.2.5"},
                {"scope": "project", "projectPath": str(stale), "version": "0.2.5"},
                {"scope": "project", "projectPath": str(current), "version": "0.2.8"},
            ])
            def refresh(*args, **kwargs):
                records = updater.claude_plugin_records(home)
                for entry in records:
                    if entry.get("scope") == "project" and entry.get("projectPath") == str(stale):
                        entry["version"] = "0.2.8"
                        updater.write_json(Path(entry["installPath"]) / ".claude-plugin" / "plugin.json",
                                           {"name": "dpf-platform", "version": "0.2.8"})
                updater.write_json(updater.claude_installed_plugins_path(home),
                                   {"version": 2, "plugins": {updater.CLAUDE_PLUGIN_ID: records}})
                return self._Result()
            with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch(
                "subprocess.run", side_effect=refresh
            ) as run:
                result = updater.converge_claude_project_plugins(home, "0.2.8", dry_run=False)
        self.assertEqual(result["updated"], [str(stale)])
        self.assertEqual(result["current"], [str(current)])
        # BI-13A73D53: `plugin update --scope project` rewrites the first
        # project record whatever the folder, so the record is reinstalled
        # from inside its own folder instead.
        self.assertEqual(
            [call[0][0] for call in run.call_args_list],
            [
                ["/fake/claude", "plugin", "uninstall", "dpf-platform@dpf-platform-local", "--scope", "project", "--keep-data"],
                ["/fake/claude", "plugin", "install", "dpf-platform@dpf-platform-local", "--scope", "project"],
            ],
        )
        self.assertEqual({call[1]["cwd"] for call in run.call_args_list}, {str(stale)})

    def test_equal_version_refresh_requires_observed_new_bytes(self) -> None:
        import shutil
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project = self._project(root, "project")
            home = self._home(root, [{"scope": "project", "projectPath": str(project), "version": "0.2.8"}])
            record = updater.claude_plugin_records(home)[0]
            cache = Path(record["installPath"])
            (cache / "hook.mjs").write_text("stale")
            def refresh(*args, **kwargs):
                shutil.copytree(updater.shared_managed_plugin_path(home), cache, dirs_exist_ok=True)
                return self._Result()
            with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch(
                "subprocess.run", side_effect=refresh
            ) as run:
                first = updater.converge_claude_project_plugins(home, "0.2.8", False)
                second = updater.converge_claude_project_plugins(home, "0.2.8", False)
            self.assertEqual(first["updated"], [str(project)])
            self.assertEqual(second["current"], [str(project)])
            self.assertEqual(run.call_count, 2)

    def test_missing_cache_and_unreadable_digest_cannot_pass(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project = self._project(root, "project")
            home = self._home(root, [{"scope": "project", "projectPath": str(project),
                "version": "0.2.8", "installPath": str(root / "missing")}])
            record = updater.claude_plugin_records(home)[0]
            self.assertFalse(updater.claude_record_content_matches(home, record))
            record["installPath"] = str(updater.shared_managed_plugin_path(home))
            with patch("installed_copy_freshness.delivered_digest", side_effect=PermissionError("unreadable")):
                self.assertFalse(updater.claude_record_content_matches(home, record))

    def test_build_metadata_on_the_pack_version_does_not_mark_current_records_stale(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            current = self._project(root, "current")
            home = self._home(root, [{"scope": "project", "projectPath": str(current), "version": "0.2.8"}])
            with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch(
                "subprocess.run"
            ) as run:
                lines = updater.converge_claude_project_connectors(
                    home, "0.2.8+codex.20260726032301", dry_run=False
                )
        run.assert_not_called()
        self.assertIn("current 1", lines[0])

    def test_records_for_missing_projects_are_reported_not_touched(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            gone = str(root / "gone")
            home = self._home(root, [{"scope": "project", "projectPath": gone, "version": "0.2.5"}])
            with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch(
                "subprocess.run"
            ) as run:
                result = updater.converge_claude_project_plugins(home, "0.2.8", dry_run=False)
        self.assertEqual(result["pruned"], [gone])
        run.assert_not_called()

    def test_failed_update_is_reported(self) -> None:
        failed = self._Result()
        failed.returncode = 1
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stale = self._project(root, "stale")
            home = self._home(root, [{"scope": "project", "projectPath": str(stale), "version": "0.2.5"}])
            with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch(
                "subprocess.run", return_value=failed
            ):
                result = updater.converge_claude_project_plugins(home, "0.2.8", dry_run=False)
        self.assertEqual(result["failed"], [str(stale)])

    def test_reinstall_restores_the_project_settings_the_cli_rewrote(self) -> None:
        """BI-13A73D53: uninstall drops enabledPlugins from tracked settings."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stale = self._project(root, "stale")
            settings = stale / ".claude" / "settings.json"
            settings.parent.mkdir()
            original = '{\n  "enabledPlugins": {"dpf-platform@dpf-platform-local": true}\n}\n'
            settings.write_text(original)
            home = self._home(root, [{"scope": "project", "projectPath": str(stale), "version": "0.2.5"}])

            def cli(command, **kwargs):
                if command[2] == "uninstall":
                    settings.write_text("{}\n")
                return self._Result()
            with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch(
                "subprocess.run", side_effect=cli
            ):
                result = updater.converge_claude_project_plugins(home, "0.2.8", dry_run=False)
            self.assertEqual(settings.read_text(), original)
        self.assertEqual(result["failed"], [str(stale)])
        self.assertIn("did not establish", result["reasons"][str(stale)])

    def test_a_checkouts_own_marketplace_declaration_is_withheld_during_the_reinstall(self) -> None:
        """BI-13A73D53: an older branch's settings re-point the marketplace when the CLI runs there."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stale = self._project(root, "stale")
            settings = stale / ".claude" / "settings.json"
            settings.parent.mkdir()
            original = json.dumps({"enabledPlugins": {"dpf-platform@dpf-platform-local": True},
                                   "extraKnownMarketplaces": {"dpf-platform-local": {"source": {"source": "directory", "path": "."}}}})
            settings.write_text(original)
            home = self._home(root, [{"scope": "project", "projectPath": str(stale), "version": "0.2.5"}])
            seen = []

            def cli(command, **kwargs):
                seen.append(json.loads(settings.read_text()))
                return self._Result()
            with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch(
                "subprocess.run", side_effect=cli
            ):
                updater.converge_claude_project_plugins(home, "0.2.8", dry_run=False)
            self.assertEqual(settings.read_text(), original)
        self.assertEqual(len(seen), 2)
        self.assertTrue(all("extraKnownMarketplaces" not in data for data in seen), seen)
        self.assertTrue(all(data["enabledPlugins"] for data in seen))

    def test_the_marketplace_is_re_pointed_between_records(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stale = self._project(root, "stale")
            home = self._home(root, [{"scope": "project", "projectPath": str(stale), "version": "0.2.5"}])
            answers = iter(["points at /src/old-branch", None])
            with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch.object(
                updater, "claude_marketplace_mismatch", side_effect=lambda *a, **k: next(answers)
            ), patch("subprocess.run", return_value=self._Result()) as run:
                updater.converge_claude_project_plugins(home, "0.2.8", dry_run=False)
        self.assertEqual([call[0][0][2:4] for call in run.call_args_list],
                         [["marketplace", "add"], ["uninstall", "dpf-platform@dpf-platform-local"],
                          ["install", "dpf-platform@dpf-platform-local"]])

    def test_a_failed_reinstall_names_the_step(self) -> None:
        failed = self._Result()
        failed.returncode = 3
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stale = self._project(root, "stale")
            home = self._home(root, [{"scope": "project", "projectPath": str(stale), "version": "0.2.5"}])
            with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch(
                "subprocess.run", return_value=failed
            ):
                result = updater.converge_claude_project_plugins(home, "0.2.8", dry_run=False)
        self.assertEqual(result["failed"], [str(stale)])
        self.assertIn("uninstall exited 3", result["reasons"][str(stale)])

    def test_a_marketplace_not_on_the_shared_copy_stops_project_convergence(self) -> None:
        """BI-13A73D53: reinstalling from a hijacked marketplace installs a checkout's bytes."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stale = self._project(root, "stale")
            home = self._home(root, [{"scope": "project", "projectPath": str(stale), "version": "0.2.5"}])
            with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch.object(
                updater, "claude_marketplace_mismatch", return_value="points at /src/worktree"
            ), patch("subprocess.run", return_value=self._Result()) as run:
                result = updater.converge_claude_project_plugins(home, "0.2.8", dry_run=False)
                lines = updater.converge_claude_project_connectors(home, "0.2.8", dry_run=False)
        # It tries to re-point the marketplace, and never installs from the wrong one.
        self.assertEqual({tuple(call[0][0][2:4]) for call in run.call_args_list}, {("marketplace", "add")})
        self.assertEqual(result["failed"], [str(stale)])
        self.assertIn("points at /src/worktree", result["reasons"][str(stale)])
        self.assertTrue(any("points at /src/worktree" in line for line in lines), lines)

    def test_dry_run_reports_without_running_or_writing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stale = self._project(root, "stale")
            (stale / ".mcp.json").write_text(json.dumps(
                {"mcpServers": {"dpf": {"type": "http", "url": "https://localhost/api/mcp/v1?tier=full"}}}
            ))
            home = self._home(root, [{"scope": "project", "projectPath": str(stale), "version": "0.2.5"}])
            with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch(
                "subprocess.run"
            ) as run:
                lines = updater.converge_claude_project_connectors(home, "0.2.8", dry_run=True)
            self.assertTrue((stale / ".mcp.json").exists())
            self.assertFalse((stale / ".mcp.json.legacy-bak").exists())
        run.assert_not_called()
        self.assertIn(f"    would update to 0.2.8: {stale}", lines)
        self.assertTrue(any("would disable duplicate dpf connector" in line for line in lines))

    def test_dpf_only_project_mcp_json_is_renamed_to_a_backup(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            original = json.dumps({"mcpServers": {"dpf": {
                "type": "http", "url": "${DPF_MCP_URL:-http://127.0.0.1:3000/api/mcp/v1}",
                "headers": {"Authorization": "Bearer ${DPF_MCP_BEARER_TOKEN:-}"},
            }}})
            (project / ".mcp.json").write_text(original)
            backup = updater.retire_duplicate_project_mcp_json(project, dry_run=False)
            self.assertEqual(backup, str(project / ".mcp.json.legacy-bak"))
            self.assertFalse((project / ".mcp.json").exists())
            self.assertEqual((project / ".mcp.json.legacy-bak").read_text(), original)

    def test_existing_backup_is_never_overwritten(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            (project / ".mcp.json.legacy-bak").write_text("older")
            (project / ".mcp.json").write_text(json.dumps(
                {"mcpServers": {"dpf": {"url": "https://localhost/api/mcp/v1?tier=full"}}}
            ))
            backup = updater.retire_duplicate_project_mcp_json(project, dry_run=False)
            self.assertEqual(backup, str(project / ".mcp.json.legacy-bak.1"))
            self.assertEqual((project / ".mcp.json.legacy-bak").read_text(), "older")

    def test_other_servers_survive_and_only_the_duplicate_is_dropped(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            other = {"command": "npx", "args": ["other-server"]}
            (project / ".mcp.json").write_text(json.dumps({"mcpServers": {
                "dpf": {"url": "https://localhost/api/mcp/v1?tier=full"}, "other": other,
            }}))
            backup = updater.retire_duplicate_project_mcp_json(project, dry_run=False)
            kept = json.loads((project / ".mcp.json").read_text())
            self.assertEqual(kept, {"mcpServers": {"other": other}})
            self.assertIn("dpf", json.loads(Path(backup).read_text())["mcpServers"])

    def test_unrelated_or_absent_project_mcp_json_is_left_alone(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            self.assertIsNone(updater.retire_duplicate_project_mcp_json(project, dry_run=False))
            content = json.dumps({"mcpServers": {"dpf": {"url": "https://example.com/other/endpoint"}}})
            (project / ".mcp.json").write_text(content)
            self.assertIsNone(updater.retire_duplicate_project_mcp_json(project, dry_run=False))
            self.assertEqual((project / ".mcp.json").read_text(), content)


class ClaudeUserScopeDpfServerTest(unittest.TestCase):
    """BI-81B0A3BE: a user-scope dpf server duplicates the plugin connector everywhere."""

    class _Result:
        returncode = 0
        stdout = ""
        stderr = ""

    LEGACY = {
        "type": "http",
        "url": "http://127.0.0.1:3000/api/mcp/v1?tier=full",
        "headers": {"Authorization": "Bearer ${DPF_MCP_BEARER_TOKEN:-}"},
    }

    def _home(self, root: Path, servers: dict, plugin_installed: bool = True) -> Path:
        home = root / "home"
        home.mkdir()
        (home / ".claude.json").write_text(json.dumps({"mcpServers": servers, "projects": {}}))
        if plugin_installed:
            path = updater.claude_installed_plugins_path(home)
            path.parent.mkdir(parents=True)
            path.write_text(json.dumps({"plugins": {updater.CLAUDE_PLUGIN_ID: [
                {"scope": "local", "projectPath": str(root), "version": "0.2.8"},
            ]}}))
        return home

    def _retire(self, home: Path, dry_run: bool = False, result: Any = None):
        with patch.object(updater, "resolve_claude_binary", return_value="/fake/claude"), patch(
            "subprocess.run", return_value=result or self._Result()
        ) as run:
            status = updater.retire_user_scope_dpf_server(home, dry_run)
        return status, run

    def test_duplicate_is_backed_up_then_removed_through_the_cli(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = self._home(Path(tmp), {"dpf": self.LEGACY})
            status, run = self._retire(home)
            backup = home / ".claude" / "dpf-user-mcp.legacy-bak.json"
            self.assertEqual(json.loads(backup.read_text()), {"mcpServers": {"dpf": self.LEGACY}})
        self.assertEqual(status, f"removed (backup {backup})")
        self.assertEqual(run.call_args[0][0], ["/fake/claude", "mcp", "remove", "dpf", "-s", "user"])

    def test_dry_run_reports_without_backup_or_cli(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = self._home(Path(tmp), {"dpf": self.LEGACY})
            status, run = self._retire(home, dry_run=True)
            self.assertFalse((home / ".claude" / "dpf-user-mcp.legacy-bak.json").exists())
        run.assert_not_called()
        self.assertTrue(status.startswith("would remove"))

    def test_existing_backup_is_never_overwritten(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = self._home(Path(tmp), {"dpf": self.LEGACY})
            older = home / ".claude" / "dpf-user-mcp.legacy-bak.json"
            older.write_text("older")
            self._retire(home)
            self.assertEqual(older.read_text(), "older")
            self.assertTrue((home / ".claude" / "dpf-user-mcp.legacy-bak.1.json").exists())

    def test_left_alone_without_the_plugin_connector(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = self._home(Path(tmp), {"dpf": self.LEGACY}, plugin_installed=False)
            status, run = self._retire(home)
        self.assertIsNone(status)
        run.assert_not_called()

    def test_unrelated_user_servers_are_left_alone(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = self._home(Path(tmp), {
                "dpf": {"type": "http", "url": "https://example.com/other"},
                "other": {"type": "http", "url": "https://localhost/api/mcp/v1"},
            })
            status, run = self._retire(home)
        self.assertIsNone(status)
        run.assert_not_called()

    def test_failed_cli_removal_is_reported(self) -> None:
        failed = self._Result()
        failed.returncode = 1
        with tempfile.TemporaryDirectory() as tmp:
            home = self._home(Path(tmp), {"dpf": self.LEGACY})
            status, _ = self._retire(home, result=failed)
        self.assertTrue(status.startswith("failed:"))

    def test_missing_cli_is_reported_and_nothing_is_written(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = self._home(Path(tmp), {"dpf": self.LEGACY})
            with patch.object(updater, "resolve_claude_binary", return_value=None), patch(
                "subprocess.run"
            ) as run:
                status = updater.retire_user_scope_dpf_server(home, dry_run=False)
            self.assertFalse((home / ".claude" / "dpf-user-mcp.legacy-bak.json").exists())
        run.assert_not_called()
        self.assertEqual(status, "failed: Claude CLI not found")


class _FakeAgy:
    """`agy mcp add` / `agy mcp disable` as agy 1.4.4 does them (probed 2026-10-27).

    `add` replaces the whole entry (so it resets `disabled`) and keeps other
    servers. `honest=False` exits 0 and writes nothing: the read-back case.
    """

    def __init__(self, honest: bool = True) -> None:
        self.honest = honest
        self.calls: list[list[str]] = []

    def __call__(self, command: list[str], **kwargs: Any) -> Any:
        self.calls.append(command)
        path = updater.antigravity_mcp_config_path(Path(kwargs["env"]["HOME"]))
        if self.honest:
            raw = path.read_text() if path.exists() else ""
            data = json.loads(raw) if raw.strip() else {}
            servers = data.setdefault("mcpServers", {})
            if command[1:3] == ["mcp", "add"]:
                headers = dict(item.split(": ", 1) for item in command[4:-2:2])
                servers[command[-2]] = {"disabled": False, **({"headers": headers} if headers else {}),
                                        "serverUrl": command[-1]}
            elif command[1:3] == ["mcp", "disable"]:
                servers[command[-1]]["disabled"] = True
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(data))
        return type("R", (), {"returncode": 0, "stdout": "", "stderr": ""})()


class AntigravityMcpConfigTest(unittest.TestCase):
    """agy owns its MCP config: DPF converges it through `agy mcp` (BI-1DCF9F23, spec M4)."""

    def _converge(self, home: Path, url: str = updater.DEFAULT_MCP_URL, agy: Any = None, **kwargs: Any) -> str:
        with patch.object(updater, "resolve_antigravity_binary", return_value="/fake/agy"):
            return updater.ensure_antigravity_mcp_config(home, url, runner=agy or _FakeAgy(), **{"dry_run": False, **kwargs})

    def test_writes_the_file_agy_and_the_ide_read(self) -> None:
        # agy 1.4.3 and Antigravity.app read ~/.gemini/config/mcp_config.json;
        # nothing reads ~/.antigravity/mcp_config.json (BI-4CB3C923).
        home = Path("/tmp/home")
        self.assertEqual(updater.antigravity_mcp_config_path(home),
                         home / ".gemini" / "config" / "mcp_config.json")

    def test_adds_the_server_through_agy_and_reads_it_back(self) -> None:
        # Plain http: the header is the only credential path there.
        http_url = "http://127.0.0.1:3000/api/mcp/v1"
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            agy = _FakeAgy()
            self.assertEqual(self._converge(home, http_url, agy), "converged")
            self.assertEqual(agy.calls, [["/fake/agy", "mcp", "add", "--header",
                                          "Authorization: Bearer ${DPF_MCP_BEARER_TOKEN}", "dpf", http_url]])
            dpf = json.loads(updater.antigravity_mcp_config_path(home).read_text())["mcpServers"]["dpf"]
            self.assertEqual(dpf["serverUrl"], http_url)
            self.assertIs(dpf["disabled"], False)
            # No plaintext secret is ever written.
            self.assertNotIn("dpfmcp_", updater.antigravity_mcp_config_path(home).read_text())
            second = _FakeAgy()
            self.assertEqual(self._converge(home, http_url, second), "already current")
            self.assertEqual(second.calls, [])

    def test_the_declaration_rides_a_header(self) -> None:
        declared = __import__("toolchain_convergence").Declarations.of("0.3.0", "ab" * 32)
        with tempfile.TemporaryDirectory() as tmp:
            agy = _FakeAgy()
            self._converge(Path(tmp), agy=agy, declarations=declared)
            self.assertIn("X-DPF-Toolchain: pack=0.3.0;digest=abababababababab;client=antigravity", agy.calls[0])

    def test_an_empty_config_file_is_converged_not_left_empty(self) -> None:
        # The operator's file was 0 bytes, so agy listed no MCP servers at all.
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            cfg_path = updater.antigravity_mcp_config_path(home)
            cfg_path.parent.mkdir(parents=True, exist_ok=True)
            cfg_path.write_text("")
            self.assertEqual(self._converge(home), "converged")
            self.assertEqual(json.loads(cfg_path.read_text())["mcpServers"]["dpf"]["serverUrl"], updater.DEFAULT_MCP_URL)

    def test_unparseable_config_is_left_alone_and_does_not_stop_the_update(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            cfg_path = updater.antigravity_mcp_config_path(home)
            cfg_path.parent.mkdir(parents=True, exist_ok=True)
            cfg_path.write_text("{not json")
            agy = _FakeAgy()
            status = self._converge(home, agy=agy)
            self.assertTrue(status.startswith("skipped: cannot parse"), status)
            self.assertEqual(cfg_path.read_text(), "{not json")
            self.assertEqual(agy.calls, [])

    def test_an_operator_disabled_dpf_entry_stays_disabled(self) -> None:
        # `agy mcp add` re-enables the entry, so the adapter disables it again.
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            cfg_path = updater.antigravity_mcp_config_path(home)
            cfg_path.parent.mkdir(parents=True, exist_ok=True)
            cfg_path.write_text(json.dumps({"mcpServers": {"dpf": {"serverUrl": "https://old/api/mcp/v1", "disabled": True}}}))
            agy = _FakeAgy()
            self.assertEqual(self._converge(home, agy=agy), "converged")
            self.assertEqual(agy.calls[-1], ["/fake/agy", "mcp", "disable", "dpf"])
            dpf = json.loads(cfg_path.read_text())["mcpServers"]["dpf"]
            self.assertIs(dpf["disabled"], True)
            self.assertEqual(dpf["serverUrl"], updater.DEFAULT_MCP_URL)

    def test_agy_succeeding_without_recording_the_server_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            status = self._converge(Path(tmp), agy=_FakeAgy(honest=False))
        self.assertTrue(status.startswith("failed:"), status)

    def test_absent_when_agy_is_missing(self) -> None:
        with patch.object(updater, "resolve_antigravity_binary", return_value=None):
            status = updater.ensure_antigravity_mcp_config(Path("/tmp/home"), updater.DEFAULT_MCP_URL, dry_run=False)
        self.assertEqual(status, "absent: Antigravity CLI (agy) not found")

    def test_merges_without_clobbering_other_servers(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            cfg_path = updater.antigravity_mcp_config_path(home)
            cfg_path.parent.mkdir(parents=True, exist_ok=True)
            cfg_path.write_text(json.dumps({"mcpServers": {"other": {"url": "x"}}}))
            self._converge(home)
            cfg = json.loads(cfg_path.read_text())
            self.assertIn("other", cfg["mcpServers"])
            self.assertIn("dpf", cfg["mcpServers"])

    def test_dry_run_runs_nothing_and_says_would(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            agy = _FakeAgy()
            status = self._converge(home, agy=agy, dry_run=True)
            self.assertTrue(status.startswith("dry-run: would"), status)
            self.assertEqual(agy.calls, [])
            self.assertFalse(updater.antigravity_mcp_config_path(home).exists())


class GuardLivenessAdvisoryTest(unittest.TestCase):
    def test_advisory_names_codex_trust_and_grok_blocking_gap(self) -> None:
        text = "\n".join(updater.guard_liveness_advisory()).lower()
        # Codex: the fail-open-until-trusted condition must be named.
        self.assertIn("codex", text)
        self.assertIn("trust", text)
        # Grok: the blocking-hook-contract gap must be named, not hidden.
        self.assertIn("grok", text)
        self.assertIn("block", text)


class ProcessSpineHealthTest(unittest.TestCase):
    def test_replacement_contract_names_retired_process_equivalents(self) -> None:
        slugs = [entry["dpfSkill"] for entry in updater.load_process_spine_contract()]
        self.assertEqual(
            slugs,
            [
                "dpf-brainstorming",
                "dpf-writing-plans",
                "dpf-tdd",
                "dpf-systematic-debugging",
                "dpf-finishing-a-development-branch",
            ],
        )

    def test_reports_generic_brainstorming_exposed_without_dpf_replacement(self) -> None:
        skill_pack = Path(__file__).resolve().parents[1]
        verdict = updater.assess_process_spine_health(
            skill_pack,
            exposed_skills=["superpowers:brainstorming"],
        )
        self.assertTrue(verdict["installed"]["ok"])
        self.assertEqual(verdict["exposed"]["state"], "verified")
        self.assertEqual([c["dpfSkill"] for c in verdict["conflicts"]], ["dpf-brainstorming"])
        text = "\n".join(updater.render_process_spine_health(verdict))
        self.assertIn("DPF-native replacement skills are not active", text)

    def test_unknown_active_skill_evidence_is_readiness_warning(self) -> None:
        skill_pack = Path(__file__).resolve().parents[1]
        verdict = updater.assess_process_spine_health(skill_pack, exposed_skills=None)
        self.assertTrue(verdict["installed"]["ok"])
        self.assertEqual(verdict["exposed"]["state"], "unknown")
        self.assertEqual(verdict["severity"], "warn")
        text = "\n".join(updater.render_process_spine_health(verdict))
        self.assertIn("UNKNOWN", text)
        self.assertIn("cannot prove replacements are loaded", text)


class GrokCodexGuardSyncTest(unittest.TestCase):
    """Drift guard (BI-14E9F7CE, EP-CLIENT-HOOK-PLANE).

    CODEX_BASH_GUARDS / CODEX_ASK_GUARDS / CODEX_WRITE_GUARDS are hand-maintained
    tuples, wholly independent of hooks/hooks.json. Grok's plane is generated from
    hooks.json since BI-742D707B; these tests read that generated payload. That is
    load-bearing, not incidental: live probe (BI-883FC2FC, Grok 0.2.87) proved
    Grok's hook-execution plane IGNORES the plugin-bundled hooks/hooks.json
    entirely (a plugin shows has_hooks=true in inventory yet contributes
    total_hooks=0) -- so hooks.json's `${CLAUDE_PLUGIN_ROOT}` tokens are inert
    for Grok's actual guard enforcement regardless of whether that variable
    resolves. The REAL enforcement path for Grok is the global
    ~/.grok/hooks/dpf-guards.json this script writes with fully pre-resolved
    absolute paths (install_grok_hooks) -- so that generated payload is the only
    thing that wires a guard to Grok at all. Codex differs: it DOES load the
    plugin-bundled hooks.json from its plugin cache, so the CODEX_* tuples are
    the coverage proof install_codex_hooks checks that cache against before
    pruning its ~/.codex/hooks.json copy, and the guard set it merges there only
    as the fallback (BI-2B634E68).

    Because nothing type-checks these tuples against hooks.json, a new BLOCKING
    guard (one that calls emitDeny) added to hooks.json's PreToolUse wiring
    without a matching addition here silently never reaches Grok, nor Codex's
    fallback plane, and keeps Codex on the fallback --
    exactly the "guard hooks may silently not fire" failure mode this backlog
    item exists to close. These tests fail CI the moment that drift happens.
    """

    @staticmethod
    def _skill_pack() -> Path:
        return Path(__file__).resolve().parents[1]

    @classmethod
    def _hooks_json(cls) -> dict[str, Any]:
        return json.loads((cls._skill_pack() / "hooks" / "hooks.json").read_text())

    @classmethod
    def _pretooluse_guards_by_matcher(cls) -> dict[str, set[str]]:
        data = cls._hooks_json()
        by_matcher: dict[str, set[str]] = {}
        for group in data.get("hooks", {}).get("PreToolUse", []):
            matcher = str(group.get("matcher", ""))
            names = by_matcher.setdefault(matcher, set())
            for hook in group.get("hooks", []):
                base = updater.hook_script_basename(str(hook.get("command", "")))
                if base:
                    names.add(base)
        return by_matcher

    @classmethod
    def _is_blocking(cls, basename: str) -> bool:
        """A guard is BLOCKING (can deny a tool call) iff its source calls
        emitDeny(...) (hooks/lib/hook-io.mjs). Advisory prechecks only ever
        call emitContext(...) and must never fire on Grok/Codex's blocking
        planes -- Grok's PreToolUse hook has no non-blocking channel."""
        src = (cls._skill_pack() / "hooks" / basename).read_text(encoding="utf-8")
        return "emitDeny(" in src

    @classmethod
    def _grok_wired_by_matcher(cls) -> dict[str, set[str]]:
        aliases = updater.client_hook_planes(cls._skill_pack())["clients"]["grok"].get("matchers", {})
        unaliased = {grok: claude for claude, grok in aliases.items()}
        payload = updater.build_grok_hooks_payload(cls._skill_pack(), dry_run=True)
        wired: dict[str, set[str]] = {}
        for group in payload["hooks"].get("PreToolUse", []):
            matcher = unaliased.get(group["matcher"], group["matcher"])
            wired.setdefault(matcher, set()).update(
                updater.hook_script_basename(h["command"]) for h in group["hooks"]
            )
        return wired

    def test_grok_wires_every_blocking_guard_on_every_matcher_hooks_json_uses(self) -> None:
        # Read the generated payload, not a tuple: BI-742D707B found raw-tool-guard
        # listed for Grok yet wired in no group, and the write-path root-clone-guard
        # missing, while a set-membership check passed.
        wired = self._grok_wired_by_matcher()
        for matcher, names in self._pretooluse_guards_by_matcher().items():
            blocking = {name for name in names if self._is_blocking(name)}
            self.assertEqual(
                blocking - wired.get(matcher, set()),
                set(),
                f"blocking guards on {matcher} never reach Grok's ~/.grok/hooks/dpf-guards.json",
            )

    def test_codex_guard_tuples_match_hooks_json_per_matcher(self) -> None:
        by_matcher = self._pretooluse_guards_by_matcher()

        def blocking_for(matcher: str) -> set[str]:
            return {name for name in by_matcher.get(matcher, set()) if self._is_blocking(name)}

        self.assertEqual(
            set(updater.CODEX_BASH_GUARDS),
            blocking_for("Bash"),
            "CODEX_BASH_GUARDS has drifted from hooks.json's blocking Bash-matcher guards.",
        )
        self.assertEqual(
            set(updater.CODEX_ASK_GUARDS),
            blocking_for(updater.CODEX_ASK_MATCHER),
            "CODEX_ASK_GUARDS has drifted from hooks.json's blocking ask-tool-matcher guards.",
        )
        self.assertEqual(
            set(updater.CODEX_WRITE_GUARDS),
            blocking_for("Write|Edit|MultiEdit"),
            "CODEX_WRITE_GUARDS has drifted from hooks.json's blocking Write|Edit|MultiEdit guards.",
        )

    def test_no_blocking_guard_is_left_unwired_on_either_surface(self) -> None:
        by_matcher = self._pretooluse_guards_by_matcher()
        all_guards = {name for names in by_matcher.values() for name in names}
        blocking = {name for name in all_guards if self._is_blocking(name)}
        codex_all = (
            set(updater.CODEX_BASH_GUARDS)
            | set(updater.CODEX_ASK_GUARDS)
            | set(updater.CODEX_WRITE_GUARDS)
        )
        self.assertEqual(blocking, codex_all, "a blocking guard is missing from the Codex tuples")
        grok_all = {name for names in self._grok_wired_by_matcher().values() for name in names}
        self.assertEqual(blocking - grok_all, set(), "a blocking guard is missing from Grok's generated plane")


class ClientHookPlaneCoverageTest(unittest.TestCase):
    """Every hooks.json entry is wired, bundled or excluded with a reason, per client (BI-742D707B).

    hooks.json is what Claude runs. Codex loads it too, minus events it lacks.
    Grok ignores it and runs only the payload this script generates, which used
    to come from hand-kept tuples: raw-tool-guard sat in GROK_HOOK_GUARDS but in
    no matcher group, so it never reached Grok, and the write-path
    root-clone-guard was missing. These tests read the generated payload itself,
    so a hooks.json entry cannot be dropped for any client without a recorded
    reason in hooks/client-hook-planes.json.
    """

    @classmethod
    def _clients(cls) -> list[str]:
        return list(updater.client_hook_planes(cls._skill_pack())["clients"])

    @staticmethod
    def _skill_pack() -> Path:
        return Path(__file__).resolve().parents[1]

    @classmethod
    def _entries(cls) -> list[tuple[str, str, str]]:
        data = json.loads((cls._skill_pack() / "hooks" / "hooks.json").read_text(encoding="utf-8"))
        out = []
        for event, groups in data["hooks"].items():
            for group in groups:
                for hook in group["hooks"]:
                    out.append((event, str(group.get("matcher", "")), updater.hook_script_basename(hook["command"])))
        return out

    def test_every_entry_is_accounted_for_on_every_client(self) -> None:
        entries = self._entries()
        for client in self._clients():
            rows = updater.client_hook_coverage(self._skill_pack(), client)
            self.assertEqual(len(rows), len(entries), client)
            for row in rows:
                self.assertIn(row["state"], ("wired", "bundled", "excluded"), f"{client}: {row}")
                if row["state"] != "wired":
                    self.assertTrue(str(row.get("reason", "")).strip(), f"{client}: {row} has no reason")

    def test_grok_payload_carries_every_entry_coverage_calls_wired(self) -> None:
        planes = updater.client_hook_planes(self._skill_pack())
        aliases = planes["clients"]["grok"].get("matchers", {})
        payload = updater.build_grok_hooks_payload(self._skill_pack(), dry_run=True)
        wired: set[tuple[str, str, str]] = set()
        for event, groups in payload["hooks"].items():
            for group in groups:
                for hook in group["hooks"]:
                    wired.add((event, str(group.get("matcher", "")), updater.hook_script_basename(hook["command"])))
        for row in updater.client_hook_coverage(self._skill_pack(), "grok"):
            matcher = aliases.get(row["matcher"], row["matcher"])
            key = (row["event"], matcher, row["script"])
            if row["state"] == "wired":
                self.assertIn(key, wired, f"coverage says wired but the Grok payload lacks {key}")
            elif row["state"] == "excluded":
                self.assertNotIn(key, wired, f"excluded on Grok but still wired: {key}")
            else:
                substitute = row["substitute"]
                self.assertIn((row["event"], matcher, substitute), wired, f"{key} bundled into {substitute}, which is not wired")

    def test_grok_wires_the_two_guards_it_used_to_drop(self) -> None:
        payload = updater.build_grok_hooks_payload(self._skill_pack(), dry_run=True)
        groups = payload["hooks"]["PreToolUse"]

        def scripts(fragment: str) -> set[str]:
            group = next(g for g in groups if fragment in g["matcher"])
            return {updater.hook_script_basename(h["command"]) for h in group["hooks"]}

        self.assertIn("raw-tool-guard.mjs", scripts("Shell"))
        self.assertIn("root-clone-guard.mjs", scripts("Write"))

    def test_grok_commands_keep_their_arguments(self) -> None:
        payload = updater.build_grok_hooks_payload(self._skill_pack(), dry_run=True)
        start = [h["command"] for g in payload["hooks"]["SessionStart"] for h in g["hooks"]]
        snapshot = [c for c in start if updater.hook_script_basename(c) == "uncommitted-work-guard.mjs"]
        self.assertEqual(len(snapshot), 1, start)
        self.assertTrue(snapshot[0].rstrip().endswith("--snapshot"), snapshot[0])
        self.assertFalse(any("${CLAUDE_PLUGIN_ROOT}" in c for c in start))

    def test_claude_and_codex_counts_match_the_founder_observation(self) -> None:
        total = len(self._entries())
        wired = lambda client: sum(1 for r in updater.client_hook_coverage(self._skill_pack(), client) if r["state"] == "wired")
        self.assertEqual(wired("claude-code"), total)
        # Codex has no WorktreeCreate event: 34 entries today, 33 trusted.
        worktree_create = sum(1 for e in self._entries() if e[0] == "WorktreeCreate")
        self.assertEqual(wired("codex"), total - worktree_create)

    def test_an_existing_hand_kept_grok_file_converges_on_the_next_updater_run(self) -> None:
        # Upgrade path: the hourly toolchain agent (Windows task, launchd,
        # systemd) runs this updater when the served pack's digest changes. The
        # pre-BI-742D707B file had 17 entries and no raw-tool-guard; one run must
        # replace it with the generated plane, and a second run must not touch it.
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            managed = home / ".agents" / "plugins" / "plugins" / "dpf-platform"
            updater.copy_skill_pack(self._skill_pack(), managed, dry_run=False)
            hook_file = updater.grok_hooks_file(home)
            hook_file.parent.mkdir(parents=True)
            old = {"hooks": {"PreToolUse": [{"matcher": "Shell|Bash|run_terminal_command|run_terminal_cmd", "hooks": [
                {"type": "command", "command": f'node "{managed / "hooks" / "lease-guard.mjs"}"', "timeout": 15}]}]}}
            hook_file.write_text(json.dumps(old), encoding="utf-8")

            first = updater.install_grok_hooks(managed, home, dry_run=False)
            converged = json.loads(hook_file.read_text(encoding="utf-8"))
            self.assertEqual(converged, updater.build_grok_hooks_payload(managed))
            scripts = {updater.hook_script_basename(h["command"])
                       for group in converged["hooks"]["PreToolUse"] for h in group["hooks"]}
            self.assertIn("raw-tool-guard.mjs", scripts)
            self.assertFalse(first.endswith(" (unchanged)"), first)

            second = updater.install_grok_hooks(managed, home, dry_run=False)
            self.assertEqual(second, first + " (unchanged)")

    def test_every_discovered_client_kind_has_a_plane(self) -> None:
        # toolchain_convergence.DISCOVERY is what a host run finds installed. A
        # client it can find but this file does not name would have no stated
        # hook coverage at all; grok-sandbox is the Build Studio dispatch plane.
        import toolchain_convergence

        self.assertEqual(
            set(self._clients()),
            set(toolchain_convergence.DISCOVERY) | {"grok-sandbox"},
        )

    def test_the_sandbox_generator_matches_the_host_generator(self) -> None:
        # The Build Studio sandbox has Node but no Python, so it builds Grok's
        # plane with hooks/lib/grok-hook-plane.mjs. Both read the same two files;
        # this pins their output equal for the same hooks directory.
        import shutil

        node = shutil.which("node")
        if not node:
            self.skipTest("node is not on PATH")
        pack = self._skill_pack()
        result = subprocess.run(
            [node, str(pack / "hooks" / "lib" / "grok-hook-plane.mjs"), str(pack), str(pack / "hooks")],
            capture_output=True, text=True, check=True, timeout=60,
        )
        self.assertEqual(json.loads(result.stdout), updater.build_grok_hooks_payload(pack, dry_run=True))

    def test_every_exclusion_names_a_real_entry(self) -> None:
        entries = {(event, script) for event, _matcher, script in self._entries()}
        planes = updater.client_hook_planes(self._skill_pack())
        for client, plane in planes["clients"].items():
            if "sameAs" in plane:
                self.assertIn(plane["sameAs"], planes["clients"], client)
            for key in plane.get("excluded", {}):
                event, _, script = key.partition(":")
                if script == "*":
                    self.assertTrue(any(e == event for e, _ in entries), f"{client}: {key}")
                else:
                    self.assertIn((event, script), entries, f"{client}: stale exclusion {key}")


class CodexHookTrustTest(unittest.TestCase):
    def test_trust_pending_when_no_state_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / ".codex").mkdir()
            (home / ".codex" / "config.toml").write_text("[features]\nhooks = true\n", encoding="utf-8")
            self.assertFalse(updater.codex_hook_trust_established(home))
            self.assertTrue(updater.codex_hook_trust_pending(home, codex_present=True))

    def test_trust_established_when_config_carries_trusted_hash(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / ".codex").mkdir()
            (home / ".codex" / "config.toml").write_text(
                '[hooks.state."~/.codex/hooks.json:PreToolUse:0:0"]\n'
                'trusted_hash = "abc123"\n',
                encoding="utf-8",
            )
            self.assertTrue(updater.codex_hook_trust_established(home))
            self.assertFalse(updater.codex_hook_trust_pending(home, codex_present=True))

    def test_install_codex_hooks_merges_without_clobbering_foreign_hooks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            managed = home / "managed"
            hooks_dir = managed / "hooks"
            hooks_dir.mkdir(parents=True)
            for guard in updater.CODEX_BASH_GUARDS:
                (hooks_dir / guard).write_text("// stub\n", encoding="utf-8")
            for guard in updater.CODEX_ASK_GUARDS:
                (hooks_dir / guard).write_text("// stub\n", encoding="utf-8")
            (home / ".codex").mkdir()
            foreign = {
                "hooks": {
                    "PreToolUse": [
                        {
                            "matcher": "Bash",
                            "hooks": [
                                {
                                    "type": "command",
                                    "command": "node /foreign/wrapper.js",
                                }
                            ],
                        }
                    ]
                }
            }
            (home / ".codex" / "hooks.json").write_text(json.dumps(foreign), encoding="utf-8")
            status = updater.install_codex_hooks(managed, home, dry_run=False)
            self.assertTrue(status.startswith("merged guards into "), status)
            merged = json.loads((home / ".codex" / "hooks.json").read_text())
            bash_group = next(
                g for g in merged["hooks"]["PreToolUse"] if g.get("matcher") == "Bash"
            )
            commands = [h["command"] for h in bash_group["hooks"]]
            self.assertIn("node /foreign/wrapper.js", commands)
            self.assertIn("lease-punt-guard.mjs", {updater.hook_script_basename(c) for c in commands})

    @staticmethod
    def _plugin_plane_home(home: Path, *, enabled: Optional[str] = "true", cache: bool = True,
                           cache_hooks: Optional[dict[str, Any]] = None) -> Path:
        """Home with a managed copy, a plugin enablement toggle and an installed cache."""
        skill_pack = Path(__file__).resolve().parents[1]
        managed = home / "plugins" / "dpf-platform"
        hooks_dir = managed / "hooks"
        hooks_dir.mkdir(parents=True)
        for guard in {*updater.CODEX_BASH_GUARDS, *updater.CODEX_ASK_GUARDS, *updater.CODEX_WRITE_GUARDS}:
            (hooks_dir / guard).write_text("// stub\n", encoding="utf-8")
        (managed / ".codex-plugin").mkdir()
        (managed / ".codex-plugin" / "plugin.json").write_text(
            json.dumps({"name": "dpf-platform", "version": "0.2.5+codex.test"}), encoding="utf-8"
        )
        (home / ".codex").mkdir()
        if enabled is not None:
            (home / ".codex" / "config.toml").write_text(
                f'[plugins."dpf-platform@personal"]\nenabled = {enabled}\n', encoding="utf-8"
            )
        if cache:
            cached = home / ".codex" / "plugins" / "cache" / "personal" / "dpf-platform" / "0.2.5+codex.test" / "hooks"
            cached.mkdir(parents=True)
            payload = cache_hooks if cache_hooks is not None else json.loads(
                (skill_pack / "hooks" / "hooks.json").read_text(encoding="utf-8")
            )
            (cached / "hooks.json").write_text(json.dumps(payload), encoding="utf-8")
        return managed

    @staticmethod
    def _duplicated_user_hooks(managed: Path) -> dict[str, Any]:
        """Today's ~/.codex/hooks.json: DPF guards plus one foreign hook and one foreign event."""
        payload = updater.merge_codex_hooks_payload({}, managed, dry_run=False)
        bash = next(g for g in payload["hooks"]["PreToolUse"] if g.get("matcher") == "Bash")
        bash["hooks"].append({"type": "command", "command": "node /foreign/wrapper.js"})
        payload["hooks"]["Stop"] = [{"hooks": [{"type": "command", "command": "node /foreign/stop.js"}]}]
        return payload

    def test_prunes_dpf_entries_and_keeps_foreign_hooks_when_the_plugin_cache_carries_hooks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            managed = self._plugin_plane_home(home)
            user_file = home / ".codex" / "hooks.json"
            user_file.write_text(json.dumps(self._duplicated_user_hooks(managed)), encoding="utf-8")

            status = updater.install_codex_hooks(managed, home, dry_run=False)

            self.assertTrue(status.startswith("pruned DPF guards from "), status)
            pruned = json.loads(user_file.read_text(encoding="utf-8"))
            commands = [
                hook["command"]
                for groups in pruned["hooks"].values()
                for group in groups
                for hook in group["hooks"]
            ]
            self.assertEqual(sorted(commands), ["node /foreign/stop.js", "node /foreign/wrapper.js"])
            # Groups left empty by the prune are dropped, not written as empty shells.
            self.assertEqual([g["matcher"] for g in pruned["hooks"]["PreToolUse"]], ["Bash"])
            # Trust is never forged: the updater does not touch Codex's trust state.
            self.assertNotIn("trusted_hash", (home / ".codex" / "config.toml").read_text(encoding="utf-8"))
            # Idempotent: a second bootstrap changes nothing.
            again = updater.install_codex_hooks(managed, home, dry_run=False)
            self.assertEqual(again, status + " (unchanged)")
            self.assertEqual(json.loads(user_file.read_text(encoding="utf-8")), pruned)

    def test_plugin_plane_writes_no_user_hook_file_when_none_exists(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            managed = self._plugin_plane_home(home)
            status = updater.install_codex_hooks(managed, home, dry_run=False)
            self.assertEqual(status, "served by the dpf-platform plugin hooks (no user hook copy)")
            self.assertFalse((home / ".codex" / "hooks.json").exists())

    def test_falls_back_to_merge_when_the_plugin_is_disabled_missing_or_stale(self) -> None:
        stale = {"hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [
            {"type": "command", "command": 'node "${CLAUDE_PLUGIN_ROOT}/hooks/lease-guard.mjs"'}
        ]}]}}
        cases = {
            "disabled": {"enabled": "false"},
            "not configured": {"enabled": None},
            "no cache": {"cache": False},
            "cache missing guards": {"cache_hooks": stale},
        }
        for name, kwargs in cases.items():
            with self.subTest(name), tempfile.TemporaryDirectory() as tmp:
                home = Path(tmp)
                managed = self._plugin_plane_home(home, **kwargs)
                self.assertFalse(updater.codex_plugin_hooks_active(managed, home))
                status = updater.install_codex_hooks(managed, home, dry_run=False)
                self.assertTrue(status.startswith("merged guards into "), status)
                merged = json.loads((home / ".codex" / "hooks.json").read_text(encoding="utf-8"))
                wired = {
                    updater.hook_script_basename(hook["command"])
                    for group in merged["hooks"]["PreToolUse"]
                    for hook in group["hooks"]
                }
                self.assertEqual(
                    wired,
                    {*updater.CODEX_BASH_GUARDS, *updater.CODEX_ASK_GUARDS, *updater.CODEX_WRITE_GUARDS},
                )

    def test_plugin_plane_trust_requires_plugin_hook_trust_not_stale_user_file_trust(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            self._plugin_plane_home(home)
            config = home / ".codex" / "config.toml"
            base = config.read_text(encoding="utf-8")
            config.write_text(
                base + "[hooks.state.'C:\\Users\\op\\.codex\\hooks.json:pre_tool_use:0:0']\n"
                'trusted_hash = "sha256:old"\n',
                encoding="utf-8",
            )
            self.assertTrue(updater.codex_hook_trust_pending(home, codex_present=True, plugin_plane=True))
            config.write_text(
                base + '[hooks.state."dpf-platform@personal:hooks/hooks.json:pre_tool_use:0:0"]\n'
                'trusted_hash = "sha256:new"\n',
                encoding="utf-8",
            )
            self.assertFalse(updater.codex_hook_trust_pending(home, codex_present=True, plugin_plane=True))
            notice = "\n".join(updater.codex_hook_trust_blocking_notice(plugin_plane=True))
            self.assertIn("once", notice)
            self.assertIn("dpf-platform", notice)

    def test_main_exits_2_when_trust_required_and_pending(self) -> None:
        skill_pack = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / ".codex").mkdir()
            with patch.object(updater, "home_dir", return_value=home), patch.object(
                updater, "resolve_codex_binary", return_value="/fake/codex"
            ), patch.object(updater, "copy_skill_pack", return_value=True), patch.object(
                updater, "ensure_codex_marketplace", return_value=True
            ), patch.object(
                updater, "ensure_codex_config", return_value=True
            ), patch.object(
                updater, "install_codex_hooks", return_value="merged"
            ), patch.object(
                updater, "install_grok_plugin", return_value="skipped"
            ), patch.object(
                updater, "install_grok_hooks", return_value="skipped"
            ), patch.dict(os.environ, {}, clear=False):
                os.environ.pop("DPF_REQUIRE_CODEX_HOOK_TRUST", None)
                code = updater.main(
                    [
                        "--skill-pack-path",
                        str(skill_pack),
                        "--skip-codex-cli-install",
                        "--skip-claude-cli-install",
                        "--skip-grok-cli-install",
                        "--require-codex-hook-trust",
                    ]
                )
            self.assertEqual(code, 2)


class ProbeGrokExposedSkillsTest(unittest.TestCase):
    """Grok active-skill exposure adapter, Python-fallback mirror (BI-BCA162CF)."""

    def setUp(self) -> None:
        self.skill_pack = Path(__file__).resolve().parents[1]

    def test_returns_none_when_grok_binary_not_found(self) -> None:
        with patch.object(updater, "resolve_grok_binary", return_value=None):
            self.assertIsNone(updater.probe_grok_exposed_skills(self.skill_pack))

    def test_returns_none_on_nonzero_exit(self) -> None:
        fake_result = unittest.mock.Mock(returncode=1, stdout="")
        with patch.object(updater, "resolve_grok_binary", return_value="/fake/grok"), patch(
            "subprocess.run", return_value=fake_result
        ):
            self.assertIsNone(updater.probe_grok_exposed_skills(self.skill_pack))

    def test_returns_none_on_invalid_json(self) -> None:
        fake_result = unittest.mock.Mock(returncode=0, stdout="not json")
        with patch.object(updater, "resolve_grok_binary", return_value="/fake/grok"), patch(
            "subprocess.run", return_value=fake_result
        ):
            self.assertIsNone(updater.probe_grok_exposed_skills(self.skill_pack))

    def test_exposes_all_dpf_replacements_when_dpf_platform_plugin_active(self) -> None:
        fake_result = unittest.mock.Mock(
            returncode=0, stdout=json.dumps([{"name": updater.PLUGIN_NAME}])
        )
        with patch.object(updater, "resolve_grok_binary", return_value="/fake/grok"), patch(
            "subprocess.run", return_value=fake_result
        ):
            exposed = updater.probe_grok_exposed_skills(self.skill_pack)
        self.assertIsNotNone(exposed)
        for entry in updater.load_process_spine_contract(self.skill_pack):
            self.assertIn(entry["dpfSkill"], exposed)
        self.assertFalse(any(item.startswith("superpowers") for item in exposed))

    def test_exposes_retired_surface_ids_when_competitive_plugin_active(self) -> None:
        fake_result = unittest.mock.Mock(returncode=0, stdout=json.dumps([{"name": "superpowers"}]))
        with patch.object(updater, "resolve_grok_binary", return_value="/fake/grok"), patch(
            "subprocess.run", return_value=fake_result
        ):
            exposed = updater.probe_grok_exposed_skills(self.skill_pack)
        self.assertIn("brainstorming", exposed)
        self.assertIn("superpowers:brainstorming", exposed)
        self.assertNotIn("dpf-brainstorming", exposed)

    def test_honors_explicit_enabled_false_without_requiring_the_field(self) -> None:
        fake_result = unittest.mock.Mock(
            returncode=0, stdout=json.dumps([{"name": updater.PLUGIN_NAME, "enabled": False}])
        )
        with patch.object(updater, "resolve_grok_binary", return_value="/fake/grok"), patch(
            "subprocess.run", return_value=fake_result
        ):
            exposed = updater.probe_grok_exposed_skills(self.skill_pack)
        self.assertEqual(exposed, [])

    def test_main_prefers_explicit_env_evidence_over_the_grok_probe(self) -> None:
        # exposed_process_spine_skills_from_env() must win when the operator/CI
        # already set an explicit evidence channel; the live probe is only a
        # fallback for when nothing else answered the question.
        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(
                os.environ,
                {
                    "DPF_AGENT_TOOLCHAIN_HOME": tmp,
                    "DPF_PROCESS_SPINE_EXPOSED_SKILLS_JSON": json.dumps(["dpf-brainstorming"]),
                },
                clear=False,
            ), patch.object(updater, "probe_grok_exposed_skills") as mock_probe:
                code = updater.main(
                    [
                        "--skill-pack-path",
                        str(self.skill_pack),
                        "--skip-codex-cli-install",
                        "--skip-claude-cli-install",
                        "--skip-grok-cli-install",
                    ]
                )
            self.assertEqual(code, 0)
            mock_probe.assert_not_called()

    def test_main_never_uses_grok_evidence_for_multi_client_session_health(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            clean_env = {
                key: value
                for key, value in os.environ.items()
                if not key.startswith("DPF_PROCESS_SPINE_EXPOSED_SKILLS")
            }
            clean_env["DPF_AGENT_TOOLCHAIN_HOME"] = tmp
            with patch.dict(os.environ, clean_env, clear=True), patch.object(
                updater, "probe_grok_exposed_skills"
            ) as mock_probe:
                code = updater.main(
                    [
                        "--skill-pack-path",
                        str(self.skill_pack),
                        "--skip-codex-cli-install",
                        "--skip-claude-cli-install",
                        "--skip-grok-cli-install",
                    ]
                )
            self.assertEqual(code, 0)
            mock_probe.assert_not_called()


class ClaudeMcpConfigSchemeAwarenessTest(unittest.TestCase):
    """The bearer header and OAuth are mutually exclusive; the scheme decides.

    BI-FA2C46D7, mirroring mcpClientBearerHeaderRequired() in
    packages/integration-shared/src/mcp-client-credential-policy.ts (BI-46B636B0).

    Both directions are pinned deliberately. Dropping the header on http strands
    the install with no credential at all - that is what PR #5416 did. Keeping it
    on https disables the OAuth fallback and silently prevents the self-renewing
    path from engaging. Neither failure announces itself at write time, so the
    test is the thing that catches them.
    """

    def _write(self, url: str) -> dict:
        with tempfile.TemporaryDirectory() as tmp:
            pack = Path(tmp)
            updater.ensure_claude_repo_mcp_config(pack, url, dry_run=False)
            return json.loads((pack / "claude.mcp.json").read_text())

    def test_http_endpoint_keeps_the_bearer_header(self) -> None:
        server = self._write("http://127.0.0.1:3000/api/mcp/v1")["mcpServers"]["dpf"]
        self.assertIn("headers", server, "http has no OAuth path; the header is the only credential")
        self.assertEqual(
            server["headers"]["Authorization"], "Bearer ${DPF_MCP_BEARER_TOKEN:-}"
        )
        self.assertNotIn("oauth", server, "OAuth never runs over http; a pin there is noise")

    def test_https_endpoint_drops_the_bearer_header(self) -> None:
        server = self._write("https://localhost:3000/api/mcp/v1")["mcpServers"]["dpf"]
        self.assertNotIn("headers", server, "a pinned header disables the client's OAuth fallback")
        # BI-3D2FD68C: without the pin the consent grants only the advertised
        # read scope, so the OAuth path would be read-only for good.
        self.assertEqual(server["oauth"], {"scopes": "dpf.read dpf.work dpf.build"})
        self.assertEqual(server["oauth"]["scopes"], updater.MCP_CLIENT_OAUTH_SCOPE_PIN)

    def test_unparseable_endpoint_fails_safe_by_keeping_the_header(self) -> None:
        self.assertTrue(updater.mcp_client_bearer_header_required("not a url"))

    def test_predicate_matches_the_typescript_rule(self) -> None:
        for endpoint, required in [
            ("https://localhost:3000/api/mcp/v1", False),
            ("http://127.0.0.1:3000/api/mcp/v1", True),
            ("http://localhost:3000/api/mcp/v1", True),
        ]:
            with self.subTest(endpoint=endpoint):
                self.assertEqual(updater.mcp_client_bearer_header_required(endpoint), required)

    def test_checked_in_descriptor_matches_the_generator(self) -> None:
        """An edit to the JSON alone is reverted by the next bootstrap run."""
        repo_descriptor = Path(__file__).resolve().parents[1] / "claude.mcp.json"
        with tempfile.TemporaryDirectory() as tmp:
            pack = Path(tmp)
            updater.ensure_claude_repo_mcp_config(
                pack, updater.DEFAULT_MCP_URL, dry_run=False
            )
            generated = (pack / "claude.mcp.json").read_text()
        self.assertEqual(generated, repo_descriptor.read_text())


class OnePluginOwnedConnectorTest(unittest.TestCase):
    """BI-5201141C (design 12.4.4): the plugin descriptor is THE dpf connector.

    Claude Code matches a plugin server against configured servers by endpoint,
    so a descriptor whose default differs from the install's canonical origin
    loads beside any other connector instead of replacing it. Every shipped
    descriptor is therefore URL-only on the canonical loopback https origin,
    authenticates by OAuth (no bearer header), and Claude keeps its scope pin.
    Grok names bearer_token_file (design 12.4.7). It does not use a pasted env var.
    """

    PACK = Path(__file__).resolve().parents[1]

    def _read(self, name: str) -> dict:
        return json.loads((self.PACK / name).read_text())

    def test_default_endpoint_is_the_canonical_loopback_https_origin(self) -> None:
        self.assertEqual(updater.DEFAULT_MCP_URL, "https://localhost/api/mcp/v1")

    def test_claude_descriptor_is_url_only_https_with_the_scope_pin(self) -> None:
        server = self._read("claude.mcp.json")["mcpServers"]["dpf"]
        self.assertEqual(server["url"], "${DPF_CLAUDE_MCP_URL:-https://localhost/api/mcp/v1?tier=full}")
        self.assertNotIn("headers", server)
        self.assertEqual(server["oauth"], {"scopes": updater.MCP_CLIENT_OAUTH_SCOPE_PIN})

    def test_antigravity_descriptor_is_url_only_https(self) -> None:
        server = self._read("antigravity.mcp.json")["mcpServers"]["dpf"]
        self.assertEqual(server["url"], "${DPF_MCP_URL:-https://localhost/api/mcp/v1}")
        self.assertNotIn("headers", server)

    def test_checked_in_antigravity_descriptor_matches_the_generator(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pack = Path(tmp)
            updater.ensure_antigravity_plugin_descriptor(pack, updater.DEFAULT_MCP_URL, dry_run=False)
            generated = (pack / "antigravity.mcp.json").read_text()
        self.assertEqual(generated, (self.PACK / "antigravity.mcp.json").read_text())

    def test_antigravity_descriptor_keeps_the_header_only_where_oauth_cannot_run(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pack = Path(tmp)
            updater.ensure_antigravity_plugin_descriptor(pack, "http://127.0.0.1:3000/api/mcp/v1", dry_run=False)
            server = json.loads((pack / "antigravity.mcp.json").read_text())["mcpServers"]["dpf"]
        self.assertEqual(server["headers"]["Authorization"], "Bearer ${DPF_MCP_BEARER_TOKEN:-}")

    def test_grok_descriptor_names_the_refreshed_bearer_file(self) -> None:
        server = self._read("grok.mcp.json")["mcp_servers"]["dpf"]
        self.assertEqual(server["bearer_token_file"], "~/.grok/dpf-mcp-token")
        self.assertNotIn("bearer_token_env_var", server)




class OAuthDefaultTest(unittest.TestCase):
    @NEEDS_ANY_TOML
    def test_explicit_portal_origin_keeps_the_canonical_mcp_path(self):
        for endpoint in ("https://localhost", "https://localhost/", "http://127.0.0.1:3000?tenant=demo"):
            with self.subTest(endpoint=endpoint), tempfile.TemporaryDirectory() as tmp:
                home = Path(tmp)
                path = updater.codex_config_path(home)
                path.parent.mkdir(parents=True)
                path.write_text('[mcp_servers.dpf]\nurl="https://localhost/api/mcp/v1?tier=full"\nstartup_timeout_sec=45\n')
                updater.ensure_codex_config(home, endpoint, False)
                value = updater.existing_codex_mcp_endpoint(path.read_text())
                self.assertEqual(updater.urlsplit(value).path, "/api/mcp/v1")
                self.assertIn("startup_timeout_sec=45", path.read_text())
                if "tenant=demo" in endpoint:
                    self.assertIn("tenant=demo", value)

    @NEEDS_ANY_TOML
    def test_explicit_proxy_endpoint_preserves_path_and_query(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            updater.ensure_codex_config(home, "https://proxy.example/tenant/mcp/?tenant=demo&empty=", False)
            self.assertEqual(updater.existing_codex_mcp_endpoint(updater.codex_config_path(home).read_text()),
                             "https://proxy.example/tenant/mcp/?tenant=demo&empty=&tier=full")

    def test_unsafe_explicit_endpoint_refuses_before_any_host_write(self):
        for endpoint in ("not-an-endpoint", "ftp://localhost", "https:localhost", "https:///localhost", "https://localhost\\evil",
                         "https://localhost:invalid", "https://u:p@example.test", "https://localhost?api_key=synthetic-secret"):
            with self.subTest(endpoint=endpoint), tempfile.TemporaryDirectory() as tmp:
                home = Path(tmp)
                path = updater.codex_config_path(home)
                path.parent.mkdir(parents=True)
                original = '[mcp_servers.dpf]\nurl="https://localhost/api/mcp/v1"\n'
                path.write_text(original)
                with patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}), patch("builtins.print") as output, \
                        patch.object(updater, "resolve_codex_binary", return_value=None):
                    with self.assertRaisesRegex(ValueError, "MCP endpoint"):
                        updater.main(["--mcp-url", endpoint, "--codex-only", "--skip-codex-cli-install",
                                      "--skip-grok-cli-install", "--skip-antigravity-cli-install"])
                output.assert_not_called()
                self.assertEqual(path.read_text(), original)
                self.assertFalse(updater.codex_managed_plugin_path(home).exists())

    def test_saved_endpoint_read_mode_does_not_echo_query_credentials(self):
        for key in ("access_token", "api_key", "API-Key", "client_secret"):
            with self.subTest(key=key), tempfile.TemporaryDirectory() as tmp:
                home = Path(tmp)
                path = updater.codex_config_path(home)
                path.parent.mkdir(parents=True)
                original = f'[mcp_servers.dpf]\nurl="https://example.test/api/mcp/v1?{key}=synthetic-secret&tier=full"\n'
                path.write_text(original)
                with patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}), patch("builtins.print") as output:
                    with self.assertRaisesRegex(ValueError, "explicit.*endpoint"):
                        updater.main(["--print-existing-codex-mcp-url"])
                output.assert_not_called()
                self.assertEqual(path.read_text(), original)

    def test_saved_endpoint_reader_refuses_credentials_and_non_urls(self):
        for endpoint in ("not an endpoint", "https://u:p@example.test/api/mcp/v1"):
            with self.subTest(endpoint=endpoint):
                with self.assertRaisesRegex(ValueError, "explicit.*endpoint"):
                    updater.existing_codex_mcp_endpoint(f'[mcp_servers.dpf]\nurl="{endpoint}"\n')

    def test_saved_endpoint_read_mode_refuses_unreadable_url_without_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            path = updater.codex_config_path(home)
            path.parent.mkdir(parents=True)
            original = '[mcp_servers.dpf]\nurl="""https://operator.example/api/mcp/v1"""\n'
            path.write_text(original)
            with patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}), patch("builtins.print") as output:
                with self.assertRaisesRegex(ValueError, "explicit.*endpoint"):
                    updater.main(["--print-existing-codex-mcp-url"])
            output.assert_not_called()
            self.assertEqual(path.read_text(), original)
            self.assertFalse(updater.codex_managed_plugin_path(home).exists())

    def test_saved_endpoint_read_mode_changes_nothing(self):
        for existing in (None, "http://127.0.0.1:3000/api/mcp/v1?tier=full", "https://example.test/api/mcp/v1?tenant=demo&tier=full"):
            with self.subTest(existing=existing), tempfile.TemporaryDirectory() as tmp:
                home = Path(tmp)
                path = updater.codex_config_path(home)
                original = f'[mcp_servers.dpf]\nurl="{existing}"\n' if existing else None
                if original:
                    path.parent.mkdir(parents=True)
                    path.write_text(original)
                with patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}), patch("builtins.print") as output:
                    self.assertEqual(updater.main(["--print-existing-codex-mcp-url"]), 0)
                output.assert_called_once_with(existing or "")
                self.assertFalse(updater.codex_managed_plugin_path(home).exists())
                self.assertEqual(path.read_text() if path.exists() else None, original)

    @NEEDS_ANY_TOML
    def test_codex_unreadable_saved_endpoint_requires_explicit_repair(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            path = updater.codex_config_path(home)
            path.parent.mkdir(parents=True)
            original = '[mcp_servers.dpf]\nurl="""https://operator.example/api/mcp/v1"""\n'
            path.write_text(original)
            with self.assertRaisesRegex(ValueError, "explicit.*endpoint"):
                updater.ensure_codex_config(home, None, False)
            self.assertEqual(path.read_text(), original)
            updater.ensure_codex_config(home, "https://repair.example/api/mcp/v1", False)
            self.assertIn('url = "https://repair.example/api/mcp/v1?tier=full"', path.read_text())

    @NEEDS_STDLIB_TOML
    def test_main_distinguishes_implicit_environment_and_cli_endpoints(self):
        original = "http://127.0.0.1:3000/api/mcp/v1?tier=full"
        environment = "https://environment.example/api/mcp/v1"
        explicit = "http://127.0.0.1:3001/api/mcp/v1"
        for named_env, cli, expected in (("", [], original),
                                        (environment, [], environment + "?tier=full"),
                                        (environment, ["--mcp-url", explicit], explicit + "?tier=full")):
            with self.subTest(environment=named_env, cli=cli), tempfile.TemporaryDirectory() as tmp:
                home = Path(tmp)
                path = updater.codex_config_path(home)
                path.parent.mkdir(parents=True)
                path.write_text(f'[mcp_servers.dpf]\nurl="{original}"\nstartup_timeout_sec=45\n')
                with patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp, "DPF_MCP_URL": named_env}), \
                        patch.object(updater, "resolve_codex_binary", return_value=None):
                    code = updater.main(["--codex-only", "--skip-codex-cli-install",
                                         "--skip-grok-cli-install", "--skip-antigravity-cli-install", *cli])
                self.assertEqual(code, 0)
                self.assertIn(f'url = "{expected}"', path.read_text())
                self.assertIn("startup_timeout_sec=45", path.read_text())

    @NEEDS_ANY_TOML
    def test_codex_implicit_convergence_preserves_existing_endpoint(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            path = updater.codex_config_path(home)
            path.parent.mkdir(parents=True)
            path.write_text('[mcp_servers."dpf"]\nurl="http://127.0.0.1:3000/api/mcp/v1?tier=full"\nstartup_timeout_sec=45\n')
            updater.ensure_codex_config(home, None, False)
            first = path.read_text()
            self.assertIn('url = "http://127.0.0.1:3000/api/mcp/v1?tier=full"', first)
            self.assertIn("startup_timeout_sec=45", first)
            self.assertNotIn("bearer_token_env_var", first)
            updater.ensure_codex_config(home, None, False)
            self.assertEqual(first, path.read_text())

    @NEEDS_ANY_TOML
    def test_codex_new_connection_keeps_https_default(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            updater.ensure_codex_config(home, None, False)
            self.assertIn('url = "https://localhost/api/mcp/v1?tier=full"', updater.codex_config_path(home).read_text())

    @NEEDS_ANY_TOML
    def test_codex_explicit_endpoint_replaces_existing_endpoint(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            path = updater.codex_config_path(home)
            path.parent.mkdir(parents=True)
            path.write_text('[mcp_servers.dpf]\nurl="http://127.0.0.1:3000/api/mcp/v1"\n')
            updater.ensure_codex_config(home, "https://explicit.example/api/mcp/v1", False)
            self.assertIn('url = "https://explicit.example/api/mcp/v1?tier=full"', path.read_text())

    def test_policy_agrees_with_shared_fixtures(self):
        cases = json.loads(Path(__file__).with_name("mcp-credential-policy-cases.json").read_text())
        for case in cases:
            with self.subTest(case=case):
                self.assertEqual(updater.mcp_client_bearer_header_required(case["endpoint"], case["client"], case["mode"]), case["required"])

    @NEEDS_ANY_TOML
    def test_codex_updater_preserves_oauth_and_user_settings(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            path = updater.codex_config_path(home)
            path.parent.mkdir(parents=True)
            path.write_text('[mcp_servers.dpf]\nurl="http://127.0.0.1:3000/api/mcp/v1"\nbearer_token_env_var="DPF_MCP_BEARER_TOKEN"\nstartup_timeout_sec=45\n[mcp_servers.other]\nurl="https://other.example/mcp"\n')
            updater.ensure_codex_config(home, "http://127.0.0.1:3000/api/mcp/v1", False)
            first = path.read_text()
            self.assertNotIn("bearer_token_env_var", first)
            self.assertIn("startup_timeout_sec=45", first)
            self.assertIn("https://other.example/mcp", first)
            updater.ensure_codex_config(home, "http://127.0.0.1:3000/api/mcp/v1", False)
            self.assertEqual(first, path.read_text())

class WrapperEndpointParityTest(unittest.TestCase):
    """BI-772023BC: the shell and PowerShell wrappers are twins of the Python
    updater. The default endpoint and auth mode have one source, the Python
    updater (DEFAULT_MCP_URL, DPF_MCP_URL, DPF_MCP_AUTH_MODE); a wrapper only
    forwards an endpoint the operator named. The .ps1 is parsed as text so the
    check runs without pwsh."""

    SCRIPTS = Path(__file__).resolve().parent
    URL_LITERAL = re.compile(r"""https?://[^\s"'$]+/api/mcp""")

    def wrappers(self):
        repo = Path(__file__).resolve().parents[3]
        found = {
            "pack.ps1": self.SCRIPTS / "update-agent-toolchain.ps1",
            "pack.sh": self.SCRIPTS / "update-agent-toolchain.sh",
        }
        repo_ps1 = repo / "scripts/update-dpf-agent-toolchain.ps1"
        if repo_ps1.exists():
            found["repo.ps1"] = repo_ps1
        return {name: path.read_text() for name, path in found.items()}

    def test_wrappers_hard_code_no_endpoint_or_auth_mode(self):
        for name, text in self.wrappers().items():
            with self.subTest(wrapper=name):
                self.assertIsNone(self.URL_LITERAL.search(text), "hard-coded MCP endpoint")
                self.assertNotIn("--auth-mode", text)
                self.assertNotIn(updater.TOKEN_ENV_VAR, text)

    def test_ps1_forwards_endpoint_only_when_named(self):
        text = self.wrappers()["pack.ps1"]
        self.assertRegex(text, r'\[string\]\$McpUrl\s*=\s*""')
        self.assertRegex(text, r'if \(\$McpUrl\) \{ \$argsList \+= @\("--mcp-url", \$McpUrl\) \}')
        self.assertNotRegex(text, r'"--mcp-url", \$McpUrl\s*\n\s*\)')

    def test_sh_forwards_no_default_endpoint(self):
        code = [line for line in self.wrappers()["pack.sh"].splitlines() if not line.lstrip().startswith("#")]
        self.assertNotIn("--mcp-url", "\n".join(code))

    # The bootstrap twins need a concrete endpoint for their probes and the
    # plan bridge. When the operator names none they read the updater's own
    # DEFAULT_MCP_URL line, so there is still one home for the default.
    SH_DEFAULT_READ = """sed -n 's/^DEFAULT_MCP_URL = "\\(.*\\)"$/\\1/p'"""
    PS1_DEFAULT_READ = """'^DEFAULT_MCP_URL = "(.*)"$'"""

    def bootstraps(self):
        repo = Path(__file__).resolve().parents[3]
        sh = repo / "scripts/dpf-bootstrap-agent-toolchain.sh"
        ps1 = repo / "scripts/dpf-bootstrap-agent-toolchain.ps1"
        if not sh.exists():
            self.skipTest("Repository bootstraps are not shipped in standalone packs")
        return sh.read_text(), ps1.read_text()

    def test_bootstraps_hard_code_no_endpoint(self):
        for name, text in zip(("bootstrap.sh", "bootstrap.ps1"), self.bootstraps()):
            with self.subTest(bootstrap=name):
                self.assertIsNone(self.URL_LITERAL.search(text), "hard-coded MCP endpoint")

    def test_bootstraps_fall_back_to_the_updater_default(self):
        sh, ps1 = self.bootstraps()
        self.assertIn(self.SH_DEFAULT_READ, sh)
        self.assertIn(self.PS1_DEFAULT_READ, ps1)
        source = self.SCRIPTS / "update_agent_toolchain.py"
        read = subprocess.run(["sh", "-c", self.SH_DEFAULT_READ + ' "$1"', "sh", str(source)],
                              capture_output=True, text=True, check=True)
        self.assertEqual(read.stdout.strip(), updater.DEFAULT_MCP_URL)
        match = [m.group(1) for m in map(re.compile(self.PS1_DEFAULT_READ.strip("'")).match, source.read_text().splitlines()) if m]
        self.assertEqual(match, [updater.DEFAULT_MCP_URL])

    def test_bootstraps_forward_only_the_named_endpoint_to_the_updater(self):
        sh, ps1 = self.bootstraps()
        self.assertNotIn('--mcp-url "$MCP_ENDPOINT"', sh)
        self.assertIn('--mcp-url "$MCP_ENDPOINT_NAMED"', sh)
        self.assertNotRegex(ps1, r"-McpUrl \$McpEndpoint\b(?!Named)")
        self.assertIn("-McpUrl $McpEndpointNamed", ps1)
        # A named non-https endpoint reaches the clients only through
        # --mcp-url; it is never written to the env file or launchd that
        # Claude's OAuth connector reads (BI-8FD7C0C9).
        self.assertNotIn('dpf_launchd_setenv DPF_MCP_URL "$MCP_ENDPOINT"', sh)
        self.assertNotIn('dpf_set_client_env_export DPF_MCP_URL "$MCP_ENDPOINT"', sh)

    def test_python_default_is_canonical_https_oauth(self):
        self.assertEqual(updater.DEFAULT_MCP_URL, "https://localhost/api/mcp/v1")
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("DPF_MCP_AUTH_MODE", None)
            self.assertFalse(updater.mcp_client_bearer_header_required(updater.DEFAULT_MCP_URL))


@NEEDS_STDLIB_TOML
class CodexRegistrationConvergenceTest(unittest.TestCase):
    def fixture(self, home, canonical=True, legacy=True):
        config = updater.codex_config_path(home)
        config.parent.mkdir(parents=True)
        config.write_text(
            f'[plugins."dpf-platform@personal"]\nenabled = {str(canonical).lower()}\ncustom = "keep"\n'
            f'[plugins."dpf-platform@dpf-platform-local"]\nenabled = {str(legacy).lower()}\n'
            '[plugins."other@personal"]\nenabled = true\n'
            '[hooks.state."dpf-platform@personal:hooks/hooks.json:hash"]\ntrusted = true\n',
            encoding="utf-8",
        )
        cache = home / ".codex/plugins/cache/dpf-platform-local/dpf-platform/version"
        cache.mkdir(parents=True)
        (cache / "preserved.txt").write_text("operator cache", encoding="utf-8")
        managed = updater.codex_managed_plugin_path(home)
        managed.mkdir(parents=True)
        calls = []

        def run(command, **kwargs):
            calls.append(command)
            if command[1:3] == ["plugin", "add"]:
                return unittest.mock.Mock(returncode=0, stdout=json.dumps({"installedPath": str(managed)}))
            text = config.read_text(encoding="utf-8")
            return unittest.mock.Mock(returncode=0, stdout=json.dumps({"installed": [
                {"pluginId": plugin_id, "name": "dpf-platform", "installed": True,
                 "enabled": updater.toml_table_enabled(text, f"plugins.{plugin_id}") is not False}
                for plugin_id in ["dpf-platform@personal", "dpf-platform@dpf-platform-local"]
                if "--marketplace" not in command or plugin_id.endswith("@personal")
            ]}))
        return config, cache, run, calls

    def install(self, home, run, dry_run=False):
        with patch.object(updater, "resolve_codex_binary", return_value="/fake/codex"), \
                patch.object(updater, "codex_content_version", return_value="verified"), \
                patch("subprocess.run", side_effect=run):
            return updater.install_codex_plugin(home, dry_run)

    def test_verified_replacement_disables_only_known_duplicate_and_converges(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config, cache, run, calls = self.fixture(home)
            self.assertNotIn("failed", self.install(home, run))
            once = config.read_text(encoding="utf-8")
            self.assertIs(updater.toml_table_enabled(once, "plugins.dpf-platform@dpf-platform-local"), False)
            self.assertIn('custom = "keep"', once)
            self.assertIn('trusted = true', once)
            self.assertIs(updater.toml_table_enabled(once, "plugins.other@personal"), True)
            self.assertTrue((cache / "preserved.txt").is_file())
            self.assertNotIn("failed", self.install(home, run))
            self.assertEqual(config.read_text(encoding="utf-8"), once)
            self.assertFalse(any("remove" in command for command in calls))

    def test_failed_install_leaves_legacy_usable(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config, _, _, _ = self.fixture(home)
            before = config.read_text(encoding="utf-8")
            status = self.install(home, lambda *a, **k: unittest.mock.Mock(returncode=1, stdout=""))
            self.assertIn("failed", status)
            self.assertEqual(config.read_text(encoding="utf-8"), before)

    def test_failed_cleanup_readback_restores_legacy_registration(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config, _, native, _ = self.fixture(home)
            lists = 0
            def run(command, **kwargs):
                nonlocal lists
                if command[1:3] == ["plugin", "list"]:
                    lists += 1
                    if lists == 2:
                        return unittest.mock.Mock(returncode=1, stdout="")
                return native(command, **kwargs)
            self.assertIn("failed", self.install(home, run))
            self.assertIs(updater.toml_table_enabled(config.read_text(), "plugins.dpf-platform@dpf-platform-local"), True)

    def test_explicitly_disabled_canonical_keeps_operator_choice_and_legacy(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config, _, native, _ = self.fixture(home, canonical=False)
            status = self.install(home, native)
            self.assertIn("disabled", status)
            self.assertNotIn("failed", status)
            self.assertIs(updater.toml_table_enabled(config.read_text(), "plugins.dpf-platform@personal"), False)
            self.assertIs(updater.toml_table_enabled(config.read_text(), "plugins.dpf-platform@dpf-platform-local"), True)

    def test_dry_run_changes_nothing_and_invokes_no_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config, _, native, calls = self.fixture(home)
            before = config.read_text()
            self.assertIn("dry-run", self.install(home, native, dry_run=True))
            self.assertEqual(config.read_text(), before)
            self.assertEqual(calls, [])

    def test_failed_native_add_cannot_enable_an_operator_disabled_plugin(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config, _, _, _ = self.fixture(home, canonical=False)
            def run(command, **kwargs):
                config.write_text(updater.set_codex_plugin_enabled(
                    config.read_text(), updater.CODEX_PLUGIN_ID, True))
                return unittest.mock.Mock(returncode=1, stdout="")
            self.assertIn("failed", self.install(home, run))
            self.assertIs(updater.toml_table_enabled(config.read_text(), "plugins.dpf-platform@personal"), False)
            self.assertIs(updater.toml_table_enabled(config.read_text(), "plugins.dpf-platform@dpf-platform-local"), True)

    def test_direct_install_inherits_disabled_legacy_preference(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config, _, native, _ = self.fixture(home)
            config.write_text('[plugins."dpf-platform@dpf-platform-local"]\nenabled = false\n')
            self.assertIn("disabled", self.install(home, native))
            self.assertIs(updater.toml_table_enabled(config.read_text(), "plugins.dpf-platform@personal"), False)

    def test_cache_mismatch_preserves_active_legacy_and_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config, cache, native, _ = self.fixture(home)
            with patch.object(updater, "resolve_codex_binary", return_value="/fake/codex"), \
                    patch.object(updater, "codex_content_version", side_effect=["stale", "current"]), \
                    patch("subprocess.run", side_effect=native):
                status = updater.install_codex_plugin(home, False)
            self.assertIn("cache does not match", status)
            self.assertIs(updater.toml_table_enabled(config.read_text(), "plugins.dpf-platform@dpf-platform-local"), True)
            self.assertTrue((cache / "preserved.txt").is_file())

    def test_repository_bootstraps_refresh_plugins_before_computing_config_plan(self):
        repo = Path(__file__).resolve().parents[3]
        if not (repo / "scripts/dpf-bootstrap-agent-toolchain.sh").exists():
            self.skipTest("Repository adapters are not shipped in standalone packs")
        # Ordering is the invariant: the plan must observe migrated preferences,
        # not overwrite a legacy disabled choice before the updater reads it.
        sh = (repo / "scripts/dpf-bootstrap-agent-toolchain.sh").read_text()
        ps = (repo / "scripts/dpf-bootstrap-agent-toolchain.ps1").read_text()
        self.assertLess(sh.index('bash "$PLUGIN_UPDATER"'), sh.index('if ! pnpm "${bridge_args[@]}"'))
        self.assertLess(ps.index('& $PluginUpdater'), ps.index('$planJson = & pnpm'))
        self.assertIn('--codex-plugin-only', sh[:sh.index('# --- Compute plan via Node bridge')])
        self.assertIn('-CodexPluginOnly', ps[:ps.index('# --- Compute plan via Node bridge')])

    def test_shell_bootstrap_refresh_propagates_failure_and_dry_run(self):
        source = Path(__file__).resolve().parents[3] / "scripts/dpf-bootstrap-agent-toolchain.sh"
        if not source.exists():
            self.skipTest("Repository adapter is not shipped in standalone packs")
        text = source.read_text()
        block = text[text.index('# Refresh native plugin registrations'):text.index('# --- Compute plan via Node bridge')]
        with tempfile.TemporaryDirectory() as tmp:
            stub = Path(tmp) / "packages/dpf-skill-pack/scripts/update-agent-toolchain.sh"
            stub.parent.mkdir(parents=True)
            stub.write_text('printf "%s\\n" "$@"\nexit "$DPF_TEST_EXIT"\n')
            for exit_code, named in ((0, "https://example.invalid/api/mcp/v1"), (7, "https://example.invalid/api/mcp/v1"), (0, "")):
                result = subprocess.run(
                    [updater.shutil.which("bash") or "bash", "-c", 'fail() { printf "%s\\n" "$1"; }\n' + block + '\nprintf "PLAN_REACHED\\n"'],
                    env={**os.environ, "REPO_ROOT": Path(tmp).as_posix(), "MCP_ENDPOINT": "https://localhost/api/mcp/v1",
                         "MCP_ENDPOINT_NAMED": named, "DRY_RUN": "1", "DPF_TEST_EXIT": str(exit_code)},
                    capture_output=True, text=True,
                )
                lines = result.stdout.splitlines()
                self.assertIn("--dry-run", lines, result.stderr)
                self.assertIn("--codex-plugin-only", lines)
                # Only an endpoint the operator named reaches the updater.
                if named:
                    self.assertIn(named, lines)
                else:
                    self.assertNotIn("--mcp-url", lines)
                self.assertEqual(result.returncode, 0 if exit_code == 0 else 1)
                self.assertEqual("PLAN_REACHED" in lines, exit_code == 0)

    def test_shell_bootstrap_does_not_report_saved_permissions_as_an_installed_cli(self):
        source = Path(__file__).resolve().parents[3] / "scripts/dpf-bootstrap-agent-toolchain.sh"
        if not source.exists():
            self.skipTest("Repository adapter is not shipped in standalone packs")
        text = source.read_text(encoding="utf-8")
        block = text[text.index("CLAUDE_PRESENT=0"):text.index('if [ -n "${DPF_MCP_BEARER_TOKEN:-}" ]; then')]
        with tempfile.TemporaryDirectory() as tmp:
            config = Path(tmp) / "config.toml"
            config.write_text('[projects."source"]\ntrust_level = "trusted"\n', encoding="utf-8")
            for binary, expected in (("", "0"), ("/native/codex", "1")):
                setup = 'maybe_install_agy() { :; }; resolve_claude_bin() { :; }; resolve_grok_bin() { :; }; resolve_agy_bin() { :; }; resolve_codex_bin() { printf "%s" "$DPF_TEST_CODEX_BIN"; };\n'
                result = subprocess.run([updater.shutil.which("bash") or "bash", "-c", setup + block + '\nprintf "%s" "$CODEX_PRESENT"'],
                    env={**os.environ, "CODEX_CONFIG_PATH": config.as_posix(), "DPF_TEST_CODEX_BIN": binary},
                    capture_output=True, text=True, check=True)
                self.assertEqual(result.stdout, expected, "Saved permissions cannot prove an installed Codex CLI")

    def test_registration_only_mode_does_not_write_connectors_or_other_clients(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config, _, native, _ = self.fixture(home)
            connector = '[mcp_servers.dpf]\nurl = "https://example.invalid/operator-choice"\ncustom = "retain"\n'
            config.write_text(config.read_text() + connector)
            with patch.dict(os.environ, {"DPF_AGENT_TOOLCHAIN_HOME": tmp}), \
                    patch.object(updater, "resolve_codex_binary", return_value="/fake/codex"), \
                    patch("subprocess.run", side_effect=native):
                code = updater.main(["--codex-plugin-only"])
            self.assertEqual(code, 0)
            self.assertIn(connector, config.read_text())
            self.assertIs(updater.toml_table_enabled(config.read_text(), "plugins.dpf-platform@dpf-platform-local"), False)
            for path in (home / ".claude", home / ".grok", home / ".gemini", updater.shared_managed_plugin_path(home)):
                self.assertFalse(path.exists(), str(path))

    def test_unknown_enabled_dpf_source_is_reported_without_retiring_known_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config, _, native, _ = self.fixture(home)
            def run(command, **kwargs):
                result = native(command, **kwargs)
                if command[1:3] == ["plugin", "list"]:
                    data = json.loads(result.stdout)
                    data["installed"].append({"pluginId": "dpf-platform@custom", "name": "dpf-platform", "installed": True, "enabled": True})
                    result.stdout = json.dumps(data)
                return result
            self.assertIn("failed", self.install(home, run))
            self.assertIs(updater.toml_table_enabled(config.read_text(), "plugins.dpf-platform@dpf-platform-local"), True)

    def test_config_migration_preserves_disabled_legacy_choice_and_plugin_options(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            config, _, _, _ = self.fixture(home)
            config.write_text('[plugins."dpf-platform@dpf-platform-local"]\nenabled = false\n')
            updater.ensure_codex_config(home, updater.DEFAULT_MCP_URL, False)
            self.assertIs(updater.toml_table_enabled(config.read_text(), "plugins.dpf-platform@personal"), False)
            config.write_text('[plugins."dpf-platform@personal"]\nenabled = false\ncustom = "keep"\n')
            updater.ensure_codex_config(home, updater.DEFAULT_MCP_URL, False)
            self.assertIn('custom = "keep"', config.read_text())

    def test_brand_asset_is_packaged_and_survives_standalone_copy(self):
        source = Path(__file__).resolve().parents[1]
        manifest = updater.read_json(source / ".codex-plugin/plugin.json", {})
        logo = manifest["interface"]["logo"]
        self.assertTrue(logo.startswith("./assets/"))
        self.assertTrue((source / logo).is_file())
        platform_logo = source.parents[1] / "apps/web/public/logos/open-digital-product-factory-logo.svg"
        if platform_logo.is_file():
            self.assertEqual((source / logo).read_bytes(), platform_logo.read_bytes())
        with tempfile.TemporaryDirectory() as tmp:
            copied = Path(tmp) / "standalone"
            updater.copy_skill_pack(source, copied, False)
            self.assertEqual((copied / logo).read_bytes(), (source / logo).read_bytes())
            version = updater.codex_content_version(copied)
            (copied / logo).write_text("changed brand asset", encoding="utf-8")
            self.assertNotEqual(updater.codex_content_version(copied), version)



class CodexProjectConfigTest(unittest.TestCase):
    def test_refusal_is_reported_not_raised(self):
        # BI-CEDE5B55: on python3 3.9 without tomli the step refuses; the
        # updater must report that and keep converging the other clients.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / ".codex" / "config.toml"
            config.parent.mkdir()
            original = '[mcp_servers.dpf]\nurl="http://127.0.0.1:3000/api/mcp/v1"\n'
            config.write_text(original)
            refusal = ValueError("Project Codex TOML requires Python 3.11+ or tomli; configuration unchanged")
            with patch.object(updater, "ensure_codex_project_config", side_effect=refusal):
                status = updater.converge_codex_project_config(root, "https://localhost/api/mcp/v1", False)
            self.assertTrue(status.startswith("unchanged ("), status)
            self.assertIn("Python 3.11+", status)
            self.assertEqual(config.read_text(), original)

    def test_status_without_override_is_current(self):
        with tempfile.TemporaryDirectory() as directory:
            self.assertEqual(
                updater.converge_codex_project_config(Path(directory), "https://localhost/api/mcp/v1", False),
                "current",
            )

    def test_missing_file_stays_missing(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.assertFalse(updater.ensure_codex_project_config(root, "https://localhost/api/mcp/v1", False))
            self.assertFalse((root / ".codex" / "config.toml").exists())

    @unittest.skipIf(tomllib is None, "project TOML validation requires a TOML parser")
    def test_preserves_other_settings_disabled_state_and_custom_credentials(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / ".codex" / "config.toml"
            config.parent.mkdir()
            original = 'model="custom"\n[mcp_servers.dpf]\nurl="http://127.0.0.1:3000/api/mcp/v1"\nenabled=false\nbearer_token_env_var="CUSTOM_TOKEN"\nstartup_timeout_sec=45\n[mcp_servers.other]\nurl="https://other.example/mcp"\n'
            config.write_text(original)
            self.assertTrue(updater.ensure_codex_project_config(root, "https://localhost/api/mcp/v1", False))
            expected = tomllib.loads(original)
            expected["mcp_servers"]["dpf"]["url"] = "https://localhost/api/mcp/v1?tier=full"
            self.assertEqual(tomllib.loads(config.read_text()), expected)
            self.assertFalse(updater.ensure_codex_project_config(root, "https://localhost/api/mcp/v1", False))

    @unittest.skipIf(tomllib is None, "project TOML validation requires a TOML parser")
    def test_no_override_does_not_create_one(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / ".codex" / "config.toml"
            config.parent.mkdir()
            config.write_text('model="custom"\n')
            self.assertFalse(updater.ensure_codex_project_config(root, "https://localhost/api/mcp/v1", False))
            self.assertEqual(config.read_text(), 'model="custom"\n')

    @unittest.skipIf(tomllib is None, "project TOML validation requires a TOML parser")
    def test_malformed_toml_is_unchanged_and_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / ".codex" / "config.toml"
            config.parent.mkdir()
            original = '[mcp_servers.dpf]\nurl="unfinished'
            config.write_text(original)
            with self.assertRaisesRegex(ValueError, "project.*TOML"):
                updater.ensure_codex_project_config(root, "https://localhost/api/mcp/v1", False)
            self.assertEqual(config.read_text(), original)


    def test_missing_parser_refuses_an_existing_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / ".codex" / "config.toml"
            config.parent.mkdir()
            original = '[mcp_servers.dpf]\nurl="http://localhost:3000/mcp"'
            config.write_text(original)
            import codex_toml
            with patch.dict(sys.modules, {"tomllib": None, "tomli": None}), patch.object(codex_toml, "_codex_binary", return_value=None):
                with self.assertRaisesRegex(ValueError, "Python 3.11"):
                    updater.ensure_codex_project_config(root, "https://localhost/api/mcp/v1", False)
            self.assertEqual(config.read_text(), original)

    @unittest.skipIf(tomllib is None, "project TOML validation requires a TOML parser")
    def test_dry_run_and_managed_oauth_policy(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / ".codex" / "config.toml"
            config.parent.mkdir()
            original = '[mcp_servers.dpf]\nurl="http://localhost:3000/mcp"\nbearer_token_env_var="DPF_MCP_BEARER_TOKEN"\n'
            config.write_text(original)
            with patch.dict(os.environ, {"DPF_MCP_AUTH_MODE": "oauth"}):
                self.assertTrue(updater.ensure_codex_project_config(root, "https://localhost/api/mcp/v1", True))
                self.assertEqual(config.read_text(), original)
                updater.ensure_codex_project_config(root, "https://localhost/api/mcp/v1", False)
            parsed = tomllib.loads(config.read_text())
            self.assertNotIn("bearer_token_env_var", parsed["mcp_servers"]["dpf"])
            self.assertNotIn("enabled", parsed["mcp_servers"]["dpf"])

    @NEEDS_ANY_TOML
    def test_main_forwards_explicit_project_and_endpoint_even_on_dry_run(self):
        import contextlib
        import io
        skill_pack = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory) / "home"
            home.mkdir()
            project = Path(directory) / "repo"
            with patch.object(updater, "home_dir", return_value=home), patch.object(updater, "ensure_codex_project_config", return_value=False) as converge, contextlib.redirect_stdout(io.StringIO()):
                code = updater.main(["--skill-pack-path", str(skill_pack), "--project-root", str(project), "--mcp-url", "https://selected.example/mcp", "--dry-run", "--codex-only", "--skip-codex-cli-install", "--skip-grok-cli-install", "--skip-antigravity-cli-install"])
            self.assertEqual(code, 0)
            converge.assert_called_once_with(project, "https://selected.example/mcp", True)


class ClaimRefreshParityTest(unittest.TestCase):
    """BI-C3D3762B: the claim-marker refresh reaches Grok and the Codex fallback copy."""

    SKILL_PACK = Path(__file__).resolve().parents[1]

    def _plugin_refresh_group(self) -> dict[str, Any]:
        data = json.loads((self.SKILL_PACK / "hooks" / "hooks.json").read_text(encoding="utf-8"))
        return next(
            g for g in data["hooks"]["PostToolUse"]
            if any(updater.hook_script_basename(h["command"]) == updater.CLAIM_REFRESH_SCRIPT for h in g["hooks"])
        )

    def test_matcher_mirrors_the_plugin_hooks_json(self) -> None:
        self.assertEqual(updater.CLAIM_REFRESH_MATCHER, self._plugin_refresh_group()["matcher"])
        self.assertTrue((self.SKILL_PACK / "hooks" / updater.CLAIM_REFRESH_SCRIPT).exists())

    def test_matcher_covers_each_surface_tool_name_form(self) -> None:
        matcher = re.compile(updater.CLAIM_REFRESH_MATCHER)
        for name in ("mcp__plugin_dpf-platform_dpf__heartbeat_workroom", "mcp__dpf__adopt_worktree", "mcp__dpf__claim_backlog_item_for_work"):
            self.assertTrue(matcher.search(name), name)
        for name in ("Shell", "mcp__dpf__get_workroom", "mcp__dpf__heartbeat_workroom_v2"):
            self.assertFalse(matcher.search(name), name)

    def test_prune_uses_the_script_token_not_path_components_or_arguments(self) -> None:
        script = updater.CLAIM_REFRESH_SCRIPT
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            hooks_dir = home / "managed hooks"
            genuine = {"command": f'node "{hooks_dir / script}"'}
            legacy = {"command": f'node "{home / "old hooks" / script}"'}
            managed = {"command": f'node "{hooks_dir / "older-dpf-hook.mjs"}"'}
            foreign = [
                {"command": f'node "{home / (script + "-archive") / "audit.js"}"'},
                {"command": f'node "{home / "foreign hooks" / "audit.mjs"}" --label "{script}"'},
                {"command": f'node "{home / "foreign hooks" / "audit.js"}" --path "{hooks_dir / script}"'},
                {"command": f'node "{home / "managed hooks backup" / "audit.mjs"}"'},
            ]
            for unrelated in foreign:
                with self.subTest(command=unrelated["command"]):
                    payload = {"hooks": {"PostToolUse": [{
                        "matcher": ".*", "hooks": [genuine, legacy, managed, unrelated],
                    }]}}
                    self.assertEqual(
                        updater.prune_codex_hooks_payload(payload, hooks_dir),
                        {"hooks": {"PostToolUse": [{"matcher": ".*", "hooks": [unrelated]}]}},
                    )

    def test_hook_script_token_handles_windows_paths_and_declines_compound_commands(self) -> None:
        script = updater.CLAIM_REFRESH_SCRIPT
        command = rf'node.exe "C:\Work space\parent.mjs\{script}" --snapshot'
        self.assertEqual(updater.hook_script_basename(command), script)
        self.assertIsNone(updater.hook_script_path(command + " && node other.js"))
        self.assertIsNone(updater.hook_script_path(f'node "/incomplete/{script}'))
        self.assertIsNone(updater.hook_script_path(f'node --eval "{script}"'))

    def test_grok_payload_runs_the_refresh_after_claim_tools(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            managed = home / ".agents" / "plugins" / "plugins" / "dpf-platform"
            updater.copy_skill_pack(self.SKILL_PACK, managed, dry_run=False)
            updater.install_grok_hooks(managed, home, dry_run=False)
            data = json.loads(updater.grok_hooks_file(home).read_text())
            post = data["hooks"]["PostToolUse"]
            self.assertEqual(len(post), 1)
            self.assertEqual(post[0]["matcher"], updater.CLAIM_REFRESH_MATCHER)
            self.assertEqual(updater.hook_script_path(post[0]["hooks"][0]["command"]),
                             managed / "hooks" / updater.CLAIM_REFRESH_SCRIPT)

    def test_codex_fallback_copy_carries_the_refresh_and_keeps_foreign_post_hooks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            managed = home / "managed"
            hooks_dir = managed / "hooks"
            hooks_dir.mkdir(parents=True)
            for script in (*updater.CODEX_BASH_GUARDS, *updater.CODEX_ASK_GUARDS, updater.CLAIM_REFRESH_SCRIPT):
                (hooks_dir / script).write_text("// stub\n", encoding="utf-8")
            (home / ".codex").mkdir()
            foreign = {"hooks": {"PostToolUse": [{"matcher": ".*", "hooks": [{"type": "command", "command": "node /foreign/audit.js"}]}]}}
            (home / ".codex" / "hooks.json").write_text(json.dumps(foreign), encoding="utf-8")

            updater.install_codex_hooks(managed, home, dry_run=False)
            merged = json.loads((home / ".codex" / "hooks.json").read_text())
            post_cmds = [h["command"] for g in merged["hooks"]["PostToolUse"] for h in g["hooks"]]
            self.assertIn("node /foreign/audit.js", post_cmds)
            self.assertIn(hooks_dir / updater.CLAIM_REFRESH_SCRIPT, {updater.hook_script_path(c) for c in post_cmds})

            # rerun is idempotent: one refresh entry, not two
            updater.install_codex_hooks(managed, home, dry_run=False)
            again = json.loads((home / ".codex" / "hooks.json").read_text())
            refresh = [h for g in again["hooks"]["PostToolUse"] for h in g["hooks"]
                       if updater.hook_script_basename(h["command"]) == updater.CLAIM_REFRESH_SCRIPT]
            self.assertEqual(len(refresh), 1)

            # pruning (plugin plane proven) removes the DPF refresh and keeps the foreign hook
            pruned = updater.prune_codex_hooks_payload(again, hooks_dir)
            pruned_cmds = [h["command"] for g in pruned["hooks"].get("PostToolUse", []) for h in g["hooks"]]
            self.assertEqual(pruned_cmds, ["node /foreign/audit.js"])


@unittest.skipIf(tomllib is None, "TOML regression requires Python 3.11+")
class QuotedCodexConvergenceTest(unittest.TestCase):
    def test_permission_writer_then_updater_preserves_choices_and_is_idempotent(self):
        import routine_permissions
        original = {
            "model": "operator-model",
            "plugins": {"dpf-platform@personal": {"enabled": False, "custom": "keep"},
                        **{key: {"enabled": False} for key in updater.codex_competitive_plugin_ids(None)}},
            "mcp_servers": {"dpf": {
                "url": "http://127.0.0.1:3000/api/mcp/v1?tier=full",
                "enabled": True, "startup_timeout_sec": 90,
                "bearer_token_env_var": "OPERATOR_TOKEN",
                "http_headers": {"X-Custom": "keep"},
            }},
            "hooks": {"state": {"operator": {"trusted_hash": "keep"}}},
        }
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            target = home / ".codex/config.toml"
            target.parent.mkdir()
            target.write_text(routine_permissions.dump_toml(original), encoding="utf-8")
            updater.ensure_codex_config(home, None, False)
            parsed = tomllib.loads(target.read_text())
            for key in original:
                self.assertEqual(parsed[key], original[key], key)
            first = target.read_bytes()
            self.assertFalse(updater.ensure_codex_config(home, None, False))
            self.assertEqual(first, target.read_bytes())

    def test_literal_quoted_keys_and_headers_preserve_endpoint_and_disabled_choice(self):
        text = "['plugins'.'dpf-platform@personal'] # operator\n'enabled' = false\n['mcp_servers'.'dpf'] # saved\n'url' = 'http://127.0.0.1:3000/api/mcp/v1?tier=full'\n'enabled' = true\n"
        self.assertFalse(updater.desired_codex_plugin_enabled(text))
        self.assertEqual(updater.existing_codex_mcp_endpoint(text), "http://127.0.0.1:3000/api/mcp/v1?tier=full")
        changed = updater.set_codex_plugin_enabled(text, updater.CODEX_PLUGIN_ID, False)
        changed = updater.upsert_toml_table(changed, "[mcp_servers.dpf]", updater.codex_mcp_body(changed, None))
        self.assertEqual(tomllib.loads(text), tomllib.loads(changed))

    def test_invalid_candidate_never_replaces_existing_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "config.toml"
            target.write_text('model = "keep"\n', encoding="utf-8")
            before = target.read_bytes()
            with self.assertRaises(ValueError):
                updater.write_text_if_changed(target, 'enabled = true\n"enabled" = false\n')
            self.assertEqual(before, target.read_bytes())

    def test_dry_run_also_rejects_invalid_candidate(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            with patch.object(updater, "codex_mcp_body", return_value=['url = "https://localhost/api/mcp/v1"', 'enabled = true', '"enabled" = true']):
                with self.assertRaises(ValueError):
                    updater.ensure_codex_config(home, None, True)
            self.assertFalse((home / ".codex/config.toml").exists())

    def test_failed_atomic_replace_keeps_original_and_cleans_staging(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "config.toml"
            target.write_bytes(b'model = "keep"\n')
            with patch.object(updater.os, "replace", side_effect=OSError("fixture failure")):
                with self.assertRaises(OSError):
                    updater.write_text_if_changed(target, 'model = "new"\n')
            self.assertEqual(target.read_bytes(), b'model = "keep"\n')
            self.assertEqual(list(target.parent.iterdir()), [target])

    def test_missing_parser_refuses_write_without_touching_original(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "config.toml"
            target.write_bytes(b'model = "keep"\n')
            # Remove all parser backends, including the bundled macOS Codex CLI.
            with patch.dict(sys.modules, {"tomllib": None, "tomli": None}), \
                    patch.object(updater, "resolve_codex_binary", return_value=None):
                with self.assertRaisesRegex(ValueError, "Python 3.11"):
                    updater.write_text_if_changed(target, 'model = "new"\n')
            self.assertEqual(target.read_bytes(), b'model = "keep"\n')

    def test_managed_quoted_bearer_is_removed_without_changing_custom_options(self):
        text = '["mcp_servers"."dpf"]\n"url"="http://127.0.0.1:3000/api/mcp/v1?tier=full"\n"enabled"=true\n"bearer_token_env_var"="DPF_MCP_BEARER_TOKEN"\n"startup_timeout_sec"=90\n'
        with patch.dict(os.environ, {"DPF_MCP_AUTH_MODE": "oauth"}):
            updated = updater.upsert_toml_table(text, "[mcp_servers.dpf]", updater.codex_mcp_body(text, None))
        data = tomllib.loads(updated)["mcp_servers"]["dpf"]
        self.assertNotIn("bearer_token_env_var", data)
        self.assertEqual(data["startup_timeout_sec"], 90)

    def test_refused_global_candidate_skips_native_plugin_mutation(self):
        import contextlib
        import io
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            with patch.object(updater, "home_dir", return_value=home), patch.object(updater, "validate_toml", side_effect=ValueError("Invalid TOML candidate; configuration unchanged")), patch.object(updater, "install_codex_plugin") as native, contextlib.redirect_stdout(io.StringIO()) as output:
                code = updater.main(["--skill-pack-path", str(Path(updater.__file__).resolve().parents[1]), "--skip-claude-cli-install", "--skip-grok-cli-install", "--skip-antigravity-cli-install"])
            self.assertEqual(code, 1)
            native.assert_not_called()
            self.assertIn("configuration unchanged", output.getvalue())
            self.assertNotIn("Codex      : marketplace + config converged", output.getvalue())


if __name__ == "__main__":
    unittest.main()
