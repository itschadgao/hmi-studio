// Word 文档的类型与栏目。只规定要填什么，内容来自工单或由工程师填写。
import type { ReportTemplate } from "./types";

export interface InfoField { key: string; label: string; hint?: string }
export interface TextSection { key: string; label: string; hint: string }
export interface TableSection {
  key: string;
  label: string;
  columns: readonly string[];
  /** 预置的行只带项目名称，结果由工程师填写。 */
  rows?: readonly (readonly string[])[];
}
export type ReportSectionSpec = TextSection | TableSection;
export interface ReportSpec {
  key: ReportTemplate;
  name: string;
  heading: string;
  summary: string;
  /** 例行工作，默认不带入当前工单。 */
  planned?: boolean;
  info: readonly InfoField[];
  sections: readonly ReportSectionSpec[];
  signers: readonly string[];
}

export const isTable = (section: ReportSectionSpec): section is TableSection => "columns" in section;

const customer = { key: "customer", label: "客户 / 现场" };
const model = { key: "model", label: "设备型号" };
const fault = { key: "fault_code", label: "故障代码" };
const load = { key: "load_type", label: "负载类型" };
const engineer = { key: "engineer", label: "服务工程师" };
const date = (key: string, label: string) => ({ key, label, hint: "例如 2026-12-16" });
const symptom = { key: "symptom", label: "故障现象", hint: "设备表现、发生条件和报警原文" };
const cause = { key: "root_cause", label: "原因分析", hint: "写明判断依据，未确认的注明待核对" };
const note = { key: "note", label: "备注", hint: "其他需要说明的事项" };
const checklist = { key: "checklist", label: "现场实测", columns: ["检查步骤", "结果", "实测值或说明"] };
const parts = { key: "parts", label: "更换备件", columns: ["备件名称", "型号规格", "数量", "序列号"] };
const params = { key: "params", label: "参数修改", columns: ["参数号", "参数名称", "原值", "新值", "修改原因"] };
const issues = { key: "issues", label: "遗留问题", columns: ["问题", "负责人", "计划完成"] };

