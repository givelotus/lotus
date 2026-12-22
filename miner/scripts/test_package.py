#!/usr/bin/env python3
"""Unit tests for miner/scripts/package.py signing and notarization helpers."""
import base64
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest import mock

PACKAGE_PATH = Path(__file__).resolve().parent / 'package.py'
SPEC = importlib.util.spec_from_file_location('miner_package', PACKAGE_PATH)
assert SPEC and SPEC.loader
package = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(package)


class PackageSigningTests(unittest.TestCase):
    def test_bundle_identifier_is_net_lotus_gpu_miner(self):
        self.assertEqual(package.MACOS_BUNDLE_ID, 'net.lotus.gpu-miner')

    def test_resolve_sign_identity_prefers_flag_over_env(self):
        opts = package.parse_args(['--sign-identity', 'Developer ID Application: Flag (TEAM)'])
        self.assertEqual(
            package.resolve_sign_identity(
                opts,
                {'APPLE_DEVELOPER_ID_APPLICATION': 'Developer ID Application: Env (TEAM)'},
            ),
            'Developer ID Application: Flag (TEAM)',
        )

    def test_resolve_sign_identity_reads_env_and_handles_unset(self):
        opts = package.parse_args([])
        self.assertEqual(
            package.resolve_sign_identity(
                opts,
                {'APPLE_DEVELOPER_ID_APPLICATION': 'Developer ID Application: Env (TEAM)'},
            ),
            'Developer ID Application: Env (TEAM)',
        )
        self.assertIsNone(package.resolve_sign_identity(opts, {}))
        self.assertIsNone(
            package.resolve_sign_identity(opts, {'APPLE_DEVELOPER_ID_APPLICATION': '   '})
        )

    def test_resolve_notarize(self):
        self.assertFalse(package.resolve_notarize(package.parse_args([]), {}))
        self.assertTrue(package.resolve_notarize(package.parse_args([]), {'APPLE_NOTARIZE': '1'}))
        self.assertTrue(package.resolve_notarize(package.parse_args(['--notarize']), {}))

    def test_sign_macos_app_adhoc_fallback(self):
        with tempfile.TemporaryDirectory() as td:
            app = Path(td) / 'Lotus GPU Miner.app'
            (app / 'Contents' / 'MacOS').mkdir(parents=True)
            (app / 'Contents' / 'MacOS' / 'lotus-miner-gui').write_bytes(b'bin')
            with mock.patch.object(package.subprocess, 'run') as run_mock:
                package.sign_macos_app(app, None)
            self.assertEqual(
                [call.args[0] for call in run_mock.call_args_list],
                [
                    ['codesign', '--force', '--sign', '-', str(app)],
                    ['codesign', '--verify', '--strict', str(app)],
                ],
            )

    def test_sign_macos_app_developer_id_signs_inner_first_with_hardened_runtime(self):
        identity = 'Developer ID Application: Lotus (7X8T87XZN3)'
        with tempfile.TemporaryDirectory() as td:
            app = Path(td) / 'Lotus GPU Miner.app'
            macos_dir = app / 'Contents' / 'MacOS'
            macos_dir.mkdir(parents=True)
            inner = macos_dir / 'lotus-miner-gui'
            inner.write_bytes(b'bin')
            with mock.patch.object(package.subprocess, 'run') as run_mock:
                package.sign_macos_app(app, identity)
            self.assertEqual(
                [call.args[0] for call in run_mock.call_args_list],
                [
                    [
                        'codesign', '--force', '--options', 'runtime', '--timestamp',
                        '--sign', identity, str(inner),
                    ],
                    ['codesign', '--verify', '--strict', '--deep', str(inner)],
                    [
                        'codesign', '--force', '--options', 'runtime', '--timestamp',
                        '--sign', identity, str(app),
                    ],
                    ['codesign', '--verify', '--strict', '--deep', str(app)],
                ],
            )

    def test_prepare_notary_credentials_fails_closed_when_missing(self):
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaises(SystemExit) as ctx:
                package.prepare_notary_credentials(Path(td), {})
            self.assertIn('APPLE_API_KEY_ID', str(ctx.exception))
            self.assertIn('APPLE_API_ISSUER_ID', str(ctx.exception))
            self.assertIn('APPLE_API_KEY_P8_BASE64', str(ctx.exception))

    def test_prepare_notary_credentials_writes_0600_p8(self):
        raw_key = b'-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----\n'
        with tempfile.TemporaryDirectory() as td:
            key_id, issuer_id, key_file = package.prepare_notary_credentials(
                Path(td),
                {
                    'APPLE_API_KEY_ID': 'ABC1234567',
                    'APPLE_API_ISSUER_ID': '11111111-2222-3333-4444-555555555555',
                    'APPLE_API_KEY_P8_BASE64': base64.b64encode(raw_key).decode('ascii'),
                },
            )
            self.assertEqual(key_id, 'ABC1234567')
            self.assertEqual(issuer_id, '11111111-2222-3333-4444-555555555555')
            self.assertEqual(key_file.read_bytes(), raw_key)
            self.assertEqual(key_file.stat().st_mode & 0o777, 0o600)

    def test_notarize_and_staple_macos_app_and_dmg(self):
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            app = td_path / 'Lotus GPU Miner.app'
            app.mkdir()
            dmg = td_path / 'lotus-miner.dmg'
            dmg.write_bytes(b'dmg')
            key_file = td_path / 'AuthKey.p8'
            key_file.write_text('key')

            with mock.patch.object(package.subprocess, 'run') as run_mock:
                package.notarize_and_staple_macos(app, td_path, 'KEYID', 'ISSUER', key_file)
                package.notarize_and_staple_macos(dmg, td_path, 'KEYID', 'ISSUER', key_file)

            cmds = [call.args[0] for call in run_mock.call_args_list]
            self.assertEqual(cmds[0][0], 'ditto')
            self.assertEqual(cmds[1][:3], ['xcrun', 'notarytool', 'submit'])
            self.assertIn('--wait', cmds[1])
            self.assertEqual(cmds[2], ['xcrun', 'stapler', 'staple', str(app)])
            self.assertEqual(cmds[3][:4], ['xcrun', 'notarytool', 'submit', str(dmg)])
            self.assertEqual(cmds[4], ['xcrun', 'stapler', 'staple', str(dmg)])


if __name__ == '__main__':
    unittest.main()
