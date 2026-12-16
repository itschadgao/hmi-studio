"""Probe actual ACE+ADOX availability in both bundled PowerShell architectures."""
from pathlib import Path
import json,os,shutil,subprocess
from .runtime import RESOURCE_ROOT
FLAGS={'creationflags':subprocess.CREATE_NO_WINDOW} if os.name=='nt' else {}
ACCESS_URL='https://support.microsoft.com/en-us/access/download-and-install-microsoft-365-access-runtime'

def candidates():
    paths=[]
    if os.environ.get('MCGS_PWSH'):paths.append(os.environ['MCGS_PWSH'])
    for arch in ('x64','x86'):paths.append(str(RESOURCE_ROOT/'runtimes'/f'pwsh-{arch}'/'pwsh.exe'))
    found=shutil.which('pwsh')
    if found:paths.append(found)
    return list(dict.fromkeys(p for p in paths if Path(p).is_file()))

def probe_database():
    attempts=[]
    for pwsh in candidates():
        try:
            p=subprocess.run([pwsh,'-NoProfile','-NonInteractive','-File',str(RESOURCE_ROOT/'vendor/mcgs-engineering/assets/pro-3.5-cli/scripts/database.ps1')],input=json.dumps({'action':'doctor'}).encode(),capture_output=True,timeout=20,**FLAGS)
            if p.returncode:raise RuntimeError(p.stderr.decode('utf-8-sig',errors='replace')[-1000:])
            result=json.loads(p.stdout.decode('utf-8-sig'));result.update(available=True,pwsh=pwsh,attempts=attempts)
            return result
        except Exception as e:attempts.append({'pwsh':pwsh,'reason':str(e)})
    return {'available':False,'attempts':attempts,'install_url':ACCESS_URL,'reason':'未找到可用的 ACE/ADOX 数据库组件。请选择与现有 Office 兼容的 Microsoft Access Runtime，安装后重新检测。' if attempts else '未找到 PowerShell 7。MCGS Pro 工程的导入和导出需要 PowerShell 7，请安装后重新检测。'}
