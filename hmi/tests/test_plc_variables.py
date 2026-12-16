"""PLC addresses carried on project variables (imported from PLC Studio point tables)."""
import unittest

from pydantic import ValidationError

from backend import weintek
from backend.models import Project
from backend.samples import pump_project


class PlcVariableTests(unittest.TestCase):
    def test_legacy_variables_default_to_no_plc_address(self):
        data = pump_project().model_dump()
        for v in data['variables']:
            v.pop('address', None)
            v.pop('plcType', None)
        project = Project.model_validate(data)
        self.assertTrue(all(v.address == '' and v.plcType == '' for v in project.variables))

    def test_address_and_type_round_trip(self):
        data = pump_project().model_dump()
        data['variables'][0].update(address='%I0.0', plcType='Bool')
        project = Project.model_validate(data)
        self.assertEqual((project.variables[0].address, project.variables[0].plcType), ('%I0.0', 'Bool'))
        self.assertEqual(Project.model_validate(project.model_dump()), project)
        self.assertIn('address', Project.model_json_schema()['$defs']['Variable']['properties'])

    def test_limits(self):
        data = pump_project().model_dump()
        data['variables'][0]['address'] = '%' + 'M' * 40
        with self.assertRaises(ValidationError):
            Project.model_validate(data)
        data = pump_project().model_dump()
        base = data['variables'][0]
        keep = data['variables']
        data['variables'] = keep + [dict(base, id=f'p{i}', name=f'DI_P{i}') for i in range(1000 - len(keep))]
        self.assertEqual(len(Project.model_validate(data).variables), 1000)
        data['variables'].append(dict(base, id='p1000', name='DI_P1000'))
        with self.assertRaises(ValidationError):
            Project.model_validate(data)

    def test_weintek_tag_comment_keeps_plc_address(self):
        project = Project.model_validate({
            **pump_project().model_dump(),
            'variables': [
                dict(id='a', name='DI_Pmp1_Run', type='switch', note='1#泵运行', address='%I0.1', plcType='Bool'),
                dict(id='b', name='AI_Level', type='number', note='', address='%IW64', plcType='Int'),
                dict(id='c', name='本地值', type='number', note='仅屏内'),
            ],
            'pages': [dict(id='main', name='主画面', controls=[])],
        })
        table = weintek.local_addresses(project)
        self.assertEqual(table['DI_Pmp1_Run']['note'], '1#泵运行 [PLC %I0.1]')
        self.assertEqual(table['AI_Level']['note'], '[PLC %IW64]')
        self.assertEqual(table['本地值']['note'], '仅屏内')


if __name__ == '__main__':
    unittest.main()
