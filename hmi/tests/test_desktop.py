import json,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from types import SimpleNamespace
from backend.runtime import worker_command
from backend.environment import probe_database
from backend.migration import import_projects
from backend.storage import Store,atomic_json
from backend.samples import pump_project

class DesktopTests(unittest.TestCase):
    def test_frozen_workers_use_subcommands_not_python_script_paths(self):
        with patch('backend.runtime.FROZEN',True),patch('backend.runtime.sys.executable','app.exe'):
            self.assertEqual(worker_command('native','a','b'),['app.exe','--worker','native','a','b'])
            self.assertEqual(worker_command('bridge','c'),['app.exe','--worker','bridge','c'])
    def test_database_probe_falls_back_to_32_bit_without_changing_office(self):
        failures=SimpleNamespace(returncode=1,stderr=b'missing',stdout=b'')
        success=SimpleNamespace(returncode=0,stderr=b'',stdout=json.dumps({'provider':'ACE','process_bits':32}).encode())
        with patch('backend.environment.candidates',return_value=['64.exe','32.exe']),patch('backend.environment.subprocess.run',side_effect=[failures,success]) as run:
            result=probe_database();self.assertTrue(result['available']);self.assertEqual(result['pwsh'],'32.exe');self.assertEqual(run.call_count,2)
    def test_migration_preserves_source_revisions_skips_duplicates_and_copies_conflicts(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);source=Store(root/'source');target=Store(root/'target');p=source.save(pump_project(),create=True)
            first=import_projects(source.root,target);self.assertEqual(first['imported'],1);self.assertEqual(target.load(p.id),p)
            self.assertEqual(import_projects(source.root,target)['skipped'],1)
            p.name='changed';source.save(p);self.assertEqual(import_projects(source.root,target)['copies'],1)
            self.assertNotEqual(target.load(p.id).name,'changed');self.assertEqual(source.load(p.id).name,'changed')
            self.assertFalse((target.root/'native-bridge').exists())
    def test_invalid_migration_files_do_not_block_valid_projects(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);source=Store(root/'source');target=Store(root/'target');source.save(pump_project(),create=True)
            atomic_json(source.projects/'bad.json',{'wrong':'value'})
            report=import_projects(source.root,target);self.assertEqual(report['imported'],1);self.assertEqual(len(report['errors']),1)

if __name__=='__main__':unittest.main()
