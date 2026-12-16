"""A guarded, read-only page-ID accessor when identical native getters diverge.

Keep the native PageArchiveId locator ambiguous. Prove its unchanged field using
both window-service add/remove callers, then generate a typed field reader with
runtime table, code and project ownership guards. Never call an ambiguous RVA.
"""
from pathlib import Path
import json,hashlib

ROOT=Path(__file__).resolve().parents[1]
NATIVE=ROOT/'vendor/mcgs-engineering/assets/pro-native-bridge'

def prove(resolution_file):
    import pefile,capstone
    from capstone.x86 import X86_OP_IMM,X86_OP_REG,X86_OP_MEM,X86_REG_ECX,X86_REG_EBP
    result=json.loads(Path(resolution_file).read_text(encoding='utf-8'))
    rows=[r for r in result['functions'] if 'PageArchiveId' in r.get('names',[]) and r['module']=='editor']
    if not rows:raise ValueError('No page archive getter contract')
    row=rows[0]
    if row['status']=='resolved':return None
    candidates=set(row.get('candidate_rvas',[]))
    if not candidates:raise ValueError('No structurally matched page archive getter candidates')
    file=Path(result['local_actual_module_paths']['editor']);raw=file.read_bytes()
    if hashlib.sha256(raw).hexdigest()!=result['modules']['editor']['actual']['sha256']:raise ValueError('Editor changed since resolution')
    pe=pefile.PE(data=raw,fast_load=True);d=capstone.Cs(capstone.CS_ARCH_X86,capstone.CS_MODE_32);d.detail=True
    profile=json.loads((NATIVE/'delivery/source/artifacts/static/read-tree-guard-profile.json').read_text(encoding='utf-8'))
    table=next(t for t in profile['vtable_guards'] if t['name']=='UserWindowObjectManager.IUserWindowService')
    def terminal(v):
        seen=set()
        while v not in seen:
            seen.add(v);b=pe.get_data(v,5)
            if b[0]!=0xE9:return v
            v+=5+int.from_bytes(b[1:],'little',signed=True)
        raise ValueError('Cyclic entry')
    def body(v):
        out=[]
        for i in d.disasm(pe.get_data(v,4096),v):
            out.append(i)
            if i.mnemonic=='ret':return out
        raise ValueError('Incomplete caller')
    witnessed=[]
    for slot in (3,4):
        reference=int(table['slot_entry_rvas'][slot],0);mapped=result['rva_maps']['editor'].get(hex(reference))
        if not mapped:raise ValueError('Window service caller is not bound')
        entry=mapped['actual_rva'];instructions=body(terminal(entry));hits=[]
        for n,i in enumerate(instructions):
            if not n or i.mnemonic!='call' or i.operands[0].type!=X86_OP_IMM:continue
            target=terminal(i.operands[0].imm)
            if target not in candidates:continue
            previous=instructions[n-1]
            if previous.mnemonic!='mov' or previous.operands[0].type!=X86_OP_REG or previous.operands[0].reg!=X86_REG_ECX or previous.operands[1].type!=X86_OP_MEM or previous.operands[1].mem.base!=X86_REG_EBP or previous.operands[1].mem.disp>=0:continue
            hits.append({'slot':slot,'reference_entry_rva':reference,'entry_rva':entry,'entry_bytes':pe.get_data(entry,5).hex(),
                'callsite_rva':previous.address,'callsite_bytes':pe.get_data(previous.address,i.address+i.size-previous.address).hex(),
                'callee_entry_rva':i.operands[0].imm,'callee_entry_bytes':pe.get_data(i.operands[0].imm,5).hex(),'target_rva':target})
        if len(hits)!=1:raise ValueError('Archive getter caller role is not unique')
        witnessed.append(hits[0])
    if witnessed[0]['target_rva']!=witnessed[1]['target_rva']:raise ValueError('Window add/remove callers disagree on archive identity')
    target=witnessed[0]['target_rva'];instructions=body(target)
    expected=['push ebp','mov ebp, esp','push ecx','mov dword ptr [ebp - 4], ecx','mov eax, dword ptr [ebp - 4]','mov eax, dword ptr [eax + 0x10]','mov esp, ebp','pop ebp','ret ']
    if [i.mnemonic+' '+i.op_str for i in instructions]!=expected:raise ValueError('Archive getter does not preserve the complete typed field-read contract')
    data=pe.get_data(target,instructions[-1].address+instructions[-1].size-target)
    return {'schema':'hmi-window-archive-field-proof/v1','editor_sha256':hashlib.sha256(raw).hexdigest(),'reference_native_locator_status':row['status'],
        'reference_rva':row['reference_rva'],'global_candidates_retained':sorted(candidates),'native_ambiguous_rva_called':False,
        'target_type':'UserWindowObject.IObject','field_offset':0x10,'field_type':'Int32','actual_getter_rva':target,'getter_bytes':data.hex(),'caller_roles':witnessed,
        'semantic_role':'window service add and remove use the same complete archive-ID field accessor','other_object_offsets_inferred':False}

