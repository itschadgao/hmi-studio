"""Native operations used by the standalone desktop renderer."""
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from . import flexem_export, mcgs_import, weintek


class ImportSource(BaseModel):
    source: str = Field(min_length=1, max_length=4096)
    workspaceId: str = "local"


class WeintekSource(ImportSource):
    mode: str
    settings: dict | None = None


def router(get_store, component_root):
    routes = APIRouter(prefix="/api/desktop")

    def native(call, *args, **kwargs):
        try:
            return call(*args, **kwargs)
        except (OSError, RuntimeError, ValueError) as error:
            raise HTTPException(422, str(error)) from error

    @routes.post("/import-mcgs")
    def import_mcgs(body: ImportSource):
        target = native(get_store, body.workspaceId)
        return native(mcgs_import.import_project, body.source, target)

    @routes.post("/read-mcgs-variables")
    def read_mcgs_variables(body: ImportSource):
        return native(mcgs_import.read_variables, body.source)

    @routes.post("/import-weintek")
    def import_weintek(body: WeintekSource):
        if body.mode == "inspect":
            return native(weintek.inspect_template, body.source, component_root)
        target = native(get_store, body.workspaceId)
        return native(weintek.import_project, body.source, target, body.mode,
                      component_root=component_root, settings=body.settings)

    @routes.post("/enable-weintek")
    def enable_weintek():
        return native(weintek.install_component, component_root)

    @routes.post("/install-flexem-template")
    def install_flexem(body: ImportSource):
        return native(flexem_export.install_template, body.source, component_root)

    return routes
