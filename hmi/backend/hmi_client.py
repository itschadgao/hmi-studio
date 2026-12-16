"""Loopback-only APP API client shared by MCP tools; no direct project-file writes."""
import json
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from .storage import valid_id


def workspace_path(path, workspace_id='local'):
    if workspace_id == 'local':
        return path
    separator = '&' if '?' in path else '?'
    return path + separator + urlencode({'workspaceId': valid_id(workspace_id)})


class HmiClientError(RuntimeError):
    pass


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class HmiClient:
    def __init__(self, server='http://127.0.0.1:8767', timeout=15, standalone=False):
        parsed=urlsplit(server)
        if (parsed.scheme!='http' or parsed.hostname not in {'127.0.0.1','localhost','::1'}
                or parsed.username or parsed.password or parsed.path not in {'','/'}
                or parsed.query or parsed.fragment or not 1024<=(parsed.port or 80)<=65535):
            raise ValueError('只支持本机 APP 地址，例如 http://127.0.0.1:8767')
        self.server=server.rstrip('/');self.timeout=timeout
        self.opener=build_opener(ProxyHandler({}),NoRedirects())
        self.standalone = standalone

    def _request(self, path, method='GET', body=None, instance=None, raw=None, timeout=None):
        headers={'Accept':'application/json'}
        if instance:headers['X-HMIStudio-Instance']=instance
        data=None if body is None else json.dumps(body,ensure_ascii=False,allow_nan=False).encode('utf-8')
        if data is not None:
            if len(data)>2_000_000:raise HmiClientError('工程请求超过 2 MB，未提交')
            headers['Content-Type']='application/json'
        if raw is not None:
            # A file the engineer named, e.g. an Excel point table; the backend checks the type and size again.
            if len(raw)>20*1024*1024:raise HmiClientError('文件超过 20 MB，未提交')
            data=raw;headers['Content-Type']='application/octet-stream'
        try:
            with self.opener.open(Request(self.server+'/api'+path,data=data,headers=headers,method=method),timeout=timeout or self.timeout) as response:
                return json.loads(response.read(4_000_001))
        except HTTPError as error:
            try:detail=json.loads(error.read(100_000)).get('detail',str(error))
            except (ValueError,OSError):detail=str(error)
            finally:error.close()
            hint='请重新读取并合并，不能只替换 revision 后强推。' if error.code==409 else ''
            raise HmiClientError(f'APP HTTP {error.code}: {detail} {hint}'.strip()) from error
        except (URLError,TimeoutError,OSError,ValueError) as error:
            hint='本次写入结果未确认；禁止自动重试，请先读取工程或 APP 导出记录核对。' if method!='GET' else '请先打开 HMI Studio APP，并核对服务端口。'
            raise HmiClientError(f'APP 连接失败或响应无效：{error}。{hint}') from error

    def health(self):
        result=self._request('/health')
        if not isinstance(result,dict) or result.get('service')!='HMI Studio' or not result.get('ok') or not result.get('desktop') or not result.get('instance'):
            raise HmiClientError('该端口不是可核对身份的 HMI Studio 桌面 APP，未接管此服务')
        if self.standalone and result.get('edition') != 'standalone':
            raise HmiClientError('请打开独立版 HMI Studio，并检查 MCP 服务端口')
        version=result.get('version','')
        try:compatible=tuple(int(x) for x in version.split('.'))>=(0,3,2)
        except (ValueError,TypeError):compatible=False
        if not compatible:raise HmiClientError('MCP 需要 HMI Studio 0.3.2 或更新版本，请先升级 APP')
        return result

    def request(self, path, method='GET', body=None, timeout=None):
        health=self.health()
        return self._request(path,method,body,health['instance'],timeout=timeout)

    def upload(self, path, data):
        health=self.health()
        return self._request(path,'POST',None,health['instance'],raw=data)

    def project(self, ident, workspace_id='local'):
        return self.request(workspace_path('/projects/' + valid_id(ident), workspace_id))

    def save(self, project, create=False, workspace_id='local'):
        body = project.model_dump()
        if create:
            body.update(id='', revision=0)
            return self.request(workspace_path('/projects', workspace_id), 'POST', body)
        return self.request(workspace_path('/projects/' + valid_id(project.id), workspace_id), 'PUT', body)
