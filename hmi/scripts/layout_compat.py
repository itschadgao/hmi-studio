"""Explicit root-layout compatibility derived from an evidenced native accessor.

Produces a separate source stage. The pinned upstream tree and its archived
reference artifacts stay intact. Context equality checks are retained.
"""
from pathlib import Path,PureWindowsPath
import argparse,hashlib,json,re,shutil,sys

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
NATIVE=ROOT/'vendor/mcgs-engineering/assets/pro-native-bridge'
REFERENCE_OFFSET=0x2D4

def sha(raw):return hashlib.sha256(raw).hexdigest()
def write_json(file,value):file.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')

def detect(resolution_file):
    import pefile,capstone
    from capstone.x86 import X86_OP_MEM,X86_OP_IMM,X86_OP_REG,X86_REG_EAX,X86_REG_EBP,X86_REG_ECX
    resolution=json.loads(Path(resolution_file).read_text(encoding='utf-8'))
    file=Path(resolution['local_actual_module_paths']['editor']);raw=file.read_bytes()
    if sha(raw)!=resolution['modules']['editor']['actual']['sha256']:raise ValueError('Editor bytes changed after ABI resolution')
    def row(name):
        values=[r for r in resolution['functions'] if r['module']=='editor' and name in r.get('names',[]) and r['status']=='resolved']
        if not values or len({r['actual_rva'] for r in values})!=1:raise ValueError('Accessor identity is unavailable: '+name)
        return values[0]
    model,app=row('GetCurrentObjectModel'),row('GetAfxApp')
    pe=pefile.PE(data=raw,fast_load=True);decoder=capstone.Cs(capstone.CS_ARCH_X86,capstone.CS_MODE_32);decoder.detail=True
    for entry in (model,app):
        expected=bytes.fromhex(entry.get('actual_guard_bytes',''))
        if not expected or pe.get_data(entry['actual_rva'],len(expected))!=expected:raise ValueError('Resolved native function guard differs from current bytes')
    def terminal(address):
        seen=set()
        while address not in seen:
            seen.add(address);data=pe.get_data(address,5)
            if len(data)!=5:raise ValueError('Incomplete entry thunk')
            if data[0]!=0xE9:return address
            address+=5+int.from_bytes(data[1:5],'little',signed=True)
        raise ValueError('Cyclic entry thunk')
    def body(address):
        result=[]
        for instruction in decoder.disasm(pe.get_data(address,2048),address):
            result.append(instruction)
            if instruction.mnemonic=='ret':return result
        raise ValueError('Accessor has no bounded complete return path')
    def reg(op,value):return op.type==X86_OP_REG and op.reg==value
    def mem(op,base,disp):return op.type==X86_OP_MEM and op.mem.base==base and op.mem.index==0 and op.mem.disp==disp
    instructions=body(model['actual_rva']);by_address={i.address:n for n,i in enumerate(instructions)};matches=[]
    for n,call in enumerate(instructions[:-5]):
        if call.mnemonic!='call' or call.operands[0].type!=X86_OP_IMM or terminal(call.operands[0].imm)!=app['actual_rva']:continue
        load,store,compare,branch=instructions[n+1:n+5]
        if load.mnemonic!='mov' or not reg(load.operands[0],X86_REG_EAX) or not mem(load.operands[1],X86_REG_EAX,0x520):continue
        if store.mnemonic!='mov' or store.operands[0].type!=X86_OP_MEM or store.operands[0].mem.base!=X86_REG_EBP or not reg(store.operands[1],X86_REG_EAX):continue
        slot=store.operands[0].mem.disp
        if compare.mnemonic!='cmp' or not mem(compare.operands[0],X86_REG_EBP,slot) or compare.operands[1].type!=X86_OP_IMM or compare.operands[1].imm!=0 or branch.mnemonic!='jne':continue
        target=by_address.get(branch.operands[0].imm)
        if target is None:continue
        this,getter=instructions[target:target+2]
        if this.mnemonic!='mov' or not reg(this.operands[0],X86_REG_ECX) or not mem(this.operands[1],X86_REG_EBP,slot) or getter.mnemonic!='call' or getter.operands[0].type!=X86_OP_IMM:continue
        tail=instructions[target+2:]
        if any(i.mnemonic=='call' or i.mnemonic.startswith('j') or X86_REG_EAX in i.regs_access()[1] for i in tail):continue
        actual=terminal(getter.operands[0].imm);read=body(actual)
        if [i.mnemonic for i in read]!=['push','mov','push','mov','mov','mov','mov','pop','ret']:continue
        expected={0:'ebp',1:'ebp, esp',2:'ecx',3:'dword ptr [ebp - 4], ecx',4:'eax, dword ptr [ebp - 4]',6:'esp, ebp',7:'ebp',8:''}
        if any(read[k].op_str!=value for k,value in expected.items()):continue
        field=read[5]
        if not reg(field.operands[0],X86_REG_EAX) or field.operands[1].type!=X86_OP_MEM or field.operands[1].mem.base!=X86_REG_EAX or field.operands[1].mem.index:continue
        offset=field.operands[1].mem.disp
        if offset<=0 or offset>=0x1000 or offset%4:continue
        matches.append((actual,offset,read))
    if len(matches)!=1:raise ValueError('Cannot independently prove one root model accessor; no layout adaptation is allowed')
    actual,offset,read=matches[0]
    return {'schema':'hmi-root-layout-proof/v1','editor':str(file),'editor_sha256':sha(raw),'field':'C0DocManage.ObjectModel','reference_offset':REFERENCE_OFFSET,'actual_offset':offset,
        'model_function_rva':model['actual_rva'],'app_function_rva':app['actual_rva'],'accessor_rva':actual,
        'caller_bytes':pe.get_data(model['actual_rva'],instructions[-1].address+instructions[-1].size-model['actual_rva']).hex(),
        'accessor_bytes':pe.get_data(actual,read[-1].address+read[-1].size-actual).hex(),
        'accessor_instructions':[i.mnemonic+' '+i.op_str for i in read],
        'dataflow':'verified app getter -> app+0x520 root -> non-null branch -> this-only pointer field accessor -> unchanged return',
        'runtime_context_pointer_equality_retained':True,'other_object_layouts_inferred':False}

