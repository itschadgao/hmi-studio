from __future__ import annotations
import math
import re
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator

NAME = re.compile(r"^[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff]{0,31}$")
# MCGS Pro accepts longer names than the other platforms.
LONG_NAME = re.compile(r"^[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff]{0,127}$")
COLOR = r"^#[0-9a-fA-F]{6}$"

class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")

class Variable(Model):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    name: str
    type: Literal["number", "switch", "string"] = "number"
    initial: float | str = 0
    note: str = Field(default="",max_length=240)
    address: str = Field(default="",max_length=64)
    plcType: str = Field(default="",max_length=16)

    @model_validator(mode="after")
    def valid(self):
        if not 1 <= len(self.name) <= 128 or self.name != self.name.strip() or not self.name.isprintable():
            raise ValueError("变量名须为1至128个可见字符，首尾不能有空格")
        if self.type != "string":
            try:
                n = float(self.initial)
            except (TypeError,ValueError):
                raise ValueError(f"{self.name} 的初值必须是数值")
            if not math.isfinite(n) or (self.type=="switch" and n not in (0,1)):
                raise ValueError(f"{self.name} 的初值无效；开关变量只能是0或1")
        elif len(str(self.initial)) > 512:
            raise ValueError("字符串初值最多512字")
        return self

class Action(Model):
    kind: Literal["none", "set", "navigate"] = "none"
    variable: str = ""
    value: float = Field(default=1,allow_inf_nan=False)
    pageId: str = ""

class Control(Model):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    kind: Literal["label", "rectangle", "line", "button", "numeric-display", "numeric-input", "status"]
    name: str = Field(default="元件",min_length=1,max_length=48)
    x: int = Field(ge=0,le=4096)
    y: int = Field(ge=0,le=4096)
    w: int = Field(ge=2,le=4096)
    h: int = Field(ge=2,le=4096)
    text: str = Field(default="",max_length=500)
    fill: str = Field(default="#ffffff",pattern=COLOR)
    border: str = Field(default="#d5deea",pattern=COLOR)
    textColor: str = Field(default="#172b4d",pattern=COLOR)
    fontSize: int = Field(default=22,ge=10,le=96)
    align: Literal["left", "center", "right"] = "center"
    binding: str = ""
    unit: str = Field(default="",max_length=24)
    decimals: int = Field(default=1,ge=0,le=6)
    minimum: float = Field(default=0,allow_inf_nan=False)
    maximum: float = Field(default=100,allow_inf_nan=False)
    action: Action = Field(default_factory=Action)
    # How the original draws a control; only an imported MCGS project carries these.
    noFill: bool = Field(default=False, exclude_if=lambda value: not value)
    noBorder: bool = Field(default=False, exclude_if=lambda value: not value)
    shape: Literal["ellipse", "round"] | None = Field(default=None, exclude_if=lambda value: value is None)

class Screen(Model):
    width: int = Field(default=800, ge=2, le=4096)
    height: int = Field(default=480, ge=2, le=4096)

class Page(Model):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    name: str = Field(min_length=1,max_length=32)
    background: str = Field(default="#edf2f7",pattern=COLOR)
    controls: list[Control] = Field(default_factory=list,max_length=2000)
    # Size of an imported window that differs from the panel, such as a popup.
    screen: Screen | None = Field(default=None, exclude_if=lambda value: value is None)

class ProjectDesign(Model):
    deviceModel: str = Field(default="", max_length=80)
    industry: Literal["general", "manufacturing", "production", "water", "hvac", "power", "logistics", "batch", "other"] = "general"
    style: Literal["light", "dark", "contrast"] = "light"


