"""Prove and guard the native page document query shared by first/next readers."""
from pathlib import Path
import json,hashlib

ROOT=Path(__file__).resolve().parents[1]
NATIVE=ROOT/'vendor/mcgs-engineering/assets/pro-native-bridge'

def prove(resolution_file):
    import pefile,capstone
    from capstone.x86 import X86_OP_IMM
    r=json.loads(Path(resolution_file).read_text(encoding='utf-8'));raw=Path(r['local_actual_module_paths']['editor']).read_bytes()
    if hashlib.sha256(raw).hexdigest()!=r['modules']['editor']['actual']['sha256']:raise ValueError('Editor changed')
    p=json.loads((NATIVE/'delivery/source/artifacts/static/read-tree-guard-profile.json').read_text(encoding='utf-8'));table=next(t for t in p['vtable_guards'] if t['name']=='UserWindowObject.IObject')
    t=next(t for t in r['types'] if t['module']=='editor' and t['status']=='resolved' and t['reference']['vtable_rva']==int(table['rva'],0))
    pe=pefile.PE(data=raw,fast_load=True);pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_BASERELOC']]);d=capstone.Cs(capstone.CS_ARCH_X86,capstone.CS_MODE_32);d.detail=True
    def terminal(v):
        seen=set()
        while v not in seen:
            seen.add(v);b=pe.get_data(v,5)
            if b[0]!=0xE9:return v
            v+=5+int.from_bytes(b[1:],'little',signed=True)
        raise ValueError('Cyclic query entry')
    def body(v):
        items=[]
        for i in d.disasm(pe.get_data(v,4096),v):
            items.append(i)
            if i.mnemonic=='ret':return items
        raise ValueError('No complete document query return')
    roles=[]
    for slot in (17,18):
        entry=t['actual']['slot_entry_rvas'][slot];items=body(terminal(entry));hits=[]
        for n in range(len(items)-7):
            x=items[n:n+8]
            if [i.mnemonic for i in x]!=['mov','mov','push','mov','add','push','mov','call']:continue
            if not x[0].op_str.startswith('eax, dword ptr [ebp - ') or x[1].op_str!='ecx, dword ptr [eax + 0x10]' or x[2].op_str!='ecx' or x[4].op_str!='edx, 0xc' or x[5].op_str!='edx':continue
            local=x[0].op_str[len('eax, '):]
            if x[3].op_str!='edx, '+local or x[6].op_str!='ecx, '+local or x[7].operands[0].type!=X86_OP_IMM:continue
            hits.append({'slot':slot,'entry_rva':entry,'entry_bytes':pe.get_data(entry,5).hex(),'callsite_rva':x[0].address,'callsite_bytes':pe.get_data(x[0].address,x[-1].address+x[-1].size-x[0].address).hex(),'query_entry_rva':x[-1].operands[0].imm})
        if len(hits)!=1:raise ValueError('Page name/ID query dataflow is not unique')
        roles.append(hits[0])
    targets={terminal(x['query_entry_rva']) for x in roles}
    if len(targets)!=1:raise ValueError('Page first/next document queries disagree')
    target=next(iter(targets));items=body(target)
    if items[-1].op_str!='8':raise ValueError('Document query is not the evidenced thiscall(name-reference, ID) ABI')
    if not any(i.mnemonic=='cmp' and ' + 0x258]' in i.op_str for i in items) or not any(i.mnemonic=='add' and i.op_str.endswith('0x25c') for i in items):raise ValueError('Document query does not verify the existing ID/name fields')
    size=items[-1].address+items[-1].size-target;reloc=[int(e.rva-target) for b in pe.DIRECTORY_ENTRY_BASERELOC for e in b.entries if e.type==3 and target<=e.rva<target+size]
    return {'schema':'hmi-page-document-query-proof/v1','editor_sha256':hashlib.sha256(raw).hexdigest(),'query_rva':target,'query_bytes':pe.get_data(target,size).hex(),'query_relocations':reloc,'preferred_base':pe.OPTIONAL_HEADER.ImageBase,
        'entry_rva':roles[0]['query_entry_rva'],'entry_bytes':pe.get_data(roles[0]['query_entry_rva'],5).hex(),'caller_roles':roles,'name_storage_offset':12,'archive_id_offset':16,'callee_pops_argument_bytes':8,'existing_document_id_name_checks_retained':True}

def source(p):
    guards=[]
    for role in p['caller_roles']:
        guards.append('NativeMemory.Require(NativeMemory.Ptr(table,'+str(role['slot']*4)+')==NativeMemory.Add(engine.ImageBase,'+str(role['entry_rva'])+'),"Page query caller slot changed.");')
        for addr,data in [('entry_rva','entry_bytes'),('callsite_rva','callsite_bytes')]:guards.append('Check(engine,'+str(role[addr])+',"'+role[data]+'",new int[0]);')
    guards.append('Check(engine,'+str(p['entry_rva'])+',"'+p['entry_bytes']+'",new int[0]);')
    guards.append('Check(engine,'+str(p['query_rva'])+',"'+p['query_bytes']+'",new int[]{'+','.join(map(str,p['query_relocations']))+'});')
    return '''// HMI Studio: exact native document query; all downstream identity checks stay.
using System;using System.Runtime.InteropServices;
namespace McgsInternalBridge {internal static class HmiWindowDocumentAccessor {
 [UnmanagedFunctionPointer(CallingConvention.ThisCall)]delegate IntPtr Query(IntPtr self,IntPtr name,int id);
 internal static IntPtr Get(NativeEngine engine,IntPtr page){engine.RequireTable(page,"UserWindowObject.IObject");IntPtr table=NativeMemory.Ptr(page,0);GUARDS return engine.Bind<Query>(NativeMemory.Add(engine.ImageBase,ENTRY))(page,NativeMemory.Add(page,0xC),NativeMemory.I32(page,0x10));}
 static void Check(NativeEngine engine,int rva,string text,int[] reloc){var expected=new byte[text.Length/2];for(int i=0;i<expected.Length;i++)expected[i]=Convert.ToByte(text.Substring(2*i,2),16);NativeCodeRelocation.RebaseDeltaInPlace(expected,reloc,unchecked(NativeMemory.U(engine.ImageBase)-PREFERRED));NativeMemory.Require(BitConverter.ToString(NativeMemory.Bytes(NativeMemory.Add(engine.ImageBase,rva),expected.Length))==BitConverter.ToString(expected),"Page document query code changed; prepare this installation again.");}
}}
'''.replace('GUARDS',''.join(guards)).replace('ENTRY',str(p['entry_rva'])).replace('PREFERRED',str(p['preferred_base']))
