import hashlib,importlib.util,json,struct,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from scripts.layout_compat import detect

@unittest.skipUnless(importlib.util.find_spec('capstone') and importlib.util.find_spec('pefile'),'optional native analysis dependencies')
class RootLayoutProofTests(unittest.TestCase):
    def fixture(self,root_slot=-20):
        image=bytearray(b'\x90'*2048);start=0x100;app=0x300;getter=0x400
        body=bytearray(bytes.fromhex('558bec83ec20'))
        def call(target):
            nonlocal body
            body+=b'\xe8'+struct.pack('<i',target-(start+len(body)+5))
        call(app);body+=bytes.fromhex('8b80200500008945ec837dec0075029090')
        body+=b'\x8b\x4d'+struct.pack('b',root_slot);call(getter);body+=bytes.fromhex('c9c3')
        image[start:start+len(body)]=body;image[app]=0xc3
        code=bytes.fromhex('558bec51894dfc8b45fc8b80fc0200008be55dc3');image[getter:getter+len(code)]=code
        return bytes(image),start,app,bytes(body)
    def run_detect(self,tmp,image,start,app,body,tamper=False):
        file=Path(tmp)/'editor.bin';file.write_bytes(image)
        result={'local_actual_module_paths':{'editor':str(file)},'modules':{'editor':{'actual':{'sha256':hashlib.sha256(image).hexdigest()}}},'functions':[
            {'module':'editor','names':['GetCurrentObjectModel'],'status':'resolved','actual_rva':start,'actual_guard_bytes':('00' if tamper else body.hex())},
            {'module':'editor','names':['GetAfxApp'],'status':'resolved','actual_rva':app,'actual_guard_bytes':'c3'}]}
        path=Path(tmp)/'resolution.json';path.write_text(json.dumps(result))
        class PE:
            def __init__(self,data,**kw):self.raw=data
            def get_data(self,rva,size):return self.raw[rva:rva+size]
        with patch('pefile.PE',PE):return detect(path)
    def test_field_is_derived_from_verified_root_dataflow(self):
        with tempfile.TemporaryDirectory() as tmp:
            proof=self.run_detect(tmp,*self.fixture())
            self.assertEqual(proof['actual_offset'],0x2FC)
            self.assertTrue(proof['runtime_context_pointer_equality_retained'])
    def test_wrong_this_pointer_is_rejected_instead_of_guessing_offset(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(ValueError,'Cannot independently prove'):self.run_detect(tmp,*self.fixture(root_slot=-16))
    def test_changed_function_guard_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(ValueError,'guard differs'):self.run_detect(tmp,*self.fixture(),tamper=True)

if __name__=='__main__':unittest.main()
