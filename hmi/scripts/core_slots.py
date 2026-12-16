"""Resolve a virtual entry's role through its independently located full body.

The global thunk remains ambiguous. The generated guard accepts only the exact
typed slot, its JMP chain and the already proved complete terminal function.
"""
from pathlib import Path
import json,hashlib,gzip

ROOT=Path(__file__).resolve().parents[1]
NATIVE=ROOT/'vendor/mcgs-engineering/assets/pro-native-bridge'

def prove(resolution_file):
    import pefile,capstone
    result=json.loads(Path(resolution_file).read_text(encoding='utf-8'))
    catalog=json.loads(gzip.decompress((NATIVE/'abi-adapter/catalogs/reference.json.gz').read_bytes()))
    profile=json.loads((NATIVE/'delivery/source/artifacts/static/read-tree-guard-profile.json').read_text(encoding='utf-8'))
    raw=Path(result['local_actual_module_paths']['editor']).read_bytes()
    if hashlib.sha256(raw).hexdigest()!=result['modules']['editor']['actual']['sha256']:raise ValueError('Editor changed')
    pe=pefile.PE(data=raw,fast_load=True);pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_BASERELOC']]);d=capstone.Cs(capstone.CS_ARCH_X86,capstone.CS_MODE_32)
    plans=[]
    for table in profile['vtable_guards']:
        table_ref=int(table['rva'],0)
        types=[t for t in result['types'] if t['module']=='editor' and t['status']=='resolved' and t['reference']['vtable_rva']==table_ref]
        if len(types)!=1:continue
        actual=types[0]['actual']
        for slot,value in enumerate(table['slot_entry_rvas']):
            reference=int(value,0)
            if hex(reference) in result['rva_maps']['editor']:continue
            models=[m for m in catalog['signatures'] if m['module']=='editor' and m['reference_rva']==reference and m.get('first_is_direct_thunk')]
            targets={t['reference_target_rva'] for m in models for t in m.get('transfers',[]) if t.get('kind')=='jump'}
            if len(targets)!=1 or slot>=len(actual['slot_entry_rvas']):continue
            body_ref=next(iter(targets));bindings=[f for f in result['functions'] if f['module']=='editor' and f['reference_rva']==body_ref and f['status']=='resolved']
            if not bindings or len({f['actual_rva'] for f in bindings})!=1:continue
            body=bindings[0]['actual_rva'];cursor=actual['slot_entry_rvas'][slot];chain=[];seen=set()
            while cursor!=body and cursor not in seen:
                seen.add(cursor);data=pe.get_data(cursor,5)
                if len(data)!=5 or data[0]!=0xE9:break
                chain.append({'rva':cursor,'bytes':data.hex()});cursor+=5+int.from_bytes(data[1:],'little',signed=True)
            if cursor!=body or not chain:continue
            instructions=[]
            for i in d.disasm(pe.get_data(body,512),body):
                instructions.append(i)
                if i.mnemonic=='ret':break
            if not instructions or instructions[-1].mnemonic!='ret':continue
            body_length=instructions[-1].address+instructions[-1].size-body
            # Require a complete supplied body model, rather than a short prolog.
            if not any(m['module']=='editor' and m['reference_rva']==body_ref and m['match_length']>=body_length for m in catalog['signatures']):continue
            offsets=[int(x.rva-body) for block in getattr(pe,'DIRECTORY_ENTRY_BASERELOC',[]) for x in block.entries if x.type==3 and body<=x.rva<body+body_length]
            plans.append({'table':table['name'],'slot':slot,'reference_entry_rva':reference,'reference_body_rva':body_ref,
                'actual_table_rva':actual['vtable_rva'],'actual_entry_rva':actual['slot_entry_rvas'][slot],
                'actual_body_rva':body,'body_bytes':pe.get_data(body,body_length).hex(),'body_relocation_offsets':offsets,'preferred_base':pe.OPTIONAL_HEADER.ImageBase,
                'jump_chain':chain,'body_proof_ids':[f['proof_id'] for f in bindings],
                'global_entry_locator_remains_unresolved':True,'virtual_slot_numbers_changed':False})
    return plans

def source(plans):
    blocks=[]
    for p in plans:
        checks=''.join('Check(engine,'+str(x['rva'])+',"'+x['bytes']+'",new int[0],'+str(p['preferred_base'])+');' for x in p['jump_chain'])
        checks+='Check(engine,'+str(p['actual_body_rva'])+',"'+p['body_bytes']+'",new int[]{'+','.join(map(str,p['body_relocation_offsets']))+'},'+str(p['preferred_base'])+');'
        blocks.append('if(name=="'+p['table']+'"&&slot=='+str(p['slot'])+'){NativeMemory.Require(engine.Rva(NativeMemory.Ptr(instance,0))=='+str(p['actual_table_rva'])+'&&method==NativeMemory.Add(engine.ImageBase,'+str(p['actual_entry_rva'])+'),"Typed core slot entry changed.");'+checks+'return true;}')
    return '''// HMI Studio: typed slot -> complete independently located body guard.
using System;using System.Collections.Generic;
namespace McgsInternalBridge {internal static class HmiCoreSlotContracts {
 internal static bool Verify(NativeEngine engine,Dictionary<string,object> item,IntPtr instance,int slot,IntPtr method){string name=Convert.ToString(item["name"]);BLOCKS return false;}
 static void Check(NativeEngine engine,int rva,string text,int[] reloc,uint preferred){var expected=new byte[text.Length/2];for(int i=0;i<expected.Length;i++)expected[i]=Convert.ToByte(text.Substring(2*i,2),16);NativeCodeRelocation.RebaseDeltaInPlace(expected,reloc,unchecked(NativeMemory.U(engine.ImageBase)-preferred));var actual=NativeMemory.Bytes(NativeMemory.Add(engine.ImageBase,rva),expected.Length);NativeMemory.Require(BitConverter.ToString(actual)==BitConverter.ToString(expected),"Typed core slot complete body/JMP chain changed.");}
}}
'''.replace('BLOCKS','\n'.join(blocks))
