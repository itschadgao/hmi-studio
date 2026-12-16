"""Materialize with verified static candidate reuse; the SDK still proves every row.

Only an SDK cache entry keyed by the current decoder/source hashes, complete
module identities and exact seed catalog can seed candidates. Caller-dependent
locations retain the SDK's full search, so they cannot become independent roots.
No profile, result status, address mapping or native guard is patched here.
"""
from pathlib import Path
import argparse,hashlib,json,sys

ROOT=Path(__file__).resolve().parents[1]
NATIVE=ROOT/'vendor/mcgs-engineering/assets/pro-native-bridge'

def digest(raw):return hashlib.sha256(raw).hexdigest()
def encoded(value):return (json.dumps(value,ensure_ascii=False,indent=2)+'\n').encode('utf-8')

def roles(value):
    found=[]
    if isinstance(value,dict):
        if isinstance(value.get('export_role'),dict):found.append(value['export_role'])
        for v in value.values():found.extend(roles(v))
    elif isinstance(value,list):
        for v in value:found.extend(roles(v))
    return found

class CandidateReuse:
    def __init__(self,seed,result,current):
        self.hits=0;self.observed={};self.entries={};self.source_models={s['id']:s for s in seed['signatures']}
        self.result=result;self.functions={f['id']:f for f in result.get('functions',[])}
        ignored={'signatures','catalog_scope'}
        self.enabled=({k:v for k,v in seed.items() if k not in ignored}=={k:v for k,v in current.items() if k not in ignored}
                      and result.get('catalog_sha256')==digest(encoded(seed))
                      and {s['id']:s for s in seed['signatures'] if s['module']!='editor'}=={s['id']:s for s in current['signatures'] if s['module']!='editor'})
        equal=set(result.get('content_equivalence_cache',{}).get('equivalent_modules',[]))
        seeded={(s['module'],s['reference_rva']) for s in seed['signatures']}
        for entry in current['signatures']:
            row=self.functions.get(entry['id'])
            if not self.enabled or self.source_models.get(entry['id'])!=entry or not row:continue
            # Newly proved import roles can expand a previous candidate set.
            # Reuse only roles seeded immediately by unchanged dependency bytes.
            if any(r.get('module') not in equal or (r.get('module'),r.get('reference_rva')) not in seeded for r in roles(entry)):continue
            if row.get('supporting_proof_ids'):continue
            if row['status']=='resolved':
                if row.get('resolution_method')!='decoded-x86-function':continue
                candidates=[row['actual_rva']]
            elif row['status'] in ('missing','ambiguous','unresolved'):
                candidates=row.get('candidate_rvas',[])
            else:continue
            if all(isinstance(v,int) for v in candidates):self.entries[entry['id']]=candidates

    def candidates(self,original,pe,entry,anchors=(),**kwargs):
        candidates=self.entries.get(entry.get('id'))
        alias=entry.get('module')
        identity=self.result.get('modules',{}).get(alias,{}).get('actual',{})
        if candidates is not None:
            if id(pe) not in self.observed:self.observed[id(pe)]=pe.identity().get('sha256')
            if self.observed[id(pe)]==identity.get('sha256'):
                self.hits+=1;return list(candidates)
        return original(pe,entry,anchors,**kwargs)

def verified_seed(catalog,files,cache_root):
    from abi_locator import RESULT_SCHEMA
    from resolution_cache import ResolutionCache
    from x86_signature import DECODER_VERSION
    directory=NATIVE/'abi-adapter'
    sources=('abi_locator.py','adaptive_x86.py','pe32.py','rtti.py','x86_signature.py')
    contract={'schema':RESULT_SCHEMA,'decoder':DECODER_VERSION,'sources':{name:digest((directory/name).read_bytes()) for name in sources}}
    checks={};identities={}
    for alias,file in files.items():
        path=str(file)
        if path not in checks:checks[path]=digest(Path(file).read_bytes())
        identities[alias]=checks[path]
    paths={alias:str(file) for alias,file in files.items()}
    key={'catalog_sha256':digest(encoded(catalog)),'modules':sorted((alias,paths[alias],identities[alias]) for alias in files)}
    result=ResolutionCache(cache_root,'rva-resolution',contract).load(key)
    if not isinstance(result,dict) or result.get('schema')!=RESULT_SCHEMA or result.get('catalog_sha256')!=key['catalog_sha256'] or result.get('local_actual_module_paths')!=paths:return None
    if result.get('modules',{}).keys()!=files.keys() or any(result['modules'][alias]['actual']['sha256']!=identities[alias] for alias in files):return None
    return result

def main():
    sys.stdout.reconfigure(encoding='utf-8')
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ('scope-base-json','engine-file','engine-sha256','output-directory','abi-catalog','abi-cache-root'):parser.add_argument('--'+name,required=True)
    parser.add_argument('--engine-file-name');parser.add_argument('--progress-file')
    parser.add_argument('--seed-catalog');parser.add_argument('--seed-cache-root')
    args=parser.parse_args()
    sys.path.insert(0,str(NATIVE/'portable-engine'))
    import materialize
    materialize.binder_module()
    import abi_binding,x86_signature
    original_resolve=abi_binding.resolve_catalog
    def resolve(catalog,files,**kwargs):
        seed=json.loads(Path(args.seed_catalog).read_text(encoding='utf-8-sig')) if args.seed_catalog and args.seed_cache_root else None
        previous=verified_seed(seed,files,args.seed_cache_root) if seed else None
        reuse=CandidateReuse(seed,previous,catalog) if previous else None
        original_candidates=x86_signature.candidates
        if reuse:x86_signature.candidates=lambda pe,entry,anchors=(),**options:reuse.candidates(original_candidates,pe,entry,anchors,**options)
        try:result=original_resolve(catalog,files,**kwargs)
        finally:x86_signature.candidates=original_candidates
        result['hmi_candidate_reuse']={'seed_verified':previous is not None,'seed_catalog_sha256':previous['catalog_sha256'] if previous else None,'hits':reuse.hits if reuse else 0,'policy_sha256':digest(Path(__file__).read_bytes()),'fresh_sdk_body_context_and_dependency_validation':True,'caller_dependent_rows_use_full_search':True}
        return result
    abi_binding.resolve_catalog=resolve
    # Keep policy versions out of each other's cache namespaces.
    cache=Path(args.abi_cache_root)/('candidate-'+digest(Path(__file__).read_bytes())[:12])
    result=materialize.materialize(args.scope_base_json,args.engine_file,args.engine_sha256,args.output_directory,
        engine_file_name=args.engine_file_name,abi_catalog=args.abi_catalog,progress_file=args.progress_file,abi_cache_root=cache)
    print(json.dumps(result,ensure_ascii=False,indent=2))

if __name__=='__main__':main()
