import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from backend.storage import Store, atomic_json
from backend.project_delete import project_paths
from backend.workspaces import WorkspaceCatalog


class ProjectDeletionTests(unittest.TestCase):
    def test_inspect_distinguishes_plain_and_detached_workspaces_without_registering_them(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / 'data'
            directory = root / 'workbench'
            directory.mkdir()
            data.mkdir()
            catalog = WorkspaceCatalog(data)
            self.assertEqual(catalog.inspect(str(data))['id'], 'local')
            self.assertIsNone(catalog.inspect(str(directory)))
            self.assertFalse((directory / '.hmi-studio').exists())
            marked = catalog.register(str(directory), True)
            catalog.detach(marked['id'])
            before = catalog.index.read_bytes()
            self.assertEqual(catalog.inspect(str(directory)), marked)
            self.assertEqual(catalog.index.read_bytes(), before)
            self.assertFalse(catalog.registrations())
    def test_complete_paths_and_running_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp))
            ident, job = 'a' * 32, 'b' * 32
            expected = [store.root / 'projects' / (ident + '.json'), store.root / 'mcgs-imports' / ident,
                        store.root / 'exports' / job, store.root / 'jobs' / (job + '.json')]
            atomic_json(expected[0], {})
            expected[1].mkdir(parents=True)
            expected[2].mkdir(parents=True)
            atomic_json(expected[3], {'id': job, 'projectId': ident, 'status': 'succeeded'})
            self.assertEqual(set(project_paths(store, ident)), set(expected))
            atomic_json(expected[3], {'id': job, 'projectId': ident, 'status': 'running'})
            with self.assertRaisesRegex(ValueError, '正在导出'):
                project_paths(store, ident)
            with self.assertRaises(ValueError):
                project_paths(store, '../escape')

    def test_detach_preserves_workspace_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            catalog = WorkspaceCatalog(root / 'data')
            directory = root / 'folder'
            directory.mkdir()
            row = catalog.register(str(directory), True)
            manifest = directory / '.hmi-studio' / 'workspace.json'
            before = manifest.read_bytes()
            project_file = directory / '.hmi-studio' / 'projects' / ('a' * 32 + '.json')
            atomic_json(project_file, {'name': '保留工程'})
            saved = project_file.read_bytes()
            catalog.detach(row['id'])
            self.assertEqual(manifest.read_bytes(), before)
            self.assertEqual(project_file.read_bytes(), saved)
            self.assertEqual(catalog.registrations(), {})
            with self.assertRaises(ValueError):
                catalog.detach('local')

    def test_staging_failure_rolls_back(self):
        from backend.project_delete import dispose_project
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp))
            ident = 'a' * 32
            path = store.root / 'weintek-projects' / (ident + '.json')
            sidecar = store.root / 'weintek-imports' / ident / 'source.hmi.json'
            for entry in (path, sidecar):
                atomic_json(entry, {})
            def fail(paths):
                self.assertEqual(len(paths), 1)
                self.assertTrue((paths[0] / '恢复路径.json').exists())
                raise OSError('occupied')
            with self.assertRaises(OSError):
                dispose_project(store, ident, recycler=fail, check=lambda paths: None)
            self.assertTrue(path.exists())
            self.assertTrue(sidecar.exists())

    def test_preflight_failure_keeps_files(self):
        from backend.project_delete import dispose_project
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp))
            ident = 'a' * 32
            path = store.root / 'projects' / (ident + '.json')
            atomic_json(path, {})
            recycler = unittest.mock.Mock()
            with self.assertRaises(OSError):
                dispose_project(store, ident, recycler=recycler,
                                check=unittest.mock.Mock(side_effect=OSError('locked')))
            recycler.assert_not_called()
            self.assertTrue(path.exists())

    def test_native_copy_preserves_change_spec(self):
        import hashlib
        from backend.samples import pump_project
        from backend import mcgs_import
        from backend.project_delete import clone_project
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp))
            project = pump_project().model_copy(update={'nativeSource': 'mcgs-pro', 'id': 'a' * 32}, deep=True)
            folder = mcgs_import.import_folder(store.root, project.id)
            folder.mkdir(parents=True)
            payload = b'fixture-native-original'
            (folder / 'original.mcp').write_bytes(payload)
            atomic_json(folder / 'info.json', {'source_sha256': hashlib.sha256(payload).hexdigest(), 'pages': {}, 'controls': {}})
            atomic_json(folder / 'baseline.json', project.model_dump())
            expected = mcgs_import.change_spec(folder, project)
            clone = clone_project(store, project)
            self.assertNotEqual(clone.id, project.id)
            self.assertEqual(clone.revision, 1)
            self.assertEqual(mcgs_import.change_spec(mcgs_import.import_folder(store.root, clone.id), clone), expected)
            self.assertEqual(store.load(clone.id), clone)
