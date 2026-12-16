"""Typed CView document back-pointer reader, retaining the caller's owner check."""
from pathlib import Path
import json,gzip
ROOT=Path(__file__).resolve().parents[1]
NATIVE=ROOT/'vendor/mcgs-engineering/assets/pro-native-bridge'

def prove(resolution_file):
    import pefile
    r=json.loads(Path(resolution_file).read_text(encoding='utf-8'))
    if r['modules']['mfc']['actual']['sha256']!=r['modules']['mfc']['reference']['sha256']:raise ValueError('No equivalent MFC CView layout evidence')
    catalog=json.loads(gzip.decompress((NATIVE/'abi-adapter/catalogs/reference.json.gz').read_bytes()))
    model=next(m for m in catalog['signatures'] if m['id']=='editor:0x2468e0:32')
    if model['bytes_hex']!='558bec51894dfc8b45fc8b40748be55dc3':raise ValueError('Complete reference CView field accessor contract changed')
    t=next(t for t in r['types'] if t['module']=='editor' and t['status']=='resolved' and t['reference']['vtable_rva']==0xD9041C)
    pe=pefile.PE(str(r['local_actual_module_paths']['editor']),fast_load=True)
    if __import__('hashlib').sha256(Path(r['local_actual_module_paths']['editor']).read_bytes()).hexdigest()!=r['modules']['editor']['actual']['sha256']:raise ValueError('Editor changed')
    doc=next(t for t in r['types'] if t['module']=='editor' and t['status']=='resolved' and t['reference']['vtable_rva']==0xDC4D94)
    bodies=[f for f in r['functions'] if f['module']=='editor' and 'DocBeforeModify' in f.get('names',[]) and f['status']=='resolved']
    if not bodies or len({f['actual_rva'] for f in bodies})!=1:raise ValueError('No unique original before-modify body')
    body=bodies[0];found=[]
    for slot in range(96,106):
        entry=pe.get_dword_at_rva(doc['actual']['vtable_rva']+slot*4)-pe.OPTIONAL_HEADER.ImageBase
        v=entry;chain=[];seen=set()
        while 0<=v<pe.OPTIONAL_HEADER.SizeOfImage and v not in seen:
            seen.add(v);data=pe.get_data(v,5)
            if not data or data[0]!=0xE9:break
            chain.append({'rva':v,'bytes':data.hex()});v+=5+int.from_bytes(data[1:],'little',signed=True)
        if v==body['actual_rva']:found.append((slot,entry,chain))
    if len(found)!=1:raise ValueError('No unique typed document before-modify virtual role')
    slot,entry,chain=found[0]
    return {'schema':'hmi-view-document-field/v1','reference_complete_getter':model['id'],'reference_field_offset':0x74,'actual_field_offset':0x74,'mfc_complete_content_equivalent':True,'view_type':t['actual']['decorated_name'],'view_vtable_rva':t['actual']['vtable_rva'],'view_col_rva':t['actual']['col_rva'],'existing_document_pointer_equality_and_HWND_checks_retained':True,'ambiguous_native_getter_called':False,
        'before_modify_role':{'reference_slot':96,'actual_slot':slot,'actual_table_rva':doc['actual']['vtable_rva'],'actual_entry_rva':entry,'jump_chain':chain,'body_rva':body['actual_rva'],'body_bytes':body['actual_guard_bytes'],'reloc_offsets':body['actual_relocation_offsets'],'preferred_base':pe.OPTIONAL_HEADER.ImageBase,'body_proof_id':body['proof_id']}}

def source(p):
    role=p['before_modify_role'];checks=''.join('Check(engine,'+str(x['rva'])+',"'+x['bytes']+'",new int[0]);' for x in role['jump_chain'])
    checks+='Check(engine,'+str(role['body_rva'])+',"'+role['body_bytes']+'",new int[]{'+','.join(map(str,role['reloc_offsets']))+'});'
    return '''// HMI Studio: pure typed CView back pointer; caller still checks document equality.
using System;using System.Reflection;
namespace McgsInternalBridge {internal sealed class HmiViewDocumentAccessor {
 readonly NativeEngine engine;HmiViewDocumentAccessor(NativeEngine e){engine=e;}
 internal static T Bind<T>(NativeEngine e)where T:class{var s=typeof(T).GetMethod("Invoke");NativeMemory.Require(s!=null&&s.ReturnType==typeof(IntPtr)&&s.GetParameters().Length==1&&s.GetParameters()[0].ParameterType==typeof(IntPtr),"CView document getter signature differs.");return (T)(object)Delegate.CreateDelegate(typeof(T),new HmiViewDocumentAccessor(e),typeof(HmiViewDocumentAccessor).GetMethod("Read",BindingFlags.Instance|BindingFlags.NonPublic),true);}
 IntPtr Read(IntPtr view){NativeMemory.Require(EngineEntry.ExpectedUiThreadId>0&&NativeMemory.GetCurrentThreadId()==EngineEntry.ExpectedUiThreadId,"CView getter requires captured UI thread.");IntPtr table=NativeMemory.Ptr(view,0),col=NativeMemory.Ptr(table,-4);NativeMemory.Require(table==NativeMemory.Add(engine.ImageBase,VTABLE)&&col==NativeMemory.Add(engine.ImageBase,COL)&&NativeMemory.I32(col,4)==0&&NativeMemory.Ascii(NativeMemory.Add(NativeMemory.Ptr(col,12),8),256)=="TYPE","CView document field type differs.");return NativeMemory.Ptr(view,0x74);}
 internal static void VerifyBeforeModify(NativeEngine engine,IntPtr doc){IntPtr table=NativeMemory.Ptr(doc,0);NativeMemory.Require(table==NativeMemory.Add(engine.ImageBase,DOC_TABLE)&&NativeMemory.Ptr(table,SLOT_BYTES)==NativeMemory.Add(engine.ImageBase,DOC_ENTRY),"Document before-modify typed virtual role changed.");CHECKS}
 static void Check(NativeEngine engine,int rva,string text,int[] reloc){var expected=new byte[text.Length/2];for(int i=0;i<expected.Length;i++)expected[i]=Convert.ToByte(text.Substring(2*i,2),16);NativeCodeRelocation.RebaseDeltaInPlace(expected,reloc,unchecked(NativeMemory.U(engine.ImageBase)-PREFERRED));NativeMemory.Require(BitConverter.ToString(NativeMemory.Bytes(NativeMemory.Add(engine.ImageBase,rva),expected.Length))==BitConverter.ToString(expected),"Document before-modify code guard changed.");}
}}
'''.replace('VTABLE',str(p['view_vtable_rva'])).replace('COL',str(p['view_col_rva'])).replace('TYPE',p['view_type']).replace('DOC_TABLE',str(role['actual_table_rva'])).replace('SLOT_BYTES',str(role['actual_slot']*4)).replace('DOC_ENTRY',str(role['actual_entry_rva'])).replace('CHECKS',checks).replace('PREFERRED',str(role['preferred_base']))