def source(proof,root_offset):
    checks=[]
    for role in proof['caller_roles']:
        checks.append('NativeMemory.Require(NativeMemory.Ptr(table,'+str(role['slot']*4)+')==NativeMemory.Add(engine.ImageBase,'+str(role['entry_rva'])+'),"Archive-ID window-service entry changed.");')
        for address,blob in [('entry_rva','entry_bytes'),('callsite_rva','callsite_bytes'),('callee_entry_rva','callee_entry_bytes')]:checks.append('Check('+str(role[address])+',"'+role[blob]+'");')
    checks.append('Check('+str(proof['actual_getter_rva'])+',"'+proof['getter_bytes']+'");')
    return '''// HMI Studio derivative: read-only, caller-verified page archive identity.
using System;using System.Reflection;
namespace McgsInternalBridge {
 internal sealed class HmiWindowArchiveAccessor {
  readonly NativeEngine engine;HmiWindowArchiveAccessor(NativeEngine value){engine=value;}
  internal static T Bind<T>(NativeEngine engine)where T:class {
   var signature=typeof(T).GetMethod("Invoke");NativeMemory.Require(signature!=null&&signature.ReturnType==typeof(int)&&signature.GetParameters().Length==1&&signature.GetParameters()[0].ParameterType==typeof(IntPtr),"Archive-ID accessor delegate contract differs.");
   return (T)(object)Delegate.CreateDelegate(typeof(T),new HmiWindowArchiveAccessor(engine),typeof(HmiWindowArchiveAccessor).GetMethod("Read",BindingFlags.Instance|BindingFlags.NonPublic),true);
  }
  void Check(int rva,string expected){IntPtr at=NativeMemory.Add(engine.ImageBase,rva);engine.Rva(at);NativeMemory.Require(BitConverter.ToString(NativeMemory.Bytes(at,expected.Length/2)).Replace("-","").Equals(expected,StringComparison.OrdinalIgnoreCase),"Archive-ID caller/accessor code changed; prepare this installation again.");}
  int Read(IntPtr page){
   var context=engine.Attach();IntPtr root=NativeProjectIdentity.RootDocument(engine);
   NativeMemory.Require(NativeMemory.Ptr(root,ROOT_OFFSET)==context.ObjectModel&&NativeEngineeringProjectScope.SameFile(NativeStrategyProfile.ReadBorrowedCString(NativeMemory.Add(root,0x24),2048),NativeEngineeringProjectScope.ExpectedProjectPath),"Archive-ID owned project/context differs.");
   engine.RequireTable(page,"UserWindowObject.IObject");IntPtr table=NativeMemory.Ptr(context.WindowService,0);
   CHECKS
   return NativeMemory.I32(page,0x10);
  }
 }
}
'''.replace('ROOT_OFFSET',str(root_offset)).replace('CHECKS','\n   '.join(checks))