export const REPORTS: readonly ReportSpec[] = [
  {
    key: "troubleshoot", name: "故障排查报告", heading: "故障排查报告",
    summary: "现象、实测、原因和处理措施，带备件与参数修改表",
    info: [customer, { key: "contact", label: "现场联系人" }, model, fault, load, date("intake_date", "受理日期"), engineer],
    sections: [
      symptom, checklist, cause,
      { key: "resolution", label: "处理措施", hint: "已完成的操作和后续建议" },
      parts, params,
      { key: "result", label: "处理结果", hint: "恢复运行的时间、带载情况和观察结论" },
      issues, note,
    ],
    signers: ["服务工程师", "客户代表"],
  },
  {
    key: "debug", name: "调试验收报告", heading: "调试验收报告",
    summary: "调试项目逐条对照标准，记录实测和参数，供双方验收",
    info: [customer, model, { key: "serial", label: "设备编号" }, { key: "firmware", label: "固件 / 程序版本" }, load,
      date("service_date", "调试日期"), engineer],
    sections: [
      { key: "scope", label: "调试目标与范围", hint: "要实现的功能、涉及的设备和边界" },
      { key: "tests", label: "调试项目", columns: ["项目", "验收标准", "实测结果", "结论"],
        rows: [["主回路与接地检查"], ["控制回路与端子接线"], ["电机参数与自学习"], ["空载试运行"], ["带载试运行"], ["通信与联锁"], ["急停与保护动作"]] },
      params, issues,
      { key: "acceptance", label: "验收结论", hint: "通过、有条件通过或未通过，并写明条件" },
      note,
    ],
    signers: ["调试工程师", "客户代表"],
  },
  {
    key: "inspect", planned: true, name: "巡检报告", heading: "巡检报告",
    summary: "常规巡检项目清单，汇总发现的问题和保养建议",
    info: [customer, model, { key: "serial", label: "设备编号" }, { key: "runtime", label: "累计运行时间" },
      date("service_date", "巡检日期"), date("next_date", "下次巡检"), engineer],
    sections: [
      { key: "inspection", label: "巡检项目", columns: ["项目", "检查内容", "实测或状态", "处理情况"],
        rows: [["运行环境", "温度、湿度、粉尘和腐蚀性气体"], ["冷却与风道", "风扇运转、滤网和散热片积尘"], ["主回路端子", "紧固、变色和过热痕迹"],
          ["控制端子", "接线牢固、屏蔽层接地"], ["运行数据", "输出电流、母线电压和模块温度"], ["历史故障", "近期故障代码和次数"], ["参数与程序", "备份是否与现场一致"]] },
      { key: "findings", label: "发现的问题", hint: "按影响程度排列，写明位置和现象" },
      { key: "resolution", label: "保养与整改建议", hint: "建议措施、优先级和时间" },
      parts, note,
    ],
    signers: ["巡检工程师", "客户代表"],
  },
  {
    key: "maintain", name: "维修与备件记录", heading: "维修与备件更换记录",
    summary: "拆检、更换备件和维修后测试，留存序列号",
    info: [customer, model, { key: "serial", label: "设备编号" }, fault, date("service_date", "维修日期"),
      { key: "warranty", label: "保修状态", hint: "保内、保外或待确认" }, engineer],
    sections: [
      symptom,
      { key: "repair", label: "拆检与维修过程", hint: "按顺序记录拆检发现和所做的操作" },
      { ...parts, columns: ["备件名称", "型号规格", "数量", "旧件序列号", "新件序列号"] },
      params,
      { key: "retest", label: "维修后测试", columns: ["测试项目", "条件", "结果"],
        rows: [["绝缘与外观检查"], ["上电自检"], ["空载运行"], ["带载运行"]] },
      { key: "old_parts", label: "旧件处置", hint: "返厂、留存客户或现场报废" },
      note,
    ],
    signers: ["维修工程师", "客户代表"],
  },
  {
    key: "training", planned: true, name: "技术培训记录", heading: "技术培训记录",
    summary: "课程内容、参加人员签到、考核与反馈",
    info: [customer, { key: "topic", label: "培训主题" }, date("service_date", "培训日期"), { key: "place", label: "培训地点" },
      { key: "duration", label: "培训时长" }, { key: "engineer", label: "培训讲师" }, model],
    sections: [
      { key: "course", label: "培训内容", columns: ["课程内容", "要点", "时长"],
        rows: [["安全操作规程"], ["设备组成与接线"], ["参数设置与操作"], ["故障查询与处理"], ["日常保养"]] },
      { key: "attendees", label: "参加人员", columns: ["姓名", "部门 / 岗位", "签到"], rows: [[], [], [], [], []] },
      { key: "assessment", label: "考核与反馈", hint: "考核方式、结果和学员提出的问题" },
      { key: "follow_up", label: "后续安排", hint: "需要补充的资料、答疑或复训时间" },
      note,
    ],
    signers: ["培训讲师", "客户代表"],
  },
  {
    key: "eightd", name: "8D 报告", heading: "8D 报告",
    summary: "D1 至 D8 逐项记录，用于重大故障和客户投诉",
    info: [customer, model, fault, load, { key: "case_no", label: "报告编号" }, date("intake_date", "发生日期"), { key: "engineer", label: "负责人" }],
    sections: [
      { key: "team", label: "D1 改善小组", columns: ["姓名", "部门", "职责"], rows: [["", "", "组长"], ["", "", "技术分析"], ["", "", "现场实施"]] },
      { ...symptom, label: "D2 问题描述", hint: "何时、何处、什么设备、出现什么问题、影响多大" },
      { key: "containment", label: "D3 临时措施", columns: ["措施", "负责人", "完成日期", "效果"] },
      { ...checklist, label: "D4 现场实测" },
      { ...cause, label: "D4 根本原因" },
      { key: "whys", label: "D4 逐层追问", columns: ["为什么", "回答", "证据"], rows: [["第 1 问"], ["第 2 问"], ["第 3 问"]] },
      { key: "resolution", label: "D5 永久纠正措施", hint: "针对根本原因的措施和选择理由" },
      { key: "verification", label: "D6 实施与验证", columns: ["措施", "负责人", "完成日期", "验证结果"] },
      { key: "prevention", label: "D7 预防再发", hint: "需要更新的标准、图纸、点检表或培训" },
      { key: "closure", label: "D8 总结与确认", hint: "关闭条件、客户确认和经验" },
    ],
    signers: ["编制", "审核", "批准"],
  },
];

export const reportSpec = (key: ReportTemplate): ReportSpec => REPORTS.find(item => item.key === key)!;
