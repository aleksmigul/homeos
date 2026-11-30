import importlib.util
import os
from pathlib import Path
import stat
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('activate_release', Path(__file__).with_name('activate-release.py'))
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class InstallerBoundaries(unittest.TestCase):
    def test_internal_package_links_survive_and_special_permissions_are_removed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            package = root / 'node_modules/package'
            package.mkdir(parents=True)
            executable = package / 'index.js'
            executable.write_text('export default true;')
            executable.chmod(0o6777)
            (root / 'entry.js').symlink_to('node_modules/package/index.js')
            installer.freeze(root, os.getuid(), os.getgid())
            self.assertEqual(stat.S_IMODE(executable.stat().st_mode), 0o644)
            self.assertEqual(stat.S_IMODE(package.stat().st_mode), 0o755)
            self.assertEqual((root / 'entry.js').read_text(), 'export default true;')

    def test_links_outside_release_are_rejected_without_changing_target(self):
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as other:
            root = Path(directory)
            outside = Path(other) / 'private'
            outside.write_text('must stay private')
            outside.chmod(0o600)
            (root / 'escape').symlink_to(os.path.relpath(outside, root))
            with self.assertRaisesRegex(ValueError, 'outside'):
                installer.freeze(root, os.getuid(), os.getgid())
            self.assertEqual(stat.S_IMODE(outside.stat().st_mode), 0o600)

    def test_directory_links_outside_release_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as other:
            (Path(directory) / 'node_modules').symlink_to(os.path.relpath(other, directory), target_is_directory=True)
            with self.assertRaisesRegex(ValueError, 'outside'):
                installer.freeze(Path(directory), os.getuid(), os.getgid())

    def test_fifo_is_rejected_without_blocking(self):
        with tempfile.TemporaryDirectory() as directory:
            os.mkfifo(Path(directory) / 'pipe')
            with self.assertRaisesRegex(ValueError, 'special file'):
                installer.freeze(Path(directory), os.getuid(), os.getgid())

    def test_absolute_links_are_rejected_even_when_initially_internal(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'file').write_text('data')
            (root / 'absolute').symlink_to(root / 'file')
            with self.assertRaisesRegex(ValueError, 'absolute'):
                installer.freeze(root, os.getuid(), os.getgid())

    def test_dangling_workspace_self_link_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'unused-api-link').symlink_to('../../missing-workspace/apps/api')
            with self.assertRaises(FileNotFoundError):
                installer.freeze(root, os.getuid(), os.getgid())

    def test_only_fixed_format_revisions_and_request_ids_are_accepted(self):
        good = {'id': 'a' * 32, 'revision': 'b' * 40}
        self.assertEqual(installer.validate_request(good), good)
        for bad in ([], None, {}, {'id': [], 'revision': 'b' * 40}, {'id': 'a' * 32, 'revision': '; reboot'}, {'id': '../outside', 'revision': 'b' * 40}):
            with self.subTest(request=bad), self.assertRaises(ValueError):
                installer.validate_request(bad)


if __name__ == '__main__':
    unittest.main()
