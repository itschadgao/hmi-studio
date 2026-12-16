import copy,unittest
from scripts.materialize_native import CandidateReuse,digest,encoded

class CandidateReuseTests(unittest.TestCase):
    def fixture(self,status='resolved',method='decoded-x86-function'):
        signature={'id':'editor:1:32','module':'editor','reference_rva':1,'bytes_hex':'e900000000'}
        seed={'schema':'test','profiles':[],'types':[],'signatures':[signature]}
        result={'catalog_sha256':digest(encoded(seed)),'modules':{'editor':{'actual':{'sha256':'1'*64}}},
                'functions':[{'id':signature['id'],'status':status,'resolution_method':method,'actual_rva':42,'candidate_rvas':[42,43]}]}
        current=copy.deepcopy(seed);current['signatures'].append({'id':'editor:2:32','module':'editor','reference_rva':2})
        class PE:
            def identity(self):return {'sha256':'1'*64}
        return seed,result,current,signature,PE()
    def test_only_unchanged_independent_candidate_is_reused(self):
        seed,result,current,signature,pe=self.fixture();cache=CandidateReuse(seed,result,current)
        self.assertEqual(cache.candidates(lambda *a,**kw:[999],pe,signature),[42])
    def test_changed_binary_uses_full_search(self):
        seed,result,current,signature,pe=self.fixture();pe.identity=lambda:{'sha256':'2'*64}
        self.assertEqual(CandidateReuse(seed,result,current).candidates(lambda *a,**kw:[999],pe,signature),[999])
    def test_caller_dependent_location_cannot_become_independent_root(self):
        seed,result,current,signature,pe=self.fixture(method='unique-decoded-callgraph-referent')
        result['functions'][0]['supporting_proof_ids']=['caller']
        self.assertEqual(CandidateReuse(seed,result,current).candidates(lambda *a,**kw:[999],pe,signature),[999])
    def test_ambiguity_is_preserved_instead_of_choosing_first(self):
        seed,result,current,signature,pe=self.fixture(status='ambiguous')
        self.assertEqual(CandidateReuse(seed,result,current).candidates(lambda *a,**kw:[999],pe,signature),[42,43])
    def test_changed_type_or_signature_contract_disables_reuse(self):
        for change in ('type','signature'):
            seed,result,current,signature,pe=self.fixture()
            if change=='type':current['types'].append({'different':True})
            else:current['signatures'][0]['bytes_hex']='c3'
            self.assertEqual(CandidateReuse(seed,result,current).candidates(lambda *a,**kw:[999],pe,current['signatures'][0]),[999])
    def test_import_role_without_equivalent_seeded_dependency_uses_full_search(self):
        seed,result,current,signature,pe=self.fixture()
        signature['relocations']=[{'import':{'export_role':{'module':'mfc','reference_rva':10}}}]
        current=copy.deepcopy(seed);result['catalog_sha256']=digest(encoded(seed))
        self.assertEqual(CandidateReuse(seed,result,current).candidates(lambda *a,**kw:[999],pe,signature),[999])

if __name__=='__main__':unittest.main()