class Project(Model):
    schemaVersion: Literal[1] = 1
    targetPlatform: Literal['mcgs', 'weintek', 'siemens', 'flexem'] | None = Field(default=None, exclude_if=lambda value: value is None)
    nativeSource: Literal['mcgs-pro', 'weintek-ebpro'] | None = Field(default=None, exclude_if=lambda value: value is None)
    id: str = Field(default="",pattern=r"^(?:[a-f0-9]{32})?$")
    revision: int = Field(default=0,ge=0)
    name: str = Field(min_length=1,max_length=80)
    design: ProjectDesign | None = Field(default=None, exclude_if=lambda value: value is None)
    # PLC projects in the same workspace this project takes variables from.
    plcProjects: list[Annotated[str, Field(pattern=r"^[a-f0-9]{12}$")]] = Field(default_factory=list, max_length=20, exclude_if=lambda value: not value)
    screen: Screen = Field(default_factory=Screen)
    variables: list[Variable] = Field(default_factory=list,max_length=5000)
    pages: list[Page] = Field(min_length=1,max_length=200)

    @property
    def platform_id(self):
        return self.targetPlatform or ('weintek' if self.nativeSource == 'weintek-ebpro' else 'mcgs')

    def own_limits(self):
        """What a project this app generates itself must keep to; an imported MCGS project mirrors its source."""
        if len(self.variables) > 1000 or len(self.pages) > 30 or any(len(p.controls) > 300 for p in self.pages):
            raise ValueError('工程最多 1000 个变量、30 个画面，每个画面最多 300 个控件')
        pattern, longest = (LONG_NAME, 128) if self.platform_id == 'mcgs' else (NAME, 32)
        if any(not pattern.fullmatch(v.name) for v in self.variables):
            raise ValueError(f'变量名须以汉字、字母或下划线开头，最多{longest}字')
        if any(p.screen or any(c.noFill or c.noBorder or c.shape for c in p.controls) for p in self.pages):
            raise ValueError('画面单独尺寸、无填充、无边框和外形只用于导入的 MCGS 工程')

    @model_validator(mode="after")
    def cross_references(self):
        if self.nativeSource and self.platform_id != {'mcgs-pro': 'mcgs', 'weintek-ebpro': 'weintek'}[self.nativeSource]:
            raise ValueError('目标平台与原工程格式不一致')
        if self.nativeSource != 'mcgs-pro':
            self.own_limits()
        if len({v.id for v in self.variables})!=len(self.variables) or len({v.name.casefold() for v in self.variables})!=len(self.variables):
            raise ValueError("变量名称和ID不能重复")
        if len({p.id for p in self.pages})!=len(self.pages) or len({p.name.casefold() for p in self.pages})!=len(self.pages):
            raise ValueError("页面名称和ID不能重复")
        variables={v.name:v for v in self.variables}; pages={p.id for p in self.pages}
        for page in self.pages:
            if not NAME.fullmatch(page.name):
                raise ValueError("页面名须以汉字、字母或下划线开头，只能含汉字、字母、数字、下划线")
            if len({c.id for c in page.controls})!=len(page.controls):
                raise ValueError("同一页面的控件ID不能重复")
            for c in page.controls:
                screen = page.screen or self.screen
                if c.x+c.w>screen.width or c.y+c.h>screen.height:
                    raise ValueError(f"{page.name} / {c.name} 超出画面边界")
                if c.kind in ("numeric-display","numeric-input","status"):
                    v=variables.get(c.binding)
                    if v is None or v.type=="string" or (c.kind=="status" and v.type!="switch"):
                        raise ValueError(f"{c.name} 需要绑定有效的{'开关' if c.kind=='status' else '数值/开关'}变量")
                if c.minimum>c.maximum:
                    raise ValueError(f"{c.name} 的下限不能大于上限")
                a=c.action
                if c.kind!="button" and a.kind!="none":
                    raise ValueError("只有按钮可以配置动作")
                if a.kind=="set":
                    v=variables.get(a.variable)
                    if not v or v.type=="string" or (v.type=="switch" and a.value not in (0,1)):
                        raise ValueError(f"{c.name} 的赋值动作无效")
                if a.kind=="navigate" and a.pageId not in pages:
                    raise ValueError(f"{c.name} 的目标页面不存在")
        return self