def derive(resolution_file,output):
    evidence=detect(resolution_file)
    from scripts.archive_accessor import prove as archive_proof,source as archive_source
    archive=archive_proof(resolution_file)
    from scripts.core_slots import prove as slot_proof,source as slot_source
    slots=slot_proof(resolution_file)
    from scripts.document_accessor import prove as document_proof,source as document_source
    document=document_proof(resolution_file)
    from scripts.view_accessor import prove as view_proof,source as view_source
    view=view_proof(resolution_file)
    output=Path(output).resolve()
    if not output.is_relative_to((ROOT/'data').resolve()) or output.exists():raise ValueError('Use a new compatibility directory inside this workspace data folder')
    vendor=json.loads((ROOT/'native-vendor-manifest.json').read_text(encoding='utf-8'))
    for item in vendor['files']:
        raw=(ROOT/'vendor/mcgs-engineering'/item['path']).read_bytes()
        if hashlib.sha1(f'blob {len(raw)}\0'.encode()+raw).hexdigest()!=item['sha']:raise ValueError('Pinned source changed: '+item['path'])
    sdk=output/'sdk';shutil.copytree(NATIVE,sdk,ignore=shutil.ignore_patterns('__pycache__','*.pyc'))
    stage=sdk/'delivery/source';manifest_file=stage/'source-and-dependency-manifest.json'
    manifest=json.loads(manifest_file.read_text(encoding='utf-8'));catalog_file=sdk/'abi-adapter/catalogs/source-addresses.json';catalog=json.loads(catalog_file.read_text(encoding='utf-8'))
    pattern=re.compile(r'(NativeMemory\.Ptr\((?:[A-Za-z_][\w.]*|[A-Za-z_][\w.]*\(\)),\s*)0x2D4\b',re.I)
    app_pattern=re.compile(r'([A-Za-z_][\w.]*)\.Address\(0xFBB578\)',re.I)
    changes=[];hashes={};shifts={};removed=0
    for row in manifest['sources']:
        file=stage/'sources'/row['name'];raw=file.read_bytes()
        if sha(raw)!=row['sha256']:raise ValueError('Base source manifest differs')
        bom=b'\xef\xbb\xbf' if raw.startswith(b'\xef\xbb\xbf') else b''
        text=raw.decode('utf-8-sig');patches=list(pattern.finditer(text));app_patches=list(app_pattern.finditer(text))
        interceptor=[]
        if archive and row['name']=='NativePageControlPreparation.cs':
            original='internal T Bind<T>(string group,string name)where T:class{Current();return Group(group).Bind<T>(name);}'
            replacement='internal T Bind<T>(string group,string name)where T:class{Current();if(group=="page"&&name=="PageArchiveId")return HmiWindowArchiveAccessor.Bind<T>(Engine);return Group(group).Bind<T>(name);}'
            if text.count(original)!=1:raise ValueError('Page accessor binding contract changed')
            start=text.index(original);interceptor.append((start,start+len(original),replacement))
        if archive and row['name']=='strategy-properties__NativeStrategyProfile.cs':
            original='internal T Bind<T>(string key)where T:class{'
            if text.count(original)!=1:raise ValueError('Shared accessor binding contract changed')
            start=text.index(original)+len(original);interceptor.append((start,start,'if(key=="PageArchiveId")return HmiWindowArchiveAccessor.Bind<T>(Engine);'))
        if slots and row['name']=='NativeOperations.functional.cs':
            original='NativeAbiTargetProfiles.CheckPaths(item,"root virtual slot",profile,path);'
            if text.count(original)!=1:raise ValueError('Core virtual slot guard contract changed')
            start=text.index(original);interceptor.append((start,start,'if(HmiCoreSlotContracts.Verify(this,item,instance,slot,method))return method;'))
        if row['name']=='NativeLazyFunctionProfile.cs':
            original='internal T Bind<T>(string name)where T:class{'
            if text.count(original)!=1:raise ValueError('Lazy getter binding contract changed')
            start=text.index(original)+len(original);interceptor.append((start,start,'if(name=="DrawingViewGetDocument"&&Relative=="coverage-20261101/references-view/live-label-abi-profile.json")return HmiViewDocumentAccessor.Bind<T>(Engine);'))
        if row['name']=='NativeCurrentTemplateControlOperations.cs':
            original='Shared.Slot(doc,96,0x3CBE6);'
            if text.count(original)!=1:raise ValueError('Document before-modify role check changed')
            start=text.index(original);interceptor.append((start,start+len(original),'HmiViewDocumentAccessor.VerifyBeforeModify(Engine,doc);'))
        if row['name']=='NativePageControlPreparation.cs':
            original='Engine.Children(page);Document(page,id);return page;'
            replacement='Document(page,id);return page;'
            if text.count(original)!=1:raise ValueError('Loaded page document contract changed')
            start=text.index(original);interceptor.append((start,start+len(original),replacement))
            original='IntPtr doc=NativeMemory.Ptr(page,0x14);'
            if text.count(original)!=1:raise ValueError('Native document identity accessor contract changed')
            start=text.index(original);interceptor.append((start,start+len(original),'IntPtr doc=HmiWindowDocumentAccessor.Get(Engine,page);'))
        if not patches and not app_patches and not interceptor:continue
        spans=[entry for field in ('entries','source_guards','source_ordinals') for entry in catalog.get(field,[]) if PureWindowsPath(entry['source']).name==row['name']]
        for match in patches:
            start=match.end()-5 # the literal length is unchanged (0xNNN).
            if any(start<e['end'] and match.end()>e['start'] for e in spans):raise ValueError('Root-layout patch overlaps a classified PE address')
        changed_text=pattern.sub(lambda m:m.group(1)+f"0x{evidence['actual_offset']:03X}",text)
        transformations=[]
        for match in app_patches:
            replacement='NativeProjectIdentity.Functions('+match.group(1)+').Bind<NativeEngine.CdeclPointer>("GetAfxApp")()'
            transformations.append((match.start(),match.end(),replacement))
        transformations.extend(interceptor);transformations.sort(key=lambda x:x[0])
        for a,b,value in reversed(transformations):changed_text=changed_text[:a]+value+changed_text[b:]
        changed=bom+changed_text.encode('utf-8');shifts[row['name']]=transformations
        file.write_bytes(changed);hashes[row['name']]=sha(changed)
        changes.append({'name':row['name'],'before_sha256':row['sha256'],'after_sha256':sha(changed),'sites':len(patches),'guarded_app_getter_sites':len(app_patches)})
        row['sha256']=sha(changed)
    if sum(c['sites'] for c in changes)!=41:raise ValueError('Reviewed root-model field occurrence count changed; inspect this source version')
    def remap(position,patches):return position+sum(len(value)-(b-a) for a,b,value in patches if b<=position)
    for field in ('entries','source_guards','source_ordinals'):
        retained=[]
        for entry in catalog.get(field,[]):
            name=PureWindowsPath(entry['source']).name
            if name in hashes:
                replacements=shifts[name]
                overlaps=[(a,b) for a,b,value in replacements if entry['start']<b and entry['end']>a]
                if overlaps:
                    approved=entry['original_literal'].lower()=='0xfbb578' or (name=='NativeCurrentTemplateControlOperations.cs' and entry['original_literal'].lower()=='0x3cbe6')
                    if field!='entries' or not approved or not all(a<=entry['start'] and entry['end']<=b for a,b in overlaps):raise ValueError('Transformation overlaps another classified source span')
                    if entry['original_literal'].lower()=='0xfbb578':removed+=1
                    continue
                entry['source_sha256']=hashes[name];entry['start']=remap(entry['start'],replacements);entry['end']=remap(entry['end'],replacements)
                for consumer in entry.get('consumers',[]):consumer['offset']=remap(consumer['offset'],replacements)
                actual=(stage/'sources'/name).read_bytes().decode('utf-8-sig')
                if actual[entry['start']:entry['end']]!=entry['original_literal']:raise ValueError('Derived classified source span changed: '+name+' / '+entry['original_literal'])
            retained.append(entry)
        catalog[field]=retained
    if removed!=sum(c['guarded_app_getter_sites'] for c in changes):raise ValueError('Removed app address source inventory differs')
    if archive:
        name='HmiWindowArchiveAccessor.cs';data=archive_source(archive,evidence['actual_offset']).encode('utf-8');(stage/'sources'/name).write_bytes(data)
        manifest['sources'].append({'name':name,'sha256':sha(data)});manifest['source_count']=len(manifest['sources'])
        changes.append({'name':name,'before_sha256':None,'after_sha256':sha(data),'sites':0,'guarded_app_getter_sites':0,'added':True})
    if slots:
        name='HmiCoreSlotContracts.cs';data=slot_source(slots).encode('utf-8');(stage/'sources'/name).write_bytes(data)
        manifest['sources'].append({'name':name,'sha256':sha(data)});manifest['source_count']=len(manifest['sources'])
        changes.append({'name':name,'before_sha256':None,'after_sha256':sha(data),'sites':0,'guarded_app_getter_sites':0,'added':True})
    name='HmiWindowDocumentAccessor.cs';data=document_source(document).encode('utf-8');(stage/'sources'/name).write_bytes(data)
    manifest['sources'].append({'name':name,'sha256':sha(data)});manifest['source_count']=len(manifest['sources'])
    changes.append({'name':name,'before_sha256':None,'after_sha256':sha(data),'sites':0,'guarded_app_getter_sites':0,'added':True})
    name='HmiViewDocumentAccessor.cs';data=view_source(view).encode('utf-8');(stage/'sources'/name).write_bytes(data);manifest['sources'].append({'name':name,'sha256':sha(data)});manifest['source_count']=len(manifest['sources'])
    changes.append({'name':name,'before_sha256':None,'after_sha256':sha(data),'sites':0,'guarded_app_getter_sites':0,'added':True})
    provenance={'base_commit':vendor['commit'],'field':evidence['field'],'reference_offset':REFERENCE_OFFSET,'actual_offset':evidence['actual_offset'],'evidence':evidence,'source_changes':changes,'legacy_app_address_replaced_by_guarded_native_getter':True,'removed_unnecessary_app_rva_sites':removed,'archived_upstream_reference_artifacts_unchanged':True,'compiled_derivative_sources_manifested':True,'readonly_archive_accessor_proof':archive,'typed_core_slot_proofs':slots,'loaded_documents_are_inspected_without_forcing_tree_generation':True,'native_document_query_proof':document,'view_document_field_proof':view}
    manifest['hmi_root_layout_compatibility']=provenance;catalog['hmi_root_layout_compatibility']={'field':evidence['field'],'reference_offset':REFERENCE_OFFSET,'actual_offset':evidence['actual_offset']}
    write_json(manifest_file,manifest);write_json(catalog_file,catalog);write_json(output/'compatibility-evidence.json',provenance)
    binding=sdk/'abi-adapter/abi_binding.py';text=binding.read_text(encoding='utf-8')
    old="'object_layout_offsets_changed': False"
    if text.count(old)!=1:raise ValueError('Layout reporting contract changed')
    binding.write_text(text.replace(old,"'object_layout_offsets_changed': "+str(evidence['actual_offset']!=REFERENCE_OFFSET)),encoding='utf-8')
    return {'adaptation_required':True,'sdk_root':str(sdk),'source_stage':str(stage),'evidence_file':str(output/'compatibility-evidence.json'),'actual_offset':evidence['actual_offset']}

if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf-8');parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--resolution',required=True,type=Path);parser.add_argument('--output',required=True,type=Path);args=parser.parse_args()
    print(json.dumps(derive(args.resolution,args.output),ensure_ascii=False,indent=2))
