"""Add exact CRuntimeClass data proofs to the unchanged native function evidence."""
from pathlib import Path
import argparse,copy,hashlib,json,sys

ROOT=Path(__file__).resolve().parents[1]

def enrich(result,stage):
    import pefile,capstone
    from capstone.x86 import X86_OP_IMM,X86_REG_EAX
    result=copy.deepcopy(result);raw=Path(result['local_actual_module_paths']['editor']).read_bytes()
    if hashlib.sha256(raw).hexdigest()!=result['modules']['editor']['actual']['sha256']:raise ValueError('Editor bytes changed')
    pe=pefile.PE(data=raw,fast_load=True);decoder=capstone.Cs(capstone.CS_ARCH_X86,capstone.CS_MODE_32);decoder.detail=True
    profile=json.loads((stage/'artifacts/coverage-20261101/usable-edit-0001/page-control-prep/current-template-control-abi-profile.v2.json').read_text(encoding='utf-8'))
    evidence=[]
    for cls in profile['classes']:
        if cls['class_name'] not in {'CDrawObj','CDrawRect','CDrawLabel','CDrawLine','CDrawButton','CDrawEdit'}:continue
        ref=int(cls['runtime_class_rva'],0);old=result['rva_maps']['editor'].get(hex(ref))
        vt=int(cls['primary']['vtable_rva'],0);rows=[t for t in result['types'] if t['module']=='editor' and t['status']=='resolved' and t['reference']['vtable_rva']==vt]
        if len(rows)!=1:raise ValueError('No unique typed primary runtime-class table')
        entry=rows[0]['actual']['slot_entry_rvas'][0];v=entry;chain=[];seen=set()
        while v not in seen:
            seen.add(v);data=pe.get_data(v,5)
            if data[0]!=0xE9:break
            chain.append({'rva':v,'bytes':data.hex()});v+=5+int.from_bytes(data[1:],'little',signed=True)
        items=[]
        for i in decoder.disasm(pe.get_data(v,128),v):
            items.append(i)
            if i.mnemonic=='ret':break
        if [i.mnemonic for i in items]!=['push','mov','push','mov','mov','mov','pop','ret'] or [items[i].op_str for i in (0,1,2,3,5,6,7)]!=['ebp','ebp, esp','ecx','dword ptr [ebp - 4], ecx','esp, ebp','ebp','']:raise ValueError('Runtime-class getter is not a complete pure constant return')
        value=items[4]
        if value.operands[0].reg!=X86_REG_EAX or value.operands[1].type!=X86_OP_IMM:raise ValueError('Invalid runtime-class return')
        actual=value.operands[1].imm-pe.OPTIONAL_HEADER.ImageBase
        name=pe.get_string_at_rva(pe.get_dword_at_rva(actual)-pe.OPTIONAL_HEADER.ImageBase).decode('ascii')
        size=pe.get_dword_at_rva(actual+4);schema=pe.get_dword_at_rva(actual+8)
        if name!=cls['class_name'] or size!=cls['size'] or schema!=cls['runtime_class_schema']:raise ValueError('Native runtime class name/size/schema differs: '+cls['class_name'])
        if old and old['actual_rva']!=actual:raise ValueError('Conflicting runtime-class data proofs')
        identifier='hmi:runtime-class:'+name
        proof={'id':identifier,'kind':'hmi-RTTI-and-pure-MFC-runtime-class-data','module':'editor','reference_rva':ref,'actual_rva':actual,
            'type_proof_id':rows[0]['id'],'getter_entry_rva':entry,'getter_body_rva':v,'getter_bytes':pe.get_data(v,items[-1].address+items[-1].size-v).hex(),'jump_chain':chain,
            'name':name,'size':size,'schema':schema,'native_function_invoked':False,'address_proof_scope':'data-address-only'}
        result['proofs'].append(proof);result['rva_maps']['editor'][hex(ref)]={'actual_rva':actual,'kind':'hmi-runtime-class-data','proof_id':identifier,'proof_ids':[identifier]};evidence.append(proof)
    result['hmi_runtime_class_data_proofs']=evidence
    result['summary']['mapped_addresses']=sum(len(v) for v in result['rva_maps'].values())
    return result

def main():
    sys.stdout.reconfigure(encoding='utf-8');p=argparse.ArgumentParser(description=__doc__)
    for arg in ('sdk-root','scope-base-json','engine-file','engine-sha256','output-directory','abi-catalog','abi-cache-root','progress-file'):p.add_argument('--'+arg,required=True)
    p.add_argument('--engine-file-name')
    args=p.parse_args();sdk=Path(args.sdk_root).resolve();sys.path.insert(0,str(sdk/'portable-engine'))
    import materialize
    materialize.binder_module()
    import abi_binding
    original=abi_binding.resolve_selected
    def resolve(*a,**kw):
        result,cache=original(*a,**kw)
        return enrich(result,sdk/'delivery/source'),dict(cache,hmi_runtime_class_data_proofs=True)
    abi_binding.resolve_selected=resolve
    result=materialize.materialize(args.scope_base_json,args.engine_file,args.engine_sha256,args.output_directory,engine_file_name=args.engine_file_name,abi_catalog=args.abi_catalog,abi_cache_root=args.abi_cache_root,progress_file=args.progress_file)
    print(json.dumps(result,ensure_ascii=False,indent=2))

if __name__=='__main__':main()
